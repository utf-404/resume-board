'use strict';
const $ = (id) => document.getElementById(id);
let projects = [];
let selected = localStorage.getItem('resume-selected');
let currentTab = 'overview', toastTimer;
let listRequest = 0, detailRequest = 0;
let displayedProject = null;
function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}
function toast(message) {
  const element = $('toast');
  element.textContent = message;
  element.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { element.hidden = true; }, 4200);
}
async function api(path, method = 'GET', body, signal) {
  const response = await fetch(path, {
    method, signal,
    headers: method === 'GET' ? {} : {'Content-Type': 'application/json'},
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error || '요청을 처리하지 못했습니다.');
    error.status = response.status;
    throw error;
  }
  return data;
}
const active = () => projects.find(p => p.id === selected);
function relativeDate(value) {
  if (!value) return '기록 없음';
  const timestamp = new Date(value).getTime();
  if (Number.isNaN(timestamp)) return '확인 불가';
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60000));
  if (minutes < 1) return '방금 전';
  if (minutes < 60) return `${minutes}분 전`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}시간 전`;
  return `${Math.floor(minutes / 1440)}일 전`;
}
function selectProject(id) {
  selected = id;
  if (id) localStorage.setItem('resume-selected', id);
  else localStorage.removeItem('resume-selected');
}

function markSelection(button) {
  const current = button.dataset.id === selected;
  if (current) button.setAttribute('aria-current', 'true');
  else button.removeAttribute('aria-current');
}

function renderNav() {
  const query = $('search').value.trim().toLowerCase();
  const visible = projects.filter(p => (p.name + p.path).toLowerCase().includes(query));
  const nav = $('project-list');
  const focusedId = nav.contains(document.activeElement) && document.activeElement.dataset.id;
  $('project-count').textContent = projects.length;
  $('no-results').hidden = !query || visible.length > 0;
  nav.replaceChildren();
  for (const p of visible) {
    const button = node('button', undefined, 'project-item');
    button.dataset.id = p.id;
    markSelection(button);
    button.title = p.path;
    const label = node('div');
    label.append(node('strong', p.name), node('small', relativeDate(p.updated_at)));
    const avatar = node('span', p.name.slice(0, 1).toUpperCase(), 'mini-avatar');
    avatar.setAttribute('aria-hidden', 'true');
    button.append(avatar, label);
    button.onclick = () => {
      selectProject(p.id);
      nav.querySelectorAll('button').forEach(markSelection);
      showSelected();
    };
    nav.append(button);
    if (p.id === focusedId) button.focus({preventScroll: true});
  }
}
function taskText(text) {
  const label = node('span');
  const links = /`[^`\n]*`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/gi;
  let offset = 0;
  for (const match of text.matchAll(links)) {
    label.append(text.slice(offset, match.index));
    if (match[2]) {
      const link = node('a', match[1]);
      link.href = match[2];
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      label.append(link);
    } else {
      label.append(node('code', match[0].slice(1, -1)));
    }
    offset = match.index + match[0].length;
  }
  label.append(text.slice(offset));
  return label;
}

function list(id, items, type = '', emptyMessage) {
  const target = $(id);
  target.replaceChildren();
  if (!items?.length) {
    const fallback = id === 'remaining-list' ? '명시된 다음 할 일이 없습니다. 인계 원문도 확인하세요.' : '기록된 항목이 없습니다.';
    target.append(node('p', emptyMessage ?? fallback, 'placeholder'));
    return;
  }
  const ul = node('ul', undefined, type === 'goal' ? 'goal-list' : 'task-list');
  for (const text of items) {
    const item = node('li');
    if (type !== 'goal') {
      const marker = node('span', type === 'completed' ? '✓' : '•', 'task-marker');
      marker.setAttribute('aria-hidden', 'true');
      item.append(marker);
    }
    item.append(taskText(text.replace(/^\[[ xX]\]\s*/, '')));
    ul.append(item);
  }
  target.append(ul);
  if (id === 'remaining-list' && ul.children.length > 3) {
    const more = node('details');
    const rest = node('ul', undefined, 'task-list');
    rest.append(...Array.from(ul.children).slice(3));
    more.append(node('summary', '할 일 ' + rest.children.length + '개 더 보기'), rest);
    target.append(more);
  }
}
async function copyText(text) {
  let copied = true;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const previousFocus = document.activeElement;
    const input = node('textarea', text);
    document.body.append(input);
    try {
      input.select();
      copied = document.execCommand('copy');
    } catch {
      copied = false;
    } finally {
      input.remove();
      previousFocus?.focus({preventScroll: true});
    }
  }
  toast(copied ? '실행 명령을 복사했습니다.' : '복사할 수 없습니다. 명령을 직접 선택해 주세요.');
}
const agentStatuses = new Map([
  ['active', '작업 중'],
  ['waitingOnApproval', '승인 필요'],
  ['waitingOnUserInput', '입력 필요'],
]);

const legacyAgentDiagnostics = new Map([
  ['daemon_stopped', 'Codex 앱 서버가 중지되어 있습니다. 앱 서버를 실행한 뒤 다시 조회해 주세요.'],
  ['ancestry_unsupported', '이 Codex 버전은 하위 세션 조회를 지원하지 않습니다. 조회된 세션을 표시합니다.'],
]);

function agentStatus(agent) {
  return agentStatuses.has(agent.status) ? agent.status : 'unknown';
}

function sessionName(agent) {
  return agent.nickname || agent.title || agent.role || (agent.parent_id ? '하위 에이전트' : '메인 세션');
}

function activityText(agent) {
  const activity = agent.activity;
  if (!activity?.label) return '';
  const prefix = activity.current && agentStatus(agent) === 'active' ? '현재 작업' : '최근 작업';
  return `${prefix} · ${activity.label}`;
}

const agentRoles = {
  lead: {label: '메인 세션', aliases: []},
  research: {
    label: '조사',
    aliases: ['research', 'researcher', 'explorer', 'reference-review', 'upstream', 'comparables', 'examples',
      'sources', 'catalog', 'localfit', '조사', '리서치'],
  },
  build: {
    label: '코드 구현',
    aliases: ['build', 'implementer', 'developer', 'backend', 'codex-backend', 'observer',
      'parsefix', 'apifix', 'parser', '구현', '백엔드'],
  },
  design: {
    label: '화면·디자인',
    aliases: ['design', 'designer', 'frontend', 'ui', 'agents-ui', 'agentview',
      'frontfix', 'design-fit', '디자인', '프런트엔드', '화면'],
  },
  review: {
    label: '검토·검증',
    aliases: ['review', 'reviewer', 'audit', 'maintenance', 'verify', 'verifier', 'test',
      'tester', 'qa', 'livecheck', '검토', '검증', '테스트'],
  },
  workspace: {
    label: '작업 환경',
    aliases: ['workspace', 'worktree', 'worktrees', 'environment', '작업-환경', '워크트리'],
  },
  other: {label: '기타 하위', aliases: []},
};
const roleByAlias = new Map(Object.entries(agentRoles).flatMap(([key, role]) =>
  role.aliases.map(alias => [alias, key])));

function agentRoleKey(agent) {
  if (!agent.parent_id) return 'lead';
  const alias = agent.role?.trim().toLowerCase().replace(/[\s_]+/g, '-');
  return roleByAlias.get(alias) || 'other';
}

function agentSymbol(role) {
  const symbol = node('span', undefined, 'agent-symbol');
  symbol.dataset.role = role;
  symbol.setAttribute('aria-hidden', 'true');
  return symbol;
}

function agentWorkstation(agent, role) {
  const station = node('span', undefined, 'agent-workstation');
  station.setAttribute('aria-hidden', 'true');
  station.dataset.state = agentStatus(agent);
  if (agent.activity?.current && agentStatus(agent) === 'active') {
    station.dataset.activity = agent.activity.kind;
  }
  const screen = node('span', undefined, 'desk-screen');
  screen.append(agentSymbol(role));
  station.append(node('span', undefined, 'desk-bot'), screen);
  return station;
}

function renderAgentDetail(agent, byId) {
  $('agent-detail').hidden = !agent;
  if (!agent) return;
  const name = sessionName(agent);
  const parent = byId.get(agent.parent_id);
  const status = agentStatus(agent);
  const date = new Date(agent.updated_at);
  const key = agentRoleKey(agent);
  const label = agentRoles[key].label;
  $('agent-detail-symbol').dataset.role = key;
  $('agent-detail-name').textContent = name;
  const title = $('agent-detail-title');
  title.hidden = !agent.title || agent.title === name;
  title.textContent = title.hidden ? '' : agent.title;
  $('agent-detail-role').textContent = agent.role && agent.role !== name && agent.role !== label
    ? `${label} (${agent.role})` : label;
  $('agent-detail-status').dataset.state = status;
  $('agent-detail-status').textContent = agentStatuses.get(status);
  $('agent-detail-activity').textContent = activityText(agent) || '세부 작업 미확인';
  $('agent-detail-parent').textContent = parent ? sessionName(parent)
    : agent.parent_id ? '상위 세션 미표시' : '최상위 세션';
  $('agent-detail-cwd').textContent = agent.cwd || '경로 미확인';
  $('agent-detail-updated').textContent = agent.updated_at && Number.isFinite(date.getTime())
    ? date.toLocaleString('ko-KR') : '시각 미확인';
  $('agent-detail-id').textContent = agent.rawId;
  $('agent-detail-source').textContent = agent.sourceLabel;
}

const agentGroups = [
  { key: 'attention', label: '승인·입력 필요', statuses: ['waitingOnApproval', 'waitingOnUserInput'] },
  { key: 'active', label: '작업 중', statuses: ['active'] },
];
const compactAgentViewport = matchMedia('(max-width: 590px)');

function groupAgents(agents) {
  const groups = new Map(agentGroups.map(group => [group.key, []]));
  for (const agent of agents) {
    const group = agentGroups.find(item => item.statuses.includes(agentStatus(agent)));
    groups.get(group.key).push(agent);
  }
  return groups;
}

function updateAgentSelection(byId) {
  const inline = compactAgentViewport.matches;
  const detail = $('agent-detail');
  let activeCard;
  for (const card of $('agent-tree').querySelectorAll('[data-agent-card]')) {
    const isSelected = card.dataset.agentCard === selectedAgent;
    card.setAttribute('aria-pressed', String(isSelected));
    if (inline) card.setAttribute('aria-expanded', String(isSelected && mobileDetailOpen));
    else card.removeAttribute('aria-expanded');
    if (isSelected) activeCard = card;
  }
  if (inline && mobileDetailOpen && activeCard) {
    if (activeCard.nextElementSibling !== detail) activeCard.after(detail);
  } else if (detail.parentElement !== $('agent-layout')) {
    $('agent-layout').append(detail);
  }
  const selectedVisible = activeCard && (!inline || mobileDetailOpen) && !activeCard.closest('details:not([open])');
  renderAgentDetail(selectedVisible ? byId.get(selectedAgent) : null, byId);
}

function createAgentItem(agent, byId, inTree, directMatch = true) {
  const item = node('li');
  item.dataset.agentId = agent.id;
  const row = node('button', undefined, directMatch ? 'agent-row' : 'agent-row is-context');
  row.type = 'button';
  row.dataset.agentCard = agent.id;
  row.setAttribute('aria-controls', 'agent-detail');
  row.onclick = () => {
    mobileDetailOpen = !compactAgentViewport.matches || selectedAgent !== agent.id || !mobileDetailOpen;
    selectedAgent = agent.id;
    updateAgentSelection(byId);
  };
  const identity = node('span', undefined, 'agent-identity');
  identity.append(node('strong', sessionName(agent)));
  const role = agentRoleKey(agent);
  const parent = byId.get(agent.parent_id);
  const metadata = [agent.sourceLabel, agent.isMain ? 'MAIN' : agentRoles[role].label];
  if (!directMatch) metadata.push('상위 관계');
  if (agent.parent_id && !parent) metadata.push('상위 세션 미표시');
  if (!inTree && parent) metadata.push('상위 ' + sessionName(parent));
  identity.append(node('small', metadata.join(' · '), 'agent-parent'));
  const activity = activityText(agent);
  if (activity) identity.append(node('span', activity, 'agent-task'));
  const status = agentStatus(agent);
  const badge = node('span', agentStatuses.get(status), 'agent-status');
  badge.dataset.state = status;
  row.append(agentWorkstation(agent, role), identity, badge);
  item.append(row);
  return item;
}

function renderAgentGroups(groups, byId) {
  const fragment = document.createDocumentFragment();
  for (const {key, label} of agentGroups) {
    const members = groups.get(key);
    if (!members.length) continue;
    const item = node('li', undefined, 'agent-group');
    item.dataset.agentGroup = key;
    const list = node('ul', undefined, 'agent-group-list');
    list.setAttribute('aria-label', label);
    for (const agent of members) list.append(createAgentItem(agent, byId, false));
    const heading = node('h3', undefined, 'agent-group-heading');
    heading.append(node('span', label), node('span', members.length + '개', 'agent-group-count'));
    item.append(heading, list);
    fragment.append(item);
  }
  return fragment;
}

function defaultMainCard() {
  const item = node('li', undefined, 'default-main-card');
  const card = node('div', undefined, 'agent-row');
  const identity = node('span', undefined, 'agent-identity');
  identity.append(node('strong', 'MAIN'), node('small', '기본 메인 에이전트'));
  card.append(agentWorkstation({status: 'idle'}, 'lead'), identity,
    node('span', '세션 미연결', 'agent-status'));
  item.append(card);
  return item;
}

function renderAgentTree(agents, directMatches, byId) {
  const branches = new Map();
  for (const agent of agents) {
    if (!branches.has(agent.parent_id)) branches.set(agent.parent_id, []);
    branches.get(agent.parent_id).push(agent);
  }
  const seen = new Set();
  function appendAgent(list, agent) {
    if (seen.has(agent.id)) return;
    seen.add(agent.id);
    const item = createAgentItem(agent, byId, true, directMatches.has(agent.id));
    list.append(item);
    const children = branches.get(agent.id);
    if (children) {
      const nested = node('ul');
      for (const child of children) appendAgent(nested, child);
      if (nested.childElementCount) item.append(nested);
    }
  }
  const fragment = document.createDocumentFragment();
  const visibleIds = new Set(agents.map(agent => agent.id));
  for (const agent of agents) {
    if (!visibleIds.has(agent.parent_id)) appendAgent(fragment, agent);
  }
  // Keep entries visible when an upstream relationship contains a cycle.
  for (const agent of agents) appendAgent(fragment, agent);
  return fragment;
}

let agentProject = null;
let agentScopeProject = null;
let agentController;
const sourceStates = new Map();
let sshConfig = null;
let sshDialogProject = null;
let agentData = null;
let renderedAgentSnapshot = null;
let selectedAgent = null;
let mobileDetailOpen = false;
let agentOrder = new Map();
let lastAgentSuccess = null;
let worktreeSelection = new Set();
const maxWorktreeSelection = 31;
const agentHistory = [];
let historyBaseline = null;

function renderLastAgentSuccess() {
  const observed = $('agent-observed');
  observed.hidden = !lastAgentSuccess;
  if (lastAgentSuccess) {
    observed.dateTime = lastAgentSuccess;
    observed.textContent = '로컬 마지막 조회 성공 ' + new Date(lastAgentSuccess).toLocaleString('ko-KR');
  }
}

function renderAgents() {
  const hasData = Boolean(agentData?.available);
  const agents = hasData ? agentData.agents : [];
  const overviewJobs = $('overview-agent-list');
  const focusedJob = overviewJobs.contains(document.activeElement) && document.activeElement.dataset.job;
  overviewJobs.replaceChildren();
  const overviewGroups = groupAgents(agents);
  for (const agent of [...overviewGroups.get('attention'), ...overviewGroups.get('active')].slice(0, 5)) {
    const item = node('li');
    const button = node('button', sessionName(agent), 'overview-job');
    button.type = 'button';
    button.dataset.job = agent.id;
    button.onclick = () => {
      $('agent-source').value = 'all';
      $('agent-filter').value = 'all';
      selectedAgent = agent.id;
      mobileDetailOpen = true;
      setTab('agents');
      renderAgents();
      [...$('agent-tree').querySelectorAll('[data-agent-card]')].find(card => card.dataset.agentCard === agent.id)?.focus();
    };
    item.append(button, node('small', agent.sourceLabel + ' · ' + agentStatuses.get(agentStatus(agent))));
    overviewJobs.append(item);
    if (agent.id === focusedJob) button.focus({preventScroll: true});
  }
  $('overview-agents-section').hidden = !agents.length;
  if (focusedJob && !overviewJobs.contains(document.activeElement)) {
    (agents.length ? $('overview-agents') : $('tab-overview')).focus({preventScroll: true});
  }
  const tree = $('agent-tree');
  const focusedCard = document.activeElement.closest?.('[data-agent-id]')?.dataset.agentId;
  const stats = $('agent-stats');
  stats.hidden = !agents.length;
  $('agent-history').hidden = !agents.length && !agentHistory.length && !$('agent-history-enabled').checked;
  const sourceSelect = $('agent-source');
  sourceSelect.hidden = $('agent-source-label').hidden = !sshConfig || !agents.length;
  if (sourceSelect.hidden) sourceSelect.value = 'all';
  const roles = [...new Set(agents.map(agentRoleKey))];
  $('agent-legend').hidden = !roles.length;
  $('agent-role-legend').replaceChildren(...roles.map(key => {
    const item = node('li');
    item.append(agentSymbol(key), node('span', agentRoles[key].label));
    return item;
  }));
  const byId = new Map(agents.map(agent => [agent.id, agent]));
  const hasRelationships = agents.some(agent => byId.has(agent.parent_id));
  const statuses = new Set(agents.map(agent => agent.status));
  const filterSelect = $('agent-filter');
  for (const option of filterSelect.options) {
    option.hidden = option.value !== 'all' && (option.value === 'attention'
      ? !(statuses.has('waitingOnApproval') && statuses.has('waitingOnUserInput') && statuses.has('active'))
      : !statuses.has(option.value));
  }
  filterSelect.hidden = $('agent-filter-label').hidden = statuses.size < 2;
  if (filterSelect.hidden || filterSelect.selectedOptions[0]?.hidden) filterSelect.value = 'all';
  $('agent-map-label').hidden = !hasRelationships;
  if (!hasRelationships) $('agent-map').checked = false;
  $('agent-controls').hidden = filterSelect.hidden && !hasRelationships;
  const allGroups = overviewGroups;
  const overviewWait = $('overview-agent-wait');
  if (overviewWait) {
    overviewWait.hidden = !allGroups.get('attention').length;
    if (hasData) {
      const waiting = allGroups.get('attention').length;
      overviewWait.textContent = '대기 ' + waiting;
      overviewWait.title = `마지막 조회 대기 ${waiting}개${agentData.truncated ? ' (일부 조회)' : ''}`;
      overviewWait.setAttribute('aria-label', overviewWait.title);
    }
  }
  stats.replaceChildren();
  if (hasData) {
    const numbers = [
      ['all', '사용 중인 에이전트', agents.length],
      ['attention', '대기', allGroups.get('attention').length],
      ['active', '작업 중', allGroups.get('active').length],
    ];
    for (const [kind, label, count] of numbers) {
      if (!count) continue;
      const stat = node('div');
      stat.dataset.agentStat = kind;
      stat.append(node('dt', label), node('dd', String(count)));
      stats.append(stat);
    }
  }
  const filter = $('agent-filter').value;
  const inTree = $('agent-map').checked;
  const directMatches = new Set();
  const included = new Set();
  for (const agent of agents) {
    const status = agentStatus(agent);
    const matches = filter === 'all' || status === filter
      || (filter === 'attention' && ['waitingOnUserInput', 'waitingOnApproval'].includes(status));
    if (!matches || ($('agent-source').value !== 'all' && $('agent-source').value !== agent.source)) continue;
    directMatches.add(agent.id);
    let related = agent;
    while (related && !included.has(related.id)) {
      included.add(related.id);
      related = inTree ? byId.get(related.parent_id) : null;
    }
  }
  const source = $('agent-source').value;
  let visibleSummary = '';
  if (hasData && !agents.length) {
    visibleSummary = '현재 작업 중이거나 응답을 기다리는 에이전트가 없습니다.';
  } else if (agents.length && (filter !== 'all' || source !== 'all')) {
    visibleSummary = directMatches.size ? `필터 일치 ${directMatches.size}개 / 조회 ${agents.length}개`
      : '조건에 맞는 작업이 없습니다. 출처 또는 상태를 바꿔 보세요.';
  }
  $('agent-visible').textContent = visibleSummary;
  tree.classList.toggle('agent-map', inTree);
  const position = agent => agentOrder.get(agent.id) ?? agentOrder.size;
  const ordered = [...agents].sort((a, b) => position(a) - position(b));
  if (hasData) agentOrder = new Map(ordered.map((agent, index) => [agent.id, index]));
  const visible = ordered.filter(agent => included.has(agent.id));
  const groups = groupAgents(visible.filter(agent => directMatches.has(agent.id)));
  if (!included.has(selectedAgent)) {
    selectedAgent = [...groups.values()].flat()[0]?.id ?? null;
    mobileDetailOpen = false;
  }
  const showDefaultMain = filter === 'all' && source === 'all' && !agents.some(agent => agent.isMain);
  $('agent-layout').hidden = !visible.length && !showDefaultMain;
  if (tree.contains($('agent-detail'))) $('agent-layout').append($('agent-detail'));
  tree.replaceChildren(inTree ? renderAgentTree(visible, directMatches, byId) : renderAgentGroups(groups, byId));
  if (showDefaultMain) tree.prepend(defaultMainCard());
  updateAgentSelection(byId);
  if (focusedCard) {
    const cards = [...tree.querySelectorAll('[data-agent-card]')];
    const button = cards.find(card => card.dataset.agentCard === focusedCard) || cards[0];
    (button || $('tab-agents')).focus({preventScroll: true});
  }
}

function renderAgentHistory() {
  const enabled = $('agent-history-enabled').checked;
  const entries = $('agent-history-list');
  $('agent-history-note').hidden = !enabled;
  $('agent-history-clear').hidden = !agentHistory.length;
  entries.hidden = !agentHistory.length;
  entries.replaceChildren();
  for (const event of agentHistory) {
    const item = node('li');
    const when = node('time', new Date(event.at).toLocaleString('ko-KR'));
    when.dateTime = event.at;
    item.append(when, document.createTextNode(event.text));
    entries.append(item);
  }
}

function appendHistory(at, text) {
  agentHistory.unshift({at, text});
  if (agentHistory.length > 100) agentHistory.length = 100;
}

function pauseAgentHistory() {
  if (historyBaseline && $('agent-history-enabled').checked) {
    appendHistory(new Date().toISOString(), '관찰 중단');
    renderAgentHistory();
  }
  historyBaseline = null;
}

function observeAgentHistory(agents, at) {
  if (!$('agent-history-enabled').checked) return;
  const current = new Map();
  if (!historyBaseline && agentHistory.length) appendHistory(at, '관찰 재개');
  for (const agent of agents) {
    const previous = historyBaseline?.get(agent.id);
    const status = agentStatus(agent);
    const activity = activityText(agent);
    current.set(agent.id, {status, activity});
    const name = agent.sourceLabel + ' · ' + sessionName(agent);
    if (previous && status !== previous.status) {
      appendHistory(at, `${name} ${agentStatuses.get(previous.status)} → ${agentStatuses.get(status)}`);
    }
    if (previous && activity && activity !== previous.activity) {
      appendHistory(at, `${name} · ${activity}`);
    }
  }
  historyBaseline = current;
  renderAgentHistory();
}

function clearAgentHistory() {
  agentHistory.length = 0;
  historyBaseline = null;
  renderAgentHistory();
}

function loadWorktreeSelection(id) {
  try {
    const ids = JSON.parse(localStorage.getItem('resume-worktrees-' + id));
    return new Set(Array.isArray(ids) ? ids.filter(value => typeof value === 'string').slice(0, maxWorktreeSelection) : []);
  } catch {
    return new Set();
  }
}

function saveWorktreeSelection(id) {
  localStorage.setItem('resume-worktrees-' + id, JSON.stringify([...worktreeSelection]));
}

function resetAgentObservation(localOnly = false) {
  if (localOnly) sourceStates.delete('local');
  else sourceStates.clear();
  lastAgentSuccess = null;
  agentData = null;
  renderedAgentSnapshot = null;
  selectedAgent = null;
  mobileDetailOpen = false;
  agentOrder.clear();
  clearAgentHistory();
  renderLastAgentSuccess();
  renderAgents();
}

function syncWorktreeLimit(choices) {
  const limitReached = worktreeSelection.size >= maxWorktreeSelection;
  for (const checkbox of choices.querySelectorAll('input')) {
    checkbox.disabled = limitReached && !checkbox.checked;
  }
  $('agent-worktree-limit').hidden = !limitReached;
}

async function showAgentWorktrees(id, signal) {
  try {
    const data = await api('/api/projects/' + id + '/worktrees', 'GET', undefined, signal);
    if (signal.aborted) return;
    const optional = data.worktrees.filter(tree => tree.path !== active()?.path);
    const choices = $('agent-worktree-options');
    $('agent-worktrees').hidden = !optional.length;
    choices.replaceChildren();
    for (const tree of optional) {
      const label = node('label');
      const checkbox = node('input');
      checkbox.type = 'checkbox';
      checkbox.checked = worktreeSelection.has(tree.id);
      checkbox.onchange = () => {
        if (checkbox.checked) worktreeSelection.add(tree.id);
        else worktreeSelection.delete(tree.id);
        syncWorktreeLimit(choices);
        saveWorktreeSelection(id);
        resetAgentObservation(true);
        syncAgentPolling(true, false);
      };
      const caption = tree.branch ? `${tree.branch} (${tree.path})` : tree.path;
      label.append(checkbox, node('span', caption, 'agent-worktree-path'));
      choices.append(label);
    }
    const allowedIds = new Set(optional.map(tree => tree.id));
    const before = worktreeSelection.size;
    worktreeSelection = new Set([...worktreeSelection].filter(id => allowedIds.has(id)));
    syncWorktreeLimit(choices);
    if (worktreeSelection.size !== before) {
      saveWorktreeSelection(id);
      resetAgentObservation(true);
      syncAgentPolling(true, false);
    }
  } catch {
    if (!signal.aborted) $('agent-worktrees').hidden = true;
  }
}

function refreshSources() {
  const agents = [];
  const messages = [];
  let available = false;
  let truncated = false;
  for (const [source, state] of sourceStates) {
    const local = source === 'local';
    const label = local ? '로컬' : sshConfig.host;
    const latest = state.latest;
    const stale = !latest?.available;
    const snapshot = state.success;
    if (snapshot && !stale) {
      available = true;
      truncated ||= snapshot.truncated;
      for (const row of snapshot.agents) {
        if (!agentStatuses.has(row.status)) continue;
        agents.push({...row, rawId: row.id, id: source + ':' + row.id,
          parent_id: row.parent_id ? source + ':' + row.parent_id : null,
          source, sourceLabel: label});
      }
    }
    let message = latest?.error || legacyAgentDiagnostics.get(latest?.diagnostic);
    if (!message && !latest) message = '조회 중…';
    if (!message && stale) message = '연결을 확인하고 다시 조회해 주세요.';
    if (!message && latest.truncated) message = '조회 한도에 도달해 일부 세션을 표시합니다.';
    if (!message && !latest.agents.length) message = '등록한 경로에 Codex 세션이 없습니다.';
    if (local) {
      if (message) messages.push('로컬 · ' + message);
    } else {
      const info = ['SSH ' + label, message || '연결됨'];
      if (snapshot) {
        if (stale) info.push('마지막 확인 당시 활성 에이전트 ' + snapshot.agents.filter(row => agentStatuses.has(row.status)).length + '개');
        info.push('마지막 조회 성공 ' + new Date(snapshot.observed_at).toLocaleString('ko-KR'));
      }
      $('ssh-status').textContent = info.join(' · ');
    }
  }
  if (!sshConfig) $('ssh-status').textContent = '';
  $('ssh-status').hidden = !sshConfig;
  $('agent-message').textContent = messages.join(' ');
  const main = agents.find(agent => !agent.parent_id && agent.source === 'local')
    || agents.find(agent => !agent.parent_id);
  if (main) main.isMain = true;
  agentData = {available, agents, truncated};
  const signature = JSON.stringify([agentData, messages, [...sourceStates.values()].map(state => !!state.latest?.available)]);
  if (signature !== renderedAgentSnapshot) {
    renderedAgentSnapshot = signature;
    renderAgents();
  }
}

function syncAgentPolling(force = false, refreshWorktrees = true) {
  if (agentScopeProject !== selected) {
    agentScopeProject = selected;
    sshConfig = null;
    $('agent-source').value = 'all';
    worktreeSelection = loadWorktreeSelection(selected);
    $('agent-worktrees').hidden = true;
    $('agent-worktrees').open = false;
    resetAgentObservation();
  }
  const watching = ['agents', 'overview'].includes(currentTab) && !document.hidden;
  const id = watching && displayedProject === selected ? selected : null;
  if (agentProject === id && !force) return;
  agentController?.abort();
  agentProject = id;
  if (!id) {
    pauseAgentHistory();
    return;
  }
  const controller = new AbortController();
  agentController = controller;
  if (refreshWorktrees) showAgentWorktrees(id, controller.signal);
  const query = new URLSearchParams();
  for (const worktree of worktreeSelection) query.append('worktree', worktree);

  function start(source, suffix) {
    const state = sourceStates.get(source) || {};
    sourceStates.set(source, state);
    let failures = 0;
    let timer;
    controller.signal.addEventListener('abort', () => clearTimeout(timer), {once: true});
    async function poll() {
      let result;
      try {
        result = await api('/api/projects/' + id + suffix, 'GET', undefined, controller.signal);
      } catch (error) {
        result = {available: false, error: error.message, statusCode: error.status};
      }
      if (controller.signal.aborted) return;
      if (source === 'ssh' && result.statusCode === 404) {
        applySSH(null);
        syncAgentPolling(true, false);
        return;
      }
      if (source === 'ssh' && result.host && (result.host !== sshConfig.host || result.path !== sshConfig.path)) {
        applySSH({host: result.host, path: result.path});
        syncAgentPolling(true, false);
        return;
      }
      state.latest = result;
      if (result.available) {
        state.success = result;
        failures = 0;
        if (source === 'local') {
          lastAgentSuccess = result.observed_at;
          renderLastAgentSuccess();
        }
      } else {
        failures++;
      }
      refreshSources();
      if (result.available) observeAgentHistory(agentData.agents, result.observed_at);
      const delay = Math.min(30000, 4000 * 2 ** Math.max(0, failures - 1));
      timer = setTimeout(poll, delay);
    }
    poll();
  }
  start('local', '/agents' + (query.size ? '?' + query : ''));
  if (sshConfig) start('ssh', '/remote-agents');
  refreshSources();
}

$('agent-source').onchange = renderAgents;
$('agent-filter').onchange = renderAgents;
$('agent-map').onchange = renderAgents;
compactAgentViewport.addEventListener('change', renderAgents);
$('agent-history-enabled').onchange = () => {
  if ($('agent-history-enabled').checked && agentData?.available) {
    observeAgentHistory(agentData.agents, lastAgentSuccess);
  } else {
    historyBaseline = null;
    renderAgentHistory();
  }
};
$('agent-history-clear').onclick = () => {
  clearAgentHistory();
  if (agentData?.available && lastAgentSuccess) observeAgentHistory(agentData.agents, lastAgentSuccess);
};

const tabs = [...document.querySelectorAll('[data-tab]')];
function setTab(tab) {
  currentTab = tab;
  for (const button of tabs) {
    const isActive = button.dataset.tab === tab;
    button.setAttribute('aria-selected', isActive);
    button.tabIndex = isActive ? 0 : -1;
    $(button.getAttribute('aria-controls')).hidden = !isActive;
  }
  syncAgentPolling();
}
$('overview-agents')?.addEventListener('click', () => {
  setTab('agents');
  $('tab-agents').focus();
});
document.addEventListener('visibilitychange', () => syncAgentPolling());
function renderCommands(commands = []) {
  const target = $('commands-list');
  target.replaceChildren();
  if (!commands?.length) {
    target.append(node('p', 'HANDOFF.md의 ‘다음 실행 명령’에 명령을 기록해 주세요.', 'placeholder'));
    return;
  }
  for (const command of commands) {
    const row = node('div', undefined, 'command-block');
    const copy = node('button', '복사', 'button copy-button');
    copy.onclick = () => copyText(command);
    row.append(node('pre', command), copy);
    target.append(row);
  }
}

function renderOverview(project) {
  const sections = project.sections || {};
  const remainingCount = sections.remaining?.length || 0;
  const knownRemaining = remainingCount > 0 || project.remaining_status === 'none';
  $('remaining-value').textContent = knownRemaining ? remainingCount + '개' : '미기록';

  list('remaining-list', sections.remaining, '', knownRemaining ? '기록된 남은 작업이 없습니다.' : undefined);
  list('goal-list', sections.goal, 'goal');
  list('progress-list', sections.in_progress);
  list('blocked-list', sections.blocked);
  list('completed-list', sections.completed, 'completed');

  $('progress-card').hidden = !sections.in_progress?.length;
  $('blocked-card').hidden = !sections.blocked?.length;
  $('completed-card').hidden = !sections.completed?.length;
  $('completed-count').textContent = (sections.completed?.length || 0) + '개';
  $('goal-preview').textContent = sections.goal?.[0] || '';
  $('goal-preview').hidden = !sections.goal?.length;
  $('summary-note').textContent = project.summary_note || '';
  $('summary-note').hidden = !project.summary_note;
  renderCommands(sections.commands);
}

function renderGit(project) {
  const git = project.git || {};
  const branch = git.branch || 'Git 없음';
  $('branch-value').textContent = branch;
  $('git-branch').textContent = branch;
  $('git-tab-count').textContent = git.changed_count || 0;
  $('changed-value').textContent = git.available ? git.changed_count + '개' : '—';

  let message = project.error || git.error;
  if (!message && !git.available) message = '이 폴더는 Git 저장소가 아닙니다.';
  if (!message && !git.changed_count) message = '커밋되지 않은 변경사항이 없습니다.';
  $('git-message').textContent = message || '';

  const files = $('git-files');
  files.replaceChildren();
  for (const file of git.files || []) {
    const row = node('div', undefined, 'git-file');
    row.append(node('span', file.status, 'git-status'), node('span', file.path));
    files.append(row);
  }

  const commit = git.last_commit;
  const date = commit?.date ? '\n' + new Date(commit.date).toLocaleString('ko-KR') : '';
  $('last-commit').textContent = commit ? `마지막 커밋 · ${commit.hash} · ${commit.message}${date}` : '';
}

function applySSH(connection) {
  sshConfig = connection;
  sourceStates.delete('ssh');
  historyBaseline = null;
  if (selectedAgent?.startsWith('ssh:')) {
    selectedAgent = null;
    mobileDetailOpen = false;
  }
  $('agent-source').value = 'all';
  $('ssh-configure').textContent = sshConfig ? 'SSH 연결 설정' : 'SSH 연결 추가';
}

function renderDetail(project) {
  if (displayedProject !== project.id) {
    $('goal-card').open = false;
    $('completed-card').open = false;
  }
  const changedSSH = JSON.stringify(sshConfig) !== JSON.stringify(project.ssh || null);
  if (changedSSH) applySSH(project.ssh || null);
  else if (!sshConfig) $('ssh-configure').textContent = 'SSH 연결 추가';
  displayedProject = project.id;
  $('loading').hidden = true;
  $('project-view').hidden = false;
  $('empty-view').hidden = true;
  $('project-name').textContent = project.name;
  $('project-path').textContent = project.path;
  $('updated-value').textContent = relativeDate(project.updated_at);
  $('updated-value').title = project.updated_at ? new Date(project.updated_at).toLocaleString('ko-KR') : '';
  $('handoff-text').textContent = project.handoff_exists
    ? project.handoff
    : '이 폴더에 HANDOFF.md가 없습니다. 파일을 작성한 뒤 새로고침해 주세요.';
  renderOverview(project);
  renderGit(project);
  if (project.error) toast(project.error);
  if (changedSSH && agentProject === project.id) syncAgentPolling(true);
  setTab(currentTab);
}
function showStatus(message) {
  $('loading').textContent = message;
  $('loading').hidden = false;
}

async function showSelected(snapshot) {
  const request = ++detailRequest;
  const id = selected;
  $('empty-view').hidden = Boolean(id);
  if (displayedProject !== id || !id) {
    displayedProject = null;
    $('project-view').hidden = true;
    syncAgentPolling();
  }
  if (!id) {
    $('loading').hidden = true;
    return;
  }
  if (snapshot?.id === id) {
    renderDetail(snapshot);
    return;
  }
  if (!displayedProject) showStatus('프로젝트 상세를 불러오고 있습니다…');
  try {
    const {project} = await api('/api/projects/' + id);
    if (request === detailRequest) renderDetail(project);
  } catch (error) {
    if (request !== detailRequest) return;
    showStatus('프로젝트 상세를 불러오지 못했습니다. 새로고침해 주세요.');
    toast(error.message);
  }
}

async function load(refreshDetail = true) {
  const request = ++listRequest;
  $('refresh').disabled = true;
  try {
    const data = await api('/api/projects?view=summary');
    if (request !== listRequest) return;
    projects = data.projects;
    const previous = selected;
    if (!active()) selectProject(projects[0]?.id ?? null);
    renderNav();
    if (refreshDetail || selected !== previous) await showSelected();
  } catch (error) {
    if (request !== listRequest) return;
    showStatus('목록을 불러오지 못했습니다. 새로고침해 주세요.');
    toast(error.message);
  } finally {
    if (request === listRequest) $('refresh').disabled = false;
  }
}
function openDialog() {
  $('form-error').textContent = '';
  $('add-dialog').showModal();
  $('folder-path').focus();
}
$('add-project').onclick = openDialog;
$('empty-add').onclick = openDialog;
$('close-dialog').onclick = $('cancel-dialog').onclick = () => $('add-dialog').close();
$('refresh').onclick = () => {
  syncAgentPolling(true);
  load();
};
$('search').oninput = renderNav;
$('add-form').onsubmit = async event => {
  event.preventDefault();
  $('submit-project').disabled = true;
  $('form-error').textContent = '';
  try {
    const {project} = await api('/api/projects', 'POST', {path: $('folder-path').value.trim()});
    if (!projects.some(p => p.id === project.id)) projects.push(project);
    selectProject(project.id);
    $('add-dialog').close();
    $('folder-path').value = '';
    $('search').value = '';
    renderNav();
    showSelected(project);
    toast('프로젝트를 등록했습니다.');
    await load(false);
  } catch (error) {
    $('form-error').textContent = error.message;
  } finally {
    $('submit-project').disabled = false;
  }
};

$('ssh-configure').onclick = () => {
  sshDialogProject = selected;
  $('ssh-host').value = sshConfig?.host || '';
  $('ssh-path').value = sshConfig?.path || '';
  $('ssh-remove').hidden = !sshConfig;
  $('ssh-error').textContent = '';
  $('ssh-dialog').showModal();
  $('ssh-host').focus();
};
$('ssh-cancel').onclick = () => $('ssh-dialog').close();
$('ssh-dialog').oncancel = event => {
  if ($('ssh-submit').disabled) event.preventDefault();
};
async function saveSSH(remove) {
  const id = sshDialogProject;
  const dialog = $('ssh-dialog');
  $('ssh-submit').disabled = $('ssh-remove').disabled = $('ssh-cancel').disabled = true;
  $('ssh-error').textContent = remove ? '연결 설정을 지우는 중…' : 'SSH와 Codex 연결을 확인하고 있습니다…';
  try {
    const payload = remove ? {} : {host: $('ssh-host').value.trim(), path: $('ssh-path').value.trim()};
    const data = await api('/api/projects/' + id + '/ssh', remove ? 'DELETE' : 'POST', payload);
    if (selected !== id) return;
    detailRequest++;
    applySSH(data.ssh || null);
    if (data.snapshot) sourceStates.set('ssh', {success: data.snapshot, latest: data.snapshot});
    syncAgentPolling(true);
    dialog.close();
    toast(remove ? 'SSH 연결 설정을 지웠습니다.' : 'SSH 연결을 확인하고 저장했습니다.');
  } catch (error) {
    $('ssh-error').textContent = error.message;
  } finally {
    $('ssh-submit').disabled = $('ssh-remove').disabled = $('ssh-cancel').disabled = false;
  }
}
$('ssh-form').onsubmit = event => {
  event.preventDefault();
  saveSSH(false);
};
$('ssh-remove').onclick = () => saveSSH(true);

$('remove-project').onclick = async () => {
  const p = active();
  if (!p || !confirm(`‘${p.name}’ 프로젝트를 목록에서 제거할까요?\n실제 폴더와 파일은 그대로 유지됩니다.`)) return;
  try {
    await api('/api/projects/' + p.id, 'DELETE');
    projects = projects.filter(project => project.id !== p.id);
    if (selected === p.id) {
      selectProject(projects[0]?.id ?? null);
      showSelected();
    }
    renderNav();
    toast('목록에서 제거했습니다.');
    await load(false);
  } catch (error) {
    toast(error.message);
  }
};
$('open-folder').onclick = async () => {
  const project = active();
  if (!project) return;
  try {
    await api(`/api/projects/${project.id}/open`, 'POST', {});
    toast('폴더 열기를 요청했습니다.');
  } catch (error) {
    toast(error.message);
  }
};
tabs.forEach((button, index) => {
  button.onclick = () => setTab(button.dataset.tab);
  button.onkeydown = event => {
    let target;
    switch (event.key) {
      case 'ArrowRight': target = (index + 1) % tabs.length; break;
      case 'ArrowLeft': target = (index + tabs.length - 1) % tabs.length; break;
      case 'Home': target = 0; break;
      case 'End': target = tabs.length - 1; break;
      default: return;
    }
    event.preventDefault();
    setTab(tabs[target].dataset.tab);
    tabs[target].focus();
  };
});
load();

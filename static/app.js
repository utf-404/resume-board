'use strict';
const $ = (id) => document.getElementById(id);
let projects = [];
let selected = localStorage.getItem('resume-selected');
let currentTab = 'overview', toastTimer;
let listRequest = 0, detailRequest = 0;
let displayedProject = null;
function node(tag, text, className) { const el = document.createElement(tag); if (text !== undefined) el.textContent = text; if (className) el.className = className; return el; }
function toast(message) { $('toast').textContent = message; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').hidden = true, 4200); }
async function api(path, method = 'GET', body, signal) {
  const response = await fetch(path, {
    method, signal,
    headers: method === 'GET' ? {} : {'Content-Type': 'application/json'},
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '요청을 처리하지 못했습니다.');
  return data;
}
const active = () => projects.find(p => p.id === selected);
function relativeDate(value) { if (!value) return '기록 없음'; const date = new Date(value); if (isNaN(date)) return '확인 불가'; const minutes = Math.max(0, Math.floor((Date.now()-date.getTime())/60000)); if (minutes < 1) return '방금 전'; if (minutes < 60) return `${minutes}분 전`; if (minutes < 1440) return `${Math.floor(minutes/60)}시간 전`; return `${Math.floor(minutes/1440)}일 전`; }
function selectProject(id) {
  selected = id;
  if (id) localStorage.setItem('resume-selected', id);
  else localStorage.removeItem('resume-selected');
}

function markSelection(button) {
  const current = button.dataset.id === selected;
  button.classList.toggle('active', current);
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
    item.append(node('span', text.replace(/^\[[ xX]\]\s*/, '')));
    ul.append(item);
  }
  target.append(ul);
}
async function copyText(text) { try { await navigator.clipboard.writeText(text); toast('실행 명령을 복사했습니다.'); } catch { const input = node('textarea',text); document.body.append(input); input.select(); const ok = document.execCommand('copy'); input.remove(); toast(ok ? '실행 명령을 복사했습니다.' : '복사할 수 없습니다. 명령을 직접 선택해 주세요.'); } }
const agentStatuses = new Map([
  ['active', '작업 중'],
  ['waitingOnApproval', '승인 대기'],
  ['waitingOnUserInput', '입력 대기'],
  ['idle', '유휴'],
  ['systemError', '시스템 오류'],
  ['notLoaded', '현재 상태 미확인'],
  ['unknown', '상태 미확인'],
]);

const agentDiagnostics = new Map([
  ['cli_missing', 'Codex CLI를 찾을 수 없습니다. Codex 설치 경로를 확인해 주세요.'],
  ['daemon_stopped', 'Codex 앱 서버가 중지되어 있습니다. 앱 서버를 실행한 뒤 다시 조회해 주세요.'],
  ['socket_unsupported', '이 환경에서는 Codex 로컬 소켓 연결을 사용할 수 없습니다.'],
  ['timeout', 'Codex 응답 시간이 초과되었습니다.'],
  ['connection_failed', 'Codex에 연결할 수 없습니다. 로컬 Codex 앱 서버의 실행 상태를 확인해 주세요.'],
  ['protocol_error', 'Codex 응답을 읽을 수 없습니다. CLI와 앱 서버 버전을 확인해 주세요.'],
  ['ancestry_unsupported', '이 Codex 버전은 하위 세션 조회를 지원하지 않습니다. 조회된 세션을 표시합니다.'],
]);

function agentStatus(agent) {
  return agentStatuses.has(agent.status) ? agent.status : 'unknown';
}

function sessionName(agent) {
  return agent.nickname || agent.role || (agent.parent_id ? '하위 에이전트' : '메인 세션');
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

for (const [key, role] of Object.entries(agentRoles)) {
  const item = node('li');
  item.append(agentSymbol(key), node('span', role.label));
  $('agent-role-legend').append(item);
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
  $('agent-detail-role').textContent = agent.role && agent.role !== name && agent.role !== label
    ? `${label} (${agent.role})` : label;
  $('agent-detail-status').dataset.state = status;
  $('agent-detail-status').textContent = agentStatuses.get(status);
  $('agent-detail-parent').textContent = parent ? sessionName(parent)
    : agent.parent_id ? '상위 세션 미표시' : '최상위 세션';
  $('agent-detail-cwd').textContent = agent.cwd || '경로 미확인';
  $('agent-detail-updated').textContent = agent.updated_at && Number.isFinite(date.getTime())
    ? date.toLocaleString('ko-KR') : '시각 미확인';
  $('agent-detail-id').textContent = agent.id;
}

function renderAgentTree(agents, directMatches, byId) {
  const tree = $('agent-tree');
  const focusedAgent = tree.contains(document.activeElement) ? document.activeElement.dataset.agentCard : null;
  const branches = new Map();
  for (const agent of agents) {
    if (!branches.has(agent.parent_id)) branches.set(agent.parent_id, []);
    branches.get(agent.parent_id).push(agent);
  }
  const ids = new Set(agents.map(agent => agent.id));
  const seen = new Set();
  function appendAgent(list, agent) {
    if (seen.has(agent.id)) return;
    seen.add(agent.id);
    const item = node('li');
    item.dataset.agentId = agent.id;
    const row = node('button', undefined, directMatches.has(agent.id) ? 'agent-row' : 'agent-row is-context');
    row.type = 'button';
    row.dataset.agentCard = agent.id;
    row.setAttribute('aria-pressed', String(selectedAgent === agent.id));
    row.setAttribute('aria-controls', 'agent-detail');
    row.addEventListener('click', () => {
      selectedAgent = agent.id;
      for (const card of tree.querySelectorAll('[data-agent-card]')) {
        card.setAttribute('aria-pressed', String(card.dataset.agentCard === selectedAgent));
      }
      renderAgentDetail(agent, byId);
    });
    const identity = node('span', undefined, 'agent-identity');
    identity.append(node('strong', sessionName(agent)));
    const role = agentRoleKey(agent);
    const metadata = node('span', undefined, 'agent-card-meta');
    metadata.append(node('small', agentRoles[role].label), node('small', agent.id.slice(-8), 'mono'));
    identity.append(metadata);
    if (!directMatches.has(agent.id)) identity.append(node('small', '상위 관계'));
    if (agent.parent_id && !ids.has(agent.parent_id)) identity.append(node('small', '상위 세션 미표시'));
    const status = agentStatus(agent);
    const badge = node('span', agentStatuses.get(status), 'agent-status');
    badge.dataset.state = status;
    row.append(agentSymbol(role), identity, badge);
    item.append(row);
    list.append(item);
    const children = branches.get(agent.id);
    if (children) {
      const nested = node('ul');
      for (const child of children) appendAgent(nested, child);
      if (nested.childElementCount) item.append(nested);
    }
  }
  const fragment = document.createDocumentFragment();
  for (const agent of agents) {
    if (!ids.has(agent.parent_id)) appendAgent(fragment, agent);
  }
  // Keep entries visible when an upstream relationship contains a cycle.
  for (const agent of agents) appendAgent(fragment, agent);
  tree.replaceChildren(fragment);
  if (focusedAgent) {
    const card = [...tree.querySelectorAll('[data-agent-card]')].find(item => item.dataset.agentCard === focusedAgent);
    (card || (agents.length ? $('agent-filter') : $('tab-agents'))).focus({preventScroll: true});
  }
}

let agentProject = null;
let agentScopeProject = null;
let agentController;
let agentTimer;
let agentData = null;
let selectedAgent = null;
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
    observed.textContent = '마지막 조회 성공 ' + new Date(lastAgentSuccess).toLocaleString('ko-KR');
  }
}

function renderAgents() {
  const hasData = Boolean(agentData?.available);
  const agents = hasData ? agentData.agents : [];
  const stats = $('agent-stats');
  stats.hidden = !hasData;
  $('agent-controls').hidden = !agents.length;
  const counts = new Map();
  let roots = 0;
  for (const agent of agents) {
    const status = agentStatus(agent);
    counts.set(status, (counts.get(status) || 0) + 1);
    if (!agent.parent_id) roots++;
  }
  stats.replaceChildren();
  if (hasData) {
    const numbers = [['조회된 세션', agents.length], ['메인', roots], ['하위', agents.length - roots]];
    for (const [status, label] of agentStatuses) {
      if (status === 'notLoaded' || status === 'unknown') continue;
      numbers.push([label, counts.get(status) || 0]);
    }
    numbers.push(['상태 미확인', (counts.get('notLoaded') || 0) + (counts.get('unknown') || 0)]);
    for (const [label, count] of numbers) {
      const stat = node('div');
      stat.append(node('dt', label), node('dd', String(count)));
      stats.append(stat);
    }
  }
  const filter = $('agent-filter').value;
  const byId = new Map(agents.map(agent => [agent.id, agent]));
  const directMatches = new Set();
  const included = new Set();
  for (const agent of agents) {
    const status = agentStatus(agent);
    const matches = filter === 'all' || status === filter
      || (filter === 'attention' && ['waitingOnUserInput', 'waitingOnApproval'].includes(status))
      || (filter === 'unobserved' && ['unknown', 'notLoaded'].includes(status));
    if (!matches) continue;
    directMatches.add(agent.id);
    let related = agent;
    while (related && !included.has(related.id)) {
      included.add(related.id);
      related = byId.get(related.parent_id);
    }
  }
  $('agent-visible').textContent = agents.length && filter !== 'all'
    ? `필터 일치 ${directMatches.size}개 / 조회 ${agents.length}개` : '';
  $('agent-tree').classList.toggle('agent-map', $('agent-map').checked);
  const position = agent => agentOrder.get(agent.id) ?? agentOrder.size;
  const ordered = [...agents].sort((a, b) => position(a) - position(b));
  if (hasData) agentOrder = new Map(ordered.map((agent, index) => [agent.id, index]));
  const visible = ordered.filter(agent => included.has(agent.id));
  if (hasData && !included.has(selectedAgent)) {
    const waiting = visible.find(agent => directMatches.has(agent.id) && agentStatus(agent).startsWith('waiting'));
    selectedAgent = (waiting || visible.find(agent => directMatches.has(agent.id)))?.id ?? null;
  }
  $('agent-layout').hidden = !visible.length;
  renderAgentTree(visible, directMatches, byId);
  renderAgentDetail(visible.length ? byId.get(selectedAgent) : null, byId);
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
    const status = agentStatus(agent);
    current.set(agent.id, status);
    const previous = historyBaseline?.get(agent.id);
    if (previous && status !== previous) {
      appendHistory(at, `${sessionName(agent)} ${agentStatuses.get(previous)} → ${agentStatuses.get(status)}`);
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

function resetAgentObservation() {
  lastAgentSuccess = null;
  agentData = null;
  selectedAgent = null;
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
        resetAgentObservation();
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
      resetAgentObservation();
      syncAgentPolling(true, false);
    }
  } catch {
    if (!signal.aborted) $('agent-worktrees').hidden = true;
  }
}

function syncAgentPolling(force = false, refreshWorktrees = true) {
  if (agentScopeProject !== selected) {
    agentScopeProject = selected;
    worktreeSelection = loadWorktreeSelection(selected);
    $('agent-worktrees').hidden = true;
    $('agent-worktrees').open = false;
    resetAgentObservation();
  }
  const id = currentTab === 'agents' && !document.hidden && displayedProject === selected ? selected : null;
  if (agentProject === id && !force) return;
  agentController?.abort();
  clearTimeout(agentTimer);
  agentProject = id;
  if (!id) {
    pauseAgentHistory();
    $('agent-message').textContent = '';
    return;
  }
  if (!agentData) $('agent-message').textContent = 'Codex 세션을 조회하고 있습니다…';
  const controller = new AbortController();
  agentController = controller;
  let previous;
  let failures = 0;
  if (refreshWorktrees) showAgentWorktrees(id, controller.signal);
  const query = new URLSearchParams();
  for (const worktree of worktreeSelection) query.append('worktree', worktree);
  const agentPath = '/api/projects/' + id + '/agents' + (query.size ? '?' + query : '');
  async function poll() {
    try {
      const data = await api(agentPath, 'GET', undefined, controller.signal);
      if (controller.signal.aborted) return;
      agentData = data;
      let message = agentDiagnostics.get(data.diagnostic) || '';
      if (data.available) {
        failures = 0;
        lastAgentSuccess = data.observed_at || new Date().toISOString();
        renderLastAgentSuccess();
        observeAgentHistory(data.agents, lastAgentSuccess);
        if (data.truncated) message += (message ? ' ' : '') + '조회 제한으로 세션 일부를 표시합니다.';
        else if (!data.agents.length && !message) message = '이 프로젝트에서 관찰된 Codex 세션이 없습니다.';
      } else {
        failures++;
        pauseAgentHistory();
        if (!message) message = agentDiagnostics.get('connection_failed');
      }
      const snapshot = JSON.stringify([data.available, data.agents, message]);
      if (snapshot !== previous) {
        renderAgents();
        $('agent-message').textContent = message;
        previous = snapshot;
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      previous = undefined;
      agentData = null;
      failures++;
      pauseAgentHistory();
      renderAgents();
      $('agent-message').textContent = '에이전트 상태를 조회할 수 없습니다. 잠시 후 다시 확인합니다.';
    }
    const delay = Math.min(30000, 4000 * Math.pow(2, Math.max(0, failures - 1)));
    if (!controller.signal.aborted) agentTimer = setTimeout(poll, delay);
  }
  poll();
}

$('agent-filter').onchange = renderAgents;
$('agent-map').onchange = renderAgents;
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

function setTab(tab) {
  currentTab = tab;
  for (const button of document.querySelectorAll('[data-tab]')) {
    const isActive = button.dataset.tab === tab;
    button.setAttribute('aria-selected', isActive);
    button.tabIndex = isActive ? 0 : -1;
    $(button.getAttribute('aria-controls')).hidden = !isActive;
  }
  syncAgentPolling();
}
document.addEventListener('visibilitychange', () => syncAgentPolling());
function renderDetail(p) {
  displayedProject = p.id;
  $('loading').hidden = true;
  $('project-view').hidden = false;
  $('empty-view').hidden = true;
  $('project-name').textContent = p.name; $('project-path').textContent = p.path; $('project-avatar').textContent = p.name.slice(0,1).toUpperCase(); $('updated-value').textContent = relativeDate(p.updated_at); $('updated-value').title = p.updated_at ? new Date(p.updated_at).toLocaleString('ko-KR') : ''; $('branch-value').textContent = p.git?.branch || 'Git 없음'; $('changed-value').textContent = p.git?.available ? p.git.changed_count + '개' : '—'; $('remaining-value').textContent = p.sections?.remaining?.length ? p.sections.remaining.length + '개' : (p.remaining_status === 'none' ? '0개' : '미기록'); $('summary-note').textContent = p.summary_note || ''; $('summary-note').hidden = !p.summary_note; $('git-tab-count').textContent = p.git?.changed_count || 0;
  const s = p.sections || {}; list('goal-list',s.goal,'goal'); list('remaining-list',s.remaining,'',p.remaining_status === 'none' ? '기록된 남은 작업이 없습니다.' : undefined); list('completed-list',s.completed,'completed'); list('progress-list',s.in_progress); $('progress-card').hidden = !s.in_progress?.length; list('blocked-list',s.blocked); $('blocked-card').hidden = !s.blocked?.length;
  const commands = $('commands-list'); commands.replaceChildren(); (s.commands || []).forEach(command => {const block = node('div',undefined,'command-block'); const button = node('button','복사','button copy-button'); button.onclick = () => copyText(command); block.append(button,node('pre',command)); commands.append(block);}); if (!s.commands?.length) commands.append(node('p','HANDOFF.md의 ‘다음 실행 명령’에 명령을 기록해 주세요.','placeholder'));
  $('handoff-text').textContent = p.handoff_exists ? p.handoff : '이 폴더에 HANDOFF.md가 없습니다. 파일을 작성한 뒤 새로고침해 주세요.';
  $('git-branch').textContent = p.git?.branch || 'Git 없음'; $('git-message').replaceChildren(); const error = p.error || p.git?.error; if (error) $('git-message').append(node('p',error,'placeholder')); else if (!p.git?.available) $('git-message').append(node('p','이 폴더는 Git 저장소가 아닙니다.','placeholder')); else if (!p.git.changed_count) $('git-message').append(node('p','커밋되지 않은 변경사항이 없습니다.','placeholder'));
  $('git-files').replaceChildren(); (p.git?.files || []).forEach(file => {const row = node('div',undefined,'git-file'); row.append(node('span',file.status,'git-status'),node('span',file.path)); $('git-files').append(row);}); const commit = p.git?.last_commit; $('last-commit').textContent = commit ? `마지막 커밋 · ${commit.hash} · ${commit.message}${commit.date ? '\n' + new Date(commit.date).toLocaleString('ko-KR') : ''}` : '';
  if (p.error) toast(p.error); setTab(currentTab);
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
function openDialog() { $('form-error').textContent = ''; $('add-dialog').showModal(); $('folder-path').focus(); }
$('add-project').onclick = openDialog; $('empty-add').onclick = openDialog; $('close-dialog').onclick = $('cancel-dialog').onclick = () => $('add-dialog').close();
$('refresh').onclick = () => {
  if (currentTab === 'agents') syncAgentPolling(true);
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
$('open-folder').onclick = async () => {const p = active(); if (!p) return; try {await api(`/api/projects/${p.id}/open`,'POST',{}); toast('폴더 열기를 요청했습니다.');} catch(error) {toast(error.message);} };
const tabs = [...document.querySelectorAll('[data-tab]')]; tabs.forEach((button,index) => {button.onclick = () => setTab(button.dataset.tab); button.onkeydown = event => {let target; if (event.key === 'ArrowRight') target = (index+1)%tabs.length; if (event.key === 'ArrowLeft') target = (index+tabs.length-1)%tabs.length; if (event.key === 'Home') target = 0; if (event.key === 'End') target = tabs.length-1; if (target !== undefined) {event.preventDefault(); setTab(tabs[target].dataset.tab); tabs[target].focus();}};});
load();

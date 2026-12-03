const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { chromium } = require('playwright');

// Hold one real server response while later requests finish normally.
async function holdResponse(page, pattern) {
  let captured, release;
  const ready = new Promise(resolve => { captured = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  await page.route(pattern, async route => {
    const response = await route.fetch();
    captured();
    await gate;
    await route.fulfill({ response });
  }, { times: 1 });
  return { ready, release };
}

async function withDashboard(run) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'resume-board-ui-'));
  const repo = path.resolve(__dirname, '..');
  const app = path.join(temp, 'board');
  const added = path.join(temp, 'second-project');
  let server, browser, stopped;
  try {
    await fs.mkdir(app);
    await fs.mkdir(added);
    for (const file of ['server.py', 'project_store.py', 'codex_agents.py', 'worktrees.py', 'static']) {
      await fs.cp(path.join(repo, file), path.join(app, file), { recursive: true });
    }
    server = spawn(process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
      ['server.py', '--port', '0'], {
        cwd: app, stdio: ['ignore', 'pipe', 'inherit'],
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
      });
    stopped = once(server, 'exit');
    const output = readline.createInterface({ input: server.stdout });
    const [banner] = await Promise.race([
      once(output, 'line'),
      stopped.then(() => { throw new Error('Server exited before startup'); }),
    ]);
    output.close();
    const url = banner.match(/http:\/\/[^\s]+/)[0];
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    const page = await browser.newPage();
    await run({ page, url, added });
  } finally {
    if (browser) await browser.close();
    if (server?.pid && server.exitCode === null && server.signalCode === null) {
      server.kill();
      await stopped;
    }
    await fs.rm(temp, { recursive: true, force: true });
  }
}

test('agents poll on demand and render observed states under the correct parent', async () => {
  await withDashboard(async ({ page, url }) => {
    const parent = { id: 'parent', parent_id: null, role: null, status: 'active', updated_at: null };
    const child = { ...parent, id: 'child', parent_id: parent.id, nickname: '검토', status: 'waitingOnApproval' };
    let snapshot = { available: true, agents: [child, parent] };
    let requests = 0;
    await page.route('**/agents', route => {
      requests++;
      return route.fulfill({ json: snapshot });
    });
    await page.clock.install();
    await page.goto(url);
    await page.locator('#project-name').waitFor();
    assert.equal(requests, 0);
    await page.getByRole('tab', { name: '에이전트' }).click();
    const nested = page.locator('[data-agent-id=parent] [data-agent-id=child]');
    await nested.getByText('승인 대기').waitFor();
    snapshot = { available: true, agents: [parent, { ...child, status: 'notLoaded' }] };
    await page.clock.runFor(4200);
    await nested.getByText('현재 상태 미확인').waitFor();
    await page.getByRole('tab', { name: '작업 개요' }).click();
    const pausedCount = requests;
    await page.clock.runFor(9000);
    assert.equal(requests, pausedCount);
    snapshot = { available: false, agents: [] };
    await page.getByRole('tab', { name: '에이전트' }).click();
    await page.locator('#agent-message').filter({ hasText: '연결할 수 없습니다' }).waitFor();
    assert.equal(await nested.count(), 0);
    snapshot = { available: true, agents: [] };
    await page.clock.runFor(9000);
    await page.locator('#agent-message').filter({ hasText: '세션이 없습니다' }).waitFor();
  });
});

test('theme follows the system, preserves explicit choices and returns to automatic mode', async () => {
  await withDashboard(async ({ page, url }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto(url);
    const picker = page.getByLabel('화면 테마');
    await picker.waitFor();
    const mode = () => page.evaluate(() => document.documentElement.dataset.theme);
    const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    assert.equal(await picker.inputValue(), 'system');
    assert.equal(await mode(), 'dark');
    const dark = await background();
    await page.emulateMedia({ colorScheme: 'light' });
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    const light = await background();
    assert.notEqual(dark, light);

    await picker.selectOption('dark');
    await page.reload();
    assert.equal(await picker.inputValue(), 'dark');
    assert.equal(await background(), dark);
    await picker.selectOption('light');
    await page.emulateMedia({ colorScheme: 'dark' });
    assert.equal(await mode(), 'light');
    assert.equal(await background(), light);
    await picker.selectOption('system');
    assert.equal(await mode(), 'dark');
    assert.equal(await background(), dark);
  });
});

test('agent view filters a hierarchy, observes transitions and switches worktree scope', async () => {
  await withDashboard(async ({ page, url }) => {
    const worktree = { id: '0123456789abcdef', path: '/tmp/linked worktree', branch: 'feature/report' };
    const parent = { id: 'parent', parent_id: null, role: null, status: 'idle', updated_at: null };
    const child = { ...parent, id: 'child', parent_id: parent.id, nickname: '검토', role: 'reviewer', status: 'active' };
    const unrelated = { ...parent, id: 'older', status: 'notLoaded' };
    const recent = '2026-12-03T01:00:00+00:00';
    let agents = [parent, child, unrelated];
    let diagnostic = null;
    await page.route('**/worktrees', route => route.fulfill({ json: { worktrees: [worktree] } }));
    await page.route(/\/agents(?:\?|$)/, route => {
      return route.fulfill({
        json: { available: diagnostic !== 'daemon_stopped', agents, observed_at: recent, diagnostic, truncated: true },
      });
    });
    await page.clock.install();
    await page.goto(url);
    await page.getByRole('tab', { name: '에이전트' }).click();
    const nested = page.locator('#agent-tree [data-agent-id=parent] [data-agent-id=child]');
    await nested.getByText('작업 중').waitFor();
    assert.ok(await page.locator('#agent-observed').isVisible());
    assert.ok(await page.locator('#agent-stats').isVisible());
    await page.locator('#agent-filter').selectOption('active');
    assert.equal(await nested.count(), 1);
    assert.equal(await page.locator('#agent-tree [data-agent-id=older]').count(), 0);
    await page.locator('#agent-filter').selectOption('all');
    await page.locator('#agent-map').check();
    assert.equal(await nested.count(), 1);
    const childCard = nested.getByRole('button');
    await childCard.focus();
    await childCard.press('Enter');
    assert.equal(await page.locator('#agent-detail-name').textContent(), '검토');
    assert.equal(await page.locator('#agent-detail-parent').textContent(), '메인 세션');
    assert.equal(await nested.locator('.agent-symbol').getAttribute('data-role'), 'review');

    await page.locator('#agent-history-enabled').check();
    await page.clock.runFor(4200);
    await page.waitForLoadState('networkidle');
    await childCard.focus();
    agents = [unrelated, { ...child, status: 'waitingOnApproval' }, parent];
    await page.clock.runFor(4200);
    await nested.getByText('승인 대기').waitFor();
    assert.equal(await childCard.getAttribute('aria-pressed'), 'true');
    assert.equal(await childCard.evaluate(el => el === document.activeElement), true);
    assert.equal(await nested.locator('.agent-symbol').getAttribute('data-role'), 'review');
    assert.equal(await page.locator('#agent-tree > li').first().getAttribute('data-agent-id'), 'parent');
    assert.equal(await page.locator('#agent-detail-status').textContent(), '승인 대기');
    const history = page.locator('#agent-history-list li');
    await history.filter({ hasText: '승인 대기' }).waitFor();
    const beforeRepeat = await history.count();
    await page.clock.runFor(4200);
    assert.equal(await history.count(), beforeRepeat);
    await page.locator('#agent-history-clear').click();
    assert.equal(await history.filter({ hasText: '승인 대기' }).count(), 0);

    diagnostic = 'daemon_stopped';
    await page.clock.runFor(4200);
    await page.locator('#agent-message').filter({ hasText: '중지되어 있습니다' }).waitFor();
    await history.filter({ hasText: '관찰 중단' }).waitFor();
    diagnostic = 'ancestry_unsupported';
    agents = [parent];
    await page.clock.runFor(4200);
    await page.locator('#agent-message').filter({ hasText: '하위 세션 조회를 지원하지 않습니다' }).waitFor();
    await history.filter({ hasText: '관찰 재개' }).waitFor();
    assert.equal(await page.locator('#agent-tree [data-agent-id=parent]').count(), 1);
    assert.equal(await nested.count(), 0);

    await page.locator('#agent-worktrees summary').click();
    const next = page.waitForRequest(request => new URL(request.url()).searchParams.get('worktree') === worktree.id);
    await page.locator('#agent-worktree-options input[type=checkbox]').check();
    await next;
  });
});

test('agent cards and the legend use the same symbol for each reported role', async () => {
  await withDashboard(async ({ page, url }) => {
    const parent = { id: 'parent', parent_id: null, role: null, status: 'active' };
    const cases = [
      ['reader', 'Reference_Review', 'research'],
      ['writer', 'codex_backend', 'build'],
      ['screen', 'agents_ui', 'design'],
      ['qa-1', 'reviewer', 'review'],
      ['qa-2', '검증', 'review'],
      ['branch', 'worktrees', 'workspace'],
      ['custom', 'release-sync', 'other'],
      ['untitled', null, 'other'],
    ];
    const agents = [parent, ...cases.map(([id, role]) => ({ ...parent, id, role, parent_id: parent.id }))];
    await page.route('**/agents', route => route.fulfill({ json: { available: true, agents } }));
    await page.setViewportSize({ width: 320, height: 800 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto(url);
    await page.getByRole('tab', { name: '에이전트' }).click();
    const card = id => page.locator('[data-agent-card="' + id + '"]');
    const symbol = id => card(id).locator('.agent-symbol');
    await symbol('parent').waitFor();
    assert.equal(await symbol('parent').getAttribute('data-role'), 'lead');
    for (const [id, , expected] of cases) {
      assert.equal(await symbol(id).getAttribute('data-role'), expected);
    }
    await card('custom').click();
    assert.equal(await page.locator('#agent-detail-symbol').getAttribute('data-role'), 'other');
    assert.equal(await page.locator('#agent-detail-name').textContent(), 'release-sync');
    await page.getByText('역할 심벌', { exact: true }).click();
    assert.equal(await page.locator('#agent-role-legend li').count(), 7);
    assert.equal(await page.locator('#agent-role-legend [data-role=review]').count(), 1);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  });
});

test('project selection survives late responses, keyboard navigation and mobile search', { timeout: 60000 }, async () => {
  await withDashboard(async ({ page, url, added }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    const title = page.locator('#project-name');
    const list = page.locator('#project-list');
    const current = name => title.filter({ hasText: name }).waitFor();
    await current('board');

    const refresh = await holdResponse(page, '**/api/projects?view=summary');
    await page.locator('#refresh').click();
    await refresh.ready;
    await page.locator('#add-project').click();
    await page.locator('#folder-path').fill(added);
    await page.locator('#submit-project').click();
    await current('second-project');
    refresh.release();
    await page.waitForLoadState('networkidle');
    assert.equal(await title.innerText(), 'second-project');
    assert.equal(await list.getByRole('button').count(), 2);

    const first = list.getByRole('button', { name: /board/ });
    const second = list.getByRole('button', { name: /second-project/ });
    const detail = await holdResponse(page, /\/api\/projects\/[a-f0-9]{16}$/);
    await first.focus();
    await first.press('Enter');
    await detail.ready;
    assert.equal(await first.evaluate(el => el === document.activeElement), true);
    await second.click();
    await current('second-project');
    detail.release();
    await page.waitForLoadState('networkidle');
    assert.equal(await title.innerText(), 'second-project');

    await page.setViewportSize({ width: 390, height: 844 });
    const search = page.locator('#search');
    await search.fill('second-project');
    assert.equal(await list.getByRole('button').count(), 1);
    await search.fill('no-such-project');
    assert.equal(await list.getByRole('button').count(), 0);
    assert.equal(await page.locator('#no-results').isVisible(), true);
    await search.fill('');
    await page.reload();
    await current('second-project');
    const beforeDelete = await holdResponse(page, '**/api/projects?view=summary');
    await page.locator('#refresh').click();
    await beforeDelete.ready;
    page.once('dialog', dialog => dialog.accept());
    await page.locator('#remove-project').click();
    await current('board');
    beforeDelete.release();
    await page.waitForLoadState('networkidle');
    assert.equal(await list.getByRole('button').count(), 1);
    assert.equal(await title.innerText(), 'board');
    assert.deepEqual(errors, []);
  });
});

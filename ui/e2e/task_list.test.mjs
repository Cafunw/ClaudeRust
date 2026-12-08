// End-to-end test of the agent's task list above the composer (task_list.js), on both engines: the API engine's
// TodoWrite against the mock API (mock_api.mjs "tasks") and Claude Code's TaskCreate/TaskUpdate from the stand-in
// CLI (fake_claude.cjs "make tasks"). The agent makes three tasks and works through them: the bar says how far it
// is, the open list shows done, in progress and to do; the finished list folds to "all done" and leaves with the
// next message; a Stop leaves the task in progress marked as stopped; a reload shows the same list. Driven like
// smoke.test.mjs (see cdp.mjs). With CLAUDERUST_E2E_TASK_SHOTS set to a folder, screenshots of the open list
// mid-work and of the folded bar (dark and light, Turkish) are saved there.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMock, TASKS } from './mock_api.mjs';
import { attach, cannotRun, PRELUDE, sleep } from './cdp.mjs';

const { cdp, skip } = await attach();
const ev = cdp ? cdp.ev : null;
const S = JSON.stringify;
let mock = null;
let restore = null;
let cli = null; // the stand-in CLI's folder
const made = [];
const folders = [];

const STARTED = `document.readyState === 'complete' && !!document.querySelector('#sidebar .nav') && !!document.querySelector('#view .composer, #view .chat-col')`;
/** What the task list above the box shows: its bar's words, whether it is open, and each line's state and text. */
const BAR = `(() => {
  const box = document.querySelector('#view .task-slot .tl');
  if (!box) return null;
  const bar = box.querySelector('.tl-bar');
  return {
    count: bar.querySelector('.tl-count').textContent, now: bar.querySelector('.tl-now').textContent,
    open: box.classList.contains('open'), expanded: bar.getAttribute('aria-expanded'), finished: box.classList.contains('finished'),
    items: [...box.querySelectorAll('.tl-item')].map((li) => [li.className.replace('tl-item ', ''), li.querySelector('.tl-text').textContent, li.querySelector('.sr-only').textContent]),
  };
})()`;

async function waitFor(what, expr, ms = 20000) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < ms) {
    last = await ev(expr);
    if (last) return last;
    await sleep(100);
  }
  const page = await ev(`JSON.stringify({ route: __e2e.store.route, bar: ${BAR}, turns: __e2e.turns().map((t) => [t.role, t.streaming, t.text.slice(0, 60)]) })`).catch((e) => e.message);
  throw new Error(`timed out waiting for ${what}; last: ${S(last)}; the page: ${page}`);
}

const bar = () => ev(BAR);
const idle = () => waitFor('the turn to end', `!__e2e.running() && !__e2e.turns().some((t) => t.streaming)`, 40000);
const count = (done, n) => ev(`__e2e.t('tl_count', { done: ${done}, n: ${n} })`);
const word = (key, vars = {}) => ev(`__e2e.t(${S(key)}, ${S(vars)})`);

async function reloadApp() {
  await cdp.send('Page.reload', { ignoreCache: true });
  await sleep(500);
  await waitFor('the app to start', STARTED, 60000);
  await ev(PRELUDE);
}

/** A new Code session on `engine` in a folder of its own, open. */
async function newSession(engine) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'clauderust-e2e-tasks-'));
  folders.push(cwd);
  mock.cwd = cwd;
  const conv = await ev(`__e2e.invoke('create_conversation', { req: { kind: 'code', cwd: ${S(cwd)}, options: { engine: ${S(engine)}, worktree: false, permission_mode: 'default' } } })`);
  made.push(conv.id);
  await open(conv.id, cwd);
  return conv.id;
}

async function open(id, cwd) {
  await ev(`__e2e.emit('navigate', { name: 'chat', params: { id: ${S(id)} } })`);
  await waitFor('the session', `__e2e.store.route.params?.id === ${S(id)} && document.querySelector('#view .topbar .code-topinfo')?.textContent === ${S(path.basename(cwd))} && !!document.querySelector('#view .composer textarea')`);
  await sleep(300);
}

/** Wait for mid-work: the first task done, the second in progress, the third to do. */
async function midWork() {
  const b = await waitFor('the list mid-work', `(() => { const b = ${BAR}; return b && b.items.length === 3 && b.items[1][0] === 'active' ? b : null; })()`, 30000);
  assert.equal(b.count, await count(1, 3));
  assert.equal(b.now, TASKS[1][1], 'the bar says what it does now');
  assert.ok(b.open, 'a new list opens by itself');
  assert.equal(b.expanded, 'true');
  assert.deepEqual(b.items.map((x) => x[0]), ['done', 'active', 'pending']);
  assert.deepEqual(b.items.map((x) => x[1]), TASKS.map((x) => x[0]));
  assert.deepEqual(b.items.map((x) => x[2]), [`${await word('tl_state_done')}: `, `${await word('tl_state_active')}: `, `${await word('tl_state_pending')}: `]);
  return b;
}

/** The finished list, folded to its one line. */
async function folded() {
  const b = await waitFor('the list to fold, all done', `(() => { const b = ${BAR}; return b && b.finished ? b : null; })()`, 30000);
  assert.equal(b.count, await word('tl_all_done'));
  assert.equal(b.open, false);
  assert.equal(b.expanded, 'false');
  assert.deepEqual(b.items, [], 'folded: the lines are not drawn');
  return b;
}

/** The task tools add no rows of their own to the transcript: their steps say so in the folded line. */
async function compact() {
  const rows = await ev(`[...document.querySelectorAll('#view .chat-col .tool')].filter((el) => !el.hidden).map((el) => el.querySelector('.tname')?.textContent)`);
  assert.ok(!rows.includes(await word('todos')), `no task tool rows: ${S(rows)}`);
  const lines = await ev(`[...document.querySelectorAll('#view .chat-col .steps-lab')].map((el) => el.textContent.toLowerCase())`);
  const said = (await word('steps_todo')).toLowerCase();
  assert.ok(lines.some((l) => l.includes(said)), `a step line says the list was updated: ${S(lines)}`);
}

before(async () => {
  if (skip) return;
  mock = await startMock();
  mock.noTitles = true;
  await waitFor('the app to start', STARTED, 60000);
  await ev(PRELUDE);
  cli = fs.mkdtempSync(path.join(os.tmpdir(), 'clauderust-e2e-tasks-cli-'));
  fs.copyFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake_claude.cjs'), path.join(cli, 'fake.cjs'));
  const win = process.platform === 'win32';
  const program = path.join(cli, win ? 'claude.cmd' : 'claude');
  fs.writeFileSync(program, win ? '@ECHO off\r\nSET dp0=%~dp0\r\nnode "%dp0%\\fake.cjs" %*\r\n' : '#!/bin/sh\nexec node "$(dirname "$0")/fake.cjs" "$@"\n', { mode: 0o755 });
  const settings = await ev(`__e2e.invoke('get_settings')`);
  const patch = { base_url: mock.url, claude_code_path: program, code_engine: 'builtin', code_worktree: 'off', code_checkpoints: false, notifications: false, prompt_suggestions: false, language: 'en', theme: 'dark' };
  const old = Object.fromEntries(Object.keys(patch).map((k) => [k, settings[k]]));
  restore = () => ev(`__e2e.invoke('save_settings', { patch: ${S(old)} })`);
  await ev(`__e2e.invoke('save_settings', { patch: ${S(patch)} })`);
  await reloadApp();
});

after(async () => {
  if (skip) return;
  try {
    await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
    await cdp.send('Emulation.setEmulatedMedia', { features: [] }).catch(() => {});
    await ev(PRELUDE);
    for (const id of made) await ev(`__e2e.invoke('delete_conversation', { id: ${S(id)} })`).catch(() => {});
    if (restore) await restore();
    await reloadApp().catch(() => {});
    await ev(`__e2e.emit('navigate', { name: 'new' })`);
  } finally {
    cdp.close();
    await mock.close();
    for (const f of [...folders, cli].filter(Boolean)) fs.rmSync(f, { recursive: true, force: true });
  }
});

for (const [engine, say] of [['builtin', 'tasks please'], ['claude-code', 'e2e make tasks please']]) {
  test(`${engine}: the agent's three tasks show above the box as it works through them, fold when done, leave with the next message`, { skip, timeout: 120000 }, async (t) => {
    const id = await newSession(engine);
    if (engine === 'builtin') {
      const hooks = await ev(`__e2e.invoke('hooks_info', { conversationId: ${S(id)} })`);
      if (hooks.active.length) return cannotRun(t, `the dev copy would run ${hooks.active.length} hook(s) from your Claude Code settings; start it with CLAUDE_CONFIG_DIR on an empty folder (npm run e2e does)`);
    }
    assert.equal(await bar(), null, 'no list before the agent makes one');
    assert.ok(await ev(`__e2e.type(${S(say)})`));
    await midWork();
    // a narrow, short window: the list scrolls inside itself and the box stays on screen
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 420, height: 520, deviceScaleFactor: 1, mobile: false });
    await sleep(300);
    const fit = await ev(`(() => { const ta = document.querySelector('#view .composer textarea').getBoundingClientRect(); const list = document.querySelector('#view .tl-list'); return { bottom: ta.bottom, view: innerHeight, list: list.getBoundingClientRect().height }; })()`);
    await cdp.send('Emulation.clearDeviceMetricsOverride');
    assert.ok(fit.bottom <= fit.view, `the box stays on screen: ${S(fit)}`);
    assert.ok(fit.list <= fit.view * 0.3 + 1, `the list scrolls inside itself: ${S(fit)}`);
    // the Tasks pane has it at its top
    assert.match(await ev(`import('./js/task_list.js').then((m) => m.paneTaskList(${S(id)}))`), new RegExp(`tl-pane.*${TASKS[1][0].replace(/[()]/g, '\\$&')}`));
    await idle();
    await folded();
    await compact();
    // opened again by the person, it stays open; a reload shows it as it stood, folded
    await ev(`document.querySelector('#view .tl-bar').click()`);
    assert.deepEqual((await bar()).items.map((x) => x[0]), ['done', 'done', 'done']);
    await reloadApp();
    await open(id, mock.cwd);
    await folded();
    // the next message: it leaves
    assert.ok(await ev(`__e2e.type('thanks')`));
    await waitFor('the finished list to leave', `!document.querySelector('#view .task-slot .tl')`, 20000);
    await idle();
    assert.equal(await bar(), null);
  });

  test(`${engine}: a Stop leaves the task in progress marked as stopped, and a reload shows it so`, { skip, timeout: 120000 }, async () => {
    const id = await newSession(engine);
    assert.ok(await ev(`__e2e.type(${S(say)})`));
    await midWork();
    await ev(`document.querySelector('#view .composer [data-act=send].stop').click()`);
    await idle();
    const stopped = async () => {
      const b = await waitFor('the stopped list', `(() => { const b = ${BAR}; return b && b.items.length === 3 && b.items[1][0] === 'stopped' ? b : null; })()`, 20000);
      assert.deepEqual(b.items.map((x) => x[0]), ['done', 'stopped', 'pending']);
      assert.equal(b.items[1][2], `${await word('tl_state_stopped')}: `);
      assert.equal(b.count, await count(1, 3));
      assert.equal(b.now, await word('tl_stopped', { x: TASKS[1][0] }));
      assert.ok(b.open, 'unfinished: still open to read');
      assert.equal(await ev(`document.querySelectorAll('#view .tl .spinner').length`), 0, 'nothing spins');
    };
    await stopped();
    await reloadApp();
    await open(id, mock.cwd);
    await stopped();
  });
}

test('screenshots of the open list mid-work and of the folded bar, dark and light, in Turkish', { skip: skip || !process.env.CLAUDERUST_E2E_TASK_SHOTS, timeout: 120000 }, async () => {
  const shots = process.env.CLAUDERUST_E2E_TASK_SHOTS;
  fs.mkdirSync(shots, { recursive: true });
  await ev(`__e2e.invoke('save_settings', { patch: { language: 'tr', theme: 'system' } })`);
  try {
    await reloadApp();
    await newSession('builtin');
    // the list and the box under it
    const clip = `(() => { const r = document.querySelector('#view .chat-bottom .inner').getBoundingClientRect(); return { x: Math.max(0, r.x - 12), y: Math.max(0, r.y - 12), width: r.width + 24, height: r.height + 24 }; })()`;
    const shoot = async (name) => {
      for (const scheme of ['dark', 'light']) {
        await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
        await waitFor(`the ${scheme} theme`, `document.documentElement.dataset.theme === ${S(scheme)}`, 5000);
        await sleep(300);
        const shot = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...(await ev(clip)), scale: 1 } });
        fs.writeFileSync(path.join(shots, `${name}-${scheme}-tr.png`), Buffer.from(shot.result.data, 'base64'));
      }
    };
    assert.ok(await ev(`__e2e.type('slow tasks please')`));
    const b = await midWork();
    assert.match(b.count, /tanesi bitti/, 'in Turkish');
    await shoot('open-mid-work');
    await ev(`document.querySelector('#view .tl-bar').click()`);
    assert.equal((await bar()).open, false, 'folded away by the person');
    await shoot('folded-mid-work');
    await idle();
    await folded();
    await shoot('folded-all-done');
  } finally {
    await cdp.send('Emulation.setEmulatedMedia', { features: [] });
    await ev(`__e2e.invoke('save_settings', { patch: { language: 'en', theme: 'dark' } })`);
    await reloadApp();
  }
});

test('no uncaught errors in the page', { skip }, () => {
  assert.deepEqual(cdp.exceptions, []);
});

// End-to-end tests of Claude Desktop's built-in commands in the "/" menu (commands_desktop.js, slash.js): a Code
// session on the Claude account (fake_claude.cjs, through a claude.cmd shim as account.test.mjs runs it) offers the
// CLI's own commands from its list and passes them on as typed; /config opens Settings; on the API engine
// (mock_api.mjs) a command only the CLI has says so and keeps what was typed. Settings are restored afterwards and
// every session made is deleted.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMock } from './mock_api.mjs';
import { attach, PRELUDE, sleep } from './cdp.mjs';

const { cdp, skip } = await attach();
const ev = cdp ? cdp.ev : null;
let mock = null;
let dir = null;
let restore = null;
const made = [];
const folders = [];
const S = JSON.stringify;

async function waitFor(what, expr, ms = 20000) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < ms) {
    last = await ev(expr);
    if (last) return last;
    await sleep(100);
  }
  const page = await ev(`(location.href + ' ' + (document.querySelector('#view')?.innerText || '')).slice(0, 600)`).catch((e) => e.message);
  throw new Error(`timed out waiting for ${what}; last: ${S(last)}; the page: ${page}; the fake CLI: ${S(logLines().slice(-8))}`);
}

const idle = () => waitFor('the turn to end', `!__e2e.running() && !__e2e.turns().some((t) => t.streaming)`, 30000);

/** Every line the fake CLI logged. */
function logLines() {
  const log = dir && path.join(dir, 'log.jsonl');
  const text = log && fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
  return text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

/** A Code session in a new folder with `options`, open. */
async function newSession(options) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'clauderust-e2e-cmd-'));
  folders.push(cwd);
  const conv = await ev(`__e2e.invoke('create_conversation', { req: { kind: 'code', cwd: ${S(cwd)}, options: ${S({ worktree: false, ...options })} } })`);
  made.push(conv.id);
  await ev(`__e2e.emit('navigate', { name: 'chat', params: { id: ${S(conv.id)} } })`);
  await waitFor('the session', `document.querySelector('#view .topbar .code-topinfo')?.textContent === ${S(path.basename(cwd))} && !!document.querySelector('#view .composer textarea')`);
  return conv.id;
}

/** Type `text` into the box without sending it; the "/" menu's entries: [label, description]. */
async function menuFor(text) {
  await ev(`(() => { const ta = document.querySelector('#view .composer textarea'); ta.focus(); ta.value = ${S(text)}; ta.setSelectionRange(ta.value.length, ta.value.length); ta.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(150);
  return ev(`[...document.querySelectorAll('#view .suggest-pop .sg-item')].map((el) => [el.querySelector('.sg-label').textContent, el.querySelector('.sg-sub').textContent])`);
}

before(async () => {
  if (skip) return;
  mock = await startMock();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clauderust-e2e-cmdcli-'));
  fs.copyFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake_claude.cjs'), path.join(dir, 'fake.cjs'));
  const win = process.platform === 'win32';
  const program = path.join(dir, win ? 'claude.cmd' : 'claude');
  fs.writeFileSync(program, win ? '@ECHO off\r\nSET dp0=%~dp0\r\nnode "%dp0%\\fake.cjs" %*\r\n' : '#!/bin/sh\nexec node "$(dirname "$0")/fake.cjs" "$@"\n', { mode: 0o755 });
  await ev(PRELUDE);
  const settings = await ev(`__e2e.invoke('get_settings')`);
  const patch = { base_url: mock.url, claude_code_path: program, code_worktree: 'off', code_checkpoints: false, notifications: false };
  const old = Object.fromEntries(Object.keys(patch).map((k) => [k, settings[k]]));
  restore = () => ev(`__e2e.invoke('save_settings', { patch: ${S(old)} })`);
  await ev(`__e2e.invoke('save_settings', { patch: ${S(patch)} })`);
});

after(async () => {
  if (skip) return;
  try {
    await ev(PRELUDE);
    if (await ev(`!!document.querySelector('.settings')`)) await ev(`__e2e.key('Escape')`);
    for (const id of made) {
      await ev(`__e2e.invoke('stop_generation', { conversationId: ${S(id)} })`).catch(() => {});
      await ev(`__e2e.invoke('delete_conversation', { id: ${S(id)} })`).catch(() => {});
    }
    if (restore) await restore();
    await ev(`__e2e.emit('navigate', { name: 'new' })`);
  } finally {
    cdp.close();
    await mock.close();
    for (const d of [dir, ...folders]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test('a Code session on the account lists the CLI\'s own commands, with its words, and leaves out the terminal\'s', { skip, timeout: 60000 }, async () => {
  await newSession({ engine: 'claude-code', permission_mode: 'default' });
  // the CLI's list comes from the one CLI the app asks about the session (initialize)
  const asked = async () => logLines().some((l) => l.in === 'control_request' && l.subtype === 'initialize');
  for (let i = 0; i < 100 && !(await asked()); i++) await sleep(100);
  assert.ok(await asked(), 'the app asked the CLI for its commands');
  let items = [];
  for (let i = 0; i < 50 && !items.some(([l]) => l === '/e2e-future'); i++) items = await menuFor('/e2e');
  assert.deepEqual(items, [['/e2e-future', 'A command a newer CLI adds']], 'a command the app doesn\'t know, with the CLI\'s description');
  const goal = await menuFor('/goa');
  assert.deepEqual(goal.map(([l]) => l), ['/goal']);
  assert.equal(goal[0][1], await ev(`__e2e.t('cmd_goal')`), 'one the app knows, in its own words');
  assert.deepEqual(await menuFor('/colo'), [], 'the prompt bar colour is the terminal\'s');
  assert.ok((await menuFor('/ren')).some(([l]) => l === '/rename'), 'the app\'s own beside them');
  await ev(`document.querySelector('#view .composer textarea').value = ''`);
});

test('a command of the CLI\'s goes to it as typed, and its answer is the reply', { skip, timeout: 60000 }, async () => {
  assert.ok(await ev(`__e2e.type('/goal ship the release')`), 'the send button is enabled');
  await waitFor('the CLI\'s answer', `__e2e.turns().some((t) => t.role === 'assistant' && t.text.includes('Ran /goal ship the release in the CLI.'))`);
  await idle();
  assert.ok(logLines().some((l) => l.said === '/goal ship the release'), 'the CLI read it as typed');
  assert.ok(await ev(`__e2e.turns().some((t) => t.role === 'user' && t.text.includes('/goal ship the release'))`));
  // one the app has never heard of, from the CLI's list
  assert.ok(await ev(`__e2e.type('/e2e-future now')`));
  await waitFor('the CLI\'s answer', `__e2e.turns().some((t) => t.text.includes('Ran /e2e-future now in the CLI.'))`);
  await idle();
  assert.ok(logLines().some((l) => l.said === '/e2e-future now'));
});

test('/config opens Settings on the Code page, on the account and on the API engine', { skip, timeout: 60000 }, async () => {
  for (const engine of ['claude-code', 'builtin']) {
    await newSession({ engine, permission_mode: 'default' });
    const said = logLines().length;
    assert.ok(await ev(`__e2e.type('/config')`));
    await waitFor('Settings on the Code tab', `document.querySelector('.settings #st-tab-code')?.getAttribute('aria-selected') === 'true'`);
    assert.equal(await ev(`document.querySelector('#view .composer textarea').value`), '', 'the box is cleared');
    assert.ok(!logLines().slice(said).some((l) => l.said !== undefined), 'nothing was sent');
    await ev(`__e2e.key('Escape')`);
    await waitFor('Settings to close', `!document.querySelector('.settings')`);
  }
});

test('on the API engine a command only Claude Code has says so and keeps what was typed', { skip, timeout: 60000 }, async () => {
  await newSession({ engine: 'builtin', permission_mode: 'default' });
  const before = mock.requests.length;
  await ev(`__e2e.type('/goal ship the release')`);
  const said = await ev(`__e2e.t('cmd_account_only', { cmd: '/goal' })`);
  await waitFor('the toast', `[...document.querySelectorAll('.toast')].some((e) => e.textContent.includes(${S(said)}))`);
  assert.equal(await ev(`document.querySelector('#view .composer textarea').value`), '/goal ship the release');
  assert.equal(await ev(`__e2e.turns().length`), 0, 'no message');
  assert.equal(mock.requests.length, before, 'nothing went to the API');
  assert.deepEqual(await menuFor('/goa'), [], 'and the menu doesn\'t offer it');
  await ev(`document.querySelector('#view .composer textarea').value = ''`);
});

test('no uncaught errors in the page', { skip }, () => {
  assert.deepEqual(cdp.exceptions, []);
});

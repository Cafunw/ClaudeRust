// End-to-end tests of sessions Claude starts (sessions.rs): a Code session's start_session on the Claude account
// (fake_claude.cjs, through a claude.cmd shim as account.test.mjs runs it) and on the API engine (mock_api.mjs).
// The card in the parent's transcript, the child under its parent in the sidebar, the child's note that continues
// the idle parent, the permission card and "Do it here", Stop from the card, and the depth limit. With
// CLAUDERUST_E2E_SHOTS set to a folder, it also saves screenshots of the card and the sidebar in both themes.
// Settings, the sidebar's mode and the MCP config are restored afterwards; every session made is deleted.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMock } from './mock_api.mjs';
import { attach, cannotRun, PRELUDE, sleep } from './cdp.mjs';

const { cdp, skip } = await attach();
const ev = cdp ? cdp.ev : null;
let mock = null;
let dir = null;
let restore = null;
const made = []; // parents; their sessions are found from them
const folders = [];
const shots = process.env.CLAUDERUST_E2E_SHOTS || '';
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
  throw new Error(`timed out waiting for ${what}; last: ${S(last)}; the page: ${page}; the fake CLI said: ${S(logLines().filter((l) => l.said !== undefined || l.tool).slice(-8))}`);
}

const idle = () => waitFor('the turn to end', `!__e2e.running() && !__e2e.turns().some((t) => t.streaming)`, 30000);

/** Every line the fake CLI logged. */
function logLines() {
  const log = dir && path.join(dir, 'log.jsonl');
  const text = log && fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
  return text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

const family = (id) => ev(`__e2e.invoke('sessions_family', { conversationId: ${S(id)} })`);

/** A Code session in a new folder (outside any repository) with `options`, open. */
async function newParent(options) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'clauderust-e2e-sess-'));
  folders.push(cwd);
  const conv = await ev(`__e2e.invoke('create_conversation', { req: { kind: 'code', cwd: ${S(cwd)}, options: ${S({ worktree: false, ...options })} } })`);
  made.push(conv.id);
  await ev(`__e2e.emit('navigate', { name: 'chat', params: { id: ${S(conv.id)} } })`);
  await waitFor('the session', `document.querySelector('#view .topbar .code-topinfo')?.textContent === ${S(path.basename(cwd))} && !!document.querySelector('#view .composer textarea')`);
  return conv.id;
}

/** The ids of the session cards in the open transcript. */
const cards = () => ev(`[...document.querySelectorAll('#view .sess-card[data-child]')].map((e) => e.dataset.child)`);

async function permissionButton(key) {
  await waitFor('the session card', `!!document.querySelector('#view .perm-card')`);
  return ev(`[...document.querySelectorAll('#view .perm-card .pactions button')].find((b) => b.textContent.trim() === __e2e.t(${S(key)})).click()`);
}

before(async () => {
  if (skip) return;
  mock = await startMock();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clauderust-e2e-sesscli-'));
  fs.copyFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake_claude.cjs'), path.join(dir, 'fake.cjs'));
  const win = process.platform === 'win32';
  const program = path.join(dir, win ? 'claude.cmd' : 'claude');
  fs.writeFileSync(program, win ? '@ECHO off\r\nSET dp0=%~dp0\r\nnode "%dp0%\\fake.cjs" %*\r\n' : '#!/bin/sh\nexec node "$(dirname "$0")/fake.cjs" "$@"\n', { mode: 0o755 });
  await ev(PRELUDE);
  const settings = await ev(`__e2e.invoke('get_settings')`);
  // theme: the screenshots emulate the system's colour scheme
  const patch = { base_url: mock.url, claude_code_path: program, code_worktree: 'off', code_checkpoints: false, notifications: false, theme: 'system' };
  const old = Object.fromEntries(Object.keys(patch).map((k) => [k, settings[k]]));
  const mode = await ev(`__e2e.store.appMode`);
  restore = async () => {
    await ev(`__e2e.invoke('save_settings', { patch: ${S(old)} })`);
    await ev(`import('./js/sidebar.js').then((m) => m.setMode(${S(mode || 'chat')}))`);
  };
  await ev(`__e2e.invoke('save_settings', { patch: ${S(patch)} })`);
  await ev(`import('./js/sidebar.js').then((m) => m.setMode('code'))`);
});

after(async () => {
  if (skip) return;
  try {
    await ev(PRELUDE);
    await cdp.send('Emulation.setEmulatedMedia', { features: [] });
    // a parent's sessions first, theirs before them
    const all = [];
    const walk = async (id) => {
      const f = await family(id).catch(() => ({ children: [] }));
      for (const c of f.children) await walk(c.id);
      all.push(id);
    };
    for (const id of made) await walk(id);
    for (const id of all) {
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

let parent = null;
let child = null;

test('a Code session on the account starts a session through the card, and the child sits under it', { skip, timeout: 60000 }, async () => {
  parent = await newParent({ engine: 'claude-code', permission_mode: 'default' });
  assert.ok(await ev(`__e2e.type('please start a session')`), 'the send button is enabled');
  await waitFor('the card', `!!document.querySelector('#view .perm-card')`);
  const card = await ev(`document.querySelector('#view .perm-card').innerText`);
  for (const words of [await ev(`__e2e.t('sess_start_q')`), 'E2E child', 'e2e child brief', await ev(`__e2e.t('sess_where_same')`)]) assert.ok(card.includes(words), `${words} in ${card}`);
  await permissionButton('sess_start');
  child = await waitFor('the session card', `document.querySelector('#view .sess-card[data-child]')?.dataset.child`);
  await waitFor('the answer to the tool', `__e2e.turns().some((t) => t.text.includes(${S(`Started: ${child}`)}))`);
  assert.match(await ev(`document.querySelector('#view .sess-card[data-child] .sess-name').textContent`), /E2E child/);
  // under its parent in the sidebar, right after it
  await waitFor('the child under its parent', `!!document.querySelector('#sidebar .chat-link.child[data-id=${S(child)}][data-depth="1"]')`);
  assert.equal(await ev(`document.querySelector('#sidebar .chat-link[data-id=${S(parent)}]').nextElementSibling?.dataset.id`), child);
  // its turn, on its brief and its system note, and its card goes idle
  await waitFor('the card to say idle', `!!document.querySelector('#view .sess-card[data-child=${S(child)}] .sess-chip.idle')`, 30000);
  const f = await family(parent);
  assert.deepEqual(f.children.map((c) => [c.id, c.title, c.name, c.state, c.permission_mode]), [[child, 'E2E child', 'e2e-child', 'idle', 'default']]);
  const brief = logLines().find((l) => l.said === 'e2e child brief');
  assert.ok(brief, 'the child read its brief');
  assert.equal(brief.origin, null, 'not as the person\'s words');
  const run = logLines().find((l) => l.argv && l.argv.some((a) => a.includes('<session_context>')));
  assert.ok(run && run.argv.join(' ').includes(parent), 'the child is told which session started it');
  assert.ok(logLines().some((l) => l.argv && l.argv.includes('--allowedTools') && l.argv.includes('mcp__clauderust_session__list_sessions')));
});

test('the child\'s note continues the idle parent', { skip, timeout: 60000 }, async () => {
  await waitFor('the parent to go on from the note', `__e2e.turns().some((t) => t.text.includes('Noted: Account answer to e2e chil'))`, 30000);
  await idle();
  const row = await ev(`(() => { const r = document.querySelector('#view .turn.user .note-row.turn'); return r && { text: r.innerText, idle: !!r.querySelector('.sess-chip.idle'), bubble: !!r.closest('.turn').querySelector('.user-bubble') }; })()`);
  assert.ok(row && row.text.includes('E2E child') && row.text.includes('Account answer to e2e child brief'), S(row));
  assert.deepEqual([row.idle, row.bubble], [true, false], 'its state, and no words of the person');
  // in its parent's folder, its row says how it is doing instead of the same folder again
  await waitFor('the child\'s state under its title', `document.querySelector('#sidebar .chat-link.child[data-id=${S(child)}] .sub.state')?.textContent === __e2e.t('sess_state_idle')`);
  const notes = logLines().filter((l) => l.notes);
  assert.ok(notes.length >= 1 && notes.every((l) => l.origin === null), S(notes));
  // the child's top bar names its parent
  await ev(`document.querySelector('#view .sess-card[data-child=${S(child)}] [data-a=open]').click()`);
  await waitFor('the child', `__e2e.store.route.params?.id === ${S(child)} && __e2e.turns().some((t) => t.text.includes('Account answer to e2e child brief'))`);
  await waitFor('"Started by"', `document.querySelector('#view .topbar .sess-parent')?.textContent.length > 0`);
  await ev(`document.querySelector('#view .topbar .sess-parent').click()`);
  await waitFor('the parent again', `__e2e.store.route.params?.id === ${S(parent)} && !!document.querySelector('#view .sess-card[data-child]')`);
});

test('"Do it here" on the card starts nothing and tells Claude why', { skip, timeout: 60000 }, async () => {
  assert.ok(await ev(`__e2e.type('please start a session')`));
  await permissionButton('sess_do_here');
  await waitFor('Claude to hear why', `__e2e.turns().some((t) => t.text.includes('Not started:') && t.text.includes('instead of in a new one'))`);
  await idle();
  assert.equal((await family(parent)).children.length, 1, 'no session');
  assert.equal(await ev(`document.querySelectorAll('#view .sess-card[data-child]').length`), 1, 'a refused start is no session card');
});

test('Stop on the card stops the child, and the parent hears it was stopped', { skip, timeout: 90000 }, async () => {
  assert.ok(await ev(`__e2e.type('please start a slow session')`));
  await permissionButton('sess_start');
  const slow = await waitFor('the slow session\'s card', `[...document.querySelectorAll('#view .sess-card[data-child]')].map((e) => e.dataset.child).find((id) => id !== ${S(child)})`);
  const stop = `document.querySelector('#view .sess-card[data-child=${S(slow)}] [data-a=stop]')`;
  await waitFor('Stop on its card', `!!${stop}`);
  await ev(`${stop}.click()`);
  await waitFor('the card to say stopped', `!!document.querySelector('#view .sess-card[data-child=${S(slow)}] .sess-chip.stopped')`, 30000);
  await waitFor('the parent to hear it', `!!document.querySelector('#view .turn.user .note-row.turn .sess-chip.stopped') && __e2e.turns().filter((t) => t.text.includes('Noted:')).length >= 2`, 30000);
  await idle();
  assert.equal((await family(parent)).children.find((c) => c.id === slow).state, 'stopped');
});

test('a session started by a started session can\'t start another', { skip, timeout: 90000 }, async () => {
  await newParent({ engine: 'claude-code', permission_mode: 'bypassPermissions' });
  assert.ok(await ev(`__e2e.type('please start a nested session')`));
  const kid = await waitFor('its session', `__e2e.turns().map((t) => /Started: (\\S+)/.exec(t.text)).find(Boolean)?.[1]`);
  const grandchild = await waitFor('the session\'s own session', `__e2e.invoke('sessions_family', { conversationId: ${S(kid)} }).then((f) => f.children[0]?.id)`);
  const refused = async () => logLines().some((l) => l.tool === 'start_session' && /can't start more/.test(l.result));
  for (let i = 0; i < 200 && !(await refused()); i++) await sleep(100);
  assert.ok(await refused(), 'depth 2 can\'t start a session');
  await waitFor('the grandchild two levels down', `!!document.querySelector('#sidebar .chat-link.child[data-id=${S(grandchild)}][data-depth="2"]')`);
  // the refusal goes up as notes, each continuing its idle parent
  await waitFor('the top session to hear of it', `__e2e.turns().some((t) => t.text.includes('Noted: Noted: Not started'))`, 45000);
  await idle();
  assert.equal(await ev(`document.querySelectorAll('#view .perm-card').length`), 0, 'bypassPermissions shows no card');
  assert.equal((await family(grandchild)).children.length, 0);
});

test('an API-engine Code session starts a session, and its note continues it', { skip, timeout: 60000 }, async (t) => {
  const top = await newParent({ engine: 'builtin', permission_mode: 'bypassPermissions' });
  const hooks = await ev(`__e2e.invoke('hooks_info', { conversationId: ${S(top)} })`);
  if (hooks.active.length) {
    cannotRun(t, `the dev copy would run ${hooks.active.length} hook(s) from your Claude Code settings; start it with CLAUDE_CONFIG_DIR on an empty folder (npm run e2e does)`);
    return;
  }
  assert.ok(await ev(`__e2e.type('please start a session')`));
  const kid = await waitFor('the session card', `document.querySelector('#view .sess-card[data-child]')?.dataset.child`);
  await waitFor('the note in the parent', `!!document.querySelector('#view .turn.user .note-row.turn') && __e2e.turns().some((t) => t.role === 'assistant' && t.text.includes('Answer') && t.text.includes('session-notes'))`, 30000);
  await idle();
  const asked = mock.requests.find((b) => JSON.stringify(b.system || '').includes('<session_context>'));
  assert.ok(asked && JSON.stringify(asked.messages[0]).includes('e2e api child brief'), 'the child got its brief and its system note');
  assert.ok(mock.requests.some((b) => (b.tools || []).some((x) => x.name === 'start_session')), 'offered on the API');
  assert.equal((await family(top)).children[0].id, kid);
});

test('screenshots of the card and the nested sidebar in both themes', { skip: skip || !shots, timeout: 60000 }, async () => {
  fs.mkdirSync(shots, { recursive: true });
  await ev(`__e2e.emit('navigate', { name: 'chat', params: { id: ${S(parent)} } })`);
  await waitFor('the parent with its cards', `__e2e.store.route.params?.id === ${S(parent)} && document.querySelectorAll('#view .sess-card[data-child]').length >= 2`);
  await idle();
  // the first card in view, with the note rows after it
  await ev(`document.querySelector('#view .sess-card[data-child]').scrollIntoView({ block: 'start' })`);
  for (const scheme of ['dark', 'light']) {
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
    await waitFor(`the ${scheme} theme`, `document.documentElement.dataset.theme === ${S(scheme)}`);
    await sleep(400);
    const full = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shots, `transcript-${scheme}.png`), Buffer.from(full.result.data, 'base64'));
    const r = await ev(`(() => { const b = document.querySelector('#sidebar').getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; })()`);
    const side = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...r, scale: 1 } });
    fs.writeFileSync(path.join(shots, `sidebar-${scheme}.png`), Buffer.from(side.result.data, 'base64'));
  }
  await cdp.send('Emulation.setEmulatedMedia', { features: [] });
});

test('no uncaught errors in the page', { skip }, () => {
  assert.deepEqual(cdp.exceptions, []);
});

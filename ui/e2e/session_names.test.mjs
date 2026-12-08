// End-to-end tests of a session's name (sessions.rs set_session_title) and of the sidebar row of a session in a
// scratch folder. The agent names its Code session on the API engine (mock_api.mjs) and on the Claude account
// (fake_claude.cjs, through a claude.cmd shim as sessions.test.mjs runs it): the sidebar and the top bar show the
// name at once, the call folds into the step line, and after the person's /rename the agent's call changes nothing.
// A session in one of Claude Desktop's scratch folders has a one-line row with no folder name; one in a project
// folder keeps its folder. With CLAUDERUST_E2E_SHOTS set to a folder, it saves the sidebar with both rows, dark and
// in Turkish (session-names-sidebar-tr-dark.png). Settings and the sidebar's mode are restored; every session made is deleted.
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
  throw new Error(`timed out waiting for ${what}; last: ${S(last)}; the page: ${page}`);
}

const idle = () => waitFor('the turn to end', `!__e2e.running() && !__e2e.turns().some((t) => t.streaming)`, 30000);

/** Every line the fake CLI logged. */
function logLines() {
  const log = dir && path.join(dir, 'log.jsonl');
  const text = log && fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
  return text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

/** A new folder outside any repository (removed afterwards). */
function folder() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'clauderust-e2e-names-'));
  folders.push(d);
  return d;
}

/** A Code session in `cwd` with `options` and, when given, the title `title` (as the person names one). */
async function session(cwd, options, title) {
  const conv = await ev(`__e2e.invoke('create_conversation', { req: { kind: 'code', cwd: ${S(cwd)}, options: ${S({ worktree: false, ...options })} } })`);
  made.push(conv.id);
  cwds.set(conv.id, cwd);
  if (title) await ev(`__e2e.invoke('update_conversation', { req: { id: ${S(conv.id)}, title: ${S(title)} } })`);
  return conv.id;
}
const cwds = new Map();

/** Open session `id`: its own top bar (its folder's crumb), not the one before it still on screen. */
async function open(id) {
  await ev(`__e2e.emit('navigate', { name: 'chat', params: { id: ${S(id)} } })`);
  await waitFor('the session', `__e2e.store.route.params?.id === ${S(id)} && !!document.querySelector('#view .composer textarea') && !!document.querySelector('#view .topbar .crumb')?.title.includes(${S(cwds.get(id))})`);
}

const rowTitle = (id) => `document.querySelector('#sidebar .chat-link[data-id=${S(id)}] .title')?.textContent`;
const topTitle = `document.querySelector('#view .topbar .title-btn .t')?.textContent`;
const stored = async (id) => (await ev(`__e2e.invoke('conversation_meta', { id: ${S(id)} })`)).title;

before(async () => {
  if (skip) return;
  mock = await startMock();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clauderust-e2e-namescli-'));
  fs.copyFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake_claude.cjs'), path.join(dir, 'fake.cjs'));
  const win = process.platform === 'win32';
  const program = path.join(dir, win ? 'claude.cmd' : 'claude');
  fs.writeFileSync(program, win ? '@ECHO off\r\nSET dp0=%~dp0\r\nnode "%dp0%\\fake.cjs" %*\r\n' : '#!/bin/sh\nexec node "$(dirname "$0")/fake.cjs" "$@"\n', { mode: 0o755 });
  await ev(PRELUDE);
  const settings = await ev(`__e2e.invoke('get_settings')`);
  const patch = { base_url: mock.url, claude_code_path: program, code_worktree: 'off', code_checkpoints: false, notifications: false };
  const old = Object.fromEntries([...Object.keys(patch), 'language', 'theme'].map((k) => [k, settings[k]]));
  const mode = await ev(`__e2e.store.appMode`);
  restore = async () => {
    // the UI's own path, so a language changed for the screenshot is drawn again; then stored before the next file runs
    await ev(`__e2e.emit('save-settings', ${S(old)})`);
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

/** In the open session `id`: the agent names it (`said` is how the engine's answer starts), the sidebar and the top
 *  bar show the name at once, and the call is a step with no row of its own; then the person's /rename wins. */
async function namesItself(id, said, wanted, person) {
  assert.ok(await ev(`__e2e.type(${S(`please name this session "${wanted}."`)})`), 'the send button is enabled');
  await waitFor('the name in the sidebar and the top bar', `${rowTitle(id)} === ${S(wanted)} && ${topTitle} === ${S(wanted)}`);
  await waitFor('the answer', `__e2e.turns().some((t) => t.text.includes(${S(`${said}This session is now named "${wanted}".`)}))`);
  await idle();
  assert.equal(await stored(id), wanted, 'cleaned as titles are: no quotes, no closing full stop');
  assert.equal(await ev(`[...document.querySelectorAll('#view .turn')].at(-1).querySelector('.steps .steps-lab')?.textContent`), await ev(`__e2e.t('steps_sess_title')`), 'it counts in the step line');
  assert.equal(await ev(`[...document.querySelectorAll('#view .steps .tool')].filter((e) => !e.hidden).length`), 0, 'and adds no row');
  // the person renames it: from then on the agent's call changes nothing, and it hears why
  assert.ok(await ev(`__e2e.type(${S(`/rename ${person}`)})`));
  await waitFor('the person\'s name', `${rowTitle(id)} === ${S(person)} && ${topTitle} === ${S(person)}`);
  assert.ok(await ev(`__e2e.type('please name this session Agent name again')`));
  await waitFor('the refusal', `__e2e.turns().some((t) => t.text.includes(${S(`${said}The person named this session "${person}" themselves, so it keeps that name.`)}))`);
  await idle();
  assert.equal(await stored(id), person);
  assert.deepEqual([await ev(rowTitle(id)), await ev(topTitle)], [person, person]);
}

test('the agent names its API-engine session at once, and not over the person\'s name', { skip, timeout: 90000 }, async () => {
  const id = await session(folder(), { engine: 'builtin', permission_mode: 'default' });
  await open(id);
  await namesItself(id, 'Done: ', 'E2E API name', 'Person API name');
  assert.ok(mock.requests.some((b) => (b.tools || []).some((x) => x.name === 'set_session_title')), 'offered on the API');
  assert.ok(mock.requests.some((b) => S(b.system || '').includes('Name this session with set_session_title')), 'the system text says when');
});

test('the agent names its session on the account too, and not over the person\'s name', { skip, timeout: 90000 }, async () => {
  const id = await session(folder(), { engine: 'claude-code', permission_mode: 'default' });
  await open(id);
  await namesItself(id, 'Named: ', 'E2E account name', 'Person account name');
  const run = logLines().find((l) => l.argv && l.argv.includes('--append-system-prompt'));
  assert.ok(run && run.argv[run.argv.indexOf('--append-system-prompt') + 1].startsWith('Name this session with set_session_title'), 'the system text says when');
  assert.ok(run.argv.includes('mcp__clauderust_session__set_session_title'), 'allowed: it never asks');
});

test('a scratch session\'s row has one line and no folder name; a project session keeps its folder', { skip, timeout: 60000 }, async () => {
  const root = folder();
  // as Claude Desktop makes one for a session started without a project (its sessions come here by import)
  const scratch = path.join(root, 'scratch-workspaces', 'acd571b1-2bbb-4aa1-afec-150d281e7d55', '37445491-20ae-4fad-9925-f57dc48f328c', 'scratch-2026-11-29-c383eb');
  const project = path.join(root, 'ClaudeRust');
  for (const d of [scratch, project]) fs.mkdirSync(d, { recursive: true });
  const p = await session(project, { engine: 'builtin' }, 'Vencord OrionQuests eklentisi kurulumu');
  const s = await session(scratch, { engine: 'builtin' }, 'Uygulama Adı Sorgusu');
  await ev(`import('./js/sidebar.js').then((m) => m.refreshSidebar())`);
  await waitFor('both rows', `!!document.querySelector('#sidebar .chat-link[data-id=${S(s)}]') && !!document.querySelector('#sidebar .chat-link[data-id=${S(p)}]')`);
  const row = (id) => `(() => { const a = document.querySelector('#sidebar .chat-link[data-id=${S(id)}]'); const b = a.getBoundingClientRect(); const t = a.querySelector('.title').getBoundingClientRect();
    return { sub: a.querySelector('.sub')?.textContent ?? null, two: a.classList.contains('two'), h: Math.round(b.height), left: Math.round(t.left - b.left), mid: Math.round(t.top + t.height / 2 - b.top - b.height / 2), text: a.innerText, tip: a.title }; })()`;
  const [sr, pr] = [await ev(row(s)), await ev(row(p))];
  assert.deepEqual([sr.sub, sr.two, sr.h], [null, false, 32], 'one line, as high as a chat\'s row');
  assert.ok(!sr.text.includes('scratch-'), sr.text);
  assert.ok(sr.tip.includes(scratch), 'the folder is still in its tooltip');
  assert.deepEqual([pr.sub, pr.two], ['ClaudeRust', true], 'a project keeps its folder line');
  assert.equal(sr.left, pr.left, 'the titles line up');
  assert.ok(Math.abs(sr.mid) <= 1, 'the one line sits in the middle of its row');
  // the top bar: no folder name for it either, and its menu still reveals the folder
  await open(s);
  const crumb = await ev(`(() => { const c = document.querySelector('#view .topbar .crumb'); return { info: !!c.querySelector('.code-topinfo'), text: c.innerText.trim(), label: c.getAttribute('aria-label') }; })()`);
  assert.deepEqual(crumb, { info: false, text: '', label: await ev(`__e2e.t('scratch_folder')`) });
  await ev(`document.querySelector('#view .topbar .crumb').click()`);
  await waitFor('its menu with the folder', `[...document.querySelectorAll('.menu, [role=menu]')].some((m) => m.innerText.includes(${S(scratch)}) && m.innerText.includes(__e2e.t('reveal')))`);
  await ev(`__e2e.key('Escape')`);
  await open(p);
  assert.equal(await ev(`document.querySelector('#view .topbar .code-topinfo')?.textContent`), 'ClaudeRust');
  if (!shots) return;
  // the sidebar with both rows, dark and in Turkish, beside the owner's picture
  fs.mkdirSync(shots, { recursive: true });
  await ev(`__e2e.emit('save-settings', { language: 'tr', theme: 'dark' })`);
  await waitFor('Turkish and dark', `document.documentElement.dataset.theme === 'dark' && __e2e.t('scratch_folder') === 'Geçici klasör' && !!document.querySelector('#sidebar .chat-link[data-id=${S(s)}]')`);
  await sleep(400);
  const r = await ev(`(() => { const b = document.querySelector('#sidebar').getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; })()`);
  const side = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...r, scale: 1 } });
  fs.writeFileSync(path.join(shots, 'session-names-sidebar-tr-dark.png'), Buffer.from(side.result.data, 'base64'));
});

test('no uncaught errors in the page', { skip }, () => {
  assert.deepEqual(cdp.exceptions, []);
});

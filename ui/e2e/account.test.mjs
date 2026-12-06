// End-to-end test of a chat on the Claude account: the path a subscriber takes by default, where the app runs
// the Claude Code CLI for each turn. The dev copy's Claude Code path setting points at fake_claude.cjs (through
// a claude.cmd shim, as an npm-installed CLI is started), and its MCP server and API base URL at a mock in this
// process; all three are restored afterwards. Driven like smoke.test.mjs (see cdp.mjs).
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

async function waitFor(what, expr, ms = 20000) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < ms) {
    last = await ev(expr);
    if (last) return last;
    await sleep(100);
  }
  const page = await ev(`(location.href + ' ' + JSON.stringify([...document.querySelectorAll('#view .composer [data-act=send]')].map((b) => b.className)) + ' ' + JSON.stringify(window.__e2e ? __e2e.turns().slice(-2).map((t) => t.text.slice(0, 40)) : null) + ' ' + (document.querySelector('#view')?.innerText || document.body.innerText)).slice(0, 500)`).catch((e) => e.message);
  throw new Error(`timed out waiting for ${what}; last: ${JSON.stringify(last)}; the page: ${page}; the fake CLI's starts: ${runs().map((r) => r.argv.slice(0, 3).join(' ')).join(' | ')}; its last lines: ${JSON.stringify(logLines().slice(-6))}`);
}

async function idle() {
  await waitFor('the turn to end', `!__e2e.running() && !__e2e.turns().some((t) => t.streaming)`, 30000);
  return ev('__e2e.turns()');
}

/** Every line the fake CLI logged. */
function logLines() {
  const log = dir && path.join(dir, 'log.jsonl');
  const text = log && fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
  return text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

/** The fake CLI's starts: the arguments of each. */
function runs() {
  return logLines().filter((l) => l.argv);
}

const STARTED = `document.readyState === 'complete' && !!document.querySelector('#sidebar .nav') && !!document.querySelector('#view .composer, #view .chat-col')`;

const turnRuns = () => runs().filter((r) => r.argv.includes('--system-prompt-file'));
/** The chat CLIs that haven't exited. */
const liveTurnRuns = () => {
  const gone = new Set(logLines().filter((l) => 'exit' in l).map((l) => l.pid));
  return turnRuns().filter((r) => !gone.has(r.pid));
};

async function newChat(text) {
  await ev(`__e2e.emit('navigate', { name: 'new' })`);
  await waitFor('the new chat composer', `!!document.querySelector('#view .welcome .composer textarea')`);
  assert.ok(await ev(`__e2e.type(${JSON.stringify(text)})`), 'the send button is enabled');
  const id = await waitFor('an open conversation', `__e2e.store.route.name === 'chat' && __e2e.store.route.params.id`);
  made.push(id);
  return id;
}

before(async () => {
  if (skip) return;
  mock = await startMock();
  // the API would write the title first: it can't here, so the title is the CLI's
  mock.noTitles = true;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clauderust-e2e-cli-'));
  fs.copyFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake_claude.cjs'), path.join(dir, 'fake.cjs'));
  const win = process.platform === 'win32';
  const program = path.join(dir, win ? 'claude.cmd' : 'claude');
  fs.writeFileSync(program, win ? '@ECHO off\r\nSET dp0=%~dp0\r\nnode "%dp0%\\fake.cjs" %*\r\n' : '#!/bin/sh\nexec node "$(dirname "$0")/fake.cjs" "$@"\n', { mode: 0o755 });
  // the first test file meets a copy that has only just started: its first load settles before the reload
  await waitFor('the app to start', STARTED, 60000);
  await ev(PRELUDE);
  const settings = await ev(`__e2e.invoke('get_settings')`);
  // (the Code session of the failure cards runs in a plain temp folder, as sessions.test.mjs's do)
  const patch = { base_url: mock.url, chat_engine: 'claude-code', claude_code_path: program, notifications: false, artifacts_enabled: true, code_worktree: 'off', code_checkpoints: false };
  const old = Object.fromEntries(Object.keys(patch).map((k) => [k, settings[k]]));
  const mcp = (await ev(`__e2e.invoke('mcp_status')`)).config;
  restore = async () => {
    await ev(`__e2e.invoke('save_settings', { patch: ${JSON.stringify(old)} })`);
    await ev(`__e2e.invoke('mcp_save_config', { config: ${JSON.stringify(JSON.stringify(mcp))} })`);
  };
  await ev(`__e2e.invoke('save_settings', { patch: ${JSON.stringify(patch)} })`);
  await cdp.send('Page.reload', { ignoreCache: true });
  await sleep(500);
  await waitFor('the app to start', STARTED, 60000);
  await ev(PRELUDE);
});

after(async () => {
  if (skip) return;
  try {
    await ev(PRELUDE);
    for (const id of made) await ev(`__e2e.invoke('delete_conversation', { id: ${JSON.stringify(id)} })`).catch(() => {});
    if (restore) await restore();
    await ev(`__e2e.emit('navigate', { name: 'new' })`);
  } finally {
    cdp.close();
    await mock.close();
    fs.rmSync(dir, { recursive: true, force: true });
    for (const f of folders) fs.rmSync(f, { recursive: true, force: true });
  }
});

test('a chat on the Claude account streams its reply from the CLI', { skip, timeout: 60000 }, async () => {
  await newChat('e2e account hello');
  let partial = false;
  for (let i = 0; i < 200 && !partial; i++) {
    const a = (await ev('__e2e.turns()')).find((x) => x.role === 'assistant');
    if (a && a.streaming && a.text.includes('Account answer') && !a.text.includes('in pieces.')) partial = true;
    else await sleep(20);
  }
  assert.ok(partial, 'saw the reply while it streamed');
  const turns = await idle();
  assert.deepEqual(turns.map((x) => x.role), ['user', 'assistant']);
  assert.match(turns[1].text, /Account answer to e2e account hello\. The fake CLI streams this reply in pieces\./);
  // the chat ran the CLI on its stream-json protocol with the app's prompt, and never the API
  const run = turnRuns()[0];
  assert.ok(run && run.argv.includes('stream-json'), JSON.stringify(runs()));
  assert.equal(mock.requests.length, 0, 'no Messages request went to the API');
});

test('its title is written by the CLI, in the chat\'s own session', { skip, timeout: 60000 }, async () => {
  await waitFor('the title', `document.querySelector('#sidebar .chat-link[data-id="${made[0]}"] .title')?.textContent === 'E2E account chat'`);
  // the chat's CLI is kept after its turn and asked for the title: no second CLI starts for it
  assert.ok(logLines().some((l) => l.in === 'control_request' && l.subtype === 'generate_session_title'), JSON.stringify(logLines()));
  assert.equal(runs().filter((r) => r.argv.includes('json') && r.argv.includes('haiku')).length, 0, JSON.stringify(runs()));
});

test('the chat\'s next message goes to its kept CLI', { skip, timeout: 60000 }, async () => {
  const before = turnRuns().length;
  assert.ok(await ev(`__e2e.type('e2e account again')`), 'the send button is enabled');
  await waitFor('the answer', `__e2e.turns().some((t) => t.text.includes('Account answer to e2e account again.'))`);
  await idle();
  assert.equal(turnRuns().length, before, 'no CLI started for it');
});

test('a new chat\'s CLI starts while its first message is written, in place of the kept one', { skip, timeout: 60000 }, async () => {
  const [kept] = liveTurnRuns();
  assert.ok(kept, 'the last chat keeps its CLI');
  await ev(`__e2e.emit('navigate', { name: 'new' })`);
  await waitFor('the new chat composer', `!!document.querySelector('#view .welcome .composer textarea')`);
  const before = turnRuns().length;
  // typed, not sent yet
  await ev(`(() => { const ta = document.querySelector('#view .composer textarea'); ta.focus(); ta.value = 'e2e written ahead'; ta.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  for (let i = 0; i < 100 && turnRuns().length === before; i++) await sleep(100);
  // the kept one ends as this one is kept
  for (let i = 0; i < 100 && liveTurnRuns().length > 1; i++) await sleep(100);
  const started = turnRuns().slice(before);
  assert.equal(started.length, 1, `one CLI starts ahead: ${JSON.stringify(started.map((r) => r.argv.slice(0, 3)))}`);
  assert.deepEqual(liveTurnRuns().map((r) => r.pid), [started[0].pid], 'it takes the kept one\'s place');
  await ev(`document.querySelector('#view .composer [data-act=send]').click()`);
  const id = await waitFor('an open conversation', `__e2e.store.route.name === 'chat' && __e2e.store.route.params.id`);
  made.push(id);
  await waitFor('the answer', `__e2e.turns().some((t) => t.text.includes('Account answer to e2e written ahead.'))`);
  await idle();
  assert.equal(turnRuns().length, before + 1, 'its first message went to that CLI');
});

test('an artifact it writes is saved and listed', { skip, timeout: 60000 }, async () => {
  await newChat('make an e2e artifact');
  await idle();
  assert.ok(await ev(`!!document.querySelector('#view .artifact-card[data-identifier="account-page"]')`), 'the reply shows the artifact card');
  const listed = await ev(`__e2e.invoke('list_artifacts')`);
  assert.ok(listed.some((a) => a.identifier === 'account-page' && a.title === 'E2E account page' && a.content.includes('Made on the account')), JSON.stringify(listed.map((a) => a.identifier)));
  if (await ev(`!document.querySelector('#artifact-panel').classList.contains('hidden')`)) {
    await ev(`[...document.querySelectorAll('#artifact-panel .ap-head .icon-btn')].find((b) => b.title === __e2e.t('close')).click()`);
  }
  await ev(`__e2e.emit('navigate', { name: 'artifacts' })`);
  await waitFor('the Artifacts page to list it', `[...document.querySelectorAll('#view .artifact-tile .t')].some((e) => e.textContent === 'E2E account page')`);
});

test('a tool call through the CLI waits on the permission card', { skip, timeout: 60000 }, async () => {
  const status = await ev(`__e2e.invoke('mcp_save_config', { config: ${JSON.stringify(JSON.stringify({ mcpServers: { e2e: { url: `${mock.url}/mcp` } } }))} })`);
  assert.ok(status.servers.some((s) => s.name === 'e2e' && s.status === 'connected'), JSON.stringify(status.servers));
  await newChat('please echo hi');
  await waitFor('the permission card', `!!document.querySelector('#view .perm-card')`);
  assert.match(await ev(`document.querySelector('#view .perm-card').innerText`), /echo/);
  assert.equal(mock.mcpCalls.length, 0, 'nothing runs before the answer');
  // Allow once: the CLI's call comes through the app's connection to the server
  await ev(`document.querySelector('#view .perm-card .pactions button').click()`);
  await waitFor('the answer after the tool', `__e2e.turns().some((t) => t.text.includes('Done: hi'))`);
  await idle();
  assert.equal(await ev(`document.querySelectorAll('#view .perm-card').length`), 0);
  assert.deepEqual(mock.mcpCalls, [{ name: 'echo', arguments: { text: 'hi' } }]);
  // of all the chats so far only the last keeps its CLI
  for (let i = 0; i < 100 && liveTurnRuns().length > 1; i++) await sleep(100);
  assert.equal(liveTurnRuns().length, 1, JSON.stringify(liveTurnRuns().map((r) => r.pid)));
});

test('Improve my message rewrites the draft through the CLI, and keeps a draft whose rewrite was cut off', { skip, timeout: 60000 }, async () => {
  await waitFor('the chat composer', `!!document.querySelector('#view .composer textarea')`);
  const api = mock.requests.length;
  const oneShots = () => runs().filter((r) => r.argv[r.argv.indexOf('--output-format') + 1] === 'json' && r.argv.some((a) => a.startsWith('You rewrite a draft message')));
  const improve = async (text) => {
    await ev(`(() => { const ta = document.querySelector('#view .composer textarea'); ta.focus(); ta.value = ${JSON.stringify(text)}; ta.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await ev(`document.querySelector('#view .composer [data-act=tools]').click()`);
    await waitFor('the tools menu', `!!document.querySelector('.popover .menu-item')`);
    await ev(`[...document.querySelectorAll('.popover .menu-item')].find((b) => b.textContent.includes(__e2e.t('improve_msg'))).click()`);
    await waitFor('the rewrite to end', `!document.querySelector('#view .composer textarea').classList.contains('improving')`);
    return ev(`document.querySelector('#view .composer textarea').value`);
  };
  // the CLI resumed a cut answer: the draft stays as it was written
  assert.equal(await improve('e2e cut this draft'), 'e2e cut this draft');
  await waitFor('the too-long notice', `[...document.querySelectorAll('.toast')].some((t) => /too long to rewrite|yeniden yazılamayacak/.test(t.textContent))`);
  assert.equal(await improve('e2e make this clearer'), 'Rewritten: e2e make this clearer');
  assert.equal(oneShots().length, 2, JSON.stringify(runs().map((r) => r.argv.slice(0, 4))));
  assert.equal(mock.requests.length, api, 'no Messages request went to the API');
  await ev(`(() => { const ta = document.querySelector('#view .composer textarea'); ta.value = ''; ta.dispatchEvent(new Event('input', { bubbles: true })); })()`);
});

// ---- a reply that fails: its own card per kind of failure (parts.js errorCard), never "network error" for one
// that isn't. CLAUDERUST_E2E_CARD_SHOTS set to a folder also saves the cards, dark and in Turkish.
const S = JSON.stringify;
const failed = {}; // kind -> the conversation that shows its card
const card = (kind) => `document.querySelector('#view .notice[data-kind="${kind}"]')`;
const NETWORK = /network error|ağ hatası/i;

/** The open conversation's failure card of `kind`: its tone, sentence, label, actions and help link. */
async function failureCard(kind) {
  await waitFor(`the ${kind} card`, `!!${card(kind)}`, 30000);
  await idle();
  return ev(`(() => { const c = ${card(kind)}; return {
    tone: ['warn', 'error'].filter((x) => c.classList.contains(x)), text: c.innerText,
    tag: c.querySelector('.err-tag')?.textContent || null, help: c.querySelector('.err-help')?.getAttribute('href') || null,
    actions: [...c.querySelectorAll('.actions button')].map((b) => b.dataset.act || 'resume'),
    network: c.innerText.includes(__e2e.t('err_network')),
  }; })()`);
}

test('a request the model\'s safeguards flag gets its own card: change model or a new session, never retried', { skip, timeout: 90000 }, async () => {
  // a Code session on the account, as in the owner's screenshot
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'clauderust-e2e-flag-'));
  folders.push(cwd);
  const conv = await ev(`__e2e.invoke('create_conversation', { req: { kind: 'code', cwd: ${S(cwd)}, options: { worktree: false, engine: 'claude-code', permission_mode: 'default' } } })`);
  made.push(conv.id);
  failed.safeguards = conv.id;
  await ev(`__e2e.emit('navigate', { name: 'chat', params: { id: ${S(conv.id)} } })`);
  // (its own view: the last chat's composer is gone)
  await waitFor('the session', `document.querySelector('#view .topbar .code-topinfo')?.textContent === ${S(path.basename(cwd))} && !!document.querySelector('#view .composer textarea')`);
  const said = () => logLines().filter((l) => typeof l.said === 'string' && l.said.includes('get flagged')).length;
  const api = mock.requests.length;
  assert.ok(await ev(`__e2e.type('e2e please get flagged')`), 'the send button is enabled');
  const c = await failureCard('safeguards');
  assert.deepEqual(c.tone, ['warn'], 'a notice, not a red failure');
  assert.ok(!c.network && !NETWORK.test(c.text), c.text);
  assert.match(c.text, /Sonnet 5\.5’s safeguards flagged this request|Sonnet 5\.5 modelinin güvenlik önlemleri/);
  assert.equal(c.tag, 'cyber');
  assert.equal(c.help, 'https://support.claude.com/en/articles/8106465');
  assert.deepEqual(c.actions, ['new', 'model'], 'no Retry, no Continue');
  assert.ok(await ev(`${card('safeguards')}.innerText.includes('Details: \`[cyber]\`') || !!${card('safeguards')}.querySelector('details.err-raw')`), 'the CLI\'s words under Details');
  // nothing is sent again by the app, to this model or another
  await sleep(2000);
  assert.equal(said(), 1, JSON.stringify(logLines().filter((l) => l.said)));
  assert.equal(await ev(`__e2e.running()`), false);
  assert.equal(mock.requests.length, api, 'no turn went to the API either');
  // "Choose another model": the composer's model menu
  await ev(`${card('safeguards')}.querySelector('[data-act=model]').click()`);
  await waitFor('the model menu', `!!document.querySelector('.popover [role=menuitemradio]')`);
  await ev(`document.querySelector('.popover').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await waitFor('the menu to close', `!document.querySelector('.popover')`);
  // "New session": a new Code session in the same folder, on the same engine, with nothing sent
  await ev(`${card('safeguards')}.querySelector('[data-act=new]').click()`);
  const id = await waitFor('the new session', `__e2e.store.route.name === 'chat' && __e2e.store.route.params.id !== ${S(conv.id)} && __e2e.store.route.params.id`);
  made.push(id);
  const fresh = await ev(`__e2e.invoke('conversation_meta', { id: ${S(id)} })`);
  assert.deepEqual([fresh.kind, fresh.cwd, fresh.options?.engine], ['code', cwd, 'claude-code']);
  await sleep(500);
  assert.equal(said(), 1, 'the flagged request was not sent again');
});

test('an expired sign-in says so and offers signing in again, then Retry', { skip, timeout: 60000 }, async () => {
  failed.sign_in = await newChat('e2e my expired sign-in');
  const c = await failureCard('cli_sign_in_expired');
  assert.deepEqual(c.tone, ['error']);
  assert.ok(!c.network && !NETWORK.test(c.text), c.text);
  assert.match(c.text, /sign-in to Claude has expired|oturumunuzun süresi doldu/);
  assert.deepEqual(c.actions.slice(0, 2), ['sign_in', 'retry']);
  // "Sign in again": Settings → Account, where the sign-in is
  await ev(`${card('cli_sign_in_expired')}.querySelector('[data-act=sign_in]').click()`);
  await waitFor('Settings on Account', `document.querySelector('.settings [data-tab=account]')?.getAttribute('aria-selected') === 'true'`);
  await ev(`document.querySelector('.modal [data-close]').click()`);
  await waitFor('Settings to close', `!document.querySelector('.settings')`);
});

test('a usage limit is a notice that says when it resets', { skip, timeout: 60000 }, async () => {
  failed.usage = await newChat('e2e I hit the usage limit');
  const c = await failureCard('cli_usage_limit');
  assert.deepEqual(c.tone, ['warn']);
  assert.ok(!c.network && !NETWORK.test(c.text), c.text);
  assert.match(c.text, /It resets 5pm \(Europe\/Istanbul\)\.|Sınır 5pm \(Europe\/Istanbul\) itibarıyla sıfırlanır\./);
  assert.ok(c.actions.includes('retry'));
});

test('fast mode the account can\'t use says so once, and its chip stops saying it is on until a turn runs fast', { skip, timeout: 90000 }, async () => {
  const conv = await ev(`__e2e.invoke('create_conversation', { req: { kind: 'chat', model: 'claude-opus-5-5', options: { fast: true } } })`);
  made.push(conv.id);
  await ev(`__e2e.emit('navigate', { name: 'chat', params: { id: ${JSON.stringify(conv.id)} } })`);
  await waitFor('the chat', `__e2e.store.route.params?.id === ${JSON.stringify(conv.id)} && !!document.querySelector('#view .composer textarea')`);
  const chip = `[...document.querySelectorAll('#view .composer .active-tool')].map((c) => [c.textContent.trim(), c.classList.contains('unavailable')])`;
  const on = [[await ev(`__e2e.t('fast_mode')`), false]];
  const unavailable = [[await ev(`__e2e.t('fast_unavailable_chip')`), true]];
  assert.deepEqual(await ev(chip), on, 'asked for: on');
  const said = await ev(`__e2e.t('fast_unavailable')`);
  const toasts = `[...document.querySelectorAll('.toast')].filter((t) => t.textContent.includes(${JSON.stringify(said)})).length`;
  assert.ok(await ev(`__e2e.type('e2e fast please')`));
  await waitFor('the toast', `${toasts} === 1`);
  await idle();
  assert.deepEqual(await ev(chip), unavailable, 'the chip says the replies run at standard speed');
  // the next turn at standard speed: no second toast
  await ev(`document.querySelectorAll('.toast').forEach((t) => t.remove())`);
  assert.ok(await ev(`__e2e.type('e2e fast still?')`));
  await waitFor('the second answer', `__e2e.turns().filter((t) => t.role === 'assistant').length === 2`);
  await idle();
  assert.equal(await ev(toasts), 0, 'said once per chat');
  assert.deepEqual(await ev(chip), unavailable);
  // away and back: still so
  await ev(`__e2e.emit('navigate', { name: 'new' })`);
  await waitFor('the new chat', `!!document.querySelector('#view .welcome .composer textarea')`);
  await ev(`__e2e.emit('navigate', { name: 'chat', params: { id: ${JSON.stringify(conv.id)} } })`);
  await waitFor('the chat again', `__e2e.store.route.params?.id === ${JSON.stringify(conv.id)} && !!document.querySelector('#view .composer .active-tool')`);
  assert.deepEqual(await ev(chip), unavailable, 'kept across a redraw');
  // a turn that runs fast brings it back
  assert.ok(await ev(`__e2e.type('e2e fast works now')`));
  await waitFor('the chip on again', `JSON.stringify(${chip}) === ${JSON.stringify(JSON.stringify(on))}`);
  await idle();
});

// ---- sending while the CLI works (steer.rs, claudecode.rs): Enter goes to it now (its next step takes it, or the
// turn it starts once the reply ended), Shift+Enter queues, Ctrl+Alt+Enter forks
/** Type `text` in the box and press Enter with `mods`, as the person does. */
const press = (text, mods = {}) => ev(`(() => {
  const ta = document.querySelector('#view .composer textarea');
  ta.focus();
  ta.value = ${S(text)};
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...${S(mods)} }));
  return true;
})()`);
const streams = () => waitFor('the reply to stream', `__e2e.running() && /\\bw3\\b/.test(__e2e.turns().at(-1)?.text || '')`);
/** The fake CLI's log lines for each message it read with this text. */
const reads = (text) => logLines().filter((l) => l.said === text);
let steerSession = null;
/** Open the session of these tests unless it is (opened again, what is typed meanwhile goes to the view being replaced). */
async function openSteerSession() {
  if ((await ev(`__e2e.store.route.params?.id || null`)) !== steerSession) await ev(`__e2e.emit('navigate', { name: 'chat', params: { id: ${S(steerSession)} } })`);
  await waitFor('the session', `__e2e.store.route.params?.id === ${S(steerSession)} && !!document.querySelector('#view .composer textarea') && __e2e.turns().length > 0`);
  await sleep(300);
}

test('on the account, Enter during a reply goes to the CLI now and its next step takes it; Shift+Enter queues', { skip, timeout: 120000 }, async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'clauderust-e2e-steer-'));
  folders.push(cwd);
  const conv = await ev(`__e2e.invoke('create_conversation', { req: { kind: 'code', cwd: ${S(cwd)}, options: { worktree: false, engine: 'claude-code', permission_mode: 'default' } } })`);
  made.push(conv.id);
  steerSession = conv.id;
  await ev(`__e2e.emit('navigate', { name: 'chat', params: { id: ${S(conv.id)} } })`);
  await waitFor('the session', `document.querySelector('#view .topbar .code-topinfo')?.textContent === ${S(path.basename(cwd))} && !!document.querySelector('#view .composer textarea')`);
  assert.ok(await ev(`__e2e.type('e2e slow steps please')`));
  await streams();
  await press('e2e steer note');
  await waitFor('the message, waiting', `[...document.querySelectorAll('#view .steer-wait')].some((el) => el.innerText.includes('e2e steer note'))`, 5000);
  await waitFor('the next step', `__e2e.turns().some((t) => t.text.includes('Next step saw: e2e steer note.'))`, 30000);
  let turns = await idle();
  assert.equal(await ev(`document.querySelectorAll('#view .steer-wait').length`), 0);
  const at = turns.findIndex((x) => x.role === 'user' && x.text.includes('e2e steer note'));
  assert.ok(at > 0 && turns[at + 1].text.includes('Next step saw: e2e steer note.'), JSON.stringify(turns.map((x) => x.text.slice(0, 40))));
  // written once, as a person's message with its own id, while the turn ran
  const line = reads('e2e steer note');
  assert.equal(line.length, 1, JSON.stringify(line));
  assert.ok(line[0].uuid && line[0].origin === 'human', JSON.stringify(line[0]));
  assert.ok(logLines().some((l) => (l.step_took || []).includes('e2e steer note')), 'taken at the step after it');

  // Shift+Enter: the agent doesn't see it; it goes when the turn ends
  assert.ok(await ev(`__e2e.type('e2e slow steps again')`));
  await streams();
  await press('e2e queued note', { shiftKey: true });
  await waitFor('it in the queue', `[...document.querySelectorAll('#view .composer .queued .q-item')].some((q) => q.textContent.includes('e2e queued note'))`, 5000);
  await waitFor('the step that saw nothing', `__e2e.turns().some((t) => t.text.includes('Next step saw: nothing.'))`, 30000);
  await waitFor('the queued message\'s answer', `__e2e.turns().some((t) => t.role === 'assistant' && t.text.includes('Account answer to e2e queued note'))`, 30000);
  turns = await idle();
  assert.equal(reads('e2e queued note').length, 1);
  assert.equal(reads('e2e queued note')[0].uuid, null, 'sent as a turn of its own');
});

test('on the account, Enter after the CLI\'s last step: the turn the CLI starts for it is read, and it goes once', { skip, timeout: 120000 }, async () => {
  assert.ok(steerSession, 'the session of the test before');
  assert.ok(await ev(`__e2e.type('e2e slow short please')`));
  await streams();
  await press('e2e late note');
  await waitFor('its answer', `__e2e.turns().some((t) => t.role === 'assistant' && t.text.includes('Account answer to e2e late note'))`, 30000);
  const turns = await idle();
  assert.equal(reads('e2e late note').length, 1, 'written once');
  const at = turns.findIndex((x) => x.role === 'user' && x.text.includes('e2e late note'));
  assert.match(turns[at - 1].text, /w19/, 'after the reply it came during');
  // the conversation as stored, drawn anew
  await cdp.send('Page.reload', { ignoreCache: true });
  await sleep(500);
  await waitFor('the app to start', STARTED, 60000);
  await ev(PRELUDE);
  await openSteerSession();
  await waitFor('the message in its place', `__e2e.turns().some((t) => t.role === 'user' && t.text.includes('e2e steer note')) && __e2e.turns().some((t) => t.text.includes('Account answer to e2e late note'))`);
});

test('on the account, Ctrl+Alt+Enter forks the conversation and sends there; the original finishes its reply', { skip, timeout: 120000 }, async () => {
  assert.ok(steerSession, 'the session of the tests before');
  await openSteerSession();
  assert.ok(await ev(`__e2e.type('e2e slow steps for the fork')`));
  await streams();
  await press('e2e fork note', { ctrlKey: true, altKey: true });
  const fork = await waitFor('the fork to open', `__e2e.store.route.name === 'chat' && __e2e.store.route.params.id !== ${S(steerSession)} && __e2e.store.route.params.id`);
  made.push(fork);
  await waitFor('the fork\'s answer', `!__e2e.running() && __e2e.turns().at(-1)?.role === 'assistant' && __e2e.turns().some((t) => t.role === 'user' && t.text.includes('e2e fork note'))`, 30000);
  const users = (await ev('__e2e.turns()')).filter((x) => x.role === 'user').map((x) => x.text.split('\n')[0]);
  assert.deepEqual(users.slice(0, 2), ['e2e slow steps please', 'e2e steer note'], 'the earlier messages');
  assert.deepEqual(users.slice(-2), ['e2e slow steps for the fork', 'e2e fork note']);
  // the fork's CLI resumes the session where it was stored, so the message the original was answering goes with the new one
  assert.equal(reads('e2e slow steps for the fork\ne2e fork note').length, 1, JSON.stringify(logLines().filter((l) => l.said).slice(-3)));
  const orig = await waitFor('the original to finish', `__e2e.invoke('get_conversation', { id: ${S(steerSession)} }).then((d) => !d.running && d)`, 30000);
  const text = JSON.stringify(orig.turns);
  assert.ok(text.includes('Next step saw: nothing.') && !text.includes('e2e fork note'), 'its reply, without the fork\'s message');
});

// ---- the app's commands while a reply runs (slash.js runsNow, chat.js sendQueued), and its own automatic
// compaction on the account (engine.rs compact_after_turn)
let acSession = null;
/** Every text the fake CLI was sent as a message, in order. */
const sentTexts = () => logLines().filter((l) => typeof l.said === 'string').map((l) => l.said);

test('/auto-compact typed while a reply streams is set at once and never sent; a queued command runs as one when its turn comes', { skip, timeout: 120000 }, async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'clauderust-e2e-ac-'));
  folders.push(cwd);
  const conv = await ev(`__e2e.invoke('create_conversation', { req: { kind: 'code', cwd: ${S(cwd)}, options: { worktree: false, engine: 'claude-code', permission_mode: 'default' } } })`);
  made.push(conv.id);
  acSession = conv.id;
  await ev(`__e2e.emit('navigate', { name: 'chat', params: { id: ${S(conv.id)} } })`);
  await waitFor('the session', `document.querySelector('#view .topbar .code-topinfo')?.textContent === ${S(path.basename(cwd))} && !!document.querySelector('#view .composer textarea')`);
  assert.ok(await ev(`__e2e.type('e2e a slow reply')`));
  await waitFor('the reply to stream', `__e2e.running() && __e2e.turns().some((t) => t.role === 'assistant' && t.text.includes('w3'))`);
  // only changes something: the app's, at once
  assert.ok(await ev(`__e2e.type('/auto-compact 10')`), 'taken while the reply runs');
  await waitFor('the session\'s own value', `__e2e.invoke('context_breakdown', { conversationId: ${S(conv.id)} }).then((d) => d.auto_compact_own === 10)`, 5000);
  const confirmed = await ev(`__e2e.t('ac_own_at', { n: 10 }) + ' ' + __e2e.t('ac_low')`);
  await waitFor('its confirmation', `[...document.querySelectorAll('.toast')].some((t) => t.textContent.includes(${S(confirmed)}))`, 5000);
  // sends a prompt: it waits, and says so
  assert.ok(await ev(`__e2e.type('/recap the slow reply')`));
  await waitFor('it to wait', `[...document.querySelectorAll('.toast')].some((t) => t.textContent.includes(__e2e.t('cmd_waits', { cmd: '/recap' })))`, 5000);
  assert.ok(await ev('__e2e.running()'), 'all while the reply still runs');
  assert.deepEqual(await ev(`[...document.querySelectorAll('#view .composer .queued .q-item')].map((q) => q.textContent.trim())`), ['/recap the slow reply'], 'only /recap waits');
  // the slow reply ends; then /recap runs as the command it is: its prompt goes, as a turn of its own
  await waitFor('the recap turn', `__e2e.turns().filter((t) => t.role === 'user').length === 2`, 60000);
  await idle();
  const recap = await ev(`__e2e.t('recap_p') + '\\n\\n' + __e2e.t('recap_for', { what: 'the slow reply' })`);
  const sent = sentTexts();
  assert.equal(sent.at(-1), recap, JSON.stringify(sent.slice(-3)));
  assert.ok(!sent.some((s) => /\/auto-compact|\/recap/.test(s)), `no command went as typed: ${JSON.stringify(sent)}`);
  assert.ok(!(await ev('__e2e.turns()')).some((t) => /\/auto-compact|\/recap/.test(t.text)), 'nor shows as a message');
  assert.equal(await ev(`document.querySelectorAll('#view .composer .queued .q-item').length`), 0);
});

test('on the account a session at or past its threshold after a turn gets one /compact from the app, without loops', { skip, timeout: 120000 }, async () => {
  assert.ok(acSession, 'the session of the test before, at 10%');
  const compacts = () => sentTexts().filter((s) => s === '/compact').length;
  const before = compacts();
  assert.ok(await ev(`__e2e.type('e2e a big context please')`));
  // after the turn, the CLI's own /compact, asked for by the app
  for (let i = 0; i < 300 && compacts() === before; i++) await sleep(100);
  assert.equal(compacts(), before + 1, JSON.stringify(sentTexts().slice(-3)));
  await waitFor('the divider in place of a message', `[...document.querySelectorAll('#view .turn.user .compact-divider .lab')].some((l) => l.textContent === __e2e.t('compact_divider_auto'))`, 30000);
  await idle();
  assert.ok(!(await ev('__e2e.turns()')).some((t) => t.role === 'user' && t.text.trim() === '/compact'), 'no message of the person\'s says /compact');
  // still past the threshold right after it (the fixed part alone is bigger): said once, not compacted again
  assert.ok(await ev(`__e2e.type('e2e a big context again')`));
  const low = await ev(`__e2e.t('ac_too_low', { n: 10 })`);
  await waitFor('the note that the threshold is too low', `[...document.querySelectorAll('.toast')].some((t) => t.textContent.includes(${S(low)}))`, 30000);
  await idle();
  await sleep(1500);
  assert.equal(compacts(), before + 1, 'no second compaction');
  // nor without the session having grown
  await ev(`document.querySelectorAll('.toast').forEach((t) => t.remove())`);
  assert.ok(await ev(`__e2e.type('e2e a big context once more')`));
  await waitFor('the answer', `__e2e.turns().some((t) => t.text.includes('Account answer to e2e a big context once more.'))`);
  await idle();
  await sleep(1500);
  assert.equal(compacts(), before + 1, 'still one');
  assert.equal(await ev(`[...document.querySelectorAll('.toast')].filter((t) => t.textContent.includes(${S(low)})).length`), 0, 'said once');
});

test('screenshots of the failure cards, dark and in Turkish', { skip: skip || !process.env.CLAUDERUST_E2E_CARD_SHOTS, timeout: 90000 }, async () => {
  const shots = process.env.CLAUDERUST_E2E_CARD_SHOTS;
  fs.mkdirSync(shots, { recursive: true });
  const old = await ev(`__e2e.invoke('get_settings')`);
  await ev(`__e2e.invoke('save_settings', { patch: { language: 'tr', theme: 'system' } })`);
  try {
    await cdp.send('Page.reload', { ignoreCache: true });
    await sleep(500);
    await waitFor('the app to start', STARTED, 60000);
    await ev(PRELUDE);
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    for (const [name, kind] of [['safeguards', 'safeguards'], ['sign_in', 'cli_sign_in_expired'], ['usage', 'cli_usage_limit']]) {
      await ev(`__e2e.emit('navigate', { name: 'chat', params: { id: ${S(failed[name])} } })`);
      await waitFor(`the ${kind} card`, `__e2e.store.route.params?.id === ${S(failed[name])} && !!${card(kind)} && document.documentElement.dataset.theme === 'dark'`);
      assert.match(await ev(`${card(kind)}.innerText`), /[ğışöüç]/i, 'in Turkish');
      await ev(`${card(kind)}.querySelector('details')?.setAttribute('open', '')`);
      await ev(`${card(kind)}.scrollIntoView({ block: 'center' })`);
      await sleep(400);
      // the reply with its card, and some room around it
      const r = await ev(`(() => { const b = ${card(kind)}.closest('.turn').getBoundingClientRect(); return { x: Math.max(0, b.x - 16), y: Math.max(0, b.y - 16), width: b.width + 32, height: b.height + 32 }; })()`);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...r, scale: 1 } });
      fs.writeFileSync(path.join(shots, `${name}-dark-tr.png`), Buffer.from(shot.result.data, 'base64'));
    }
  } finally {
    await cdp.send('Emulation.setEmulatedMedia', { features: [] });
    await ev(`__e2e.invoke('save_settings', { patch: { language: ${S(old.language)}, theme: ${S(old.theme)} } })`);
    await cdp.send('Page.reload', { ignoreCache: true });
    await sleep(500);
    await waitFor('the app to start', STARTED, 60000);
    await ev(PRELUDE);
  }
});

test('no uncaught errors in the page', { skip }, () => {
  assert.deepEqual(cdp.exceptions, []);
});

// End-to-end test of /btw (btw.js, side_question.rs): a side question typed while a reply runs is answered on a card
// above the composer, from the conversation's context, while the reply goes on undisturbed; nothing of it is stored or
// sent later, and Close or Esc dismisses the card (Esc without stopping the reply). On the API engine against the mock
// API (mock_api.mjs `sides`), on the Claude account against the stand-in CLI (fake_claude.cjs: asked of the turn's
// CLI, of a chat's kept CLI, and of a CLI of its own for a Code session). Driven like smoke.test.mjs (see cdp.mjs).
// With CLAUDERUST_E2E_BTW_SHOTS set to a folder, a screenshot of the card during a reply (dark, Turkish) is saved there.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMock, sideQuestion } from './mock_api.mjs';
import { attach, PRELUDE, sleep } from './cdp.mjs';

const { cdp, skip } = await attach();
const ev = cdp ? cdp.ev : null;
const S = JSON.stringify;
let mock = null;
let dir = null;
let restore = null;
const made = [];
const folders = [];

/** What the page shows, for a failure's message. */
const SEEN = `JSON.stringify({ route: __e2e.store.route, card: document.querySelector('#view .btw-card')?.innerText || null, toasts: [...document.querySelectorAll('.toast')].map((t) => t.textContent),
  turns: __e2e.turns().map((t) => [t.role, t.streaming, t.text.slice(0, 40)]) })`;

async function waitFor(what, expr, ms = 20000) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < ms) {
    last = await ev(expr);
    if (last) return last;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}; last: ${S(last)}; the page: ${await ev(SEEN).catch((e) => e.message)}; the fake CLI's last lines: ${S(logLines().slice(-5))}`);
}

async function idle() {
  await waitFor('the turn to end', `!__e2e.running() && !__e2e.turns().some((t) => t.streaming)`, 40000);
  return ev('__e2e.turns()');
}

/** Every line the fake CLI logged. */
function logLines() {
  const log = dir && path.join(dir, 'log.jsonl');
  const text = log && fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
  return text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

const STARTED = `document.readyState === 'complete' && !!document.querySelector('#sidebar .nav') && !!document.querySelector('#view .composer, #view .chat-col')`;

/** Type `text` in the box and press `key` ({ key, ...modifiers }), as the person does. */
const press = (text, init = { key: 'Enter' }) => ev(`(() => {
  const ta = document.querySelector('#view .composer textarea');
  ta.focus();
  if (${S(text)} !== null) { ta.value = ${S(text)}; ta.dispatchEvent(new Event('input', { bubbles: true })); }
  ta.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...${S(init)} }));
  return true;
})()`);

/** The card: its question, its body's text, whether it is still answering, whether Copy works, where it is. */
const card = () => ev(`(() => {
  const c = document.querySelector('#view .btw-card');
  if (!c) return null;
  const slot = document.querySelector('#view .composer-slot');
  return { q: c.querySelector('.btw-q').textContent, body: c.querySelector('.btw-body').innerText, busy: c.querySelector('.btw-body').getAttribute('aria-busy') === 'true',
    copy: !c.querySelector('.btw-copy').disabled, aboveBox: c.nextElementSibling === slot, inBottom: !!c.closest('.chat-bottom'), role: c.getAttribute('role'), label: c.getAttribute('aria-label'),
    focusInBox: document.activeElement === document.querySelector('#view .composer textarea') };
})()`);

/** The conversation as stored: [role, its text] of each row. */
const stored = (id) => ev(`__e2e.invoke('get_conversation', { id: ${S(id)} }).then((d) => d.turns.map((t) => [t.role, t.role === 'user' ? (t.parts.find((p) => p.kind === 'user_text') || {}).text || '' : t.parts.filter((p) => p.kind === 'text').map((p) => p.text || p.html || '').join('')]))`);

/** Nothing of the typed command went anywhere but the card: no message, nothing queued or sent to the turn, the box empty. */
async function nothingSent(typed) {
  assert.equal(await ev(`document.querySelector('#view .composer textarea').value`), '', 'the box is empty');
  assert.equal(await ev(`document.querySelectorAll('#view .composer .queued .q-item, #view .steer-wait').length`), 0, 'neither queued nor sent to the turn');
  assert.ok(!(await ev('__e2e.turns()')).some((x) => x.text.includes(typed)), 'no message with the typed text');
}

async function reloadApp() {
  await cdp.send('Page.reload', { ignoreCache: true });
  await sleep(500);
  await waitFor('the app to start', STARTED, 60000);
  await ev(PRELUDE);
}

async function newChat(text) {
  await ev(`__e2e.emit('navigate', { name: 'new' })`);
  await waitFor('the new chat composer', `!!document.querySelector('#view .welcome .composer textarea')`);
  assert.ok(await ev(`__e2e.type(${S(text)})`), 'the send button is enabled');
  const id = await waitFor('an open conversation', `__e2e.store.route.name === 'chat' && __e2e.store.route.params.id`);
  made.push(id);
  return id;
}

before(async () => {
  if (skip) return;
  mock = await startMock();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clauderust-e2e-btw-'));
  fs.copyFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake_claude.cjs'), path.join(dir, 'fake.cjs'));
  const win = process.platform === 'win32';
  const program = path.join(dir, win ? 'claude.cmd' : 'claude');
  fs.writeFileSync(program, win ? '@ECHO off\r\nSET dp0=%~dp0\r\nnode "%dp0%\\fake.cjs" %*\r\n' : '#!/bin/sh\nexec node "$(dirname "$0")/fake.cjs" "$@"\n', { mode: 0o755 });
  await waitFor('the app to start', STARTED, 60000);
  await ev(PRELUDE);
  const settings = await ev(`__e2e.invoke('get_settings')`);
  const patch = { base_url: mock.url, chat_engine: 'api', claude_code_path: program, code_worktree: 'off', code_checkpoints: false, notifications: false, send_on_enter: true, prompt_suggestions: false, language: 'en', theme: 'dark' };
  const old = Object.fromEntries(Object.keys(patch).map((k) => [k, settings[k]]));
  restore = () => ev(`__e2e.invoke('save_settings', { patch: ${S(old)} })`);
  await ev(`__e2e.invoke('save_settings', { patch: ${S(patch)} })`);
  await reloadApp();
});

after(async () => {
  if (skip) return;
  try {
    await ev(PRELUDE);
    for (const id of made) await ev(`__e2e.invoke('delete_conversation', { id: ${S(id)} })`).catch(() => {});
    if (restore) await restore();
    await ev(`__e2e.emit('navigate', { name: 'new' })`);
  } finally {
    cdp.close();
    await mock.close();
    fs.rmSync(dir, { recursive: true, force: true });
    for (const f of folders) fs.rmSync(f, { recursive: true, force: true });
  }
});

test('API engine: /btw during a slow reply is answered on the card as it streams, and the reply goes on undisturbed', { skip, timeout: 120000 }, async () => {
  const id = await newChat('slow e2e api reply');
  await waitFor('the reply to stream', `__e2e.running() && /\\bw3\\b/.test(__e2e.turns().at(-1)?.text || '')`);
  const typed = '/btw what did I ask for?';
  await press(typed);
  await waitFor('the card', `!!document.querySelector('#view .btw-card')`, 5000);
  const first = await card();
  assert.equal(first.q, 'what did I ask for?');
  assert.ok(first.aboveBox && first.inBottom, 'above the composer, beside the transcript');
  assert.equal(first.role, 'region');
  assert.equal(first.label, 'Side question');
  assert.ok(first.focusInBox, 'the composer keeps the focus');
  await nothingSent(typed);
  // the answer as it streams, while the reply goes on
  const streaming = await waitFor('the answer streaming', `(() => { const b = document.querySelector('#view .btw-body'); return b && b.getAttribute('aria-busy') === 'true' && b.innerText.includes('Side answer to') ? b.innerText : null; })()`, 10000);
  assert.ok(!streaming.includes('goes on.'), 'not whole yet');
  const done = await waitFor('the whole answer', `(() => { const c = document.querySelector('#view .btw-card'); return c && !c.querySelector('.btw-copy').disabled ? c.innerText : null; })()`, 15000);
  assert.match(done, /Side answer to what did I ask for\?: the reply goes on\./);
  assert.ok(await ev(`!!document.querySelector('#view .btw-body strong')`), 'with the app\'s markdown');
  assert.ok(await ev('__e2e.running()'), 'the reply is still running');
  // asked once, from the conversation so far, beside the reply (which wasn't asked again)
  assert.equal(mock.sides.length, 1);
  const side = mock.sides[0];
  assert.equal(sideQuestion(side), 'what did I ask for?');
  assert.equal(side.messages[0].role, 'user');
  assert.ok(S(side.messages[0].content).includes('slow e2e api reply'), 'the conversation is its context');
  assert.ok(!S(side.messages).includes('w3 '), 'not the reply being written');
  assert.equal(mock.requests.length, 1, 'the reply\'s one request, not interrupted or repeated');
  await idle();
  const reply = (await ev('__e2e.turns()')).at(-1).text;
  assert.match(reply, /w399/, 'the reply streamed to its end');
  assert.equal(mock.aborted, 0);
  // stored: the person's message and the reply, nothing else
  assert.deepEqual((await stored(id)).map(([role, text]) => [role, role === 'user' ? text : text.includes('w399')]), [['user', 'slow e2e api reply'], ['assistant', true]]);
  // its cost is the conversation's: the reply's usage (10 in, 5 out) and the side question's (10 in, 9 out)
  await waitFor('the side question\'s usage counted', `__e2e.invoke('usage_stats', { conversationId: ${S(id)} }).then((u) => u.output_tokens === 14 && u.input_tokens === 20)`, 10000);
  // the next request doesn't have it
  assert.ok(await ev(`__e2e.type('e2e after btw')`));
  await waitFor('the next answer', `__e2e.turns().some((t) => t.role === 'assistant' && t.text.includes('to e2e after btw'))`, 20000);
  await idle();
  const next = mock.requests.at(-1);
  assert.ok(S(next.messages).includes('e2e after btw'));
  assert.ok(!S(next).includes('what did I ask for') && !S(next).includes('Side answer') && !S(next).includes('side question'), 'the next turn doesn\'t know it happened');
  // Close
  assert.ok(await card(), 'the card stays until closed');
  await ev(`document.querySelector('#view .btw-card .btw-close').click()`);
  assert.equal(await card(), null);
});

test('API engine: Esc closes the card without stopping the reply, and a new /btw replaces the card', { skip, timeout: 120000 }, async () => {
  assert.ok(await ev(`__e2e.type('slow second reply')`));
  await waitFor('the reply to stream', `__e2e.running() && /\\bw3\\b/.test(__e2e.turns().at(-1)?.text || '')`);
  await press('/btw first one');
  await waitFor('the card', `document.querySelector('#view .btw-card .btw-q')?.textContent === 'first one'`, 5000);
  await press('/btw second one');
  await waitFor('the new card', `document.querySelector('#view .btw-card .btw-q')?.textContent === 'second one'`, 5000);
  assert.equal(await ev(`document.querySelectorAll('#view .btw-card').length`), 1, 'one card');
  await waitFor('its answer', `document.querySelector('#view .btw-card .btw-body')?.innerText.includes('Side answer to second one')`, 15000);
  // the earlier side question of this visit goes with it (Claude Code's history)
  const second = mock.sides.find((b) => sideQuestion(b) === 'second one');
  assert.ok(S(second.messages).includes('what did I ask for?') && S(second.messages).includes('Side answer to what did I ask for?'), 'the first exchange is its history');
  assert.ok(!S(second.messages).includes('first one'), 'not the one replaced before it answered');
  await press(null, { key: 'Escape' });
  await waitFor('the card to go', `!document.querySelector('#view .btw-card')`, 3000);
  assert.ok(await ev('__e2e.running()'), 'Esc closed the card, not the reply');
  await idle();
  assert.match((await ev('__e2e.turns()')).at(-1).text, /w399/);
  await nothingSent('/btw second one');
});

test('/btw with no question says what it takes and keeps it in the box', { skip, timeout: 30000 }, async () => {
  // (as picked from the "/" menu: the command and a space)
  await press('/btw ');
  await waitFor('the hint', `[...document.querySelectorAll('.toast')].some((t) => t.textContent === __e2e.t('btw_usage'))`, 5000);
  assert.equal(await ev(`document.querySelector('#view .composer textarea').value`), '/btw ');
  assert.equal(await ev(`!!document.querySelector('#view .btw-card')`), false);
  await ev(`(() => { const ta = document.querySelector('#view .composer textarea'); ta.value = ''; ta.dispatchEvent(new Event('input', { bubbles: true })); })()`);
});

test('Claude account, chat: asked of the turn\'s own CLI while it answers, then of the chat\'s kept CLI', { skip, timeout: 120000 }, async () => {
  await ev(`__e2e.invoke('save_settings', { patch: { chat_engine: 'claude-code' } })`);
  const id = await newChat('slow e2e account reply');
  await waitFor('the reply to stream', `__e2e.running() && /\\bw3\\b/.test(__e2e.turns().at(-1)?.text || '')`, 30000);
  const turnPid = logLines().filter((l) => l.said === 'slow e2e account reply').at(-1)?.pid;
  const typed = '/btw what did I ask?';
  await press(typed);
  await waitFor('the card, answering', `document.querySelector('#view .btw-card .btw-body')?.getAttribute('aria-busy') === 'true'`, 5000);
  assert.match((await card()).body, /Answering/);
  await nothingSent(typed);
  const done = await waitFor('the answer', `(() => { const c = document.querySelector('#view .btw-card'); return c && !c.querySelector('.btw-copy').disabled ? c.querySelector('.btw-body').innerText : null; })()`, 15000);
  assert.equal(done.trim(), 'Side answer from the CLI to what did I ask?.');
  assert.ok(await ev('__e2e.running()'), 'the reply goes on');
  const asked = logLines().filter((l) => l.side_question);
  assert.equal(asked.length, 1);
  assert.deepEqual([asked[0].pid, asked[0].busy, asked[0].persists, asked[0].side_question], [turnPid, true, true, 'what did I ask?'], 'Claude Code\'s own side question, put to the CLI of the running turn');
  await idle();
  assert.match((await ev('__e2e.turns()')).at(-1).text, /w149/, 'the reply streamed to its end');
  assert.deepEqual((await stored(id)).map(([role]) => role), ['user', 'assistant']);
  // idle now: the chat's kept CLI answers the next one, with the first as its history
  await press('/btw and the second?');
  await waitFor('the second answer', `document.querySelector('#view .btw-card .btw-body')?.innerText.includes('Side answer from the CLI to and the second?.')`, 15000);
  const kept = logLines().filter((l) => l.side_question).at(-1);
  assert.deepEqual([kept.pid, kept.busy, kept.persists], [turnPid, false, true], 'the kept CLI, between turns');
  assert.deepEqual(kept.history, [{ question: 'what did I ask?', response: 'Side answer from the CLI to what did I ask?.' }]);
  // the next turn never hears of it, and no turn ever had the command
  assert.ok(await ev(`__e2e.type('e2e account after btw')`));
  await waitFor('the next answer', `__e2e.turns().some((t) => t.role === 'assistant' && t.text.includes('Account answer to e2e account after btw'))`, 20000);
  await idle();
  assert.deepEqual(logLines().filter((l) => 'said' in l).map((l) => l.said), ['slow e2e account reply', 'e2e account after btw']);
  await ev(`document.querySelector('#view .btw-card .btw-close').click()`);
  assert.equal(await card(), null);
});

test('Claude account, Code session: a CLI of its own answers, keeps nothing, and its cost is the session\'s', { skip, timeout: 120000 }, async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'clauderust-e2e-btw-code-'));
  folders.push(cwd);
  const conv = await ev(`__e2e.invoke('create_conversation', { req: { kind: 'code', cwd: ${S(cwd)}, options: { engine: 'claude-code', worktree: false, permission_mode: 'default' } } })`);
  made.push(conv.id);
  await ev(`__e2e.emit('navigate', { name: 'chat', params: { id: ${S(conv.id)} } })`);
  await waitFor('the session', `__e2e.store.route.params?.id === ${S(conv.id)} && !!document.querySelector('#view .composer textarea')`);
  await sleep(300);
  assert.ok(await ev(`__e2e.type('e2e code hello')`));
  await waitFor('the answer', `__e2e.turns().some((t) => t.role === 'assistant' && t.text.includes('in pieces.'))`, 30000);
  await idle();
  const cost = () => ev(`__e2e.invoke('usage_stats', { conversationId: ${S(conv.id)} }).then((u) => Math.round(u.cost_usd * 1e6) / 1e6)`);
  assert.equal(await cost(), 0.001, 'the turn\'s');
  const turnPid = logLines().filter((l) => l.said === 'e2e code hello').at(-1)?.pid;
  await press('/btw which file?');
  await waitFor('the answer', `document.querySelector('#view .btw-card .btw-body')?.innerText.includes('Side answer from the CLI to which file?.')`, 30000);
  const asked = logLines().filter((l) => l.side_question).at(-1);
  assert.notEqual(asked.pid, turnPid, 'a CLI of its own (the turn\'s has ended)');
  assert.deepEqual([asked.persists, asked.resumed, asked.busy, asked.side_question], [false, true, false, 'which file?'], 'it keeps nothing (--no-session-persistence) and resumes the session');
  const argv = logLines().find((l) => l.pid === asked.pid && l.argv).argv;
  assert.equal(argv[argv.indexOf('--resume') + 1], `e2e-${turnPid}`, 'the session where the conversation is, as its next turn would resume it');
  await waitFor('its cost added', `__e2e.invoke('usage_stats', { conversationId: ${S(conv.id)} }).then((u) => Math.abs(u.cost_usd - 0.003) < 1e-9)`, 10000);
  assert.deepEqual((await stored(conv.id)).map(([role]) => role), ['user', 'assistant']);
  await press(null, { key: 'Escape' });
  await waitFor('the card to go', `!document.querySelector('#view .btw-card')`, 3000);
});

test('the card is gone when the conversation is left, and /btw is refused before there is one', { skip, timeout: 60000 }, async () => {
  await ev(`__e2e.invoke('save_settings', { patch: { chat_engine: 'api' } })`);
  const id = await newChat('e2e leave');
  await idle();
  await press('/btw still here?');
  await waitFor('the card', `!!document.querySelector('#view .btw-card')`, 5000);
  await ev(`__e2e.emit('navigate', { name: 'new' })`);
  await waitFor('the new chat composer', `!!document.querySelector('#view .welcome .composer textarea')`);
  assert.equal(await ev(`!!document.querySelector('.btw-card')`), false);
  await press('/btw anything?');
  await waitFor('the reason', `[...document.querySelectorAll('.toast')].some((t) => t.textContent === __e2e.t('cmd_needs_session', { cmd: '/btw' }))`, 5000);
  assert.equal(await ev(`document.querySelector('#view .composer textarea').value`), '/btw anything?', 'kept');
  await ev(`__e2e.emit('navigate', { name: 'chat', params: { id: ${S(id)} } })`);
  await waitFor('the chat', `__e2e.store.route.params?.id === ${S(id)} && !!document.querySelector('#view .composer textarea')`);
  assert.equal(await ev(`!!document.querySelector('#view .btw-card')`), false, 'not back when the chat is opened again');
});

test('screenshot of the card during a reply, dark, in Turkish', { skip: skip || !process.env.CLAUDERUST_E2E_BTW_SHOTS, timeout: 120000 }, async () => {
  const shots = process.env.CLAUDERUST_E2E_BTW_SHOTS;
  fs.mkdirSync(shots, { recursive: true });
  await ev(`__e2e.invoke('save_settings', { patch: { language: 'tr', theme: 'dark', chat_engine: 'api' } })`);
  try {
    await reloadApp();
    await newChat('slow bir yanıt yaz');
    await waitFor('the reply to stream', `__e2e.running() && /\\bw40\\b/.test(__e2e.turns().at(-1)?.text || '')`, 30000);
    await press('/btw Az önce neyi istemiştim?');
    await waitFor('the answer', `(() => { const c = document.querySelector('#view .btw-card'); return c && !c.querySelector('.btw-copy').disabled; })()`, 20000);
    assert.ok(await ev('__e2e.running()'), 'during the reply');
    assert.match((await card()).body, /Side answer to Az önce/);
    assert.equal(await ev(`document.querySelector('#view .btw-card').getAttribute('aria-label')`), 'Yan soru');
    await sleep(300);
    const clip = await ev(`(() => { const r = document.querySelector('#view').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`);
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 1 } });
    fs.writeFileSync(path.join(shots, 'btw-card-dark-tr.png'), Buffer.from(shot.result.data, 'base64'));
    await press(null, { key: 'Escape' });
    await idle();
  } finally {
    await ev(`__e2e.invoke('save_settings', { patch: { language: 'en', theme: 'dark' } })`);
    await reloadApp();
  }
});

test('no uncaught errors in the page', { skip }, () => {
  assert.deepEqual(cdp.exceptions, []);
});

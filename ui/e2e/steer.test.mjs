// End-to-end test of the three ways to send while Claude works, on the API engine (a built-in Code session against
// the mock API, mock_api.mjs "slow steps" / "slow short"): Enter sends to the running agent, whose next step sees the
// message; Shift+Enter queues; Ctrl+Alt+Enter forks the conversation and sends there; a command of the app typed
// with Enter stays the app's. The account engine's side is in account.test.mjs. Driven like smoke.test.mjs.
// With CLAUDERUST_E2E_STEER_SHOTS set to a folder, screenshots of the key hint and of a message waiting to be taken
// (dark, Turkish) are saved there.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMock } from './mock_api.mjs';
import { attach, cannotRun, PRELUDE, sleep } from './cdp.mjs';

const { cdp, skip } = await attach();
const ev = cdp ? cdp.ev : null;
const S = JSON.stringify;
let mock = null;
let restore = null;
let dir = null;
let session = null;
const made = [];

/** What the page shows of the open conversation, for a failure's message. */
const SEEN = `JSON.stringify({ route: __e2e.store.route, composers: document.querySelectorAll('#view .composer').length,
  buttons: [...document.querySelectorAll('#view .composer [data-act=send]')].map((b) => b.className), toasts: [...document.querySelectorAll('.toast')].map((t) => t.textContent),
  turns: __e2e.turns().map((t) => [t.role, t.streaming, t.text.slice(0, 40)]), waiting: document.querySelectorAll('#view .steer-wait').length })`;

async function waitFor(what, expr, ms = 20000) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < ms) {
    last = await ev(expr);
    if (last) return last;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}; last: ${S(last)}; the page: ${await ev(SEEN).catch((e) => e.message)}`);
}

/** The open conversation as stored: [role, id, parent, text] of each row of its turns. */
const stored = (id) => ev(`__e2e.invoke('get_conversation', { id: ${S(id)} }).then((d) => d.turns.map((t) => [t.role, String(t.id).slice(0, 8), String(t.parent_id || '').slice(0, 8), (t.parts.find((p) => p.kind === 'user_text') || {}).text || '']))`);

async function idle() {
  await waitFor('the turn to end', `!__e2e.running() && !__e2e.turns().some((t) => t.streaming) && !document.querySelector('#view .composer [data-act=send].steer')`, 30000);
  return ev('__e2e.turns()');
}

/** Type `text` in the box and press Enter with `mods` ({ shiftKey, ctrlKey, altKey }), as the person does. */
const press = (text, mods = {}) => ev(`(() => {
  const ta = document.querySelector('#view .composer textarea');
  ta.focus();
  ta.value = ${S(text)};
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...${S(mods)} }));
  return true;
})()`);

/** Wait for the reply to stream its first words: the agent is working. */
const working = () => waitFor('the reply to stream', `__e2e.running() && /\\b[sw]3\\b/.test(__e2e.turns().at(-1)?.text || '')`);

/** The text blocks of the person in a request's last message (beside a tool's result, or alone). */
const lastSaid = (body) => {
  const m = body.messages.at(-1);
  return m.role !== 'user' ? [] : (typeof m.content === 'string' ? [m.content] : m.content.filter((b) => b.type === 'text' && !b.text.startsWith('<')).map((b) => b.text));
};
const said = (text) => mock.requests.filter((b) => lastSaid(b).includes(text));

before(async () => {
  if (skip) return;
  mock = await startMock();
  await ev(PRELUDE);
  const settings = await ev(`__e2e.invoke('get_settings')`);
  const patch = { base_url: mock.url, chat_engine: 'api', code_engine: 'builtin', code_worktree: 'off', code_checkpoints: false, notifications: false, send_on_enter: true, prompt_suggestions: false };
  const old = Object.fromEntries(Object.keys(patch).map((k) => [k, settings[k]]));
  restore = () => ev(`__e2e.invoke('save_settings', { patch: ${S(old)} })`);
  await ev(`__e2e.invoke('save_settings', { patch: ${S(patch)} })`);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clauderust-e2e-steer-'));
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello from a\n');
  mock.cwd = dir;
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
  }
});

/** Open the session (unless it is: opened again, what is typed meanwhile goes to the view being replaced). */
async function openSession() {
  if ((await ev(`__e2e.store.route.params?.id || null`)) !== session) await ev(`__e2e.emit('navigate', { name: 'chat', params: { id: ${S(session)} } })`);
  await waitFor('the session', `__e2e.store.route.params?.id === ${S(session)} && document.querySelector('#view .topbar .code-topinfo')?.textContent === ${S(path.basename(dir))} && !!document.querySelector('#view .composer textarea') && __e2e.turns().length > 0`);
  // (a view a reload restores is drawn by then, and nothing replaces it)
  await sleep(300);
}

test('while a reply runs, Enter sends to the agent now: shown as waiting, then where its next step took it', { skip, timeout: 90000 }, async (t) => {
  const conv = await ev(`__e2e.invoke('create_conversation', { req: { kind: 'code', cwd: ${S(dir)}, options: { engine: 'builtin', worktree: false, permission_mode: 'default' } } })`);
  made.push(conv.id);
  session = conv.id;
  const hooks = await ev(`__e2e.invoke('hooks_info', { conversationId: ${S(conv.id)} })`);
  if (hooks.active.length) return cannotRun(t, `the dev copy would run ${hooks.active.length} hook(s) from your Claude Code settings; start it with CLAUDE_CONFIG_DIR on an empty folder (npm run e2e does)`);
  await ev(`__e2e.emit('navigate', { name: 'chat', params: { id: ${S(session)} } })`);
  await waitFor('the session', `__e2e.store.route.params?.id === ${S(session)} && document.querySelector('#view .topbar .code-topinfo')?.textContent === ${S(path.basename(dir))} && !!document.querySelector('#view .composer textarea')`);
  assert.ok(await ev(`__e2e.type('slow steps please')`));
  await working();
  // the keys, by the box, and the send button's tooltip says the same
  const hint = await ev(`__e2e.t('steer_keys', { now: 'Enter', queue: 'Shift+Enter', fork: 'Ctrl+Alt+Enter', newline: 'Alt+Enter' })`);
  assert.equal(await ev(`document.querySelector('#view .composer .composer-note').textContent`), hint);
  await press('e2e steer note');
  await waitFor('the message, waiting to be taken', `[...document.querySelectorAll('#view .steer-col .steer-wait')].some((el) => el.innerText.includes('e2e steer note') && el.innerText.includes(__e2e.t('steer_waiting')))`, 5000);
  assert.ok(await ev('__e2e.running()'), 'the turn goes on');
  await waitFor('the next step', `__e2e.turns().some((t) => t.text.includes('Next step saw: e2e steer note.'))`, 30000);
  const turns = await idle();
  assert.equal(await ev(`document.querySelectorAll('#view .steer-wait').length`), 0, 'no copy left waiting');
  // stored after the read's result, its answer after it (the view of a first message can miss that message itself
  // until the conversation is opened again: the post-send reload racing the reply's first event, not this feature)
  const rows = await stored(conv.id);
  assert.deepEqual(rows.map(([role, , , text]) => `${role}:${text}`), ['user:slow steps please', 'assistant:', 'user:e2e steer note', 'assistant:'], S(rows));
  assert.notEqual(rows[2][2], rows[0][1], 'it follows the step\'s rows, not the first message');
  const at = turns.findIndex((x) => x.role === 'user' && x.text.includes('e2e steer note'));
  assert.match(turns[at + 1].text, /Next step saw: e2e steer note\./, 'its answer follows it');
  // it went once, beside the read's result, before the next request
  const steered = said('e2e steer note');
  assert.equal(steered.length, 1, 'sent once');
  assert.ok(steered[0].messages.at(-1).content.some((b) => b.type === 'tool_result'), 'beside the tool\'s result');
});

test('Shift+Enter queues: the agent doesn\'t see it, and it goes when the turn ends', { skip, timeout: 90000 }, async () => {
  assert.ok(session, 'the session of the test before');
  assert.ok(await ev(`__e2e.type('slow steps again')`));
  await working();
  await press('e2e queued note', { shiftKey: true });
  await waitFor('it in the queue', `[...document.querySelectorAll('#view .composer .queued .q-item')].some((q) => q.textContent.includes('e2e queued note'))`, 5000);
  assert.equal(await ev(`document.querySelectorAll('#view .steer-wait').length`), 0, 'not sent to the agent');
  await waitFor('the step that saw nothing', `__e2e.turns().some((t) => t.text.includes('Next step saw: nothing.'))`, 30000);
  await waitFor('the queued message\'s answer', `__e2e.turns().some((t) => t.role === 'assistant' && t.text.includes('to e2e queued note'))`, 30000);
  await idle();
  assert.equal(said('e2e queued note').length, 1);
  assert.ok(!said('e2e queued note')[0].messages.at(-1).content.some((b) => b.type === 'tool_result'), 'a turn of its own');
});

test('Enter after the agent\'s last step: the message is the next turn, at once, and goes once', { skip, timeout: 90000 }, async () => {
  assert.ok(await ev(`__e2e.type('slow short please')`));
  await working();
  await press('e2e late note');
  await waitFor('its answer', `__e2e.turns().some((t) => t.role === 'assistant' && t.text.includes('to e2e late note'))`, 30000);
  const turns = await idle();
  assert.equal(said('e2e late note').length, 1, 'sent once');
  const at = turns.findIndex((x) => x.role === 'user' && x.text.includes('e2e late note'));
  assert.match(turns[at - 1].text, /w19/, 'after the reply it came during');
});

test('a command of the app typed with Enter during a reply is the app\'s: it waits, and is never sent as typed', { skip, timeout: 90000 }, async () => {
  assert.ok(await ev(`__e2e.type('slow short for the command')`));
  await working();
  await press('/recap the reply');
  await waitFor('it to wait', `[...document.querySelectorAll('.toast')].some((t) => t.textContent.includes(__e2e.t('cmd_waits', { cmd: '/recap' })))`, 5000);
  assert.equal(await ev(`document.querySelectorAll('#view .steer-wait').length`), 0, 'not sent to the agent');
  const recap = await ev(`__e2e.t('recap_p')`);
  await waitFor('the recap turn', `__e2e.turns().filter((t) => t.role === 'user').some((t) => t.text.includes(${S(recap.slice(0, 30))}))`, 30000);
  await idle();
  assert.ok(!mock.requests.some((b) => b.messages.some((m) => JSON.stringify(m.content).includes('/recap'))), 'no request has it as typed');
});

test('a message sent to the agent can be edited and retried like any other, and shows after a reload', { skip, timeout: 90000 }, async () => {
  const steerTurn = `[...document.querySelectorAll('#view .turn.user')].find((el) => el.innerText.includes('e2e steer note'))`;
  const steerId = await waitFor('the message', `${steerTurn}?.dataset.id`);
  // a reload asked for just before the edit whose answer comes after the edit's (get_conversation calls run side by
  // side; a turn's end reloads too): what it brings was stored before the edit, and must not take the view back
  await ev(`(() => {
    const f = window.fetch;
    window.__e2eHeld = 1;
    window.fetch = function (u, o) {
      const p = f.call(this, u, o);
      if (!(String(u).endsWith('/get_conversation') && window.__e2eHeld === 1)) return p;
      window.__e2eHeld = 2;
      return p.then((r) => new Promise((ok) => setTimeout(() => { ok(r); setTimeout(() => { window.__e2eHeld = 3; window.fetch = f; }, 100); }, 2500)));
    };
    import('./js/chat.js').then((m) => m.reload());
    return true;
  })()`);
  await waitFor('the reload to be asked for', `window.__e2eHeld === 2`, 5000);
  // edited where it is seen (a turn far above the view is parked: drawn again when scrolled to)
  await ev(`document.querySelector(${S(`#view .turn[data-id="${steerId}"]`)}).scrollIntoView({ block: 'center' })`);
  await waitFor('the message in view', `!!${steerTurn} && !!__e2e.action(${steerTurn}, __e2e.t('edit'))`);
  await ev(`__e2e.action(${steerTurn}, __e2e.t('edit')).click()`);
  await waitFor('the edit box', `!!document.querySelector('#view .edit-box textarea')`);
  await ev(`(() => { document.querySelector('#view .edit-box textarea').value = 'e2e steer edited'; document.querySelector('#view .edit-box [data-a=save]').click(); })()`);
  await waitFor('the reply to the edit', `__e2e.turns().some((t) => t.text.includes('Next step saw: e2e steer edited.'))`, 30000);
  await idle();
  await waitFor('the older answer', `window.__e2eHeld === 3`, 10000);
  assert.ok(await ev(`__e2e.turns().some((t) => t.text.includes('Next step saw: e2e steer edited.'))`), `the edit's branch stays: ${await ev(SEEN)}`);
  const edited = `[...document.querySelectorAll('#view .turn.user')].find((el) => el.innerText.includes('e2e steer edited'))`;
  assert.equal(await ev(`${edited}.querySelector('.branch-nav .count').textContent.replace(/\\s/g, '')`), '2/2', 'a second version of it');
  // the reply to it, again
  const reply = `${edited}.nextElementSibling`;
  await ev(`__e2e.action(${reply}, __e2e.t('retry')).click()`);
  await waitFor('the retried reply', `${edited}.nextElementSibling?.querySelector('.branch-nav .count')?.textContent.replace(/\\s/g, '') === '2/2'`, 30000);
  await idle();
  assert.equal(said('e2e steer edited').length, 2, 'the edit, and its retry');
  // the page drawn anew from what is stored
  await cdp.send('Page.reload', { ignoreCache: true });
  await sleep(500);
  await waitFor('the app to start', `document.readyState === 'complete' && !!document.querySelector('#sidebar .nav')`, 60000);
  await ev(PRELUDE);
  await openSession();
  const turns = await ev('__e2e.turns()');
  const at = turns.findIndex((x) => x.role === 'user' && x.text.includes('e2e steer edited'));
  assert.ok(at > 0 && turns[at + 1].text.includes('Next step saw: e2e steer edited.'), JSON.stringify(turns.map((x) => x.text.slice(0, 40))));
});

test('Ctrl+Alt+Enter forks: the fork holds the earlier messages and the new one, and the original finishes its reply', { skip, timeout: 90000 }, async () => {
  await openSession();
  assert.ok(await ev(`__e2e.type('slow steps for the fork')`));
  await working();
  await press('e2e fork note', { ctrlKey: true, altKey: true });
  const fork = await waitFor('the fork to open', `__e2e.store.route.name === 'chat' && __e2e.store.route.params.id !== ${S(session)} && __e2e.store.route.params.id`);
  made.push(fork);
  await waitFor('the fork\'s answer', `__e2e.turns().some((t) => t.role === 'assistant' && t.text.includes('Next step saw: nothing.')) && !__e2e.running()`, 30000);
  const forkTurns = (await ev('__e2e.turns()')).filter((x) => x.role === 'user').map((x) => x.text.split('\n')[0]);
  assert.deepEqual(forkTurns.slice(0, 2), ['slow steps please', 'e2e steer edited'], 'the earlier messages');
  assert.deepEqual(forkTurns.slice(-2), ['slow steps for the fork', 'e2e fork note'], 'the message the original was answering, then the new one');
  const meta = await ev(`__e2e.invoke('conversation_meta', { id: ${S(fork)} })`);
  assert.ok(meta.title.endsWith('(fork)') && !meta.parent_id, 'a copy as /branch makes, not a started session');
  // the original goes on, untouched by the fork
  const orig = await waitFor('the original to finish', `__e2e.invoke('get_conversation', { id: ${S(session)} }).then((d) => !d.running && d)`, 30000);
  const text = JSON.stringify(orig.turns);
  assert.ok(text.includes('Next step saw: nothing.') && !text.includes('e2e fork note'), 'its reply, without the fork\'s message');
});

test('screenshots of the key hint and of a message waiting to be taken, dark and in Turkish', { skip: skip || !process.env.CLAUDERUST_E2E_STEER_SHOTS, timeout: 90000 }, async () => {
  const shots = process.env.CLAUDERUST_E2E_STEER_SHOTS;
  fs.mkdirSync(shots, { recursive: true });
  const old = await ev(`__e2e.invoke('get_settings')`);
  await ev(`__e2e.invoke('save_settings', { patch: { language: 'tr', theme: 'system' } })`);
  try {
    await cdp.send('Page.reload', { ignoreCache: true });
    await sleep(500);
    await waitFor('the app to start', `document.readyState === 'complete' && !!document.querySelector('#sidebar .nav')`, 60000);
    await ev(PRELUDE);
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await openSession();
    await waitFor('the dark theme', `document.documentElement.dataset.theme === 'dark'`);
    assert.ok(await ev(`__e2e.type('slow steps for the pictures')`));
    await working();
    const box = `(() => { const b = document.querySelector('#view .chat-bottom .inner').getBoundingClientRect(); return { x: b.x, y: b.y - 8, width: b.width, height: b.height + 8 }; })()`;
    assert.match(await ev(`document.querySelector('#view .composer .composer-note').textContent`), /şimdi gönder/);
    let shot = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...(await ev(box)), scale: 1 } });
    fs.writeFileSync(path.join(shots, 'composer-keys-dark-tr.png'), Buffer.from(shot.result.data, 'base64'));
    await press('e2e bekleyen not');
    await waitFor('the waiting message', `!!document.querySelector('#view .steer-wait')`, 5000);
    const r = await ev(`(() => { const b = document.querySelector('#view .steer-wait').getBoundingClientRect(); const c = document.querySelector('#view .chat-col').getBoundingClientRect(); return { x: c.x, y: Math.max(0, b.y - 140), width: c.width, height: b.height + 156 }; })()`);
    shot = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...r, scale: 1 } });
    fs.writeFileSync(path.join(shots, 'message-waiting-dark-tr.png'), Buffer.from(shot.result.data, 'base64'));
    await idle();
  } finally {
    await cdp.send('Emulation.setEmulatedMedia', { features: [] });
    await ev(`__e2e.invoke('save_settings', { patch: { language: ${S(old.language)}, theme: ${S(old.theme)} } })`);
    await cdp.send('Page.reload', { ignoreCache: true });
    await sleep(500);
    await waitFor('the app to start', `document.readyState === 'complete' && !!document.querySelector('#sidebar .nav')`, 60000);
    await ev(PRELUDE);
  }
});

test('no uncaught errors in the page', { skip }, () => {
  assert.deepEqual(cdp.exceptions, []);
});

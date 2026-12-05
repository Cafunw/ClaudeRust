// End-to-end tests of the suggested next message after a reply (ui/js/prompt_suggest.js, prompt_suggest.rs), in a
// running dev copy (see cdp.mjs): ghost text in the empty composer that Tab puts in the box without sending, which
// typing dismisses; none asked for with the setting off or after a Stop; on the Claude account the CLI's own
// (fake_claude.cjs with --prompt-suggestions). The API base URL points at a mock in this process, and the Claude
// Code path at the stand-in CLI; both are restored afterwards. CLAUDERUST_E2E_SUGGEST_SHOTS set to a folder also
// saves the composer with a suggestion showing, dark and in Turkish.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMock, SUGGESTION, TR_SUGGESTION } from './mock_api.mjs';
import { attach, PRELUDE, sleep } from './cdp.mjs';

const { cdp, skip } = await attach();
const ev = cdp ? cdp.ev : null;
const S = JSON.stringify;
let mock = null;
let dir = null;
let restore = null;
const made = [];

async function waitFor(what, expr, ms = 20000) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < ms) {
    last = await ev(expr);
    if (last) return last;
    await sleep(50);
  }
  throw new Error(`timed out waiting for ${what}; last: ${JSON.stringify(last)}`);
}

const idle = () => waitFor('the turn to end', `!__e2e.running() && !__e2e.turns().some((t) => t.streaming)`, 40000);
const STARTED = `document.readyState === 'complete' && !!document.querySelector('#sidebar .nav') && !!document.querySelector('#view .composer, #view .chat-col')`;

// the open conversation's composer, and the suggestion it shows ('' when none)
const TA = `document.querySelector('#view .chat-bottom .composer textarea')`;
const GHOST = `document.querySelector('#view .chat-bottom .ghost-suggest')`;
const SHOWN = `(${GHOST} && !${GHOST}.hidden ? ${GHOST}.querySelector('.gs-text').textContent : '')`;
/** A Tab keydown in the box: whether the composer took it (a Tab it leaves alone moves the focus). */
const TAB = `(() => { const e = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }); ${TA}.dispatchEvent(e); return e.defaultPrevented; })()`;
const typeInBox = (text) => ev(`(() => { const ta = ${TA}; ta.value = ${S(text)}; ta.dispatchEvent(new Event('input', { bubbles: true })); })()`);

/** The stand-in CLI's log lines, and its turns' starts. */
function logLines() {
  const log = dir && path.join(dir, 'log.jsonl');
  const text = log && fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
  return text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
}
const turnRuns = () => logLines().filter((l) => l.argv && l.argv.includes('--system-prompt-file'));

async function newChat(text) {
  await ev(`__e2e.emit('navigate', { name: 'new' })`);
  await waitFor('the new chat composer', `!!document.querySelector('#view .welcome .composer textarea')`);
  assert.ok(await ev(`__e2e.type(${S(text)})`), 'the send button is enabled');
  const id = await waitFor('an open conversation', `__e2e.store.route.name === 'chat' && __e2e.store.route.params.id`);
  made.push(id);
  await waitFor('its composer', `!!${TA}`);
  return id;
}

/** Settings → Features → the suggestion switch, as the page saves it. */
async function setSuggestions(on) {
  await ev(`__e2e.emit('save-settings', { prompt_suggestions: ${on} })`);
  await waitFor('the setting', `__e2e.store.settings.prompt_suggestions === ${on}`);
}

async function reloadApp() {
  await cdp.send('Page.reload', { ignoreCache: true });
  await sleep(500);
  await waitFor('the app to start', STARTED, 60000);
  await ev(PRELUDE);
}

before(async () => {
  if (skip) return;
  mock = await startMock();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clauderust-e2e-suggest-'));
  fs.copyFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake_claude.cjs'), path.join(dir, 'fake.cjs'));
  const win = process.platform === 'win32';
  const program = path.join(dir, win ? 'claude.cmd' : 'claude');
  fs.writeFileSync(program, win ? '@ECHO off\r\nSET dp0=%~dp0\r\nnode "%dp0%\\fake.cjs" %*\r\n' : '#!/bin/sh\nexec node "$(dirname "$0")/fake.cjs" "$@"\n', { mode: 0o755 });
  await waitFor('the app to start', STARTED, 60000);
  await ev(PRELUDE);
  const settings = await ev(`__e2e.invoke('get_settings')`);
  const patch = { base_url: mock.url, chat_engine: 'api', claude_code_path: program, notifications: false, prompt_suggestions: true };
  const old = Object.fromEntries(Object.keys(patch).map((k) => [k, settings[k]]));
  restore = () => ev(`__e2e.invoke('save_settings', { patch: ${S(old)} })`);
  await ev(`__e2e.invoke('save_settings', { patch: ${S(patch)} })`);
  await reloadApp();
});

after(async () => {
  if (skip) return;
  try {
    await ev(PRELUDE);
    await cdp.send('Emulation.clearDeviceMetricsOverride');
    await cdp.send('Emulation.setEmulatedMedia', { features: [] });
    for (const id of made) await ev(`__e2e.invoke('delete_conversation', { id: ${S(id)} })`).catch(() => {});
    if (restore) await restore();
    await reloadApp();
  } finally {
    cdp.close();
    await mock.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('after a reply a suggested next message shows in the empty box, and Tab puts it there without sending', { skip, timeout: 60000 }, async () => {
  const asked = mock.suggestions.length;
  await newChat('e2e suggest hello');
  await idle();
  await waitFor('the suggestion', `${SHOWN} === ${S(SUGGESTION)}`);
  assert.equal(mock.suggestions.length, asked + 1, 'one request after the reply');
  const prompt = mock.suggestions.at(-1).messages[0].content;
  assert.match(prompt, /^<user>\ne2e suggest hello\n<\/user>\n\n<assistant>\nAnswer \d+ to e2e suggest hello\./, 'the last exchange');
  // muted in the empty box, in place of the placeholder, and said to a screen reader without taking the focus
  assert.equal(await ev(`${TA}.value`), '');
  assert.equal(await ev(`${TA}.placeholder`), '');
  assert.equal(await ev(`getComputedStyle(${GHOST}.querySelector('.gs-text')).color !== getComputedStyle(${TA}).color`), true, 'muted, not the colour of typed text');
  assert.equal(await ev(`${GHOST}.querySelector('.gs-key').textContent`), 'Tab');
  // (in the copy's language)
  assert.equal(await ev(`document.getElementById(${TA}.getAttribute('aria-describedby')).textContent`), await ev(`__e2e.t('suggest_sr', { text: ${S(SUGGESTION)} })`));
  const box = await ev(`(() => { const g = ${GHOST}.getBoundingClientRect(), t = ${TA}.getBoundingClientRect(); return { inside: g.left >= t.left - 1 && g.right <= t.right + 1 && g.top >= t.top - 1 && g.top < t.bottom }; })()`);
  assert.ok(box.inside, 'on the box\'s first line');
  const sent = mock.requests.length;
  const turns = (await ev('__e2e.turns()')).length;
  assert.equal(await ev(TAB), true, 'Tab takes it');
  assert.equal(await ev(`${TA}.value`), SUGGESTION, 'ordinary text in the box');
  assert.equal(await ev(SHOWN), '');
  assert.notEqual(await ev(`${TA}.placeholder`), '', 'the placeholder is back');
  assert.equal(await ev(`document.querySelector('#view .chat-bottom .composer [data-act=send]').disabled`), false, 'ready to send or edit');
  await sleep(800);
  assert.equal(mock.requests.length, sent, 'nothing was sent');
  assert.equal((await ev('__e2e.turns()')).length, turns);
  // emptied, none comes back; Tab moves the focus as usual
  await typeInBox('');
  assert.equal(await ev(SHOWN), '');
  assert.equal(await ev(TAB), false, 'with none showing, Tab is left alone');
});

test('typing dismisses it, and it doesn\'t come back', { skip, timeout: 60000 }, async () => {
  assert.ok(await ev(`__e2e.type('e2e suggest again')`));
  await idle();
  await waitFor('the suggestion', `${SHOWN} === ${S(SUGGESTION)}`);
  // Enter in the empty box sends nothing and leaves it (Claude Code: Tab, then Enter)
  const sent = mock.requests.length;
  await ev(`${TA}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))`);
  await sleep(300);
  assert.equal(mock.requests.length, sent, 'never sent by itself');
  assert.equal(await ev(SHOWN), SUGGESTION);
  await typeInBox('m');
  assert.equal(await ev(SHOWN), '', 'gone at the first key');
  assert.equal(await ev(`${TA}.value`), 'm', 'never over typed text');
  await typeInBox('');
  assert.equal(await ev(SHOWN), '');
  assert.equal(await ev(TAB), false);
});

test('with the setting off none is asked for, and one that shows goes at once', { skip, timeout: 60000 }, async () => {
  assert.ok(await ev(`__e2e.type('e2e suggest three')`));
  await idle();
  await waitFor('the suggestion', `${SHOWN} === ${S(SUGGESTION)}`);
  try {
    await setSuggestions(false);
    assert.equal(await ev(SHOWN), '', 'gone as it was switched off');
    const asked = mock.suggestions.length;
    assert.ok(await ev(`__e2e.type('e2e suggest four')`));
    await idle();
    await sleep(1500);
    assert.equal(mock.suggestions.length, asked, 'none asked for');
    assert.equal(await ev(SHOWN), '');
  } finally {
    await setSuggestions(true);
  }
});

test('none after a reply that was stopped', { skip, timeout: 60000 }, async () => {
  const asked = mock.suggestions.length;
  assert.ok(await ev(`__e2e.type('slow e2e suggest')`));
  await waitFor('some words', `__e2e.turns().at(-1).text.includes('w5 ')`);
  await ev(`document.querySelector('#view .chat-bottom .composer [data-act=send].stop').click()`);
  await idle();
  await sleep(1500);
  assert.equal(mock.suggestions.length, asked, 'no request after a stopped reply');
  assert.equal(await ev(SHOWN), '');
});

test('dark and in Turkish, and cut short beside its key in a narrow window', { skip, timeout: 90000 }, async () => {
  const old = await ev(`__e2e.invoke('get_settings')`);
  await ev(`__e2e.invoke('save_settings', { patch: { language: 'tr', theme: 'system' } })`);
  try {
    await reloadApp();
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await newChat('Ankara\'da üç günde neler görülür? e2e öneri');
    await idle();
    await waitFor('the suggestion', `${SHOWN} === ${S(TR_SUGGESTION)} && document.documentElement.dataset.theme === 'dark'`);
    assert.match(await ev(`document.getElementById(${TA}.getAttribute('aria-describedby')).textContent`), /Kullanmak için Tab tuşuna basın\.$/);
    // readable on the dark box: lighter than its background
    const lum = await ev(`(() => { const L = (c) => { const [r, g, b] = c.match(/[\\d.]+/g).map(Number); return 0.2126 * r + 0.7152 * g + 0.0722 * b; }; const box = getComputedStyle(${TA}.closest('.cbox')).backgroundColor; return { text: L(getComputedStyle(${GHOST}.querySelector('.gs-text')).color), box: L(box) }; })()`);
    assert.ok(lum.text > lum.box + 40, JSON.stringify(lum));
    const shots = process.env.CLAUDERUST_E2E_SUGGEST_SHOTS;
    if (shots) {
      fs.mkdirSync(shots, { recursive: true });
      await sleep(400);
      const r = await ev(`(() => { const b = document.querySelector('#view .chat-bottom .composer').getBoundingClientRect(); return { x: Math.max(0, b.x - 16), y: Math.max(0, b.y - 16), width: b.width + 32, height: b.height + 32 }; })()`);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...r, scale: 1 } });
      fs.writeFileSync(path.join(shots, 'composer-suggestion-dark-tr.png'), Buffer.from(shot.result.data, 'base64'));
    }
    // a narrow window: one line, cut with an ellipsis, its key in view and nothing past the box
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 420, height: 760, deviceScaleFactor: 1, mobile: false });
    await sleep(500);
    const narrow = await ev(`(() => { const g = ${GHOST}, s = g.querySelector('.gs-text'), k = g.querySelector('.gs-key'), t = ${TA}.getBoundingClientRect(), gb = g.getBoundingClientRect(), kb = k.getBoundingClientRect();
      return { cut: s.scrollWidth > s.clientWidth, ellipsis: getComputedStyle(s).textOverflow, oneLine: s.getBoundingClientRect().height < 30, keyIn: kb.right <= gb.right + 1 && kb.width > 0, inBox: gb.right <= t.right + 1 }; })()`);
    assert.deepEqual(narrow, { cut: true, ellipsis: 'ellipsis', oneLine: true, keyIn: true, inBox: true });
    if (shots) {
      const r = await ev(`(() => { const b = document.querySelector('#view .chat-bottom .composer').getBoundingClientRect(); return { x: Math.max(0, b.x - 8), y: Math.max(0, b.y - 8), width: Math.min(innerWidth, b.width + 16), height: b.height + 16 }; })()`);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...r, scale: 1 } });
      fs.writeFileSync(path.join(shots, 'composer-suggestion-narrow-dark-tr.png'), Buffer.from(shot.result.data, 'base64'));
    }
  } finally {
    await cdp.send('Emulation.clearDeviceMetricsOverride');
    await cdp.send('Emulation.setEmulatedMedia', { features: [] });
    await ev(`__e2e.invoke('save_settings', { patch: { language: ${S(old.language)}, theme: ${S(old.theme)} } })`);
    await reloadApp();
  }
});

test('on the Claude account the suggestion is the CLI\'s own, and none is asked of the API', { skip, timeout: 90000 }, async () => {
  await ev(`__e2e.emit('save-settings', { chat_engine: 'claude-code' })`);
  await waitFor('the account engine', `__e2e.store.settings.chat_engine === 'claude-code'`);
  try {
    const asked = mock.suggestions.length;
    await newChat('e2e account suggest');
    await idle();
    await waitFor('the CLI\'s suggestion', `${SHOWN} === 'Tell me more about e2e account suggest'`);
    assert.ok(turnRuns().at(-1).argv.includes('--prompt-suggestions'), 'the CLI was asked for them');
    assert.equal(mock.suggestions.length, asked, 'no request of the app\'s own');
    assert.equal(await ev(TAB), true);
    assert.equal(await ev(`${TA}.value`), 'Tell me more about e2e account suggest');
    await typeInBox('');
    // switched off: the chat's next turn runs on a CLI started without them
    await setSuggestions(false);
    const runs = turnRuns().length;
    assert.ok(await ev(`__e2e.type('e2e account no suggestion')`));
    await idle();
    await sleep(1200);
    assert.equal(turnRuns().length, runs + 1, 'a CLI started anew');
    assert.ok(!turnRuns().at(-1).argv.includes('--prompt-suggestions'));
    assert.equal(await ev(SHOWN), '');
    assert.equal(mock.suggestions.length, asked);
  } finally {
    await setSuggestions(true);
    await ev(`__e2e.emit('save-settings', { chat_engine: 'api' })`);
    await waitFor('the API engine', `__e2e.store.settings.chat_engine === 'api'`);
  }
});

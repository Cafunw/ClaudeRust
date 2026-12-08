// npm run test:ui — /btw (btw.js): the command in the "/" menu in both languages, what it does with no question or no
// conversation, that it runs at once while a reply runs (never queued, never sent to the turn), and the card's states.
import './stub_globals.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setLanguage, t } from '../js/i18n.js';
import { allCommands, handle, runsNow, commandOf } from '../js/slash.js';
import { route } from '../js/send_keys.js';
import { questionOf, cardHtml, headHtml, bodyHtml, MAX_HISTORY } from '../js/btw.js';

// toasts land here (util.js toast builds one element in a root)
const toasts = [];
document.querySelector = (sel) => (sel === '.toast-root' ? { appendChild: (el) => toasts.push(el.text) } : null);
document.createElement = () => {
  const tpl = {};
  Object.defineProperty(tpl, 'innerHTML', { set(v) { tpl.content = { firstElementChild: { text: v.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>'), style: {}, remove() {}, querySelector: () => null } }; } });
  return tpl;
};
const calls = [];
window.__TAURI__.core.invoke = async (cmd, args) => { calls.push([cmd, args]); return cmd === 'slash_list' ? [] : null; };

const KINDS = [
  { kind: 'chat', engine: 'builtin', conversationId: 'c1' },
  { kind: 'chat', engine: 'claude-code', conversationId: 'c1' },
  { kind: 'code', engine: 'builtin', conversationId: 'c1', cwd: '/w' },
  { kind: 'code', engine: 'claude-code', conversationId: 'c1', cwd: '/w' },
];

test('/btw is in the menu everywhere, with its words and its argument in both languages', async () => {
  for (const [lang, words, hint] of [['en', /side question/, '<question>'], ['tr', /yan soru/, '<soru>']]) {
    setLanguage(lang);
    for (const ctx of KINDS) {
      const c = (await allCommands(ctx)).find((x) => x.name === 'btw');
      assert.ok(c, `${ctx.kind} ${ctx.engine}`);
      assert.match(c.description, words);
      assert.equal(c.hint, hint);
      assert.equal(c.kind, 'builtin');
    }
  }
  setLanguage('en');
});

test('the question is what follows /btw', () => {
  assert.equal(questionOf('  what did we pick for the database?  '), 'what did we pick for the database?');
  assert.equal(questionOf('line one\nline two'), 'line one\nline two');
  assert.equal(questionOf(''), '');
  assert.equal(questionOf(undefined), '');
  assert.equal(commandOf('/btw why?').name, 'btw');
});

test('with no question it says what it takes and keeps what was typed; nothing is asked', async () => {
  for (const [lang, said] of [['en', '/btw takes a question: /btw <question>'], ['tr', '/btw bir soru alır: /btw <soru>']]) {
    setLanguage(lang);
    toasts.length = 0;
    calls.length = 0;
    assert.deepEqual(await handle('/btw', KINDS[0]), { keep: true });
    assert.deepEqual(await handle('/btw    ', KINDS[3]), { keep: true });
    assert.deepEqual(toasts, [said, said]);
    assert.deepEqual(calls.filter(([c]) => c !== 'slash_list'), []);
  }
  setLanguage('en');
});

test('before there is a conversation it is refused with the reason, and the text stays', async () => {
  toasts.length = 0;
  calls.length = 0;
  assert.deepEqual(await handle('/btw what is this?', { kind: 'chat', engine: 'builtin' }), { keep: true });
  assert.deepEqual(toasts, [t('cmd_needs_session', { cmd: '/btw' })]);
  assert.deepEqual(calls, []);
});

test('while a reply runs it runs at once: never queued behind the turn nor sent to it', () => {
  assert.equal(runsNow('/btw what file was that?'), true);
  for (const how of ['now', 'queue']) {
    assert.equal(route(how, { live: true, text: '/btw what file was that?', command: true, runsNow: true, canSteer: true, canFork: true }), 'send');
  }
  assert.equal(route('fork', { live: true, text: '/btw x', command: true, runsNow: true, canSteer: true, canFork: true }), 'send', 'a fork leaves a command to the command path');
  // a plain message at that moment goes to the turn, as before
  assert.equal(route('now', { live: true, text: 'what file?', command: false, runsNow: false, canSteer: true }), 'steer');
});

test('the card: its question, then the answer as it comes, Copy once it is whole, and a failure in the app’s words', () => {
  for (const lang of ['en', 'tr']) {
    setLanguage(lang);
    const q = 'is <b>this</b> safe?';
    const asking = cardHtml({ question: q, status: 'asking' });
    assert.ok(asking.includes('is &lt;b&gt;this&lt;/b&gt; safe?') && !asking.includes('<b>this'), 'the question is text');
    assert.ok(asking.includes('class="spinner tiny"') && asking.includes(t('btw_answering')));
    assert.ok(asking.includes('aria-busy="true"'));
    assert.ok(asking.includes(t('btw_note')));
    assert.match(headHtml({ question: q, status: 'asking' }), /btw-copy"[^>]*disabled/);
    assert.match(headHtml({ question: q, status: 'streaming' }), /btw-copy"[^>]*disabled/);
    assert.doesNotMatch(headHtml({ question: q, status: 'done' }), /disabled/);
    assert.ok(headHtml({ question: q, status: 'done' }).includes(`aria-label="${t('close')}"`));
    // the answer is the HTML the backend rendered from its markdown
    assert.equal(bodyHtml({ status: 'streaming', html: '<p>It is <strong>fine</strong></p>' }), '<p>It is <strong>fine</strong></p>');
    const done = cardHtml({ question: q, status: 'done', html: '<p>Yes.</p>' });
    assert.ok(done.includes('<p>Yes.</p>') && done.includes('aria-busy="false"') && !done.includes('spinner'));
    const failed = bodyHtml({ status: 'error', error: { kind: 'btw_no_conversation', message: 'x' } });
    assert.ok(failed.includes(t('errk_btw_no_conversation')), failed);
    assert.ok(bodyHtml({ status: 'error', error: { kind: 'no_api_key', message: 'x' } }).includes(t('err_no_api_key')));
  }
  setLanguage('en');
  assert.equal(t('btw_region'), 'Side question');
  setLanguage('tr');
  assert.equal(t('btw_region'), 'Yan soru');
  setLanguage('en');
  assert.equal(MAX_HISTORY, 20, 'as many earlier side exchanges as Claude Code keeps');
});

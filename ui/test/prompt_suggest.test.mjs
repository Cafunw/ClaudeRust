// npm run test:ui — the suggested next message after a reply (ui/js/prompt_suggest.js): when one is asked for,
// shown, taken with Tab and dismissed, and the setting that turns it off.
import './stub_globals.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldAsk, suggestion, suggestionsOn, takesSuggestion } from '../js/prompt_suggest.js';
import { setLanguage, t } from '../js/i18n.js';
import { source } from './source.mjs';

const on = { prompt_suggestions: true };
const chat = { id: 'c', incognito: false };

test('one is asked for after a turn that ended well, with the setting on and nothing typed or queued', () => {
  assert.ok(shouldAsk({ settings: on, conv: chat, error: null, text: '', queued: 0 }));
  assert.ok(shouldAsk({ settings: {}, conv: chat, text: '   ' }), 'on unless switched off; spaces are nothing typed');
  assert.ok(!shouldAsk({ settings: { prompt_suggestions: false }, conv: chat, text: '' }), 'switched off');
  assert.ok(!shouldAsk({ settings: on, conv: chat, error: { kind: 'overloaded' }, text: '' }), 'the turn failed');
  assert.ok(!shouldAsk({ settings: on, conv: { ...chat, incognito: true }, text: '' }), 'an incognito chat leaves no trace');
  assert.ok(!shouldAsk({ settings: on, conv: chat, text: 'my own words' }), 'something typed already');
  assert.ok(!shouldAsk({ settings: on, conv: chat, text: '', queued: 1 }), 'a queued message goes next');
  assert.ok(!shouldAsk({ settings: on, conv: null, text: '' }));
  assert.ok(suggestionsOn({}) && suggestionsOn(on) && !suggestionsOn({ prompt_suggestions: false }) && !suggestionsOn(null));
});

test('it shows only while nothing happened since the reply, and Tab takes it once', () => {
  const free = { on: true, empty: true, running: false };
  const s = suggestion();
  assert.equal(s.offer('too early', free), false, 'no reply has ended here');
  s.expect();
  assert.equal(s.offer('  ', free), false, 'nothing to show');
  assert.equal(s.offer('Show me an example', { ...free, empty: false }), false, 'something typed or attached');
  assert.equal(s.offer('Show me an example', { ...free, running: true }), false, 'a turn runs');
  assert.equal(s.offer('Show me an example', { ...free, on: false }), false, 'switched off');
  assert.equal(s.offer(' Show me an example ', free), true);
  assert.equal(s.shown(), 'Show me an example');
  assert.equal(s.take(), 'Show me an example');
  assert.equal(s.shown(), '');
  assert.equal(s.take(), null, 'taken once');
  assert.equal(s.offer('another', free), false, 'none comes after it');
});

test('typing, a send or a new turn dismisses it, and a late one stays away', () => {
  const free = { on: true, empty: true, running: false };
  const s = suggestion();
  s.expect();
  s.offer('Go on', free);
  assert.equal(s.dismiss(), true, 'one showed');
  assert.equal(s.shown(), '');
  assert.equal(s.take(), null);
  assert.equal(s.offer('Go on', free), false, 'the suggestion that comes after it');
  // dismissed before it came (the person typed, sent, or opened another chat)
  s.expect();
  assert.equal(s.dismiss(), false, 'none showed yet');
  assert.equal(s.offer('Go on', free), false);
  // the next reply that ends well expects one again
  s.expect();
  assert.equal(s.offer('Go on', free), true);
});

test('Tab or → in the empty box take it; other keys and modifiers leave it', () => {
  const key = (k, mods = {}) => ({ key: k, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, isComposing: false, ...mods });
  assert.ok(takesSuggestion(key('Tab'), true));
  assert.ok(takesSuggestion(key('ArrowRight'), true));
  assert.ok(!takesSuggestion(key('ArrowRight'), false), '→ moves the caret in typed text');
  for (const mods of [{ shiftKey: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }, { isComposing: true }]) assert.ok(!takesSuggestion(key('Tab', mods), true), JSON.stringify(mods));
  for (const k of ['Enter', 'Escape', 'ArrowUp', 'a']) assert.ok(!takesSuggestion(key(k), true), k);
});

test('the composer draws it, takes it with Tab without sending, and lets Tab move the focus when none shows', () => {
  const src = source('../js/composer.js');
  // Tab is taken only while one shows; otherwise the keydown goes on (focus moves as usual)
  assert.match(src, /if \(sugg\.shown\(\) && takesSuggestion\(e, !ta\.value\)\) \{\n\s+e\.preventDefault\(\);\n\s+takeSuggestion\(\);\n\s+return;\n\s+\}/);
  const take = src.slice(src.indexOf('function takeSuggestion()'), src.indexOf('function takeSuggestion()') + 300);
  assert.ok(!/send\(/.test(take), 'taking it never sends');
  // what dismisses it
  assert.match(src, /ta\.addEventListener\('input', \(\) => \{\n\s+dismissSuggestion\(\);/, 'typing or pasting text');
  assert.match(src, /function renderAttachments\(\) \{\n\s+if \(attachments\.length\) dismissSuggestion\(\);/, 'attaching');
  assert.match(src, /return false;\n\s+dismissSuggestion\(\);\n\s+busy = true;/, 'a send (Enter in the empty box sends nothing and leaves it)');
  assert.match(src, /setRunning\(r, w\) \{ running = r; waiting = !!\(r && w\); if \(r\) dismissSuggestion\(\);/, 'a turn starts');
  assert.match(src, /setText\(s\) \{ dismissSuggestion\(\);/, 'a command or an edit put in the box');
  // muted like the placeholder, which it replaces while it shows; read out without taking the focus
  assert.match(src, /ta\.placeholder = s \? '' : placeholder;/);
  assert.match(src, /announce\(t\('suggest_sr', \{ text: sugg\.shown\(\) \}\)\);/);
  assert.match(src, /ta\.setAttribute\('aria-describedby', said\.id\);/);
  const css = source('../css/app.css');
  assert.match(css, /\.ghost-suggest \.gs-text \{ color: var\(--text-3\); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;/);
  assert.match(css, /\.ghost-suggest \{ position: absolute;[^}]*pointer-events: none;/);
});

test('chat.js asks after a turn, takes the CLI\'s own, and a switched-off setting takes it away at once', () => {
  const src = source('../js/chat.js');
  assert.match(src, /suggestNext\(conversation_id, error\);/);
  assert.match(src, /c\.composer\.expectSuggestion\(\);\n\s+call\('suggest_prompt', \{ conversationId: id \}\)\.then\(\(text\) => \{ if \(text && cur === c\) c\.composer\.offerSuggestion\(text\); \}, \(\) => \{\}\);/, 'its failure shows nothing');
  assert.match(src, /on\('prompt-suggestion', \(ev\) => \{ if \(ev && cur && cur\.id === ev\.conversation_id\) cur\.composer\.offerSuggestion\(ev\.text\); \}\);/);
  assert.match(src, /onUi\('settings-changed', \(\) => \{ if \(cur && !suggestionsOn\(store\.settings\)\) cur\.composer\.dismissSuggestion\(\); \}\);/);
  assert.match(source('../js/settings.js'), /row\(t\('prompt_suggest'\), t\('prompt_suggest_d'\), toggle\('prompt_suggestions'\)\)/);
});

test('the setting and the hint say it in English and Turkish', () => {
  setLanguage('en');
  assert.match(t('prompt_suggest_d'), /small extra request after each reply/);
  assert.equal(t('suggest_sr', { text: 'Go on' }), 'Suggested next message: Go on. Press Tab to use it.');
  setLanguage('tr');
  assert.equal(t('prompt_suggest'), 'Sonraki mesajı öner');
  assert.match(t('prompt_suggest_d'), /küçük bir ek istek/);
  assert.equal(t('suggest_sr', { text: 'Devam et' }), 'Önerilen sonraki mesaj: Devam et. Kullanmak için Tab tuşuna basın.');
  assert.equal(t('suggest_key'), 'Tab');
  setLanguage('en');
});

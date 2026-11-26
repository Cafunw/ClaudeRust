// npm run test:ui — the composer's Fast chip says what the replies get: on, unavailable (the account's
// CLI runs them at standard speed), or nothing when it is off.
import './stub_globals.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setLanguage } from '../js/i18n.js';
import { fastChip } from '../js/composer.js';
import { source } from './source.mjs';

const opus = { id: 'claude-opus-5-5', price: [5, 25], fast_price: [10, 50] };

test('the Fast chip: on, unavailable, off', () => {
  setLanguage('en');
  assert.deepEqual(fastChip(true, opus, false), { state: 'on', label: 'Fast mode', title: '' });
  const off = fastChip(true, opus, true);
  assert.equal(off.state, 'unavailable');
  assert.equal(off.label, 'Fast mode unavailable · standard speed');
  assert.match(off.title, /standard speed/);
  assert.equal(fastChip(false, opus, false), null, 'switched off');
  assert.equal(fastChip(false, opus, true), null, 'switched off, whatever the account said');
  assert.equal(fastChip(true, { id: 'claude-sonnet-5-5', price: [3, 15] }, false), null, 'a model without it');
  setLanguage('tr');
  assert.equal(fastChip(true, opus, true).label, 'Hızlı mod kullanılamıyor · standart hız');
  assert.equal(fastChip(true, opus, false).label, 'Hızlı mod');
  setLanguage('en');
});

test('the chip follows the account: unavailable on the event, back when a turn runs fast, reset by the model or the switch', () => {
  const chat = source('../js/chat.js');
  assert.match(chat, /on\('fast-mode-unavailable', \(\{ conversation_id \}\) => \{\n\s+fastUnavailable\.add\(conversation_id\);/);
  assert.match(chat, /on\('fast-mode-available', \(\{ conversation_id \}\) => \{\n\s+fastUnavailable\.delete\(conversation_id\);/);
  const composer = source('../js/composer.js');
  assert.match(composer, /if \('model' in patch \|\| 'fast' in patch\) fastUnavailable\.delete\(convId\(\)\);/);
  assert.match(composer, /const fast = fastChip\(st\.fast, m, fastOff\(\)\);/);
  assert.ok(source('../css/app.css').includes('.active-tool.unavailable {'));
});

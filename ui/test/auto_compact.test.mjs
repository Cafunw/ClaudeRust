// npm run test:ui — /auto-compact: its arguments, and what it and /context say, in English and Turkish.
import './stub_globals.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setLanguage, t } from '../js/i18n.js';
import { builtinCommands } from '../js/slash.js';
import { parseAutoCompact, autoCompactState, autoCompactNote, AUTO_COMPACT_MIN, AUTO_COMPACT_MAX } from '../js/context_ui.js';

test('the arguments: on, off, default, or a percentage within the bounds', () => {
  setLanguage('en');
  assert.deepEqual(parseAutoCompact(''), {}, 'none: the menu');
  assert.deepEqual(parseAutoCompact('  '), {});
  assert.deepEqual(parseAutoCompact('on'), { value: true });
  assert.deepEqual(parseAutoCompact(' OFF '), { value: false });
  assert.deepEqual(parseAutoCompact('default'), { value: null });
  assert.deepEqual(parseAutoCompact('reset'), { value: null });
  assert.deepEqual(parseAutoCompact('70'), { value: 70 });
  assert.deepEqual(parseAutoCompact('%70'), { value: 70 }, 'as Turkish writes it');
  assert.deepEqual(parseAutoCompact('70%'), { value: 70 });
  assert.deepEqual([AUTO_COMPACT_MIN, AUTO_COMPACT_MAX], [50, 95]);
  assert.deepEqual(parseAutoCompact('50'), { value: 50 });
  assert.deepEqual(parseAutoCompact('95'), { value: 95 });
  for (const bad of ['49', '96', '0', '100', '70.5', '-70', '7O', 'on please', 'yes', '%', '%70%%']) {
    assert.equal(parseAutoCompact(bad).error, '/auto-compact takes on, off, default or a percentage from 50 to 95.', bad);
  }
  setLanguage('tr');
  assert.equal(parseAutoCompact('max').error, '/auto-compact şunları alır: on, off, default ya da 50 ile 95 arasında bir yüzde.');
  setLanguage('en');
});

test('the state says on or off, the threshold, and whose choice it is', () => {
  setLanguage('en');
  assert.equal(autoCompactState(undefined, 85, false), 'Automatic compaction is on at 85%: the app\'s setting (Settings → Code).');
  assert.equal(autoCompactState(undefined, 0, false), 'Automatic compaction is off: the app\'s setting (Settings → Code).');
  assert.equal(autoCompactState(undefined, 85, true), 'Automatic compaction follows Claude Code\'s own setting: the app\'s default for Claude Code sessions.');
  assert.equal(autoCompactState(70, 85, false), 'Automatic compaction is on at 70% in this session: its own choice.');
  assert.equal(autoCompactState(false, 85, false), 'Automatic compaction is off in this session: its own choice.');
  assert.equal(autoCompactState(true, 85, false), 'Automatic compaction is on at 85% in this session: its own choice.');
  assert.equal(autoCompactState(true, 0, false), 'Automatic compaction is on at 85% in this session: its own choice.', 'on over a setting that is off: the default');
  assert.equal(autoCompactState(true, 70, true), 'Automatic compaction is on in this session: its own choice.', 'Claude Code: its own threshold');
  // Claude Code is given the percentage, and how it takes it is said
  assert.equal(autoCompactState(70, 85, true), `Automatic compaction is on at 70% in this session: its own choice. ${t('ac_cli_note')}`);
  assert.match(t('ac_cli_note'), /window less the room it keeps for a reply/);
  setLanguage('tr');
  assert.equal(autoCompactState(undefined, 85, false), 'Otomatik sıkıştırma %85 dolulukta açık: uygulamanın ayarı (Ayarlar → Kod).');
  assert.equal(autoCompactState(undefined, 0, false), 'Otomatik sıkıştırma kapalı: uygulamanın ayarı (Ayarlar → Kod).');
  assert.equal(autoCompactState(70, 85, false), 'Bu oturumda otomatik sıkıştırma %70 dolulukta açık: oturumun kendi seçimi.');
  assert.equal(autoCompactState(false, 85, true), 'Bu oturumda otomatik sıkıştırma kapalı: oturumun kendi seçimi.');
  assert.equal(autoCompactState(true, 85, true), 'Bu oturumda otomatik sıkıştırma açık: oturumun kendi seçimi.');
  assert.ok(autoCompactState(70, 85, true).endsWith(t('ac_cli_note')));
  assert.equal(t('ac_pct', { n: 70 }), '%70');
  setLanguage('en');
  assert.equal(t('ac_pct', { n: 70 }), '70%');
});

test('/context says the threshold, that it is this session\'s own, and points to /auto-compact', () => {
  setLanguage('en');
  assert.equal(autoCompactNote({ auto_compact_pct: 85, auto_compact_own: null }), 'Older messages are summarized automatically at 85% (Settings → Code, or /auto-compact for this session). /compact does it now.');
  assert.equal(autoCompactNote({ auto_compact_pct: 0 }), 'Automatic compaction is off (Settings → Code, or /auto-compact for this session). /compact summarizes older messages now.');
  assert.equal(autoCompactNote({ auto_compact_pct: 70, auto_compact_own: 70 }), 'Older messages are summarized automatically at 70%: this session\'s own choice (/auto-compact). /compact does it now.');
  assert.equal(autoCompactNote({ auto_compact_pct: 0, auto_compact_own: false }), 'Automatic compaction is off in this session: its own choice (/auto-compact). /compact summarizes older messages now.');
  setLanguage('tr');
  assert.equal(autoCompactNote({ auto_compact_pct: 85, auto_compact_own: null }), 'Eski mesajlar %85 dolulukta otomatik özetlenir (Ayarlar → Kod; bu oturum için /auto-compact). /compact bunu hemen yapar.');
  assert.equal(autoCompactNote({ auto_compact_pct: 70, auto_compact_own: 70 }), 'Eski mesajlar %70 dolulukta otomatik özetlenir: bu oturumun kendi seçimi (/auto-compact). /compact bunu hemen yapar.');
  assert.equal(autoCompactNote({ auto_compact_pct: 0, auto_compact_own: false }), 'Bu oturumda otomatik sıkıştırma kapalı: oturumun kendi seçimi (/auto-compact). /compact eski mesajları hemen özetler.');
  setLanguage('en');
});

test('it is in the / menu of chats and sessions on both engines, described in both languages', () => {
  for (const ctx of [{ kind: 'chat' }, { kind: 'code' }, { kind: 'code', engine: 'claude-code' }, { kind: 'chat', engine: 'claude-code' }]) {
    assert.ok(builtinCommands(ctx).some((c) => c.name === 'auto-compact'), JSON.stringify(ctx));
  }
  const cmd = builtinCommands({ kind: 'code' }).find((c) => c.name === 'auto-compact');
  assert.equal(cmd.hint, '[on|off|50-95|default]');
  setLanguage('en');
  assert.equal(cmd.description(), 'Set automatic compaction for this session');
  setLanguage('tr');
  assert.equal(cmd.description(), 'Bu oturumun otomatik sıkıştırmasını ayarla');
  setLanguage('en');
});

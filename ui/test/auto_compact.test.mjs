// npm run test:ui — /auto-compact: its arguments, and what it and /context say, in English and Turkish.
import './stub_globals.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setLanguage, t } from '../js/i18n.js';
import { builtinCommands } from '../js/slash.js';
import { parseAutoCompact, autoCompactState, autoCompactSaid, autoCompactNote, AUTO_COMPACT_MIN, AUTO_COMPACT_MAX } from '../js/context_ui.js';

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
  assert.deepEqual([AUTO_COMPACT_MIN, AUTO_COMPACT_MAX], [10, 95]);
  assert.deepEqual(parseAutoCompact('10'), { value: 10 });
  assert.deepEqual(parseAutoCompact('%10'), { value: 10 });
  assert.deepEqual(parseAutoCompact('49'), { value: 49 });
  assert.deepEqual(parseAutoCompact('95'), { value: 95 });
  for (const bad of ['9', '5', '96', '0', '100', '70.5', '-70', '7O', 'on please', 'yes', '%', '%70%%']) {
    assert.equal(parseAutoCompact(bad).error, '/auto-compact takes on, off, default or a percentage from 10 to 95.', bad);
  }
  setLanguage('tr');
  assert.equal(parseAutoCompact('max').error, '/auto-compact şunları alır: on, off, default ya da 10 ile 95 arasında bir yüzde.');
  setLanguage('en');
});

test('the state says on or off, the threshold the app compacts at, and whose choice it is', () => {
  setLanguage('en');
  assert.equal(autoCompactState(undefined, 85, false), 'The app compacts at 85% of the context window: its setting (Settings → Code).');
  assert.equal(autoCompactState(undefined, 0, false), 'Automatic compaction is off: the app\'s setting (Settings → Code).');
  assert.equal(autoCompactState(undefined, 85, true), 'Automatic compaction follows Claude Code\'s own setting: the app\'s default for Claude Code sessions.');
  assert.equal(autoCompactState(70, 85, false), 'The app compacts this session at 70% of the context window: its own choice.');
  assert.equal(autoCompactState(false, 85, false), 'Automatic compaction is off in this session: its own choice.');
  assert.equal(autoCompactState(true, 85, false), 'The app compacts this session at 85% of the context window: its own choice.');
  assert.equal(autoCompactState(true, 0, false), 'The app compacts this session at 85% of the context window: its own choice.', 'on over a setting that is off: the default');
  assert.equal(autoCompactState(true, 70, true), 'Automatic compaction is on in this session: its own choice.', 'Claude Code: its own threshold');
  // a percentage is the app's own on both engines: the same sentence, with no word on the CLI's arithmetic
  assert.equal(autoCompactState(70, 85, true), autoCompactState(70, 85, false));
  assert.equal(t('ac_cli_note'), 'ac_cli_note', 'gone');
  setLanguage('tr');
  assert.equal(autoCompactState(undefined, 85, false), 'Bağlam penceresi %85 dolunca uygulama sıkıştırır: uygulamanın ayarı (Ayarlar → Kod).');
  assert.equal(autoCompactState(undefined, 0, false), 'Otomatik sıkıştırma kapalı: uygulamanın ayarı (Ayarlar → Kod).');
  assert.equal(autoCompactState(70, 85, true), 'Bağlam penceresi %70 dolunca uygulama bu oturumu sıkıştırır: oturumun kendi seçimi.');
  assert.equal(autoCompactState(false, 85, true), 'Bu oturumda otomatik sıkıştırma kapalı: oturumun kendi seçimi.');
  assert.equal(autoCompactState(true, 85, true), 'Bu oturumda otomatik sıkıştırma açık: oturumun kendi seçimi.');
  assert.equal(t('ac_pct', { n: 70 }), '%70');
  assert.equal(t('ac_sub_pct', { n: 70 }), 'Pencere %70 dolunca uygulama sıkıştırır');
  setLanguage('en');
  assert.equal(t('ac_pct', { n: 70 }), '70%');
  assert.equal(t('ac_sub_pct', { n: 70 }), 'The app compacts at 70% of the window');
});

test('below 50 the confirmation adds that a low threshold compacts often and costs requests', () => {
  setLanguage('en');
  const low = 'A low threshold compacts often, and each compaction is a request of its own.';
  assert.equal(autoCompactSaid(10, 85, true), `The app compacts this session at 10% of the context window: its own choice. ${low}`);
  assert.equal(autoCompactSaid(49, 85, false), `${autoCompactState(49, 85, false)} ${low}`);
  for (const v of [50, 70, 95, true, false, null]) assert.ok(!autoCompactSaid(v, 85, false).includes(low), String(v));
  setLanguage('tr');
  assert.equal(autoCompactSaid(10, 85, true), 'Bağlam penceresi %10 dolunca uygulama bu oturumu sıkıştırır: oturumun kendi seçimi. Düşük bir eşik sık sıkıştırır; her sıkıştırma ayrı bir istektir.');
  setLanguage('en');
});

test('/context says the threshold the app compacts at, that it is this session\'s own, and points to /auto-compact', () => {
  setLanguage('en');
  assert.equal(autoCompactNote({ auto_compact_pct: 85, auto_compact_own: null }), 'The app compacts older messages at 85% of the context window (Settings → Code, or /auto-compact for this session). /compact does it now.');
  assert.equal(autoCompactNote({ auto_compact_pct: 0 }), 'Automatic compaction is off (Settings → Code, or /auto-compact for this session). /compact summarizes older messages now.');
  assert.equal(autoCompactNote({ auto_compact_pct: 70, auto_compact_own: 70 }), 'The app compacts this session at 70% of the context window: its own choice (/auto-compact). /compact does it now.');
  assert.equal(autoCompactNote({ auto_compact_pct: 10, auto_compact_own: 10, auto_compact_cli: true }), 'The app compacts this session at 10% of the context window: its own choice (/auto-compact). /compact does it now.');
  assert.equal(autoCompactNote({ auto_compact_pct: 0, auto_compact_own: false }), 'Automatic compaction is off in this session: its own choice (/auto-compact). /compact summarizes older messages now.');
  // on the account without a percentage of its own: the CLI's own compaction
  const cli = 'Claude Code compacts this session on its own when its context is full; /auto-compact with a percentage has the app do it earlier. /compact does it now.';
  assert.equal(autoCompactNote({ auto_compact_pct: 0, auto_compact_own: null, auto_compact_cli: true }), cli);
  assert.equal(autoCompactNote({ auto_compact_pct: 0, auto_compact_own: true, auto_compact_cli: true }), cli);
  assert.equal(autoCompactNote({ auto_compact_pct: 0, auto_compact_own: false, auto_compact_cli: true }), t('ctx_no_autocompact_own'));
  setLanguage('tr');
  assert.equal(autoCompactNote({ auto_compact_pct: 85, auto_compact_own: null }), 'Bağlam penceresi %85 dolunca uygulama eski mesajları sıkıştırır (Ayarlar → Kod; bu oturum için /auto-compact). /compact bunu hemen yapar.');
  assert.equal(autoCompactNote({ auto_compact_pct: 70, auto_compact_own: 70 }), 'Bağlam penceresi %70 dolunca uygulama bu oturumu sıkıştırır: oturumun kendi seçimi (/auto-compact). /compact bunu hemen yapar.');
  assert.equal(autoCompactNote({ auto_compact_pct: 0, auto_compact_own: false }), 'Bu oturumda otomatik sıkıştırma kapalı: oturumun kendi seçimi (/auto-compact). /compact eski mesajları hemen özetler.');
  assert.equal(autoCompactNote({ auto_compact_pct: 0, auto_compact_own: null, auto_compact_cli: true }), 'Bu oturumu Claude Code, bağlamı dolunca kendisi sıkıştırır; /auto-compact ile bir yüzde verirseniz uygulama daha önce sıkıştırır. /compact bunu hemen yapar.');
  setLanguage('en');
});

test('a session still past its threshold right after compacting is told so, in both languages', () => {
  setLanguage('en');
  assert.equal(t('ac_too_low', { n: 10 }), 'This session stays above 10% of the context window even right after compacting, so the app compacts it again only once it has grown. /auto-compact raises the threshold.');
  setLanguage('tr');
  assert.equal(t('ac_too_low', { n: 10 }), 'Bu oturum, sıkıştırıldıktan hemen sonra bile bağlam penceresinde %10 eşiğinin üstünde kalıyor; uygulama onu ancak büyüdükçe yeniden sıkıştıracak. Eşiği /auto-compact ile yükseltebilirsiniz.');
  assert.equal(t('compacting_auto'), 'Önceki mesajlar otomatik özetleniyor…', 'no word on a nearly full context: a threshold can be low');
  setLanguage('en');
  assert.equal(t('compact_divider_auto'), 'Earlier conversation summarized automatically');
});

test('it is in the / menu of chats and sessions on both engines, described in both languages', () => {
  for (const ctx of [{ kind: 'chat' }, { kind: 'code' }, { kind: 'code', engine: 'claude-code' }, { kind: 'chat', engine: 'claude-code' }]) {
    assert.ok(builtinCommands(ctx).some((c) => c.name === 'auto-compact'), JSON.stringify(ctx));
  }
  const cmd = builtinCommands({ kind: 'code' }).find((c) => c.name === 'auto-compact');
  assert.equal(cmd.hint, '[on|off|10-95|default]');
  setLanguage('en');
  assert.equal(cmd.description(), 'Set automatic compaction for this session');
  setLanguage('tr');
  assert.equal(cmd.description(), 'Bu oturumun otomatik sıkıştırmasını ayarla');
  setLanguage('en');
});

// npm run test:ui — the three ways to send while Claude works (ui/js/send_keys.js): what each Enter does with
// "send with Enter" on and off, while a reply runs and while nothing does; where a message then goes; and the
// queue a message falls back to when the running turn can't take it.
import './stub_globals.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { sendAction, sendLabels, route, steerFallback } from '../js/send_keys.js';
import { setLanguage, t } from '../js/i18n.js';

const key = (mods = {}) => ({ key: 'Enter', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, isComposing: false, keyCode: 13, ...mods });
const PRESSES = {
  'Enter': key(),
  'Shift+Enter': key({ shiftKey: true }),
  'Ctrl+Enter': key({ ctrlKey: true }),
  'Cmd+Enter': key({ metaKey: true }),
  'Ctrl+Shift+Enter': key({ ctrlKey: true, shiftKey: true }),
  'Ctrl+Alt+Enter': key({ ctrlKey: true, altKey: true }),
  'Alt+Enter': key({ altKey: true }),
};
const map = (sendOnEnter, running) => Object.fromEntries(Object.entries(PRESSES).map(([k, e]) => [k, sendAction(e, { sendOnEnter, running })]));

test('with "send with Enter" on: Enter sends now, Shift+Enter queues while a reply runs, Ctrl+Alt+Enter forks, Alt+Enter is a new line', () => {
  assert.deepEqual(map(true, true), {
    'Enter': 'now', 'Shift+Enter': 'queue', 'Ctrl+Enter': null, 'Cmd+Enter': null, 'Ctrl+Shift+Enter': null, 'Ctrl+Alt+Enter': 'fork', 'Alt+Enter': 'newline',
  });
  // nothing running: Enter and Shift+Enter keep their meaning (null: the box's own new line)
  assert.deepEqual(map(true, false), {
    'Enter': 'now', 'Shift+Enter': null, 'Ctrl+Enter': null, 'Cmd+Enter': null, 'Ctrl+Shift+Enter': null, 'Ctrl+Alt+Enter': 'fork', 'Alt+Enter': 'newline',
  });
});

test('with "send with Enter" off: Enter is a new line, the send key sends now, with Shift it queues, Ctrl+Alt+Enter forks', () => {
  assert.deepEqual(map(false, true), {
    'Enter': null, 'Shift+Enter': null, 'Ctrl+Enter': 'now', 'Cmd+Enter': 'now', 'Ctrl+Shift+Enter': 'queue', 'Ctrl+Alt+Enter': 'fork', 'Alt+Enter': 'newline',
  });
  assert.deepEqual(map(false, false), {
    'Enter': null, 'Shift+Enter': null, 'Ctrl+Enter': 'now', 'Cmd+Enter': 'now', 'Ctrl+Shift+Enter': 'now', 'Ctrl+Alt+Enter': 'fork', 'Alt+Enter': 'newline',
  });
});

test('composition input (an IME choosing a word) and other keys are never one of these', () => {
  for (const on of [true, false]) {
    for (const running of [true, false]) {
      for (const e of Object.values(PRESSES)) {
        assert.equal(sendAction({ ...e, isComposing: true }, { sendOnEnter: on, running }), null);
        assert.equal(sendAction({ ...e, keyCode: 229 }, { sendOnEnter: on, running }), null);
      }
    }
  }
  assert.equal(sendAction({ ...key(), key: 'a' }, { sendOnEnter: true, running: true }), null);
});

test('the keys are named as they are bound, and the hint names all four in both languages', () => {
  assert.deepEqual(sendLabels(true), { now: 'Enter', queue: 'Shift+Enter', fork: 'Ctrl+Alt+Enter', newline: 'Alt+Enter' });
  assert.deepEqual(sendLabels(false), { now: 'Ctrl+Enter', queue: 'Ctrl+Shift+Enter', fork: 'Ctrl+Alt+Enter', newline: 'Enter' });
  setLanguage('en');
  assert.equal(t('steer_keys', sendLabels(true)), 'Enter send now · Shift+Enter queue · Ctrl+Alt+Enter fork · Alt+Enter new line');
  setLanguage('tr');
  assert.equal(t('steer_keys', sendLabels(true)), 'Enter şimdi gönder · Shift+Enter sıraya koy · Ctrl+Alt+Enter dallandır · Alt+Enter yeni satır');
  setLanguage('en');
});

const at = (o) => ({ live: true, text: 'fix the test too', command: false, runsNow: false, hash: false, canSteer: true, canFork: true, ...o });

test('where a message goes: to the running turn, the queue or a fork; the app\'s commands stay commands whichever key', () => {
  assert.equal(route('now', at()), 'steer');
  assert.equal(route('queue', at()), 'queue');
  assert.equal(route('fork', at()), 'fork');
  // nothing running: sent, or forked
  assert.equal(route('now', at({ live: false })), 'send');
  assert.equal(route('fork', at({ live: false })), 'fork');
  // a command of the app's: at once when it only changes or shows something, else it waits; never steered or forked
  for (const how of ['now', 'queue', 'fork']) {
    assert.equal(route(how, at({ text: '/compact', command: true })), 'queue', how);
    assert.equal(route(how, at({ text: '/model', command: true, runsNow: true })), 'send', how);
  }
  assert.equal(route('fork', at({ live: false, text: '/model', command: true, runsNow: true })), 'send');
  // a command of the CLI's that the app doesn't know: it waits while Claude works, and a fork takes it as typed
  assert.equal(route('now', at({ text: '/e2e-future x' })), 'queue');
  assert.equal(route('fork', at({ text: '/e2e-future x' })), 'fork');
  // a "# note" for memory is saved at once
  assert.equal(route('now', at({ text: '# use tabs', hash: true })), 'send');
  // a box that can't steer (no running conversation of its own) queues as before
  assert.equal(route('now', at({ canSteer: false })), 'queue');
});

test('a message the running turn can\'t take is queued, and the person is told why', () => {
  assert.equal(steerFallback({ kind: 'network' }), null, 'any other failure is said as it is');
  assert.equal(steerFallback(null), null);
  for (const reason of ['prompt', 'attachment', 'cli_old', 'busy']) {
    const r = steerFallback({ kind: 'steer_unavailable', params: { reason } });
    assert.equal(r.say, `steer_q_${reason}`);
    for (const lang of ['en', 'tr']) {
      setLanguage(lang);
      assert.ok(t(r.say) && t(r.say) !== r.say && /\S/.test(t(r.say)), `${lang} ${reason}`);
    }
  }
  setLanguage('en');
  // the turn ended meanwhile: queued without a word, and it goes at once
  assert.deepEqual(steerFallback({ kind: 'steer_unavailable', params: { reason: 'idle' } }), { say: null });
});

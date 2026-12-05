// npm run test:ui — selecting many conversations to delete them (bulk_select.js): a click toggles,
// Shift selects a range, Select all takes the rows shown, and what the one confirmation counts.
import './stub_globals.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setLanguage } from '../js/i18n.js';
import { source } from './source.mjs';
import { clickSelect, selectAll, deleteCounts, confirmText } from '../js/bulk_select.js';

const none = { ids: new Set(), anchor: null };
const ids = (s) => [...s.ids].sort();
const ORDER = ['a', 'b', 'c', 'd', 'e'];

test('a click toggles its row and makes it the anchor', () => {
  let s = clickSelect(none, ORDER, 'b');
  assert.deepEqual([ids(s), s.anchor], [['b'], 'b']);
  s = clickSelect(s, ORDER, 'd');
  assert.deepEqual([ids(s), s.anchor], [['b', 'd'], 'd']);
  s = clickSelect(s, ORDER, 'b');
  assert.deepEqual([ids(s), s.anchor], [['d'], 'b'], 'a second click takes it out');
});

test('Shift selects the range from the row toggled last, either way, and keeps the anchor', () => {
  let s = clickSelect(none, ORDER, 'b');
  s = clickSelect(s, ORDER, 'd', true);
  assert.deepEqual([ids(s), s.anchor], [['b', 'c', 'd'], 'b']);
  s = clickSelect(clickSelect(none, ORDER, 'e'), ORDER, 'c', true);
  assert.deepEqual(ids(s), ['c', 'd', 'e'], 'upwards');
  // what was selected outside the range stays
  s = clickSelect(clickSelect(clickSelect(none, ORDER, 'a'), ORDER, 'd'), ORDER, 'e', true);
  assert.deepEqual(ids(s), ['a', 'd', 'e']);
  assert.deepEqual(ids(clickSelect(none, ORDER, 'c', true)), ['c'], 'no anchor yet: the row alone');
  assert.deepEqual(ids(clickSelect({ ids: new Set(), anchor: 'gone' }, ORDER, 'c', true)), ['c'], 'an anchor no longer shown: the row alone');
});

test('Select all takes every row shown, keeping what was selected', () => {
  const s = selectAll({ ids: new Set(['x']), anchor: 'x' }, ['a', 'b']);
  assert.deepEqual([ids(s), s.anchor], [['a', 'b', 'x'], 'x']);
});

test('a parent and the sessions it started are counted apart: selecting it does not take them', () => {
  const convs = [{ id: 'p' }, { id: 'c1', parent_id: 'p' }, { id: 'c2', parent_id: 'p' }, { id: 'q' }, { id: 'd', parent_id: 'q' }, { id: 'x' }];
  // c1 is deleted too; c2 stays (one parent, one session kept); q's child stays
  assert.deepEqual(deleteCounts(['p', 'c1', 'q', 'x'], convs, new Set(['x', 'other'])), { total: 4, running: 1, parents: 2, kept: 2 });
  assert.deepEqual(deleteCounts(['p', 'c1', 'c2'], convs, new Set()), { total: 3, running: 0, parents: 0, kept: 0 }, 'all of the family');
  // the same conversation from two lists (the sidebar's and the shown one) is counted once
  assert.deepEqual(deleteCounts(['q'], [...convs, { id: 'd', parent_id: 'q' }], new Set()), { total: 1, running: 0, parents: 1, kept: 1 });
});

test('the confirmation says how many, that it cannot be undone, and what happens to running and started sessions', () => {
  setLanguage('en');
  assert.deepEqual(confirmText({ total: 3, running: 0, parents: 0, kept: 0 }, 'code'), ['Delete 3 sessions? This can’t be undone.']);
  assert.deepEqual(confirmText({ total: 1, running: 1, parents: 0, kept: 0 }, 'chat'), ['Delete 1 chat? This can’t be undone.', '1 of them is running now: it is stopped first.']);
  const all = confirmText({ total: 4, running: 2, parents: 1, kept: 3 }, 'code');
  assert.equal(all.length, 3);
  assert.equal(all[1], '2 of them are running now: they are stopped first.');
  assert.match(all[2], /^1 of them started other sessions \(3 in all\)\. Those sessions are not deleted or stopped/);
  setLanguage('tr');
  const tr = confirmText({ total: 4, running: 2, parents: 1, kept: 3 }, 'code');
  assert.deepEqual(tr.slice(0, 2), ['4 oturum silinsin mi? Bu işlem geri alınamaz.', 'Bunlardan 2 tanesi şu anda çalışıyor: önce durdurulurlar.']);
  assert.match(tr[2], /toplam 3/);
  setLanguage('en');
});

test('every list wires the same selection: the sidebar, its Archive, and both "show all" pages', () => {
  const side = source('../js/sidebar.js');
  assert.match(side, /if \(picker\.click\(e, c\.id\)\) return;/, 'sidebar rows');
  assert.match(side, /onSelect: \(\) => picker\.enter\(c\.id\)/, 'the row menu’s Select');
  assert.match(side, /if \(sel\.click\(e, c\.id\)\) return; m\.close\(\);/, 'the Archive');
  const code = source('../js/code.js');
  assert.equal(code.match(/if \(sel\.click\(e, [sc]\.id\)\) return;/g).length, 2, 'Sessions and Chats');
  assert.doesNotMatch(code, /delete_conversation'/, 'no delete one by one');
  assert.match(source('../js/bulk_select.js'), /call\('delete_conversations', \{ ids \}\)/);
});

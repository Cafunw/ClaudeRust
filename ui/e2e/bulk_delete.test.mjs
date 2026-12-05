// End-to-end tests of deleting many conversations at once (bulk_select.js, delete_conversations): in the Code
// sidebar and in the Chat tab's Archive, three of five are selected (one by a click, a range by Shift-click),
// the bar counts them, Cancel in the one confirmation keeps them and Delete removes exactly those three. With
// CLAUDERUST_E2E_BULK_SHOTS set to a folder, it also saves the selection bar and the confirmation, dark and in
// Turkish. Settings and the sidebar's mode are restored afterwards; every conversation made is deleted.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { attach, PRELUDE, sleep } from './cdp.mjs';

const { cdp, skip } = await attach();
const ev = cdp ? cdp.ev : null;
const S = JSON.stringify;
const shots = process.env.CLAUDERUST_E2E_BULK_SHOTS || '';
const made = [];
let folder = null;
let restore = null;
const STARTED = `document.readyState === 'complete' && !!document.querySelector('#sidebar .nav') && !!document.querySelector('#view .composer, #view .chat-col')`;

async function waitFor(what, expr, ms = 20000) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < ms) {
    last = await ev(expr);
    if (last) return last;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}; last: ${S(last)}`);
}

async function reload() {
  await cdp.send('Page.reload', { ignoreCache: true });
  await sleep(500);
  await waitFor('the app to start', STARTED, 60000);
  await ev(PRELUDE);
}

/** Five conversations of `kind`, titled, newest last; archived when `archived`. */
async function five(kind, archived = false) {
  const ids = [];
  for (let i = 1; i <= 5; i++) {
    const req = kind === 'code' ? { kind, cwd: folder, options: { engine: 'builtin', worktree: false } } : { kind };
    const c = await ev(`__e2e.invoke('create_conversation', { req: ${S(req)} })`);
    made.push(c.id);
    ids.push(c.id);
    await ev(`__e2e.invoke('update_conversation', { req: { id: ${S(c.id)}, title: ${S(`E2E bulk ${kind} ${i}`)} } })`);
    if (archived) await ev(`__e2e.invoke('conversation_set_archived', { id: ${S(c.id)}, archived: true })`);
    // apart in time: the lists are newest first
    await sleep(20);
  }
  await ev(`__e2e.emit('conversations-changed')`);
  return ids;
}

/** A click on `sel` in the page, with modifier keys (`{ shiftKey: true }`). */
const click = (sel, mods = {}) => ev(`document.querySelector(${S(sel)}).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...${S(mods)} }))`);

/** A real key press (CDP input), as the keyboard gives it to the focused element. */
async function press(key, code, keyCode) {
  for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: keyCode, ...(key === ' ' && type === 'keyDown' ? { text: ' ' } : {}) });
}

/** The ids of the rows checked in `scope`. */
const checked = (scope) => ev(`[...document.querySelectorAll(${S(`${scope} [aria-checked="true"][data-id]`)})].map((r) => r.dataset.id).sort()`);

const topModal = `[...document.querySelectorAll('.modal-scrim')].pop()`;

/**
 * The flow both lists share: in `scope` (rows `row`), with the bar in `barIn`, `ids` shown newest first.
 * `start(id)` begins the mode with one row checked; then a click, a Shift-click range, the count, Cancel, Delete.
 */
async function selectThreeAndDelete({ scope, row, barIn, ids, kind, start }) {
  const r = (id) => `${scope} ${row}[data-id="${id}"]`;
  // newest first: ids[4] at the top, ids[0] at the bottom
  await start(ids[0]);
  await waitFor('the selection bar', `!!document.querySelector(${S(`${barIn} .select-bar`)})`);
  // a click toggles; a click and a Shift-click make a range
  await click(r(ids[4]));
  await click(r(ids[3]), { shiftKey: true });
  const want = [ids[0], ids[3], ids[4]].sort();
  assert.deepEqual(await checked(scope), want);
  assert.equal(await ev(`document.querySelector(${S(`${barIn} .select-bar .sel-count`)}).textContent`), await ev(`__e2e.t('bulk_count', { n: 3 })`));
  // Space toggles the focused row, as a checkbox's does
  await ev(`document.querySelector(${S(r(ids[2]))}).focus()`);
  await press(' ', 'Space', 32);
  await waitFor('Space to check the row', `document.querySelector(${S(r(ids[2]))}).getAttribute('aria-checked') === 'true'`);
  await press(' ', 'Space', 32);
  await waitFor('Space to uncheck it', `document.querySelector(${S(r(ids[2]))}).getAttribute('aria-checked') === 'false'`);
  // one confirmation for all of them; Cancel keeps everything
  await click(`${barIn} .select-bar [data-a=delete]`);
  await waitFor('the confirmation', `${topModal}?.querySelector('.modal-foot .btn.danger') && !${topModal}.querySelector('.select-bar')`);
  const text = await ev(`${topModal}.querySelector('.modal-body').innerText`);
  assert.ok(text.includes(await ev(`__e2e.t(${S(kind === 'code' ? 'bulk_confirm_sessions' : 'bulk_confirm_chats')}, { n: 3 })`)), text);
  await ev(`${topModal}.querySelector('.modal-foot .btn:not(.danger)').click()`);
  await waitFor('the confirmation to close', `!${topModal}?.querySelector('.modal-foot .btn.danger') || !!${topModal}.querySelector('.select-bar')`);
  assert.deepEqual(await checked(scope), want, 'still selected after Cancel');
  for (const id of ids) assert.ok(await ev(`!!document.querySelector(${S(r(id))})`), `${id} still shown`);
  // Delete removes exactly those three, and leaves the mode
  await click(`${barIn} .select-bar [data-a=delete]`);
  await waitFor('the confirmation', `${topModal}?.querySelector('.modal-foot .btn.danger') && !${topModal}.querySelector('.select-bar')`);
  await ev(`${topModal}.querySelector('.modal-foot .btn.danger').click()`);
  await waitFor('the three rows to go', `${S(want)}.every((id) => !document.querySelector(\`${scope} ${row}[data-id="\${id}"]\`))`);
  for (const id of [ids[1], ids[2]]) assert.ok(await ev(`!!document.querySelector(${S(r(id))})`), `${id} kept`);
  await waitFor('the mode to end', `!document.querySelector(${S(`${barIn} .select-bar`)}) && !document.querySelector(${S(`${scope} [role=checkbox]`)})`);
  const left = (await ev(`Promise.all([__e2e.invoke('list_conversations', {}), __e2e.invoke('list_archived_conversations', { kind: ${S(kind)} })])`)).flat().map((c) => c.id);
  assert.deepEqual(ids.filter((id) => left.includes(id)).sort(), [ids[1], ids[2]].sort(), 'deleted from the database, the rest kept');
  assert.ok(await ev(`[...document.querySelectorAll('.toast')].some((t) => t.textContent.includes(__e2e.t(${S(`bulk_deleted_${kind}`)}, { n: 3 })))`), 'says how many');
}

before(async () => {
  if (skip) return;
  await ev(PRELUDE);
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'clauderust-e2e-bulk-'));
  const settings = await ev(`__e2e.invoke('get_settings')`);
  const patch = { code_engine: 'builtin', code_worktree: 'off', notifications: false };
  const old = Object.fromEntries(Object.keys(patch).map((k) => [k, settings[k]]));
  restore = () => ev(`__e2e.invoke('save_settings', { patch: ${S(old)} })`);
  await ev(`__e2e.invoke('save_settings', { patch: ${S(patch)} })`);
});

after(async () => {
  if (skip) return;
  try {
    await ev(PRELUDE);
    await ev(`__e2e.invoke('delete_conversations', { ids: ${S(made)} })`).catch(() => {});
    if (restore) await restore();
    await ev(`__e2e.emit('conversations-changed')`);
    await ev(`__e2e.emit('navigate', { name: 'new' })`);
  } finally {
    cdp.close();
    if (folder) fs.rmSync(folder, { recursive: true, force: true });
  }
});

test('in the Code sidebar, three of five sessions are selected and deleted with one confirmation', { skip, timeout: 60000 }, async () => {
  const ids = await five('code');
  await ev(`__e2e.emit('navigate', { name: 'code' })`);
  await waitFor('the five rows', `${S(ids)}.every((id) => document.querySelector(\`#sidebar .chat-link[data-id="\${id}"]\`))`);
  await selectThreeAndDelete({
    scope: '#sidebar .sidebar-scroll', row: '.chat-link', barIn: '#sidebar', ids, kind: 'code',
    // Ctrl-click a row: the mode begins with it checked
    start: (id) => click(`#sidebar .chat-link[data-id="${id}"]`, { ctrlKey: true }),
  });
  assert.equal(await ev(`__e2e.store.route.name`), 'code', 'nothing opened by the clicks');
});

test('in the Chat tab’s Archive, three of five chats are selected and deleted, and Escape leaves the mode first', { skip, timeout: 60000 }, async () => {
  const ids = await five('chat', true);
  await ev(`__e2e.emit('navigate', { name: 'new' })`);
  await waitFor('the Archived button', `!!document.querySelector('#sidebar [data-a=archived]') && __e2e.store.appMode === 'chat'`);
  await click('#sidebar [data-a=archived]');
  await waitFor('the archive', `${S(ids)}.every((id) => document.querySelector(\`.modal .archived-open[data-id="\${id}"]\`))`);
  // Escape in the mode leaves the mode, not the dialog
  await click('.modal .archived-head [data-a=select]');
  await waitFor('the bar', `!!document.querySelector('.modal .select-bar')`);
  await press('Escape', 'Escape', 27);
  await waitFor('the mode to end', `!document.querySelector('.modal .select-bar')`);
  assert.ok(await ev(`!!document.querySelector('.modal .archived-list')`), 'the archive is still open');
  await selectThreeAndDelete({
    scope: '.modal .archived-list', row: '.archived-open', barIn: '.modal', ids, kind: 'chat',
    // the archive's own Select, then a click checks a row
    start: async (id) => { await click('.modal .archived-head [data-a=select]'); await click(`.modal .archived-open[data-id="${id}"]`); },
  });
  await ev(`document.querySelector('.modal [data-close]').click()`);
});

test('screenshots of the selection bar and the confirmation, dark and in Turkish', { skip: skip || !shots, timeout: 90000 }, async () => {
  fs.mkdirSync(shots, { recursive: true });
  const old = await ev(`__e2e.invoke('get_settings')`);
  await ev(`__e2e.invoke('save_settings', { patch: { language: 'tr', theme: 'system' } })`);
  try {
    await reload();
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    const ids = await five('code');
    await ev(`__e2e.emit('navigate', { name: 'code' })`);
    await waitFor('the five rows in the dark', `document.documentElement.dataset.theme === 'dark' && ${S(ids)}.every((id) => document.querySelector(\`#sidebar .chat-link[data-id="\${id}"]\`))`);
    await click(`#sidebar .chat-link[data-id="${ids[4]}"]`, { ctrlKey: true });
    await click(`#sidebar .chat-link[data-id="${ids[2]}"]`);
    await click(`#sidebar .chat-link[data-id="${ids[1]}"]`, { shiftKey: true });
    await waitFor('three checked', `document.querySelectorAll('#sidebar [aria-checked="true"]').length === 3`);
    assert.match(await ev(`document.querySelector('#sidebar .select-bar').innerText`), /seçili/);
    await ev(`document.querySelector('#sidebar .select-bar [data-a=all]').focus()`);
    await sleep(400);
    const full = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shots, 'selection-dark-tr.png'), Buffer.from(full.result.data, 'base64'));
    const r = await ev(`(() => { const b = document.querySelector('#sidebar').getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; })()`);
    const side = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...r, scale: 1 } });
    fs.writeFileSync(path.join(shots, 'selection-sidebar-dark-tr.png'), Buffer.from(side.result.data, 'base64'));
    await click('#sidebar .select-bar [data-a=delete]');
    await waitFor('the confirmation', `!!document.querySelector('.modal-scrim .modal-foot .btn.danger')`);
    await sleep(400);
    const confirm = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shots, 'confirm-dark-tr.png'), Buffer.from(confirm.result.data, 'base64'));
    await ev(`document.querySelector('.modal-scrim .modal-foot .btn:not(.danger)').click()`);
    await ev(`document.querySelector('#sidebar .select-bar [data-a=cancel]').click()`);
  } finally {
    await cdp.send('Emulation.setEmulatedMedia', { features: [] });
    await ev(`__e2e.invoke('save_settings', { patch: { language: ${S(old.language)}, theme: ${S(old.theme)} } })`);
    await reload();
  }
});

test('no uncaught errors in the page', { skip }, () => {
  assert.deepEqual(cdp.exceptions, []);
});

// Selecting many conversations in a list (the sidebar, "show all", the Archive) and
// deleting them with one confirmation (delete_conversations in commands.rs). A list
// keeps one controller; in its mode every row is a checkbox and a bar counts them.
import { t } from './i18n.js';
import { call } from './api.js';
import { store, emit } from './store.js';
import { h, esc, toast, errorToast, confirmDialog, convTitle } from './util.js';
import { codedMessage } from './errors.js';
import { listArchived } from './sidebar_org.js';
import * as workspace from './workspace.js';

/** The selection after a click on `id` among `order` (the rows' ids as shown): with Shift and a row toggled
 *  before (`anchor`), the range between them is selected; else `id` is toggled and becomes the anchor. */
export function clickSelect({ ids, anchor }, order, id, shift = false) {
  const next = new Set(ids);
  const a = anchor ? order.indexOf(anchor) : -1;
  const b = order.indexOf(id);
  if (shift && a >= 0 && b >= 0) {
    for (const x of order.slice(Math.min(a, b), Math.max(a, b) + 1)) next.add(x);
    return { ids: next, anchor };
  }
  if (next.has(id)) next.delete(id); else next.add(id);
  return { ids: next, anchor: id };
}

/** Every row in `order` selected, besides those already. */
export const selectAll = ({ ids, anchor }, order) => ({ ids: new Set([...ids, ...order]), anchor });

/** What the confirmation says of deleting `ids`: how many, how many run now (`running`), and how many of them
 *  started sessions (`parents`) that stay because they aren't deleted with them (`kept`), out of `convs`. */
export function deleteCounts(ids, convs, running) {
  const set = new Set(ids);
  const kept = [...new Map(convs.map((c) => [c.id, c])).values()].filter((c) => c.parent_id && set.has(c.parent_id) && !set.has(c.id));
  return { total: set.size, running: [...set].filter((id) => running.has(id)).length, parents: new Set(kept.map((c) => c.parent_id)).size, kept: kept.length };
}

/** The confirmation's paragraphs for `n` (deleteCounts) in a list of `kind`. */
export function confirmText(n, kind) {
  const noun = kind === 'code' ? 'sessions' : 'chats';
  const one = (key, k) => t(k === 1 ? `${key}_one` : key, { n: k });
  return [
    one(`bulk_confirm_${noun}`, n.total),
    n.running && one('bulk_running', n.running),
    n.parents && t('bulk_parents', { n: n.parents, k: n.kept }),
  ].filter(Boolean);
}

/**
 * Selection mode for one list. `opts`:
 *  rows(): the row elements shown, in order (each with data-id);  placeBar(bar): puts the bar in the page;
 *  kind: 'chat' | 'code';  convs(): the list's conversations;  redraw(): draws the list again (may be async);
 *  scope: the element Escape belongs to when the list is in a dialog;  toggled(on): the mode began or ended.
 */
export function selection(opts) {
  let state = { ids: new Set(), anchor: null };
  let on = false;
  // made when the mode first begins: the sidebar loads this before there is a page to draw in
  let bar = null;
  const order = () => opts.rows().map((r) => r.dataset.id);
  const row = (id) => opts.rows().find((r) => r.dataset.id === id);

  function makeBar() {
    const b = h(`<div class="select-bar" role="group" aria-label="${esc(t('bulk_bar'))}">
      <span class="sel-count" role="status" aria-live="polite"></span>
      <button class="btn sm" data-a="all">${esc(t('bulk_select_all'))}</button>
      <button class="btn sm danger" data-a="delete">${esc(t('delete'))}</button>
      <button class="btn sm" data-a="cancel">${esc(t('cancel'))}</button></div>`);
    b.querySelector('[data-a=all]').onclick = () => { state = selectAll(state, order()); decorate(); };
    b.querySelector('[data-a=delete]').onclick = () => remove().catch(errorToast);
    b.querySelector('[data-a=cancel]').onclick = () => exit();
    return b;
  }

  function decorate() {
    if (on) {
      if (!bar.isConnected) opts.placeBar(bar);
      // a row no longer shown (deleted, in a group folded away) isn't kept selected unseen
      state.ids = new Set(order().filter((id) => state.ids.has(id)));
    }
    for (const r of opts.rows()) {
      let box = r.querySelector(':scope > .sel-box');
      if (!on) {
        if (box) box.remove();
        r.removeAttribute('role');
        r.removeAttribute('aria-checked');
        r.classList.remove('selectable');
        continue;
      }
      if (!box) { box = h('<span class="sel-box" aria-hidden="true"></span>'); r.prepend(box); }
      r.setAttribute('role', 'checkbox');
      r.setAttribute('aria-checked', String(state.ids.has(r.dataset.id)));
      r.classList.add('selectable');
    }
    if (!on) return;
    const n = state.ids.size;
    const count = bar.querySelector('.sel-count');
    if (count.textContent !== t('bulk_count', { n })) count.textContent = t('bulk_count', { n });
    bar.querySelector('[data-a=delete]').disabled = !n;
  }

  // Escape leaves the mode, before a dialog the list is in takes it to close itself
  const key = (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    if (!bar.isConnected) { exit(false); return; }
    const top = [...document.querySelectorAll('.modal-scrim')].pop();
    if (document.querySelector('.popover') || (top && !top.contains(opts.scope || bar))) return;
    e.preventDefault();
    e.stopPropagation();
    exit();
  };

  function enter(id, shift = false) {
    if (!on) {
      on = true;
      bar = bar || makeBar();
      window.addEventListener('keydown', key, true);
      opts.toggled?.(true);
    }
    if (id) state = clickSelect(state, order(), id, shift);
    decorate();
  }

  /** Leaves the mode; the keyboard goes to `focusId`'s row, else the row last toggled, else the first. */
  function exit(focus = true, focusId) {
    if (!on) return;
    on = false;
    window.removeEventListener('keydown', key, true);
    const back = focusId || state.anchor;
    state = { ids: new Set(), anchor: null };
    bar.remove();
    decorate();
    opts.toggled?.(false);
    if (focus) (row(back) || opts.rows()[0])?.focus();
  }

  /** A click on row `id`: true when it was the selection's (in the mode, or Ctrl/Shift to enter it). */
  function click(e, id) {
    if (!on && !(e.ctrlKey || e.metaKey || e.shiftKey)) return false;
    e.preventDefault();
    e.stopPropagation();
    enter(id, on && e.shiftKey);
    return true;
  }

  async function remove() {
    const ids = [...state.ids];
    if (!ids.length) return;
    const archived = await listArchived(opts.kind).catch(() => []);
    const all = [...(store.conversations || []), ...archived, ...opts.convs()];
    if (!(await confirmDialog(confirmText(deleteCounts(ids, all, store.running), opts.kind)))) return;
    let r;
    try { r = await call('delete_conversations', { ids }); } catch (e) { errorToast(e); return; }
    const shown = order();
    // the keyboard goes on to the row after the first one deleted (or the last one left)
    const at = Math.max(0, shown.findIndex((id) => r.deleted.includes(id)));
    const rest = shown.filter((id) => !r.deleted.includes(id));
    const next = shown.slice(at).find((id) => !r.deleted.includes(id)) || rest[rest.length - 1];
    for (const id of r.deleted) { workspace.disposeConversation(id); store.drafts.delete(id); }
    // the open one deleted: the view goes where the single delete takes it
    const open = store.route.name === 'chat' && store.route.params && r.deleted.includes(store.route.params.id);
    // still selected: what couldn't be deleted
    state = { ids: new Set(r.failed.map((f) => f.id)), anchor: state.anchor };
    emit('conversations-changed');
    if (open) emit('navigate', { name: opts.kind === 'code' ? 'code' : 'new' });
    await opts.redraw();
    if (r.deleted.length) toast(t(r.deleted.length === 1 ? `bulk_deleted_${opts.kind}_one` : `bulk_deleted_${opts.kind}`, { n: r.deleted.length }));
    if (!r.failed.length) { exit(true, next); return; }
    const name = (id) => { const c = all.find((x) => x.id === id); return c ? convTitle(c) : id; };
    const names = r.failed.map((f) => `“${name(f.id)}” (${codedMessage(f.error) || (f.error && f.error.message) || f.error})`).join(', ');
    toast(t('bulk_failed', { n: r.failed.length, names }), 'error', { duration: 9000 });
    decorate();
    (row(next) || bar.querySelector('[data-a=delete]')).focus();
  }

  return { click, enter, exit, decorate, get on() { return on; } };
}

// Left sidebar: Chat / Code modes, navigation, starred and recent
// conversations of the mode, account menu.
import { icon } from './icons.js';
import { t, LANGUAGES, currentLanguage } from './i18n.js';
import { call } from './api.js';
import { store, emit, on, displayName, loadLocal, saveLocal } from './store.js';
import { $, esc, h, showMenu, initials, errorToast, snapshot, sameSnapshot, promptDialog, confirmDialog, modal, relTime, convTitle } from './util.js';
import { conversationMenu } from './chat.js';
import { pendingUpdate, showUpdates } from './updates.js';
import { tight, roomStep } from './sidebar_room.js';
import { usageMeter, refreshLimits } from './usage_limits.js';
import { stateOf, stateLabel } from './session_card.js';
import { groupConversations, nestChildren, rowSub, dropTarget, draggable, loadSections, orgSupported, setSection, createSection, renameSection, deleteSection, listArchived, setArchived } from './sidebar_org.js';
import { incognitoSupported, newIncognitoChat } from './home.js';
import { selection } from './bulk_select.js';
import * as keymap from './keymap.js';

const RECENT_LIMIT = 30;

// selecting many of the mode's conversations (bulk_select.js), with its bar above the list
const picker = selection({
  rows: () => [...document.querySelectorAll('#sidebar .sidebar-scroll .chat-link[data-id]')],
  placeBar: (bar) => $('#sidebar .sidebar-scroll')?.before(bar),
  get kind() { return store.appMode === 'code' ? 'code' : 'chat'; },
  convs: () => store.conversations || [],
  redraw: () => refreshSidebar({ sections: false }),
});

// Chat and Code are separate modes, as in Claude Desktop: each has its own
// navigation and its own list of conversations.
const CHAT_ROUTES = new Set(['new', 'chats', 'projects', 'project', 'artifacts']);

function savedMode() {
  return loadLocal().appMode === 'code' ? 'code' : 'chat';
}

/** The mode a route belongs to (null when it can't be told yet). */
function modeForRoute(r) {
  if (!r) return null;
  if (r.name === 'code' || r.name === 'sessions') return 'code';
  if (CHAT_ROUTES.has(r.name)) return 'chat';
  if (r.name === 'chat') {
    const c = (store.conversations || []).find((x) => x.id === (r.params && r.params.id));
    return c ? (c.kind === 'code' ? 'code' : 'chat') : null;
  }
  return null;
}

/** Switch the sidebar to `mode` (and remember it). */
export function setMode(mode) {
  if (mode !== 'chat' && mode !== 'code') return;
  if (store.appMode === mode) return;
  picker.exit(false);
  store.appMode = mode;
  saveLocal({ appMode: mode });
  renderNav();
  renderLists();
}

/** Go to a mode: back to where you were in it, or its start page. */
function enterMode(mode) {
  const last = (loadLocal().lastByMode || {})[mode];
  setMode(mode);
  if (last && last.name === 'chat' && (store.conversations || []).some((c) => c.id === last.id)) emit('navigate', { name: 'chat', params: { id: last.id } });
  else if (last && last.name && last.name !== 'chat') emit('navigate', { name: last.name });
  else emit('navigate', { name: mode === 'code' ? 'code' : 'new' });
}

function remember(mode, entry) {
  saveLocal({ lastByMode: { ...(loadLocal().lastByMode || {}), [mode]: entry } });
}

function rememberRoute() {
  const r = store.route;
  const mode = modeForRoute(r);
  if (!mode) return;
  setMode(mode);
  remember(mode, r.name === 'chat' ? { name: 'chat', id: r.params && r.params.id } : (r.name === 'project' ? { name: 'projects' } : { name: r.name }));
}

let bound = false;
// (collapsed sections are remembered; the day groups only until a restart)
const hiddenGroups = new Set(loadLocal().hiddenSections || []);
const DAY = 864e5;

/** Code sessions are listed by day, as in Claude Desktop. */
function dayGroup(ms) {
  const n = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(ms).setHours(0, 0, 0, 0)) / DAY);
  return n <= 0 ? 'today' : n === 1 ? 'yesterday' : n <= 7 ? 'week' : 'older';
}

export function mountSidebar() {
  const el = $('#sidebar');
  // (drawn again on a language change: the bar's words with it)
  picker.exit(false);
  store.appMode = store.appMode || savedMode();
  el.innerHTML = `
    <div class="sidebar-top">
      <button class="icon-btn" data-act="toggle" title="${t('collapse')}${keymap.shown('sidebar') ? ` (${keymap.shown('sidebar')})` : ''}" aria-label="${t('collapse')}" aria-expanded="${!store.sidebarCollapsed}">${icon('sidebar', 18)}</button>
      <span class="brand">ClaudeRust</span>
      <div class="mode-switch" role="tablist">
        <button role="tab" data-mode="chat" title="${t('mode_chat')}" aria-label="${t('mode_chat')}">${icon('chat', 16)}</button>
        <button role="tab" data-mode="code" title="${t('mode_code')}" aria-label="${t('mode_code')}">${icon('code', 16)}</button>
      </div>
    </div>
    <nav class="nav"></nav>
    <div class="sidebar-scroll"></div>
    <div class="sidebar-bottom"><button class="user-card"></button></div>`;
  el.classList.toggle('collapsed', store.sidebarCollapsed);
  $('.sidebar-bottom', el).prepend(usageMeter());
  refreshLimits();
  $('.user-card', el).addEventListener('click', (e) => accountMenu(e.currentTarget));
  renderNav();
  renderUserCard();
  refreshSidebar();
  // the sidebar is redrawn on a language change; its listeners stay bound once
  if (bound) return;
  bound = true;
  el.addEventListener('click', (e) => {
    const m = e.target.closest('[data-mode]');
    if (m) { if (m.dataset.mode !== store.appMode) enterMode(m.dataset.mode); return; }
    const n = e.target.closest('[data-nav]');
    if (n) {
      if (n.dataset.nav === 'routines') { import('./routines.js').then((r) => r.openRoutines()); return; }
      if (n.dataset.nav === 'search') { import('./search.js').then((r) => r.openSearch()); return; }
      emit('navigate', { name: n.dataset.nav });
      return;
    }
    if (e.target.closest('[data-act=toggle]')) toggleSidebar();
  });
  $('#sidebar-scrim').addEventListener('click', closeOverlay);
  // Esc folds the sidebar lying over a narrow window, as a click beside it does (an open menu or dialog closes first)
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || !narrow.matches || store.sidebarCollapsed || document.querySelector('.modal-scrim, .popover')) return;
    e.preventDefault();
    closeOverlay();
    const toggle = $('#sidebar [data-act=toggle]');
    if (toggle) toggle.focus();
  }, true);
  // folded at start because the window was narrow: it opens once there's room
  autoFolded = store.sidebarCollapsed && !loadLocal().sidebarCollapsed;
  wasTight = tight(window.innerWidth, false);
  window.addEventListener('resize', fitRoom);
  new MutationObserver(fitRoom).observe($('#artifact-panel'), { attributes: true, attributeFilter: ['class'] });
  on('conversations-changed', refreshSidebar);
  on('running-changed', renderLists);
  on('route-changed', () => { rememberRoute(); highlight(); closeOverlay(); });
  // a conversation's kind is only known once it's loaded
  // (the list may not hold a conversation created a moment ago, so the
  // event's kind is used rather than looking it up)
  on('conversation-opened', ({ id, kind }) => {
    const mode = kind === 'code' ? 'code' : 'chat';
    setMode(mode);
    if (store.route.name === 'chat' && store.route.params && store.route.params.id === id) remember(mode, { name: 'chat', id });
    highlight();
  });
  on('settings-changed', renderUserCard);
  on('collapse-sidebar', fitRoom);
}

function renderNav() {
  const nav = $('#sidebar .nav');
  if (!nav) return;
  document.querySelectorAll('#sidebar [data-mode]').forEach((b) => {
    b.classList.toggle('on', b.dataset.mode === store.appMode);
    b.setAttribute('aria-selected', String(b.dataset.mode === store.appMode));
  });
  // the folded rail hides the label: the name and tooltip carry it
  const row = (nav, ic, label, kbd = '') => `<button class="nav-item" data-nav="${nav}" aria-label="${esc(label)}" title="${esc(kbd ? `${label} (${kbd})` : label)}">${icon(ic, 18)}<span class="label">${esc(label)}</span>${kbd ? `<span class="kbd" aria-hidden="true">${kbd}</span>` : ''}</button>`;
  const newKey = keymap.shown('new_chat');
  const findKey = keymap.shown('palette');
  // (Plugins in both modes: what extends Claude serves chats and sessions alike)
  nav.innerHTML = store.appMode === 'code'
    ? row('code', 'plus', t('new_session'), newKey) + row('search', 'search', t('sc_search'), findKey) + row('routines', 'clock', t('rt_title')) + row('plugins', 'plug', t('pl_title'))
    : row('new', 'plus', t('new_chat'), newKey) + row('search', 'search', t('sc_search'), findKey) + row('projects', 'folder', t('projects')) + row('artifacts', 'layers', t('artifacts')) + row('plugins', 'plug', t('pl_title'));
  highlight();
}

function setCollapsed(on) {
  store.sidebarCollapsed = on;
  $('#sidebar').classList.toggle('collapsed', on);
  $('#sidebar [data-act=toggle]')?.setAttribute('aria-expanded', String(!on));
}

// folded by itself to make room, not by you (sidebar_room.js); not saved,
// so a later start opens it as you left it
let autoFolded = false;
let wasTight = false;

export function toggleSidebar() {
  autoFolded = false;
  setCollapsed(!store.sidebarCollapsed);
  saveLocal({ sidebarCollapsed: store.sidebarCollapsed });
}

/** Fold or open the sidebar as the room for it runs out or comes back. */
function fitRoom() {
  const panel = $('#artifact-panel');
  const now = tight(window.innerWidth, !!panel && !panel.classList.contains('hidden'));
  const step = roomStep(wasTight, now, store.sidebarCollapsed, autoFolded);
  wasTight = now;
  if (step) { setCollapsed(step === 'fold'); autoFolded = step === 'fold'; }
}

// as wide as app.css's narrow layout, where the open sidebar lies over the page
const narrow = window.matchMedia('(max-width: 760px)');

/** In a narrow window, fold the sidebar that covers the page. */
function closeOverlay() {
  if (!narrow.matches || store.sidebarCollapsed) return;
  setCollapsed(true);
  autoFolded = true;
}

function renderUserCard() {
  const card = $('#sidebar .user-card');
  if (!card) return;
  const name = displayName() || t('you');
  const plan = store.settings.has_api_key ? t('api_plan') : store.settings.chat_engine === 'claude-code' ? t('acct_plan') : store.settings.code_engine === 'claude-code' ? 'Claude Code' : t('no_key');
  // the folded rail shows the avatar alone
  card.setAttribute('aria-label', `${store.settings.full_name || name} · ${plan}`);
  card.title = card.getAttribute('aria-label');
  card.innerHTML = `<span class="avatar" aria-hidden="true">${esc(initials(name))}</span><span class="meta"><span class="name ellipsis">${esc(store.settings.full_name || name)}</span><span class="plan ellipsis">· ${esc(plan)}</span></span><span class="chev">${icon('chevDown', 12)}</span>`;
}

function accountMenu(anchor) {
  showMenu(anchor, [
    { header: store.settings.full_name || displayName() || 'ClaudeRust' },
    ...(pendingUpdate() ? [{ label: t('upd_menu', { v: pendingUpdate().version }), icon: 'download', onClick: showUpdates }, { sep: true }] : []),
    // (an incognito chat is a chat: not offered in the Code tab)
    ...(incognitoSupported() && store.appMode !== 'code' ? [{ label: t('incog_new'), icon: 'eyeOff', right: keymap.shown('incognito'), onClick: newIncognitoChat }] : []),
    { label: t('settings'), icon: 'settings', right: keymap.shown('settings'), onClick: () => emit('open-settings', 'general') },
    { label: t('language'), icon: 'lang', keepOpen: true, onClick: () => showMenu(anchor, LANGUAGES.map((l) => ({
      label: l.name, checked: (store.settings.language || 'auto') === l.id,
      onClick: () => emit('save-settings', { language: l.id }),
    })), { placement: 'top-start', width: 220 }) },
    { label: t('imp_menu'), icon: 'download', onClick: () => emit('open-settings', 'import') },
    { label: t('help'), icon: 'help', onClick: () => call('open_external', { url: 'https://docs.anthropic.com' }).catch(errorToast) },
    ...(store.settings.has_api_key ? [
      { sep: true },
      { label: t('remove_key'), icon: 'logout', onClick: async () => {
        try { await call('set_api_key', { key: null }); emit('reload-settings'); } catch (e) { errorToast(e); }
      } },
    ] : []),
  ], { placement: 'top-start', width: 260 });
}

let soon = null;

/** refreshSidebar once a burst of backend events has settled. */
export function refreshSidebarSoon() {
  clearTimeout(soon);
  // backend events (a turn, a title) change chats, never the sections
  soon = setTimeout(() => { soon = null; refreshSidebar({ sections: false }); }, 250);
}

/** The chat lists, and the sections unless `opts.sections` is false (chat.js: a turn started). */
export async function refreshSidebar(opts) {
  const sections = !(opts && opts.sections === false);
  // a refresh still to come from refreshSidebarSoon would show nothing this
  // one won't: the events that asked for it came before this read
  clearTimeout(soon);
  soon = null;
  try {
    const [list, chats, codes] = await Promise.all([call('list_conversations', {}), sections && loadSections('chat'), sections && loadSections('code')]);
    // (an incognito chat is never listed: the backend leaves it out, and so does this)
    store.conversations = list.filter((c) => !c.incognito);
    if (sections) store.sections = { chat: chats || [], code: codes || [] };
    // turns already running (e.g. after the window was reloaded): the
    // running/finished events only cover turns that start from now on
    for (const c of store.conversations) if (c.running) store.running.add(c.id);
  } catch (e) { console.error(e); }
  renderLists();
}

/** A conversation's row; a session Claude started (`parent`: the session that did) hangs under it from a tree
 *  line, `depth` levels in (`tree`: nestChildren's `last` and `rail`, and `end` for the family's last row). */
function chatLink(c, depth = 0, parent = null, tree = {}) {
  const running = store.running.has(c.id);
  const waiting = [...store.permissions.values()].some((p) => p.conversation_id === c.id);
  const sub = rowSub(c, parent, depth ? stateLabel(stateOf({ id: c.id, state: c.state })) : '');
  const unread = !!c.unread && !running && !waiting;
  const tip = (c.kind === 'code' && c.cwd ? `${convTitle(c)} — ${c.cwd}` : convTitle(c)) + (parent ? `\n${t('sess_started_by', { title: convTitle(parent) })}` : '');
  const marks = depth ? ['child', tree.last && 'last', tree.rail && 'rail', tree.end && 'end'].filter(Boolean).join(' ') : '';
  const a = h(`<button class="chat-link ${sub.text ? 'two' : ''} ${unread ? 'unread' : ''} ${marks}" data-id="${esc(c.id)}"${depth ? ` data-depth="${depth}" style="--depth:${depth}"` : ''} title="${esc(tip)}">
    <span class="txt"><span class="title">${esc(convTitle(c))}</span>${sub.text ? `<span class="sub${sub.state ? ' state' : ''}">${esc(sub.text)}</span>` : ''}</span>
    ${waiting ? `<span class="dot wait" title="${esc(t('sess_waiting'))}"></span>` : running ? `<span class="dot" title="${esc(t('sess_running'))}"></span>` : unread ? `<span class="dot unread" title="${esc(t('org_unread'))}"></span><span class="sr-only">${esc(t('org_unread'))}</span>` : ''}
    <span class="icon-btn sm more" aria-hidden="true">${icon('more', 16)}</span></button>`);
  // the menu: the ⋯ on hover, a right click, or the keyboard's menu key / Shift+F10
  const menu = (anchor) => conversationMenu(anchor, c, { onChange: () => refreshSidebar(), onSelect: () => picker.enter(c.id) });
  a.addEventListener('click', (e) => {
    // Ctrl or Shift: selecting many; in that mode a click checks the row
    if (picker.click(e, c.id)) return;
    if (e.target.closest('.more')) { e.stopPropagation(); menu(e.target.closest('.more')); return; }
    emit('navigate', { name: 'chat', params: { id: c.id } });
  });
  a.addEventListener('contextmenu', (e) => { e.preventDefault(); if (!picker.on) menu(a); });
  if (orgSupported()) draggable(a, (zone) => {
    const to = dropTarget(c.section_id, zone);
    if (to !== undefined) setSection(c.id, to).then(refreshSidebar, errorToast);
  });
  return a;
}

function renderLists() {
  const box = $('#sidebar .sidebar-scroll');
  if (!box) return;
  const code = store.appMode === 'code';
  // only this mode's conversations
  const convs = (store.conversations || []).filter((c) => (c.kind === 'code') === code);
  const sections = ((store.sections || {})[code ? 'code' : 'chat']) || [];
  const g = groupConversations(convs, sections);
  const { pinned, starred } = g;
  const recents = g.recents.slice(0, RECENT_LIMIT);
  // drawn on every running-changed and after every answer: when the links
  // would come out the same, the ones shown stay (and keep hover and focus)
  const shown = [...pinned, ...g.sections.flatMap((s) => s.items), ...starred, ...recents];
  const waiting = new Set([...store.permissions.values()].map((p) => p.conversation_id));
  const sig = snapshot([code, [...hiddenGroups].join(), currentLanguage(), orgSupported(), sections, shown, shown.map((c) => store.running.has(c.id)), shown.map((c) => waiting.has(c.id)), g.recents.length > RECENT_LIMIT]);
  if (sameSnapshot(box.__sig, sig)) { box.__sig = sig; picker.decorate(); highlight(); return; }
  box.__sig = sig;
  box.innerHTML = '';
  // a session Claude started is drawn under its parent when that one is shown, not in its own group
  const tree = nestChildren(shown);
  const under = new Map(); // a row shown at the top level -> the sessions drawn under it
  let root = null;
  for (const e of tree) {
    if (!e.depth) { root = e.c; under.set(root.id, []); } else under.get(root.id).push(e);
  }
  const top = (list) => list.filter((c) => under.has(c.id));
  const byId = new Map(shown.map((c) => [c.id, c]));
  const link = (c) => {
    const kids = under.get(c.id);
    return [chatLink(c), ...kids.map((e, i) => chatLink(e.c, e.depth, byId.get(e.c.parent_id), { last: e.last, rail: e.rail, end: i === kids.length - 1 }))];
  };
  const pins = top(pinned);
  const stars = top(starred);
  const rest = top(recents);
  if (pins.length) {
    box.appendChild(h(`<div class="section-title">${t('org_pinned')}</div>`));
    pins.forEach((c) => box.append(...link(c)));
  }
  for (const { section, items } of g.sections) drawSection(box, section, top(items), link);
  if (stars.length) {
    box.appendChild(h(`<div class="section-title">${t('starred')}</div>`));
    stars.forEach((c) => box.append(...link(c)));
  }
  if (rest.length) {
    const groups = new Map();
    for (const c of rest) {
      const k = code ? dayGroup(c.updated_at) : 'recents';
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(c);
    }
    for (const [k, items] of groups) {
      const hidden = hiddenGroups.has(k);
      // (a drop here takes a conversation out of its section)
      const head = h(`<button class="section-title ${hidden ? 'closed' : ''}" data-drop="" aria-expanded="${!hidden}">${esc(code ? t('grp_' + k) : t('recents'))}${icon('chevDown', 12)}</button>`);
      head.onclick = () => { if (hidden) hiddenGroups.delete(k); else hiddenGroups.add(k); box.__sig = null; renderLists(); };
      box.appendChild(head);
      if (!hidden) items.forEach((c) => box.append(...link(c)));
    }
    const all = h(`<button class="view-all">${t('view_all')}</button>`);
    all.onclick = () => emit('navigate', { name: code ? 'sessions' : 'chats' });
    box.appendChild(all);
  } else if (!stars.length && !pins.length && !sections.length) {
    box.appendChild(h(`<div class="sidebar-empty muted small">${esc(code ? t('no_sessions') : t('no_chats'))}</div>`));
  }
  if (orgSupported()) {
    const row = h(`<div class="org-row"><button class="view-all" data-a="section">${icon('plus', 13)} ${esc(t('org_new_section'))}</button><button class="view-all" data-a="archived">${icon('archive', 13)} ${esc(t('org_archived'))}</button></div>`);
    row.querySelector('[data-a=section]').onclick = () => newSection(code ? 'code' : 'chat');
    row.querySelector('[data-a=archived]').onclick = () => showArchived(code ? 'code' : 'chat');
    box.appendChild(row);
  }
  picker.decorate();
  highlight();
}

/** A section: its header (collapse, drop zone, menu) and its conversations (`link`: a row and the sessions under it). */
function drawSection(box, s, items, link) {
  const k = `section:${s.id}`;
  const hidden = hiddenGroups.has(k);
  const head = h(`<div class="section-title sec ${hidden ? 'closed' : ''}" data-drop="${esc(s.id)}"><button class="sec-toggle" aria-expanded="${!hidden}"><span class="ellipsis">${esc(s.name)}</span>${icon('chevDown', 12)}</button><button class="icon-btn sm sec-more" aria-label="${esc(t('org_section_menu', { name: s.name }))}">${icon('more', 14)}</button></div>`);
  head.querySelector('.sec-toggle').onclick = () => { if (hidden) hiddenGroups.delete(k); else hiddenGroups.add(k); saveLocal({ hiddenSections: [...hiddenGroups].filter((x) => x.startsWith('section:')) }); renderAgain(); };
  const more = head.querySelector('.sec-more');
  more.onclick = () => showMenu(more, [
    { label: t('select'), icon: 'check', onClick: () => { picker.enter(); $('#sidebar .select-bar [data-a=all]')?.focus(); } },
    { label: t('rename'), icon: 'edit', onClick: async () => {
      const v = await promptDialog(t('org_rename_section'), s.name);
      if (v === null || !v.trim()) return;
      await renameSection(s.id, v);
      refreshSidebar();
    } },
    { label: t('org_delete_section'), icon: 'trash', danger: true, onClick: async () => {
      if (!(await confirmDialog(t('org_delete_section_confirm', { name: s.name })))) return;
      await deleteSection(s.id);
      refreshSidebar();
    } },
  ], { width: 220 });
  box.appendChild(head);
  if (hidden) return;
  if (!items.length) box.appendChild(h(`<div class="sidebar-empty muted small sec-empty" data-drop="${esc(s.id)}">${esc(t('org_section_empty'))}</div>`));
  items.forEach((c) => box.append(...link(c)));
}

function renderAgain() {
  const box = $('#sidebar .sidebar-scroll');
  if (box) box.__sig = null;
  renderLists();
}

/** "New section…": named here, it's empty until a conversation is moved in. */
export async function newSection(kind) {
  const v = await promptDialog(t('org_new_section'), '', { placeholder: t('org_section_ph') });
  if (v === null || !v.trim()) return null;
  try {
    const s = await createSection(kind, v);
    await refreshSidebar();
    return s;
  } catch (e) { errorToast(e); return null; }
}

/** The archived conversations of `kind`: open one, or take it out of the archive. */
async function showArchived(kind) {
  let list;
  try { list = await listArchived(kind); } catch (e) { errorToast(e); return; }
  const body = h('<div class="archived-list"></div>');
  const head = h(`<div class="archived-head"><button class="btn sm" data-a="select">${esc(t('select'))}</button></div>`);
  const wrap = h('<div></div>');
  wrap.append(head, body);
  // (closed in the mode: its Escape listener goes with it)
  const m = modal({ title: t('org_archived'), body: wrap, onClose: () => sel.exit(false) });
  // selecting many to delete them (bulk_select.js); the bar takes the Select button's place
  const sel = selection({
    rows: () => [...body.querySelectorAll('.archived-open[data-id]')],
    placeBar: (bar) => body.before(bar),
    kind,
    convs: () => list,
    redraw: async () => { list = await listArchived(kind).catch(() => list); draw(); },
    scope: body,
    toggled: (on) => head.classList.toggle('hidden', on),
  });
  head.querySelector('[data-a=select]').onclick = () => { sel.enter(); body.querySelector('.archived-open')?.focus(); };
  const draw = () => {
    body.innerHTML = list.length ? '' : `<p class="muted small">${esc(t('org_archived_none'))}</p>`;
    for (const c of list) {
      const row = h(`<div class="archived-row"><button class="archived-open ellipsis" data-id="${esc(c.id)}">${esc(convTitle(c))}<span class="muted small"> · ${esc(relTime(c.archived_at || c.updated_at))}</span></button><button class="btn sm">${esc(t('org_unarchive'))}</button></div>`);
      row.querySelector('.archived-open').onclick = (e) => { if (sel.click(e, c.id)) return; m.close(); emit('navigate', { name: 'chat', params: { id: c.id } }); };
      row.querySelector('.btn').onclick = async () => {
        try { await setArchived(c.id, false); } catch (e) { errorToast(e); return; }
        list = list.filter((x) => x !== c);
        draw();
        refreshSidebar();
      };
      body.appendChild(row);
    }
    sel.decorate();
  };
  draw();
}

function highlight() {
  const r = store.route;
  // the page shown is said, not only drawn
  const mark = (b, on) => { b.classList.toggle('active', on); if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); };
  document.querySelectorAll('#sidebar [data-nav]').forEach((b) => {
    const n = b.dataset.nav;
    mark(b, r.name === n || (n === 'projects' && r.name === 'project'));
  });
  document.querySelectorAll('#sidebar .chat-link').forEach((b) => mark(b, !!(r.name === 'chat' && r.params && r.params.id === b.dataset.id)));
}

// The Plugins page (sidebar → Plugins, /plugins, /mcp, /skills): everything that extends Claude in one place, as
// Claude Desktop's Plugins page has it. A top row (search, a filter by kind, sort, Add with every way to add one),
// "Your plugins" (MCP servers and connectors, desktop extensions, skills: logo, name, kind and author, state in
// words, Sign in / Reconnect, a menu of what each kind can do), the bundled catalogs in a two-column grid, and a
// plugin's detail with its overview, tools and permissions and logs. One model (plugins_model.js); the actions are
// the ones Settings → Developer and Settings → Skills had, which now lead here.
import { t, currentLanguage } from './i18n.js';
import { icon } from './icons.js';
import { call, on as onBackend } from './api.js';
import { store, emit, on, loadLocal, saveLocal } from './store.js';
import { $, esc, h, modal, button, toast, errorToast, confirmDialog, showMenu, humanSize } from './util.js';
import { notRegistered } from './optional_cmd.js';
import { errorText, errorNotice } from './neterr.js';
import { pickIcon } from './mcp_tool_info.js';
import { oauthActions } from './mcp_oauth_ui.js';
import { connectorDialog, removeConnector } from './mcp_connector.js';
import { localize, freeName } from './connector_directory.js';
import { localizeEntry, installDownloaded, updateExtension } from './extension_directory.js';
import { installExtension, extensionControls, reconfigure, uninstallExtension } from './extensions_page.js';
import { localizeSkill, trustDialog, entryFacts, entryStatus } from './skill_library.js';
import { sessionFolders, installSkill, createSkill } from './skills_page.js';
import { toolPolicies, serverLogs, editConfig, forgetOpenGroups } from './plugin_tools.js';
import { buildPlugins, buildCatalog, filtersFor, searchPlugins, filterPlugins, sortPlugins, stampSeen, logoFor, tileOf, stateWord, kindWord, moreLine, groupOf } from './plugins_model.js';

const YOURS_SHOWN = 8;
const CATALOG_SHOWN = 6;
const CATALOGS = ['connectors', 'extensions', 'skills'];
const SECTION_TITLE = { connectors: 'pl_sec_connectors', extensions: 'pl_sec_extensions', skills: 'pl_sec_skills' };
const SECTION_NOTE = { connectors: 'cd_trust', extensions: 'ed_trust', skills: 'sl_desc' };

// what the person chose, kept while the app runs (the sort across starts)
const ui = { q: '', filter: 'all', sort: loadLocal().pluginsSort || 'name', project: undefined, category: {} };
// the sources as last loaded: {status, skills, connectors, extensions, library}, each a value, null (not in this
// build) or {error}
let data = {};
// the conversation open before the page: its folder's project skills are listed first
let lastConv = null;
// the catalog entry being downloaded ({key, id, downloaded, total}: one at a time) and what failed, by key
let busy = null;
const failed = {};

on('route-changed', () => {
  const r = store.route;
  if (r.name === 'chat') lastConv = r.params && r.params.id;
  if (r.name !== 'plugins') forgetOpenGroups();
});

// servers that finish starting (or fail) in the background, and an extension's download
onBackend('mcp-changed', () => { if (store.route.name === 'plugins') refresh(); });
// a server turned on or off: its state at once (a tool policy saved changes nothing drawn, and keeps the focus)
let drawnOff = '';
on('settings-changed', () => {
  const off = JSON.stringify(store.settings.disabled_mcp_servers || []);
  if (off !== drawnOff && store.route.name === 'plugins' && page) { drawnOff = off; page.draw(); }
  drawnOff = off;
});
onBackend('extension-download-progress', (p) => { if (busy && p && p.id === busy.id) { busy = { ...busy, ...p }; moveBar(); } });

// a logo that doesn't load becomes its tile, never a broken image (error doesn't bubble: caught on the way down)
document.addEventListener('error', (e) => {
  const img = e.target;
  if (img && img.matches && img.matches('img.pl-logo')) img.replaceWith(h(tileHtml(img.dataset.name || '', Number(img.dataset.size) || 32)));
}, true);

// ------------------------------------------------------------------ logos

const tileHtml = (name, size) => {
  const tile = tileOf(name);
  return `<span class="pl-logo pl-tile cd-tile t${tile.color}" role="img" aria-label="${esc(t('pl_logo_alt', { name }))}" style="--s:${size}px">${esc(tile.tile)}</span>`;
};

const imgHtml = (name, size, src, extra = '') => `<img class="pl-logo mcp-icon" src="${esc(src)}" width="${size}" height="${size}" alt="${esc(t('pl_logo_alt', { name }))}" data-name="${esc(name)}" data-size="${size}" referrerpolicy="no-referrer" decoding="async"${extra}>`;

/** `p`'s logo at `size` px: its own icon (both themes' when it has them), else a tile, which a site's icon replaces once known. */
function logoHtml(p, size) {
  const l = logoFor(p);
  if (l.icons) {
    const theme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
    const [now, light, dark] = [pickIcon(l.icons, theme), pickIcon(l.icons, 'light'), pickIcon(l.icons, 'dark')];
    return imgHtml(p.name, size, now.src, light.src !== dark.src ? ` data-light="${esc(light.src)}" data-dark="${esc(dark.src)}"` : '');
  }
  if (l.host) return `<span class="pl-logo-slot" data-host="${esc(l.host)}" data-name="${esc(p.name)}" data-size="${size}">${tileHtml(p.name, size)}</span>`;
  return tileHtml(p.name, size);
}

// a site's icon, asked of the backend once per host (it fetches and keeps it), a few at a time
const siteIcons = new Map();
let asking = 0;
const queue = [];
function siteIcon(host) {
  if (!siteIcons.has(host)) {
    siteIcons.set(host, new Promise((resolve) => {
      const go = () => {
        asking++;
        call('site_icon', { host }).catch(() => null).then((uri) => {
          asking--;
          resolve(uri);
          if (queue.length) queue.shift()();
        });
      };
      if (asking < 4) go(); else queue.push(go);
    }));
  }
  return siteIcons.get(host);
}

/** Put the site icons of `root`'s logos in once known (a data: URI the backend kept). */
function upgradeLogos(root) {
  for (const slot of root.querySelectorAll('.pl-logo-slot[data-host]')) {
    siteIcon(slot.dataset.host).then((uri) => {
      if (uri && slot.isConnected && /^data:image\//.test(uri)) slot.innerHTML = imgHtml(slot.dataset.name, Number(slot.dataset.size), uri);
    });
  }
}

// ------------------------------------------------------------------ data

const optional = (p) => p.catch((e) => { if (notRegistered(e)) return null; throw e; });
const value = (v) => (v && v.error ? null : v);

// the load asked for last: an earlier, slower one's answers are dropped (a folder picked, then another)
let loads = 0;

/** Ask the backend for every source; each answer goes into `data` as it comes, `each(key)` then. */
function load(each = () => {}) {
  const mine = ++loads;
  const folders = sessionFolders(store.conversations, lastConv);
  if (ui.project === undefined || (ui.project && !folders.includes(ui.project))) ui.project = folders[0] || '';
  const lang = currentLanguage();
  const sources = {
    status: call('mcp_status'),
    skills: optional(call('skills_list', { project: ui.project || null })),
    connectors: optional(call('connector_directory')).then((l) => l && l.map((c) => localize(c, lang))),
    extensions: optional(call('extension_directory')).then((l) => l && l.map((e) => localizeEntry(e, lang))),
    library: optional(call('skill_library')).then((l) => l && l.map((e) => localizeSkill(e, lang))),
  };
  const keep = (k, v) => { if (mine === loads) { data[k] = v; each(k); } };
  return Promise.all(Object.entries(sources).map(([k, p]) => p.then((v) => keep(k, v), (e) => keep(k, { error: e }))));
}

/** The installed plugins, each with when the app first saw it. */
function installed() {
  const status = value(data.status) || {};
  const list = buildPlugins({
    status, skills: value(data.skills) || [], connectors: value(data.connectors), extensions: value(data.extensions), library: value(data.library),
    disabled: store.settings.disabled_mcp_servers || [], folder: folderName(ui.project || ''),
  });
  drawnOff = JSON.stringify(store.settings.disabled_mcp_servers || []);
  const seen = stampSeen(list, loadLocal().pluginsSeen, Date.now());
  saveLocal({ pluginsSeen: seen });
  for (const p of list) p.added = seen.at[p.key];
  return list;
}

const catalog = () => buildCatalog({ connectors: value(data.connectors), extensions: value(data.extensions), library: value(data.library) });
const folderName = (p) => String(p).split(/[\\/]/).filter(Boolean).pop() || p;

// ------------------------------------------------------------------ the page

let page = null; // {view, params, draw()} of the page shown

/** Load everything again and draw the page shown (after an action, or a server changed by itself). */
async function refresh() {
  if (!page) return;
  const shown = page;
  await load();
  if (page === shown && store.route.name === 'plugins') shown.draw();
}

/** Draw `view` as the Plugins page for `params`: {id, at} a plugin's detail, {section} one section in full, {filter}
 *  the filter to start with; else the overview. */
export async function renderPlugins(view, params = {}) {
  if (params.filter) ui.filter = params.filter;
  if (params.id) return renderDetail(view, params);
  const section = ['yours', ...CATALOGS].includes(params.section) ? params.section : null;
  const full = !!section;
  view.innerHTML = `<div class="page pl-page"><div class="page-inner pl-inner">
    ${full ? `<button class="crumb" data-a="back" style="margin-bottom:10px">${icon('arrowLeft', 15)} ${esc(t('pl_title'))}</button>` : ''}
    <div class="page-head"><h1>${esc(full ? t(section === 'yours' ? 'pl_yours' : SECTION_TITLE[section]) : t('pl_title'))}</h1><div class="grow"></div>
      <button class="icon-btn" data-a="more" aria-haspopup="menu" aria-expanded="false" title="${esc(t('more_actions'))}" aria-label="${esc(t('more_actions'))}">${icon('more', 18)}</button></div>
    <div class="pl-bar">
      <div class="search-box pl-search">${icon('search', 15)}<input class="input" type="search" placeholder="${esc(t('pl_search'))}" aria-label="${esc(t('pl_search'))}"></div>
      ${section && section !== 'yours' ? '' : `<div class="segmented pl-filter" role="group" aria-label="${esc(t('pl_filter'))}"></div>
      <button class="btn sm ghost pl-sort" aria-haspopup="menu" aria-expanded="false">${icon('list', 15)}<span class="lbl"></span></button>`}
      <button class="btn sm primary pl-add" aria-haspopup="menu" aria-expanded="false">${icon('plus', 15)} ${esc(t('pl_add'))} ${icon('chevDown', 13)}</button>
    </div>
    <div class="pl-problem"></div>
    <div class="pl-body"></div></div></div>`;
  const body = $('.pl-body', view);
  const input = $('.pl-search input', view);
  input.value = ui.q;
  const back = $('[data-a=back]', view);
  if (back) back.onclick = () => emit('navigate', { name: 'plugins' });
  $('[data-a=more]', view).onclick = (e) => pageMenu(e.currentTarget);
  $('.pl-add', view).onclick = (e) => addMenu(e.currentTarget);
  const sortB = $('.pl-sort', view);
  const drawSort = () => {
    if (!sortB) return;
    const label = t('pl_sort', { by: t('pl_sort_' + ui.sort) });
    sortB.querySelector('.lbl').textContent = t('pl_sort_' + ui.sort);
    sortB.title = label;
    sortB.setAttribute('aria-label', label);
  };
  if (sortB) {
    drawSort();
    sortB.onclick = () => showMenu(sortB, ['name', 'recent', 'kind'].map((s) => ({ label: t('pl_sort_' + s), checked: ui.sort === s, onClick: () => { ui.sort = s; saveLocal({ pluginsSort: s }); drawSort(); draw(); } })), { width: 200 });
  }

  // the parts, each drawn once its sources are in (a skeleton until then)
  const parts = {};
  const want = section ? [section] : ['yours', ...CATALOGS];
  for (const k of want) {
    parts[k] = h(`<section class="pl-sec" data-sec="${k}" aria-labelledby="pl-h-${k}" aria-busy="true"></section>`);
    body.appendChild(parts[k]);
    skeleton(parts[k], k);
  }
  // a part is drawn once its sources are in; "Your plugins" names what the catalogs say of them: all of them
  const ready = (k) => (k === 'yours' ? ['status', 'skills', 'connectors', 'extensions', 'library'].every((x) => x in data) : (k === 'skills' ? 'library' : k) in data);
  const drawFilter = () => {
    const box = $('.pl-filter', view);
    if (!box) return;
    const fs = filtersFor(installed(), catalog());
    if (!fs.includes(ui.filter)) ui.filter = 'all';
    box.innerHTML = fs.map((f) => `<button data-f="${f}" class="${ui.filter === f ? 'on' : ''}" aria-pressed="${ui.filter === f}">${esc(t('pl_f_' + f))}</button>`).join('');
    box.querySelectorAll('button').forEach((b) => b.onclick = () => { ui.filter = b.dataset.f; draw(); });
  };
  const draw = () => {
    const at = document.activeElement && view.contains(document.activeElement) ? document.activeElement.dataset.fk : null;
    drawFilter();
    const status = value(data.status);
    const problem = $('.pl-problem', view);
    problem.replaceChildren();
    if (data.status && data.status.error) problem.appendChild(errorNotice(data.status.error));
    else if (status && status.config_problem) problem.appendChild(h(`<div class="notice error">${icon('alert', 15)}<div class="grow small">${esc(status.config_problem)}</div></div>`));
    for (const k of want) if (ready(k)) drawPart(parts[k], k, full);
    const nothing = ui.q.trim() && want.every(ready) && want.every((k) => parts[k].hidden || parts[k].dataset.empty === '1');
    let none = $('.pl-nomatch', view);
    if (nothing && !none) body.appendChild(none = h(`<div class="empty-state pl-nomatch" role="status"></div>`));
    if (none) { none.textContent = nothing ? t('pl_no_match', { q: ui.q.trim() }) : ''; none.hidden = !nothing; }
    upgradeLogos(body);
    if (at) view.querySelector(`[data-fk="${CSS.escape(at)}"]`)?.focus({ preventScroll: true });
  };
  page = { view, params, draw };
  input.addEventListener('input', () => { ui.q = input.value; draw(); });
  const route = store.route;
  data = {};
  await load(() => { if (store.route === route) draw(); });
}

/** Placeholder rows or cards in `sec` while its sources load. */
function skeleton(sec, k) {
  sec.innerHTML = `<div class="pl-sec-head"><h2 id="pl-h-${k}">${esc(t(k === 'yours' ? 'pl_yours' : SECTION_TITLE[k]))}</h2></div>
    <div class="${k === 'yours' ? 'pl-list' : 'pl-grid'}" aria-hidden="true">${Array.from({ length: 4 }, () => `<div class="${k === 'yours' ? 'pl-row' : 'pl-card'} pl-skel"><span class="sk-logo"></span><span class="sk-lines"><span></span><span></span></span></div>`).join('')}</div>
    <span class="sr-only" role="status">${esc(t('pl_loading'))}</span>`;
}

/** Draw part `k` ('yours' or a catalog) into `sec`; `full`: the section alone, all of it. */
function drawPart(sec, k, full) {
  sec.setAttribute('aria-busy', 'false');
  sec.dataset.empty = '';
  if (k === 'yours') return drawYours(sec, full);
  const src = k === 'skills' ? 'library' : k;
  sec.hidden = (!full && ui.filter !== 'all' && ui.filter !== k) || data[src] === null;
  if (sec.hidden) return;
  const err = data[src] && data[src].error;
  const all = catalog().filter((c) => groupOf(c.kind) === k);
  const cats = [...new Set(all.map((c) => c.category))];
  const cat = full && cats.includes(ui.category[k]) ? ui.category[k] : '';
  // what isn't added yet first, in the catalog's own order
  const matched = searchPlugins(all, ui.q).filter((c) => !cat || c.category === cat);
  const order = (c) => (c.state === 'add' || c.state === 'update' ? 0 : 1);
  const shown = [...matched].sort((a, b) => order(a) - order(b));
  if (ui.q.trim() && !shown.length && !full) { sec.hidden = true; sec.dataset.empty = '1'; return; }
  const list = full ? shown : shown.slice(0, CATALOG_SHOWN);
  sec.innerHTML = `<div class="pl-sec-head"><h2 id="pl-h-${k}">${esc(t(SECTION_TITLE[k]))}</h2><span class="pl-count">${all.length}</span><div class="grow"></div>
    ${!full && shown.length > CATALOG_SHOWN ? `<button class="pl-showall" data-a="all" aria-label="${esc(t('pl_show_all_of', { what: t(SECTION_TITLE[k]) }))}">${esc(t('pl_show_all'))} ${icon('chevRight', 14)}</button>` : ''}</div>
    <p class="pl-note small muted">${esc(t(SECTION_NOTE[k]))}</p>`;
  if (k === 'skills') {
    const adds = h(`<div class="setting-row pl-claude-adds"><div class="txt"><div class="t">${esc(t('sl_claude_adds'))}</div><div class="d">${esc(t('sl_claude_adds_d'))}</div></div>
      <label class="switch"><input type="checkbox" aria-label="${esc(t('sl_claude_adds'))}" ${store.settings.claude_adds_skills === false ? '' : 'checked'}><span class="track"></span></label></div>`);
    adds.querySelector('input').addEventListener('change', (e) => emit('save-settings', { claude_adds_skills: e.target.checked }));
    sec.appendChild(adds);
  }
  if (full && cats.length > 1) {
    const chips = h(`<div class="cd-cats" role="group" aria-label="${esc(t('cd_categories'))}"></div>`);
    for (const c of ['', ...cats]) {
      const label = c ? all.find((x) => x.category === c).categoryLabel : t('cd_all');
      const b = h(`<button class="chip" aria-pressed="${c === cat}">${esc(label)}</button>`);
      b.onclick = () => { ui.category[k] = c; page && page.draw(); };
      chips.appendChild(b);
    }
    sec.appendChild(chips);
  }
  if (err) { sec.appendChild(errorNotice(err)); return; }
  const grid = h(`<div class="pl-grid" role="list" aria-labelledby="pl-h-${k}"></div>`);
  for (const c of list) grid.appendChild(cardEl(c));
  if (!list.length) grid.appendChild(h(`<div class="empty-state" role="status">${esc(ui.q.trim() ? t('pl_no_match', { q: ui.q.trim() }) : t('cd_none'))}</div>`));
  sec.appendChild(grid);
  const all2 = sec.querySelector('[data-a=all]');
  if (all2) all2.onclick = () => emit('navigate', { name: 'plugins', params: { section: k } });
}

/** "Your plugins" into `sec`. */
function drawYours(sec, full) {
  const mine = installed();
  const matched = sortPlugins(searchPlugins(filterPlugins(mine, ui.filter), ui.q), ui.sort);
  const list = full ? matched : matched.slice(0, YOURS_SHOWN);
  const rest = full ? [] : matched.slice(YOURS_SHOWN);
  const folders = sessionFolders(store.conversations, lastConv);
  sec.innerHTML = `<div class="pl-sec-head"><h2 id="pl-h-yours">${esc(t('pl_yours'))}</h2><span class="pl-count">${mine.length}</span><div class="grow"></div>
    ${folders.length && ui.filter !== 'connectors' && ui.filter !== 'extensions' ? `<label class="pl-folder small muted">${esc(t('sk_folder'))} <select class="select" aria-label="${esc(t('sk_folder'))}"><option value="">${esc(t('sk_no_folder'))}</option>${folders.map((f) => `<option value="${esc(f)}" ${f === ui.project ? 'selected' : ''} title="${esc(f)}">${esc(folderName(f))}</option>`).join('')}</select></label>` : ''}
    ${!full && rest.length ? `<button class="pl-showall" data-a="all" aria-label="${esc(t('pl_show_all_of', { what: t('pl_yours') }))}">${esc(t('pl_show_all'))} ${icon('chevRight', 14)}</button>` : ''}</div>`;
  const pick = sec.querySelector('.pl-folder select');
  if (pick) pick.onchange = () => { ui.project = pick.value; refresh(); };
  const box = h(`<div class="pl-list" role="list" aria-labelledby="pl-h-yours"></div>`);
  for (const p of list) box.appendChild(pluginRow(p));
  if (!list.length) {
    sec.dataset.empty = ui.q.trim() ? '1' : '';
    box.appendChild(h(`<div class="empty-state pl-empty" role="status">${esc(ui.q.trim() ? t('pl_no_match', { q: ui.q.trim() }) : ui.filter === 'all' ? t('pl_none') : t('pl_none_here'))}</div>`));
  }
  sec.appendChild(box);
  if (rest.length) sec.appendChild(h(`<p class="pl-more small muted">${esc(moreLine(rest))}</p>`));
  const all = sec.querySelector('[data-a=all]');
  if (all) all.onclick = () => emit('navigate', { name: 'plugins', params: { section: 'yours' } });
}

const metaOf = (p) => [kindWord(p.kind), p.author].filter(Boolean).join(' · ');

/** `p`'s state as a badge; an error's reason on hover and for a screen reader. */
const pill = (p) => `<span class="pl-st s-${p.state}"${p.reason ? ` title="${esc(p.reason)}"` : ''}>${esc(stateWord(p.state))}${p.reason ? `<span class="sr-only">: ${esc(p.reason)}</span>` : ''}</span>`;

/** The Sign in / Reconnect button `p` needs, or ''. */
const signInHtml = (p) => (p.state === 'signin' || p.state === 'expired'
  ? `<button class="btn sm" data-a="signin" data-fk="signin:${esc(p.key)}">${esc(t(p.state === 'expired' ? 'pl_reconnect' : 'mcp_sign_in'))}</button>` : '');

/** The row of installed plugin `p` (buildPlugins' item): logo, name, kind and author, state, Sign in / Reconnect, menu. */
export function pluginRow(p) {
  const el = h(`<div class="pl-row" role="listitem" data-key="${esc(p.key)}" data-state="${esc(p.state)}">
    <button class="pl-main" data-a="open" data-fk="open:${esc(p.key)}">${logoHtml(p, 32)}<span class="pl-txt"><span class="pl-name" title="${esc(p.title || p.name)}">${esc(p.title || p.name)}</span><span class="pl-meta" title="${esc(metaOf(p))}">${esc(metaOf(p))}</span></span></button>
    ${pill(p)}${signInHtml(p)}
    <button class="icon-btn sm" data-a="menu" data-fk="menu:${esc(p.key)}" aria-haspopup="menu" aria-expanded="false" title="${esc(t('more_actions'))}" aria-label="${esc(t('pl_more_for', { name: p.name }))}">${icon('more', 16)}</button></div>`);
  el.querySelector('[data-a=open]').onclick = () => openDetail(p);
  el.querySelector('[data-a=menu]').onclick = (e) => showMenu(e.currentTarget, menuItems(p), { placement: 'bottom-end', width: 220 });
  const s = el.querySelector('[data-a=signin]');
  if (s) s.onclick = () => signIn(p, s);
  return el;
}

const openDetail = (p, at = null) => emit('navigate', { name: 'plugins', params: { id: p.key, ...(at ? { at } : {}) } });

// ------------------------------------------------------------------ what a plugin can do

/** Sign in to `p`'s server (the browser takes the person until it's done); `b` says it is waiting. */
async function signIn(p, b) {
  if (b) { b.disabled = true; b.textContent = t('mcp_signing_in'); }
  try { await call('mcp_oauth_sign_in', { server: p.name }); } catch (e) { errorToast(e); }
  await refresh();
}

/** Turn `p` on or off. */
async function setOn(p, onNow) {
  if (p.kind === 'skill') {
    try { await call('skill_set_enabled', { name: p.name, scope: p.source, project: ui.project || null, enabled: onNow }); } catch (e) { errorToast(e); }
    await refresh();
    return;
  }
  const set = new Set(store.settings.disabled_mcp_servers || []);
  if (onNow) set.delete(p.name); else set.add(p.name);
  emit('save-settings', { disabled_mcp_servers: [...set] });
  // the servers restart in the background (mcp-changed draws them again); the switch shows the choice meanwhile
  setTimeout(() => refresh(), 1500);
}

async function removeSkill(p) {
  if (!(await confirmDialog(t('sk_remove_confirm', { name: p.name }), { okLabel: t('sk_remove') }))) return;
  try { await call('skill_uninstall', { name: p.name, scope: p.source, project: ui.project || null }); toast(t('sk_removed', { name: p.name })); } catch (e) { errorToast(e); }
  if (store.route.name === 'plugins' && store.route.params.id === p.key) emit('navigate', { name: 'plugins' });
  else await refresh();
}

/** The menu of what `p` can do now: details, on/off, permissions, edit, sign out, logs, update, remove. */
function menuItems(p, inDetail = false) {
  const s = p.server;
  const status = value(data.status) || {};
  const after = (st) => refresh(st);
  const own = p.kind !== 'skill' || p.source !== 'plugin';
  return [
    !inDetail && { label: t('pl_details'), icon: 'info', onClick: () => openDetail(p) },
    own && { label: t(p.state === 'off' ? 'pl_turn_on' : 'pl_turn_off'), icon: 'zap', onClick: () => setOn(p, p.state === 'off') },
    s && s.tools.length && !inDetail && { label: t('pl_permissions'), icon: 'shield', onClick: () => openDetail(p, 'perm') },
    s && s.logs && s.logs.length && !inDetail && { label: t('logs'), icon: 'fileText', onClick: () => openDetail(p, 'logs') },
    p.kind === 'connector' && { label: t('edit'), icon: 'edit', onClick: () => connectorDialog(status, after, p.name) },
    p.kind === 'server' && { label: t('edit_config'), icon: 'edit', onClick: () => editConfig(status, after) },
    p.ext && { label: t('ext_reconfigure'), icon: 'sliders', onClick: () => reconfigure(p.ext, after) },
    p.kind === 'extension' && p.update && { label: t('ed_update', { v: p.update.version }), icon: 'download', onClick: () => { toast(t('ed_downloading')); return updateExtension(p.update, document.createElement('button'), after); } },
    p.kind === 'skill' && p.update && { label: t('sl_update'), icon: 'download', onClick: () => addFromCatalog(catalog().find((c) => c.key === `sl:${p.update.id}`)) },
    s && oauthActions(s).includes('sign_out') && { label: t('mcp_sign_out'), icon: 'logout', onClick: async () => { try { await call('mcp_oauth_sign_out', { server: p.name }); } catch (e) { errorToast(e); } await refresh(); } },
    { sep: true },
    p.kind === 'connector' && { label: t('cc_remove'), icon: 'trash', danger: true, onClick: async () => { await removeConnector(status, s, after); if (store.route.params.id) emit('navigate', { name: 'plugins' }); } },
    p.ext && { label: t('ext_uninstall'), icon: 'trash', danger: true, onClick: () => uninstallExtension(p.ext, (st) => { if (store.route.params.id) emit('navigate', { name: 'plugins' }); else after(st); }) },
    p.kind === 'skill' && own && { label: t('sk_remove'), icon: 'trash', danger: true, onClick: () => removeSkill(p) },
  ];
}

/** The page's own ⋯: the configuration file and the servers, and Settings → Developer. */
function pageMenu(anchor) {
  const status = value(data.status) || {};
  showMenu(anchor, [
    { label: t('reload'), icon: 'refreshCw', onClick: async () => { try { await refresh(await call('mcp_reload')); } catch (e) { errorToast(e); } } },
    status.config && { label: t('edit_config'), icon: 'edit', onClick: () => editConfig(status, (st) => refresh(st)) },
    status.config_path && { label: t('open_file'), icon: 'file', onClick: () => call('open_path', { path: status.config_path }).catch(errorToast) },
    status.claude_desktop_config && { label: t('import_claude'), icon: 'download', onClick: () => emit('open-settings', 'import') },
    { sep: true },
    { label: t('pl_dev_settings'), icon: 'settings', onClick: () => emit('open-settings', 'developer') },
  ], { placement: 'bottom-end', width: 240 });
}

/** Add: every way to add each kind, and the catalogs. */
function addMenu(anchor) {
  const status = value(data.status) || {};
  const after = (st) => refresh(st);
  const browse = (k) => () => emit('navigate', { name: 'plugins', params: { section: k } });
  showMenu(anchor, [
    { header: t('pl_f_connectors') },
    data.connectors !== null && { label: t('cd_title'), icon: 'search', onClick: browse('connectors') },
    { label: t('pl_add_connector'), icon: 'globe', onClick: () => connectorDialog(status, after) },
    { label: t('pl_add_local'), icon: 'terminal', onClick: () => editConfig(status, after) },
    { header: t('pl_f_extensions') },
    data.extensions !== null && { label: t('ed_title'), icon: 'search', onClick: browse('extensions') },
    { label: t('pl_add_extension'), icon: 'download', onClick: () => installExtension(after) },
    { header: t('pl_f_skills') },
    data.library !== null && { label: t('pl_browse_skills'), icon: 'search', onClick: browse('skills') },
    { label: t('pl_add_skill'), icon: 'file', onClick: () => installSkill(ui.project || null, () => refresh()) },
    { label: t('sk_create'), icon: 'edit', onClick: () => createSkill() },
  ], { placement: 'bottom-end', width: 260 });
}

// ------------------------------------------------------------------ the catalogs

/** What catalog entry `c`'s button says: {label} to add or update, or {word, cls} for a state. */
function entryButton(c) {
  const e = c.entry;
  if (c.kind === 'skill') {
    const st = entryStatus(e);
    return st.action === 'add' || st.action === 'update' ? { label: st.label } : { word: st.label, cls: st.action === 'added' ? 's-connected' : 's-muted' };
  }
  if (c.state === 'add') return { label: t(c.kind === 'extension' ? 'install' : 'cc_add') };
  if (c.state === 'update') return { label: t('ed_update', { v: e.version }) };
  if (c.state === 'added') return { word: t(c.kind === 'connector' ? 'cd_added' : 'ed_installed'), cls: 's-connected' };
  return { word: t('ed_no_build_t'), cls: 's-muted' };
}

function cardEl(c) {
  const b = entryButton(c);
  const mine = busy && busy.key === c.key;
  const pct = mine && busy.total ? Math.min(100, Math.round((busy.downloaded / busy.total) * 100)) : null;
  const right = mine
    ? `<div class="pl-busy small" role="status"><span>${esc(t(c.kind === 'extension' ? 'ed_downloading' : 'sl_downloading'))} <span class="pct">${pct === null ? '' : `${pct}%`}</span></span>
        ${c.kind === 'extension' ? `<div class="upd-bar ${pct === null ? 'indeterminate' : ''}" role="progressbar" aria-label="${esc(t('ed_downloading'))}" aria-valuemin="0" aria-valuemax="100" ${pct === null ? '' : `aria-valuenow="${pct}"`}><span style="width:${pct === null ? 30 : pct}%"></span></div>
        <button class="btn sm ghost" data-a="cancel">${esc(t('cancel'))}</button>` : '<span class="spinner"></span>'}</div>`
    : b.label ? `<button class="btn sm" data-a="add" data-fk="add:${esc(c.key)}" ${busy ? 'disabled' : ''} aria-label="${esc(b.label)}: ${esc(c.name)}">${esc(b.label)}</button>`
      : `<span class="pl-st ${b.cls}">${esc(b.word)}</span>`;
  const el = h(`<div class="pl-card" role="listitem" data-key="${esc(c.key)}">
    <button class="pl-main" data-a="about" data-fk="about:${esc(c.key)}">${logoHtml(c, 32)}<span class="pl-txt"><span class="pl-name" title="${esc(c.name)}">${esc(c.name)}</span><span class="pl-desc" title="${esc(c.description || '')}">${esc(c.description || '')}</span><span class="pl-meta" title="${esc(metaOf(c))}">${esc(metaOf(c))}</span></span></button>
    ${right}
    ${failed[c.key] ? `<div class="pl-fail small" role="alert">${esc(failed[c.key])}</div>` : ''}</div>`);
  el.querySelector('[data-a=about]').onclick = () => aboutEntry(c);
  const add = el.querySelector('[data-a=add]');
  if (add) add.onclick = () => addFromCatalog(c);
  const cancel = el.querySelector('[data-a=cancel]');
  if (cancel) cancel.onclick = () => call('extension_directory_cancel').catch(errorToast);
  return el;
}

/** The download's bar moves in place, so a focused Cancel stays focused. */
function moveBar() {
  const el = busy && document.querySelector(`.pl-card[data-key="${CSS.escape(busy.key)}"] .pl-busy`);
  if (!el || !busy.total) { page && page.draw(); return; }
  const pct = Math.min(100, Math.round((busy.downloaded / busy.total) * 100));
  el.querySelector('.pct').textContent = `${pct}%`;
  const bar = el.querySelector('.upd-bar');
  if (!bar) return;
  bar.classList.remove('indeterminate');
  bar.setAttribute('aria-valuenow', String(pct));
  bar.querySelector('span').style.width = `${pct}%`;
}

/** Add catalog entry `c` through its own flow: a connector's form (its domain shown first), an extension's download
 *  and preview, a skill's download and trust prompt. Nothing is installed before the person says yes there. */
async function addFromCatalog(c) {
  if (!c) return;
  const status = value(data.status) || {};
  const redraw = () => page && page.draw();
  if (c.kind === 'connector') { connectorDialog(status, (st) => refresh(st), null, { name: freeName(c.entry, status), url: c.entry.url }); return; }
  if (busy) return;
  busy = { key: c.key, id: c.entry.id, downloaded: 0, total: c.kind === 'extension' ? c.entry.asset.size : 0 };
  delete failed[c.key];
  redraw();
  let got;
  try { got = await call(c.kind === 'extension' ? 'extension_directory_download' : 'skill_library_download', { id: c.entry.id }); } catch (err) {
    busy = null;
    if (!err || err.kind !== 'cancelled') failed[c.key] = errorText(err);
    redraw();
    return;
  }
  busy = null;
  redraw();
  if (c.kind === 'extension') {
    try { await installDownloaded(c.entry, got, (st) => refresh(st)); } catch (err) { failed[c.key] = errorText(err); redraw(); }
    return;
  }
  trustDialog(got, async (s) => { toast(t(got.update ? 'sl_updated_toast' : 'sl_added_toast', { name: (s && s.name) || c.name })); await refresh(); }, (err) => { failed[c.key] = errorText(err); redraw(); });
}

/** A catalog entry in full: what it is, who made it, where it comes from, and Add. */
function aboutEntry(c) {
  const e = c.entry;
  const facts = c.kind === 'connector'
    ? [[t('pl_fact_address'), `<span class="mono">${esc(e.domain)}</span>`], [t('pl_fact_signin'), esc(t('cd_auth_' + (e.auth || 'none')))], [t('pl_fact_category'), esc(c.categoryLabel)]]
    : c.kind === 'extension'
      ? [[t('pl_fact_from'), esc(e.publisher)], [t('ext_license'), esc(e.license || '')], [t('pl_fact_version'), esc(e.version || '')], ...(e.asset ? [[t('pl_fact_size'), esc(humanSize(e.asset.size))]] : []), ...(e.runtime && e.runtime !== 'binary' ? [[t('pl_fact_needs'), esc(t('ed_needs_' + e.runtime))]] : []), [t('pl_fact_category'), esc(c.categoryLabel)]]
      : [[t('pl_fact_from'), esc(entryFacts(e))], [t('pl_fact_files'), esc(t('sl_files', { n: e.files }))], [t('pl_fact_size'), esc(humanSize(e.size || 0))], [t('pl_fact_category'), esc(c.categoryLabel)]];
  const link = c.kind === 'connector' ? e.docs_url : c.kind === 'extension' ? e.repository : e.homepage;
  const body = h(`<div class="pl-about"><div class="pl-dhead">${logoHtml(c, 40)}<div class="pl-dtitle"><div class="pl-name">${esc(c.name)}</div><div class="pl-meta">${esc(metaOf(c))}</div></div></div>
    <p>${esc(c.description || '')}</p>
    <dl class="pl-facts">${facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>
    <p class="small muted">${esc(t(SECTION_NOTE[groupOf(c.kind)]))}</p></div>`);
  upgradeLogos(body);
  const b = entryButton(c);
  const footer = [];
  if (link) footer.push(button(t(c.kind === 'connector' ? 'cd_docs' : c.kind === 'extension' ? 'ed_source' : 'sl_source'), 'ghost', () => call('open_external', { url: link }).catch(errorToast)));
  footer.push(button(t('close'), '', () => m.close()));
  if (b.label) footer.push(button(b.label, 'primary', () => { m.close(); addFromCatalog(c); }));
  const m = modal({ title: c.name, body, wide: true, footer });
}

// ------------------------------------------------------------------ a plugin's detail

async function renderDetail(view, params) {
  const key = String(params.id);
  view.innerHTML = `<div class="page pl-page"><div class="page-inner pl-inner"><div class="pl-detail" aria-busy="true"><div class="pl-row pl-skel"><span class="sk-logo"></span><span class="sk-lines"><span></span><span></span></span></div><span class="sr-only" role="status">${esc(t('pl_loading'))}</span></div></div></div>`;
  const route = store.route;
  const draw = () => {
    const p = installed().find((x) => x.key === key);
    const root = $('.pl-inner', view);
    if (!root) return;
    if (!p) { root.replaceChildren(h(`<div class="empty-state" role="status">${esc(t('pl_gone'))}</div>`)); return; }
    const at = document.activeElement && view.contains(document.activeElement) ? document.activeElement.dataset.fk : null;
    detailInto(root, p);
    upgradeLogos(root);
    if (at) root.querySelector(`[data-fk="${CSS.escape(at)}"]`)?.focus({ preventScroll: true });
  };
  page = { view, params, draw };
  await load();
  if (store.route !== route) return;
  draw();
  if (params.at) $(`#pl-${params.at}`, view)?.scrollIntoView({ block: 'start' });
}

function detailInto(root, p) {
  const s = p.server;
  const conf = s ? (((value(data.status) || {}).config || {}).mcpServers || {})[p.name] || {} : null;
  const own = p.kind !== 'skill' || p.source !== 'plugin';
  const facts = [[t('pl_fact_kind'), esc(kindWord(p.kind))], ...(p.author ? [[t('pl_fact_from'), esc(p.author)]] : []), [t('pl_fact_state'), `${esc(stateWord(p.state))}${p.reason ? ` · ${esc(p.reason)}` : ''}`]];
  if (s && conf.url) facts.push([t('pl_fact_address'), `<span class="mono">${esc(conf.url)}</span>`]);
  if (s && conf.command) facts.push([t('ext_runs'), `<code class="mono">${esc([conf.command, ...(conf.args || [])].join(' '))}</code>`]);
  const info = (s && s.server_info && s.server_info.serverInfo) || {};
  if (info.version) facts.push([t('pl_fact_version'), esc(`${info.title || info.name || ''} ${info.version}`.trim())]);
  if (s) facts.push([t('pl_fact_tools'), esc(t(s.tools.length === 1 ? 'tools_count_one' : 'tools_count', { n: s.tools.length }))]);
  if (p.skill) facts.push([t('pl_fact_location'), `<span class="mono">${esc(p.skill.path)}</span>`]);
  // the permissions as drawn, kept while the tools are the same: a redraw (a server changed elsewhere) leaves an open
  // menu and the choices being made in it alone
  const keptPerm = root.querySelector('#pl-perm');
  root.innerHTML = `<button class="crumb" data-a="back" style="margin-bottom:10px">${icon('arrowLeft', 15)} ${esc(t('pl_title'))}</button>
    <div class="pl-dhead">${logoHtml(p, 48)}<div class="pl-dtitle"><h1>${esc(p.title || p.name)}</h1><div class="pl-meta">${esc(metaOf(p))}</div></div>
      <div class="pl-dacts">${pill(p)}${signInHtml(p)}
        ${own ? `<label class="switch" title="${esc(t('enabled'))}"><input type="checkbox" data-fk="on" aria-label="${esc(t('enabled'))} · ${esc(p.name)}" ${p.state === 'off' ? '' : 'checked'}><span class="track"></span></label>` : ''}
        <button class="icon-btn" data-a="menu" data-fk="dmenu" aria-haspopup="menu" aria-expanded="false" title="${esc(t('more_actions'))}" aria-label="${esc(t('pl_more_for', { name: p.name }))}">${icon('more', 18)}</button></div></div>
    <div class="pl-derr"></div>
    <section class="pl-dsec" aria-labelledby="pl-overview"><h2 id="pl-overview">${esc(t('pl_overview'))}</h2>
      ${p.description ? `<p class="pl-ddesc">${esc(p.description)}</p>` : ''}
      <dl class="pl-facts">${facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>
      <div class="pl-dmore"></div></section>`;
  const after = (st) => refresh(st);
  root.querySelector('[data-a=back]').onclick = () => emit('navigate', { name: 'plugins' });
  root.querySelector('[data-a=menu]').onclick = (e) => showMenu(e.currentTarget, menuItems(p, true), { placement: 'bottom-end', width: 220 });
  const sb = root.querySelector('[data-a=signin]');
  if (sb) sb.onclick = () => signIn(p, sb);
  const sw = root.querySelector('.pl-dacts .switch input');
  if (sw) sw.addEventListener('change', () => setOn(p, sw.checked));
  if (s && s.error && p.state === 'error') root.querySelector('.pl-derr').appendChild(errorNotice(s.error_info || s.error));
  const more = root.querySelector('.pl-dmore');
  if (p.ext) more.appendChild(extensionControls(p.ext, after, p.update && { version: p.update.version, run: (b) => updateExtension(p.update, b, after) }));
  if (p.skill) {
    const dir = String(p.skill.path).replace(/[\\/]SKILL\.md$/i, '');
    more.appendChild(button(t('pl_show_folder'), 'sm ghost', () => call('open_path', { path: dir }).catch(errorToast)));
  }
  if (s) {
    const sig = JSON.stringify([p.key, p.state === 'connected', s.tools.map((x) => [x.name, x.title, x.read_only, x.destructive])]);
    let perm = keptPerm && keptPerm.dataset.sig === sig ? keptPerm : null;
    if (!perm) {
      perm = h(`<section class="pl-dsec" id="pl-perm" aria-labelledby="pl-perm-h"><h2 id="pl-perm-h">${esc(t('pl_tools'))}</h2></section>`);
      perm.dataset.sig = sig;
      perm.appendChild(s.tools.length ? toolPolicies(s) : h(`<p class="small muted">${esc(t(p.state === 'connected' ? 'pl_no_tools' : 'pl_tools_later'))}</p>`));
    }
    root.appendChild(perm);
    const logs = serverLogs(s);
    if (logs) {
      const sec = h(`<section class="pl-dsec" id="pl-logs" aria-labelledby="pl-logs-h"><h2 id="pl-logs-h">${esc(t('logs'))}</h2></section>`);
      sec.appendChild(logs);
      root.appendChild(sec);
    }
  }
}

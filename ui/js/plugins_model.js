// The Plugins page's one model of everything that extends Claude (no DOM; tested in Node): the installed
// plugins from the four sources (MCP servers and connectors with mcp_status, desktop extensions, skills with
// skills_list) and the catalogs' entries (connector_directory, extension_directory, skill_library), each with a
// kind, its author or source, its state in words, and where its logo comes from; search, filter and sort.
import { t } from './i18n.js';
import { hasWords } from './util.js';
import { errorText } from './neterr.js';
import { installedExtension } from './extensions_page.js';
import { tileColor } from './connector_directory.js';
import { entryAction } from './extension_directory.js';

/** The kinds, in the order "sort by kind" puts them. */
export const KINDS = ['connector', 'server', 'extension', 'skill'];

/** The filter a kind is under: every MCP server is a connector there, remote or local. */
export const groupOf = (kind) => (kind === 'skill' ? 'skills' : kind === 'extension' ? 'extensions' : 'connectors');

/** The filters to offer: Extensions only when there are some, installed or in the catalog. */
export const filtersFor = (installed, catalog) => ['all', 'connectors', 'skills', ...([...installed, ...catalog].some((p) => p.kind === 'extension') ? ['extensions'] : [])];

const hostOf = (url) => { try { return new URL(url).hostname || null; } catch { return null; } };
// code hosting and package sites: their icon would be the host's, not the plugin's
const NOT_THEIRS = /(^|\.)(github\.com|githubusercontent\.com|gitlab\.com|npmjs\.com|pypi\.org)$/;
const ownHost = (url) => { const h = hostOf(url); return h && !NOT_THEIRS.test(h) ? h : null; };
const baseName = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || '';

/** The state of MCP server `s` (an mcp_status entry): 'off', 'connected', 'starting', 'signin' (never signed in),
 *  'expired' (signed in before, the sign-in no longer works) or 'error'; `disabled`: the names turned off in Settings. */
export function serverState(s, disabled = []) {
  if (disabled.includes(s.name) || s.status === 'disabled') return 'off';
  if (s.status === 'connected') return 'connected';
  if (s.status === 'starting' || s.status === 'reconnecting') return 'starting';
  if (s.status === 'needs_auth') return s.signed_in ? 'expired' : 'signin';
  return 'error';
}

/** A state in words. */
export const stateWord = (state) => t('pl_st_' + state);

/** Why server `s` failed, in words (its coded error said plainly, else its error's text), or ''. */
export const reasonOf = (s) => (s.error_info || s.error ? errorText(s.error_info || s.error) : '');

/** The installed plugins from `src`: {status (mcp_status), skills (skills_list), connectors, extensions, library
 *  (the catalogs as their commands answer, localized; null when missing), disabled (disabled_mcp_servers),
 *  seen ({at: {key: ms}}: when each was first seen), folder (the project folder's name)}. */
export function buildPlugins(src) {
  const { status = {}, skills = [], connectors = null, extensions = null, library = null, disabled = [], seen = {}, folder = '' } = src;
  const config = (status.config && status.config.mcpServers) || {};
  const out = [];
  for (const s of status.servers || []) {
    const conf = config[s.name] || {};
    const ext = installedExtension(status, s.name);
    const kind = ext ? 'extension' : s.transport === 'http' ? 'connector' : 'server';
    const listed = kind === 'connector' ? (connectors || []).find((c) => c.configured === s.name) : null;
    const dir = ext ? (extensions || []).find((e) => e.installed && e.installed.name === s.name) : null;
    const host = kind === 'connector' ? hostOf(conf.url) : dir ? ownHost(dir.homepage) : null;
    const info = (s.server_info && s.server_info.serverInfo) || {};
    const author = kind === 'connector' ? (listed ? listed.domain : host || '')
      : kind === 'extension' ? (dir ? dir.publisher : ext.version ? `v${ext.version}` : '')
        : baseName(conf.command);
    const state = serverState(s, disabled);
    out.push({
      key: `server:${s.name}`, kind, name: s.name, title: ext && ext.display_name && ext.display_name !== s.name ? ext.display_name : '',
      description: (listed && listed.description) || (dir && dir.description) || info.description || '',
      author, state, reason: state === 'error' ? reasonOf(s) : '', icons: info.icons || [], host,
      added: (seen.at || {})[`server:${s.name}`] ?? 0,
      server: s, ext, update: dir && dir.update && dir.asset ? dir : null,
    });
  }
  for (const k of skills) {
    const own = k.source === 'project' || k.source === 'plugin' ? k.source : 'personal';
    const lib = own === 'personal' ? (library || []).find((e) => e.name === k.name && (e.state === 'added' || e.state === 'update')) : null;
    const author = own === 'plugin' ? String(k.plugin || '').split('@')[0] : own === 'project' ? folder : lib ? lib.author : t('pl_src_personal');
    const key = `skill:${own}:${k.name}`;
    out.push({
      key, kind: 'skill', name: k.name, description: k.description || '', author, source: own,
      state: k.enabled === false ? 'off' : 'on', reason: '', icons: [], host: null,
      added: (seen.at || {})[key] ?? 0, skill: k, update: lib && lib.state === 'update' ? lib : null,
    });
  }
  return out;
}

/** The catalogs' entries as one list of `{key, kind, name, description, author, category, categoryLabel, host,
 *  state ('add' | 'added' | 'update' | 'taken' | 'none'), entry}`, in each catalog's own order. */
export function buildCatalog({ connectors = null, extensions = null, library = null }) {
  const out = [];
  for (const c of connectors || []) {
    out.push({ key: `cd:${c.name}`, kind: 'connector', name: c.name, description: c.description, author: c.domain, category: c.category, categoryLabel: c.categoryLabel, host: c.domain, icons: [], state: c.configured ? 'added' : 'add', entry: c });
  }
  for (const e of extensions || []) {
    const act = entryAction(e);
    out.push({ key: `ed:${e.id}`, kind: 'extension', name: e.name, description: e.description, author: e.publisher, category: e.category, categoryLabel: e.categoryLabel, host: ownHost(e.homepage), icons: [], state: { install: 'add', installed: 'added', update: 'update', none: 'none' }[act], entry: e });
  }
  for (const e of library || []) {
    out.push({ key: `sl:${e.id}`, kind: 'skill', name: e.name, description: e.description, about: e.about || '', author: e.author, category: e.category, categoryLabel: e.categoryLabel, host: null, icons: [], state: e.state === 'added' || e.state === 'update' || e.state === 'taken' ? e.state : 'add', entry: e });
  }
  return out;
}

/** The kind of `p` in words. */
export const kindWord = (kind) => t('pl_kind_' + kind);

/** The plugins whose name, description (a library skill's longer one too), author, kind or category hold every word of `q` (any case, Turkish İ/ı too). */
export const searchPlugins = (list, q) => list.filter((p) => hasWords(`${p.name} ${p.title || ''} ${p.description || ''} ${p.about || ''} ${p.author || ''} ${kindWord(p.kind)} ${p.categoryLabel || ''}`, q));

/** The plugins under filter `f` ('all', 'connectors', 'skills', 'extensions'). */
export const filterPlugins = (list, f) => (f && f !== 'all' ? list.filter((p) => groupOf(p.kind) === f) : list);

const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });

/** `list` sorted by 'name', 'recent' (the latest first seen first, then by name) or 'kind' (then by name); a copy. */
export function sortPlugins(list, by = 'name') {
  const kindAt = (p) => KINDS.indexOf(p.kind);
  const cmp = by === 'recent' ? (a, b) => (b.added || 0) - (a.added || 0) || byName(a, b)
    : by === 'kind' ? (a, b) => kindAt(a) - kindAt(b) || byName(a, b)
      : byName;
  return [...list].sort(cmp);
}

/** `seen` ({init, at}) with every plugin of `list` it doesn't know stamped `now`; the first time, all of them 0 (when
 *  they came is unknown: they sort as the oldest). Kept in local storage: "recently added" is when the app first saw it. */
export function stampSeen(list, seen, now) {
  const first = !(seen && seen.init);
  const at = { ...((seen && seen.at) || {}) };
  for (const p of list) if (!(p.key in at)) at[p.key] = first ? 0 : now;
  return { init: true, at };
}

/** A name's initial for its tile: its first letter or digit, as a capital ('?' for none). */
export function initial(name) {
  const m = String(name || '').match(/[\p{L}\p{N}]/u);
  return m ? m[0].toLocaleUpperCase() : '?';
}

/** Where `p`'s logo comes from: the icon it declares (`{icons}`), else its website's icon (`{host}`), else a tile
 *  with its initial in a colour of its name (`{tile, color}`). The tile is also what an icon that fails falls back to. */
export function logoFor(p) {
  if (Array.isArray(p.icons) && p.icons.some((i) => i && typeof i.src === 'string')) return { icons: p.icons };
  if (p.host) return { host: p.host };
  return tileOf(p.name);
}

/** The tile of `name`. */
export const tileOf = (name) => ({ tile: initial(name), color: tileColor(name) });

/** "A, B and 3 more": the names of `rest` (the plugins not shown), two named. */
export function moreLine(rest) {
  if (!rest.length) return '';
  const names = rest.slice(0, 2).map((p) => p.name).join(', ');
  return rest.length > 2 ? t('pl_and_more', { names, n: rest.length - 2 }) : names;
}

// The curated remote MCP servers shipped with the app (connector_directory command), as the Plugins page's
// Connectors catalog shows them: each entry's language, search, a monogram tile for one with no logo, and a free
// name; Add opens the custom connector form filled in, the server's domain shown before any sign-in.
import { t } from './i18n.js';

/** Entry `c` of the directory as the dialog shows it: description and category in language `lang`. */
export function localize(c, lang) {
  const d = c.description;
  const description = typeof d === 'string' ? d : (d && (d[lang] || d.en)) || '';
  return { ...c, description, categoryLabel: t('cd_cat_' + c.category) };
}

/** Which of the TILE_COLORS colours the tile of `name` gets: the same for a name every time. */
export const TILE_COLORS = 8;
export function tileColor(name) {
  let n = 0;
  for (const ch of String(name || '')) n = (n * 31 + ch.codePointAt(0)) >>> 0;
  return n % TILE_COLORS;
}

/** A name for entry `c` that no configured server has yet. */
export function freeName(c, status) {
  const taken = new Set(Object.keys(((status && status.config) || {}).mcpServers || {}));
  let n = c.name;
  for (let i = 2; taken.has(n); i++) n = `${c.name} ${i}`;
  return n;
}

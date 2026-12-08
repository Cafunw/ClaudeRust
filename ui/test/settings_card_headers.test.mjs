// npm run test:ui — a row of the Plugins page (an MCP server, an extension, a skill, a catalog entry) never runs
// out of its place in a narrow window: its name and line are cut short with the whole text in a tooltip, its badge
// never breaks in two, and in a narrow page its badge and buttons wrap under the name.
import test from 'node:test';
import assert from 'node:assert/strict';
import { source } from './source.mjs';

test('a row cuts its name and its line short, with all of it in a tooltip', () => {
  const s = source('../js/plugins_page.js');
  const row = s.slice(s.indexOf('export function pluginRow('), s.indexOf('const openDetail'));
  assert.match(row, /<span class="pl-name" title="\$\{esc\(p\.title \|\| p\.name\)\}">\$\{esc\(p\.title \|\| p\.name\)\}<\/span>/);
  assert.match(row, /<span class="pl-meta" title="\$\{esc\(metaOf\(p\)\)\}">\$\{esc\(metaOf\(p\)\)\}<\/span>/);
  const card = s.slice(s.indexOf('function cardEl('), s.indexOf('function moveBar('));
  assert.match(card, /<span class="pl-desc" title="\$\{esc\(c\.description \|\| ''\)\}">/);
});

test('a narrow page wraps a row\'s badge and buttons under the name, and its text can shrink', () => {
  const css = source('../css/app.css');
  assert.match(css, /\.pl-inner \{[^}]*container-type: inline-size;/);
  assert.match(css, /\.pl-main \{[^}]*min-width: 0;/);
  assert.match(css, /\.pl-name \{[^}]*text-overflow: ellipsis; white-space: nowrap;/);
  const narrow = css.slice(css.indexOf('@container (max-width: 520px) {'), css.indexOf('/* a plugin\'s detail'));
  assert.match(narrow, /\.pl-row \{ flex-wrap: wrap; \}/);
  assert.match(css, /\.pl-st \{[^}]*white-space: nowrap;/, 'a badge never breaks in two');
  assert.match(css, /@container \(max-width: 640px\) \{ \.pl-grid \{ grid-template-columns: minmax\(0, 1fr\); \} \}/, 'one column of catalog entries');
});

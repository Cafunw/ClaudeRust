// npm run test:ui — a plugin with no logo of its own is told apart at a glance without shipping anyone's logo:
// a tile with its name's initial in one of eight colours per name (ui/js/plugins_model.js, connector_directory.js),
// readable (WCAG AA) in the light and the dark theme (ui/css/app.css .cd-tile).
import './stub_globals.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tileColor, TILE_COLORS } from '../js/connector_directory.js';
import { initial } from '../js/plugins_model.js';
import { contrast } from '../e2e/contrast.mjs';
import { source } from './source.mjs';

const DIRECTORY = JSON.parse(readFileSync(new URL('../../src-tauri/src/connector_directory.json', import.meta.url), 'utf8'));

test("a tile shows the name's first letter or digit, as a capital", () => {
  assert.equal(initial('GitHub'), 'G');
  assert.equal(initial('monday.com'), 'M');
  assert.equal(initial('  (beta) tools'), 'B', 'past what is no letter');
  assert.equal(initial('7zip'), '7');
  assert.equal(initial('çiçek'), 'Ç');
  assert.equal(initial('ıslak'), 'I');
  assert.equal(initial(''), '?');
});

test('every entry gets a tile, the same one every time, in every colour', () => {
  assert.deepEqual(DIRECTORY.map((c) => tileColor(c.name)), DIRECTORY.map((c) => tileColor(c.name)));
  assert.ok(DIRECTORY.every((c) => tileColor(c.name) >= 0 && tileColor(c.name) < TILE_COLORS));
  // every colour is used
  assert.equal(new Set(DIRECTORY.map((c) => tileColor(c.name))).size, TILE_COLORS);
});

test('each tile colour is readable in both themes', () => {
  const CSS = source('../css/app.css');
  const hex = (v) => `rgb(${parseInt(v.slice(1, 3), 16)}, ${parseInt(v.slice(3, 5), 16)}, ${parseInt(v.slice(5, 7), 16)})`;
  for (const theme of ['', ':root[data-theme="dark"] ']) {
    for (let i = 0; i < TILE_COLORS; i++) {
      const m = new RegExp(`^${theme.replace(/[[\]()"]/g, '\\$&')}\\.cd-tile\\.t${i} \\{ background: (#[0-9a-f]{6}); color: (#[0-9a-f]{6}); \\}`, 'm').exec(CSS);
      assert.ok(m, `no ${theme}.cd-tile.t${i}`);
      const r = contrast(hex(m[2]), [hex(m[1])]);
      assert.ok(r >= 4.5, `${theme || 'light '}tile ${i}: ${r.toFixed(2)}`);
    }
  }
});

// npm run test:ui — Settings pages: every page renders into its own container
// (a slow page never draws into the next one), the Plugins page shows the folder
// picked last, and an outside edit of the MCP config is announced.
import './stub_globals.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setLanguage, t } from '../js/i18n.js';
import { source } from './source.mjs';

const read = source;
const SETTINGS = read('../js/settings.js');

test('each Settings page renders into a container of its own, replaced when another page is shown', () => {
  const show = SETTINGS.slice(SETTINGS.indexOf('function show(id)'), SETTINGS.indexOf('// redraw for changes made elsewhere'));
  assert.match(show, /const page = h\('<div class="settings-page"><\/div>'\);\s*body\.replaceChildren\(page\);/);
  assert.match(show, /RENDER\[id\]\(page, /, 'the page draws into its container, not the shared body');
  assert.doesNotMatch(show, /RENDER\[id\]\(body/);
});

test('the Plugins page shows the skills of the folder picked last, not of a slower earlier pick', () => {
  const src = read('../js/plugins_page.js');
  const load = src.slice(src.indexOf('function load(each'), src.indexOf('/** The installed plugins'));
  assert.match(load, /const mine = \+\+loads;/);
  // every answer (a value, an error) is kept only when no newer load started meanwhile
  assert.match(load, /const keep = \(k, v\) => \{ if \(mine === loads\) \{ data\[k\] = v; each\(k\); \} \};/);
  assert.match(load, /p\.then\(\(v\) => keep\(k, v\), \(e\) => keep\(k, \{ error: e \}\)\)/);
});

test('an outside edit of the MCP config is announced, in both languages', () => {
  assert.match(SETTINGS, /onBackend\('mcp-config-reloaded', \(\) => toast\(t\('mcp_config_reloaded'\)\)\)/);
  setLanguage('en');
  assert.equal(t('mcp_config_reloaded'), 'The MCP config file changed: servers reloaded.');
  setLanguage('tr');
  assert.equal(t('mcp_config_reloaded'), 'MCP yapılandırma dosyası değişti: sunucular yeniden yüklendi.');
  setLanguage('en');
});

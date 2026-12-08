// npm run test:ui — a way to connectors from the chat (the composer's tools menu: "Add connectors…",
// and "Manage connectors" once there are some), and Settings → Developer led by the ways to add a
// server, with the rest of what it does under ⋯.
import './stub_globals.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { source } from './source.mjs';
import { setLanguage, t } from '../js/i18n.js';
import { connectorItems } from '../js/composer.js';

const add = () => 'add';
const manage = () => 'manage';

test('the tools menu offers to add connectors, and to manage them once there are some', () => {
  setLanguage('en');
  const none = connectorItems(false, [], add, manage);
  assert.deepEqual(none.map((i) => i.label || (i.sep && '—')), ['—', 'Add connectors…']);
  assert.equal(none[1].onClick, add);
  const some = connectorItems(false, [{ name: 'evalmcp', status: 'failed' }], add, manage);
  assert.deepEqual(some.map((i) => i.label || (i.sep && '—')), ['—', 'Add connectors…', 'Manage connectors']);
  assert.equal(some[2].onClick, manage);
  setLanguage('tr');
  assert.equal(connectorItems(false, [], add, manage)[1].label, 'Bağlayıcı ekle…');
  setLanguage('en');
});

test('a Claude Code session, whose CLI has its own servers, has no such entry', () => {
  assert.deepEqual(connectorItems(true, [{ name: 'x' }], add, manage), []);
});

test('a menu draws a line only between groups (the tools menu of a Code session with no servers had two in a row)', () => {
  const util = source('../js/util.js');
  assert.match(util, /if \(it\.sep\) \{ if \(el\.lastElementChild && !el\.lastElementChild\.matches\('\.menu-sep'\)\) el\.appendChild/);
  assert.match(util, /if \(el\.lastElementChild && el\.lastElementChild\.matches\('\.menu-sep'\)\) el\.lastElementChild\.remove\(\);\n\s+document\.body\.appendChild\(el\);/);
});

test('the tools menu puts them after the servers, adding and managing them on the Plugins page', () => {
  const s = source('../js/composer.js');
  assert.match(s, /items\.push\(\.\.\.connectorItems\(ccCode, store\.mcpServers, addConnectors, \(\) => emit\('navigate', \{ name: 'plugins', params: \{ filter: 'connectors' \} \}\)\)\);/);
  assert.match(s, /function addConnectors\(\) \{\n\s+emit\('navigate', \{ name: 'plugins', params: \{ section: 'connectors' \} \}\);/);
});

test('Settings → Developer keeps the configuration file and the logs, and leads to the Plugins page for the rest', () => {
  const s = source('../js/settings.js');
  const page = s.slice(s.indexOf('  async developer(body, tab) {'), s.indexOf('  async code(body) {'));
  assert.match(page, /<button class="btn sm primary" data-a="plugins">\$\{esc\(t\('pl_open'\)\)\}<\/button>/);
  assert.match(page, /onclick = \(\) => \{ tab\.close\(\); emit\('navigate', \{ name: 'plugins' \}\); \};/);
  const lead = page.slice(page.indexOf('actions.replaceChildren('), page.indexOf('logs.replaceChildren();'));
  assert.deepEqual([...lead.matchAll(/button\(t\('(\w+)'\)/g)].map((m) => m[1]), ['edit_config', 'open_file', 'reload', 'import_claude']);
  assert.match(page, /d\.appendChild\(serverLogs\(s\)\);/, 'each server\'s logs');
  assert.doesNotMatch(page, /connectorDialog|openDirectory|installExtension|toolPolicies/, 'adding and managing servers is the Plugins page\'s');
  assert.doesNotMatch(s, /\['skills', 'book', 'sk_title'\]/, 'no Skills tab: the Plugins page has them');
});
// npm run test:ui — the Plugins page's one model (ui/js/plugins_model.js): the installed plugins built from the four
// sources (MCP servers and connectors, desktop extensions, skills; the catalogs naming what they know of them), the
// catalogs' entries, search, filter and sort, the state in words for each kind in both languages, "recently added",
// and where each logo comes from (a declared icon, the site's icon, a tile), with the tile as the fallback.
import './stub_globals.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { source } from './source.mjs';
import { setLanguage, t } from '../js/i18n.js';
import { localize } from '../js/connector_directory.js';
import { localizeEntry } from '../js/extension_directory.js';
import { localizeSkill } from '../js/skill_library.js';
import { buildPlugins, buildCatalog, filtersFor, searchPlugins, filterPlugins, sortPlugins, stampSeen, logoFor, tileOf, serverState, stateWord, kindWord, moreLine, groupOf } from '../js/plugins_model.js';

const PNG = 'data:image/png;base64,AAAA';
const status = {
  config: { mcpServers: {
    linear: { url: 'https://mcp.linear.app/mcp' },
    files: { command: 'C:\\tools\\npx.cmd', args: ['-y', 'fs'] },
    dc: { command: 'node', extension: { path: '/ext/dc', version: '0.3.3', display_name: 'Desktop Commander' } },
    paused: { command: 'uvx' },
    wiki: { url: 'https://mcp.wiki.example.com/mcp' },
    fresh: { url: 'https://mcp.fresh.example.com/mcp' },
  } },
  servers: [
    { name: 'linear', transport: 'http', status: 'connected', tools: [{ name: 'a' }], server_info: { serverInfo: { icons: [{ src: PNG }] } }, signed_in: true },
    { name: 'files', transport: 'stdio', status: 'reconnecting', tools: [], server_info: {} },
    { name: 'dc', transport: 'stdio', status: 'failed', error: 'Could not start `node`: program not found', tools: [], server_info: {} },
    { name: 'paused', transport: 'stdio', status: 'connected', tools: [], server_info: {} },
    { name: 'wiki', transport: 'http', status: 'needs_auth', signed_in: true, error: 'Sign in to use this server.', tools: [], server_info: {} },
    { name: 'fresh', transport: 'http', status: 'needs_auth', signed_in: false, tools: [], server_info: {} },
  ],
};
const connectors = [
  { name: 'Linear', url: 'https://mcp.linear.app/mcp', domain: 'mcp.linear.app', category: 'projects', auth: 'oauth', description: { en: 'Issues and projects', tr: 'Konular ve projeler' }, configured: 'linear' },
  { name: 'Sentry', url: 'https://mcp.sentry.dev/mcp', domain: 'mcp.sentry.dev', category: 'dev', auth: 'oauth', description: { en: 'Error monitoring', tr: 'Hata izleme' }, configured: null },
];
const extensions = [
  { id: 'dc', name: 'Desktop Commander', publisher: 'DC Labs', category: 'dev', homepage: 'https://github.com/dc/dc', description: { en: 'Terminal and files' }, version: '0.4.0', asset: { size: 9 }, installed: { name: 'dc', version: '0.3.3' }, update: true },
  { id: 'apify', name: 'Apify', publisher: 'Apify', category: 'web', homepage: 'https://mcp.apify.com', description: { en: 'Scrapers' }, version: '1', asset: { size: 9 }, installed: null },
  { id: 'k8s', name: 'Kubernetes', publisher: 'containers', category: 'cloud', homepage: 'https://github.com/k/k', description: { en: 'Clusters' }, version: '1', asset: null, installed: null },
];
const skills = [
  { name: 'pdf', description: 'Fill and merge PDF forms', source: 'personal', enabled: true, path: '/s/pdf' },
  { name: 'İmage-gen', description: 'Make pictures', source: 'personal', enabled: true, path: '/s/img' },
  { name: 'deploy', description: 'Ship the site to staging', source: 'project', enabled: false, path: '/w/.claude/skills/deploy' },
  { name: 'review', description: 'Review a pull request', source: 'plugin', plugin: 'eng@market', enabled: true, path: '/p/review' },
];
const library = [
  { id: 'pdf', name: 'pdf', category: 'documents', author: 'Anthropic', license: 'Apache-2.0', revision: 'c82f95b', description: { en: 'PDF files', tr: 'PDF dosyaları' }, about: 'Anything with PDF files.', state: 'update', enabled: true, files: 3, size: 9 },
  { id: 'xlsx', name: 'xlsx', category: 'documents', author: 'Anthropic', description: { en: 'Spreadsheets' }, about: 'Workbooks in and out.', state: 'add' },
  { id: 'mcp-builder', name: 'mcp-builder', category: 'development', author: 'Anthropic', description: { en: 'Build MCP servers' }, state: 'taken' },
];

const sources = (lang = 'en') => ({
  status, skills,
  connectors: connectors.map((c) => localize(c, lang)),
  extensions: extensions.map((e) => localizeEntry(e, lang)),
  library: library.map((e) => localizeSkill(e, lang)),
  disabled: ['paused'], folder: 'site',
});
const by = (list) => Object.fromEntries(list.map((p) => [p.name, p]));

test('one list from the four sources: each with its kind, author or source, description and update', () => {
  setLanguage('en');
  const p = by(buildPlugins(sources()));
  assert.deepEqual(Object.values(p).map((x) => [x.name, x.kind]), [
    ['linear', 'connector'], ['files', 'server'], ['dc', 'extension'], ['paused', 'server'], ['wiki', 'connector'], ['fresh', 'connector'],
    ['pdf', 'skill'], ['İmage-gen', 'skill'], ['deploy', 'skill'], ['review', 'skill'],
  ]);
  // the catalogs name what they know: the listed domain and description, an extension's publisher and display name
  assert.deepEqual([p.linear.author, p.linear.description], ['mcp.linear.app', 'Issues and projects']);
  assert.deepEqual([p.dc.author, p.dc.title, p.dc.description, p.dc.update && p.dc.update.version], ['DC Labs', 'Desktop Commander', 'Terminal and files', '0.4.0']);
  // else what the server itself is: its address, the program it runs
  assert.equal(p.wiki.author, 'mcp.wiki.example.com');
  assert.equal(p.files.author, 'npx.cmd');
  // a skill: from the library (and its update), personal, the project's folder, its plugin
  assert.deepEqual([p.pdf.author, p.pdf.update && p.pdf.update.id], ['Anthropic', 'pdf']);
  assert.deepEqual([p['İmage-gen'].author, p.deploy.author, p.review.author], [t('pl_src_personal'), 'site', 'eng']);
  assert.deepEqual([p.deploy.key, p.review.key, p.linear.key], ['skill:project:deploy', 'skill:plugin:review', 'server:linear']);
  // nothing from a catalog that isn't part of the build
  const bare = by(buildPlugins({ status, skills, connectors: null, extensions: null, library: null }));
  assert.deepEqual([bare.linear.author, bare.dc.author, bare.pdf.author, bare.dc.update], ['mcp.linear.app', 'v0.3.3', t('pl_src_personal'), null]);
});

test('each kind\'s state in words, in English and Turkish, an error with its reason', () => {
  const states = (lang) => { setLanguage(lang); return Object.fromEntries(buildPlugins(sources(lang)).map((x) => [x.name, [x.state, stateWord(x.state)]])); };
  assert.deepEqual(states('en'), {
    linear: ['connected', 'Connected'], files: ['starting', 'Starting…'], dc: ['error', 'Error'], paused: ['off', 'Off'], wiki: ['expired', 'Sign-in expired'], fresh: ['signin', 'Sign-in needed'],
    pdf: ['on', 'On'], 'İmage-gen': ['on', 'On'], deploy: ['off', 'Off'], review: ['on', 'On'],
  });
  const tr = states('tr');
  assert.deepEqual([tr.linear[1], tr.wiki[1], tr.fresh[1], tr.dc[1], tr.paused[1], tr.pdf[1]], ['Bağlı', 'Oturumun süresi doldu', 'Oturum açılmalı', 'Hata', 'Kapalı', 'Açık']);
  const p = by(buildPlugins(sources('tr')));
  assert.equal(p.dc.reason, t('neterr_no_program', { cmd: 'node' }), 'the reason said plainly, in the UI language');
  assert.equal(p.wiki.reason, '', 'a sign-in is a state, not an error');
  setLanguage('en');
  for (const k of ['connector', 'server', 'extension', 'skill']) for (const lang of ['en', 'tr']) { setLanguage(lang); assert.notEqual(kindWord(k), `pl_kind_${k}`, `${lang} ${k}`); }
  setLanguage('en');
  assert.equal(serverState({ name: 'x', status: 'disabled' }), 'off');
  assert.equal(serverState({ name: 'x', status: 'connected' }, ['x']), 'off', 'turned off in Settings');
  assert.equal(serverState({ name: 'x', status: 'whatever' }), 'error');
});

test('search: every word in name, description, author, kind or category, any case, Turkish İ/ı too', () => {
  setLanguage('en');
  const list = buildPlugins(sources());
  const names = (q) => searchPlugins(list, q).map((p) => p.name);
  assert.deepEqual(names('linear'), ['linear']);
  assert.deepEqual(names('STAGING ship'), ['deploy']);
  assert.deepEqual(names('image'), ['İmage-gen'], 'Turkish İ reads as i');
  assert.deepEqual(names('anthropic'), ['pdf']);
  assert.deepEqual(names('local mcp'), ['files', 'paused'], 'the kind in words');
  assert.equal(names('').length, list.length);
  assert.deepEqual(names('nothing like it'), []);
  setLanguage('tr');
  assert.deepEqual(searchPlugins(buildPlugins(sources('tr')), 'beceri').map((p) => p.name), ['pdf', 'İmage-gen', 'deploy', 'review'], 'the kind in Turkish');
  const cat = buildCatalog(sources('tr'));
  assert.deepEqual(searchPlugins(cat, 'hata').map((c) => c.name), ['Sentry'], 'a catalog entry by its Turkish description');
  assert.deepEqual(searchPlugins(cat, 'workbooks').map((c) => c.name), ['xlsx'], 'a library skill by its longer text');
  setLanguage('en');
});

test('the filter by kind, Extensions only when there are some', () => {
  const list = buildPlugins(sources());
  const cat = buildCatalog(sources());
  const names = (f) => filterPlugins(list, f).map((p) => p.name);
  assert.deepEqual(names('connectors'), ['linear', 'files', 'paused', 'wiki', 'fresh'], 'remote and local servers');
  assert.deepEqual(names('extensions'), ['dc']);
  assert.deepEqual(names('skills'), ['pdf', 'İmage-gen', 'deploy', 'review']);
  assert.equal(names('all').length, list.length);
  assert.deepEqual(filtersFor(list, cat), ['all', 'connectors', 'skills', 'extensions']);
  assert.deepEqual(filtersFor(list.filter((p) => p.kind !== 'extension'), cat.filter((c) => c.kind !== 'extension')), ['all', 'connectors', 'skills']);
  assert.deepEqual(['connector', 'server', 'extension', 'skill'].map(groupOf), ['connectors', 'connectors', 'extensions', 'skills']);
});

test('sort by name, recently added (first seen) or kind', () => {
  const list = [{ key: 'a', name: 'beta', kind: 'skill', added: 0 }, { key: 'b', name: 'Alpha', kind: 'extension', added: 50 }, { key: 'c', name: 'gamma10', kind: 'connector', added: 50 }, { key: 'd', name: 'gamma9', kind: 'server', added: 90 }];
  const names = (s) => sortPlugins(list, s).map((p) => p.name);
  assert.deepEqual(names('name'), ['Alpha', 'beta', 'gamma9', 'gamma10'], 'any case, numbers by their value');
  assert.deepEqual(names('recent'), ['gamma9', 'Alpha', 'gamma10', 'beta'], 'newest first, a tie by name');
  assert.deepEqual(names('kind'), ['gamma10', 'gamma9', 'Alpha', 'beta']);
  assert.deepEqual(list.map((p) => p.name), ['beta', 'Alpha', 'gamma10', 'gamma9'], 'a copy');
  // "recently added" is when the app first saw it: those there at the first look are the oldest
  const first = stampSeen([{ key: 'x' }, { key: 'y' }], undefined, 1000);
  assert.deepEqual(first, { init: true, at: { x: 0, y: 0 } });
  const next = stampSeen([{ key: 'x' }, { key: 'z' }], first, 2000);
  assert.deepEqual(next.at, { x: 0, y: 0, z: 2000 });
});

test('the catalogs: each entry\'s kind, author, host and state', () => {
  setLanguage('en');
  const cat = by(buildCatalog(sources()));
  assert.deepEqual(['Linear', 'Sentry', 'Desktop Commander', 'Apify', 'Kubernetes', 'pdf', 'xlsx', 'mcp-builder'].map((n) => [cat[n].kind, cat[n].state]), [
    ['connector', 'added'], ['connector', 'add'], ['extension', 'update'], ['extension', 'add'], ['extension', 'none'], ['skill', 'update'], ['skill', 'add'], ['skill', 'taken'],
  ]);
  assert.deepEqual([cat.Sentry.author, cat.Apify.author, cat.xlsx.author], ['mcp.sentry.dev', 'Apify', 'Anthropic']);
  assert.deepEqual([cat.Sentry.categoryLabel, cat.Apify.categoryLabel, cat.xlsx.categoryLabel], [t('cd_cat_dev'), t('ed_cat_web'), t('sl_cat_documents')]);
  assert.equal(moreLine([{ name: 'a' }, { name: 'b' }, { name: 'c' }, { name: 'd' }]), t('pl_and_more', { names: 'a, b', n: 2 }));
  assert.equal(moreLine([{ name: 'a' }, { name: 'b' }]), 'a, b');
  assert.equal(moreLine([]), '');
});

test('a logo: the icon it declares, else its site\'s icon, else a tile with its initial', () => {
  setLanguage('en');
  const p = by(buildPlugins(sources()));
  assert.deepEqual(logoFor(p.linear), { icons: [{ src: PNG }] }, 'declared by the server');
  assert.deepEqual(logoFor(p.wiki), { host: 'mcp.wiki.example.com' }, 'a connector\'s address');
  assert.deepEqual(logoFor(p.files), tileOf('files'), 'a local server has no address');
  assert.deepEqual(logoFor(p.dc), tileOf('dc'), 'a code host\'s icon would be the host\'s, not the extension\'s');
  assert.deepEqual(logoFor(p.pdf), { tile: 'P', color: tileOf('pdf').color });
  const cat = by(buildCatalog(sources()));
  assert.deepEqual(logoFor(cat.Apify), { host: 'mcp.apify.com' }, 'an extension\'s own homepage');
  assert.deepEqual(logoFor(cat.Sentry), { host: 'mcp.sentry.dev' });
  assert.deepEqual(logoFor(cat.xlsx), tileOf('xlsx'));
  assert.deepEqual(logoFor({ name: 'odd', icons: [{ nope: 1 }], host: null }), tileOf('odd'), 'an icon list with no picture in it');
  // what fails to load becomes the tile; logos have a fixed size and a name for a screen reader
  const page = source('../js/plugins_page.js');
  assert.match(page, /if \(img && img\.matches && img\.matches\('img\.pl-logo'\)\) img\.replaceWith\(h\(tileHtml\(img\.dataset\.name \|\| '', Number\(img\.dataset\.size\) \|\| 32\)\)\);/);
  assert.match(page, /<img class="pl-logo mcp-icon" src="\$\{esc\(src\)\}" width="\$\{size\}" height="\$\{size\}" alt="\$\{esc\(t\('pl_logo_alt', \{ name \}\)\)\}"/);
  assert.match(page, /role="img" aria-label="\$\{esc\(t\('pl_logo_alt', \{ name \}\)\)\}" style="--s:\$\{size\}px"/);
  // a site's icon only as an image the backend kept (a data: URI), else the tile stays
  assert.match(page, /if \(uri && slot\.isConnected && \/\^data:image\\\/\/\.test\(uri\)\) slot\.innerHTML = imgHtml\(/);
});

test('every word of the page is in English and Turkish', () => {
  const page = source('../js/plugins_page.js') + source('../js/plugins_model.js');
  // (a key built from a prefix, t('pl_st_' + state), is listed below)
  const keys = new Set([...page.matchAll(/t\('(pl_[a-z_]*[a-z])'/g)].map((m) => m[1]));
  for (const k of ['pl_st_connected', 'pl_st_on', 'pl_st_off', 'pl_st_starting', 'pl_st_signin', 'pl_st_expired', 'pl_st_error', 'pl_f_all', 'pl_f_connectors', 'pl_f_skills', 'pl_f_extensions', 'pl_sort_name', 'pl_sort_recent', 'pl_sort_kind', 'pl_sec_connectors', 'pl_sec_extensions', 'pl_sec_skills']) keys.add(k);
  for (const lang of ['en', 'tr']) {
    setLanguage(lang);
    for (const k of keys) assert.ok(t(k) !== k, `${lang}: ${k}`);
  }
  setLanguage('tr');
  for (const k of keys) { setLanguage('en'); const en = t(k); setLanguage('tr'); if (!['pl_f_all'].includes(k)) assert.notEqual(t(k), en, `tr: ${k} is translated`); }
  setLanguage('en');
});

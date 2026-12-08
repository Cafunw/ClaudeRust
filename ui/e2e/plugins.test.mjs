// End-to-end tests of the Plugins page (ui/js/plugins_page.js): it opens from the sidebar and lists a connected MCP
// server, a skill and the catalogs' entries, each with a logo; the filter and the search narrow it (an empty search
// says so, Esc empties it); a server that needs a sign-in offers Sign in and one whose sign-in expired Reconnect; a
// plugin's detail holds its permission groups; and the old ways in (/mcp, /skills, Settings → Developer, Settings →
// Skills) lead here. The permission groups' every control is driven in smoke.test.mjs, adding a skill from the catalog
// in skill_library.test.mjs. With CLAUDERUST_PLUGIN_SHOTS set to a folder it saves screenshots of the page and of a
// plugin's detail there: dark and light, Turkish, wide and narrow.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { startMock } from './mock_api.mjs';
import { attach, PRELUDE, sleep } from './cdp.mjs';

const { cdp, skip: noCopy } = await attach();
const catalog = process.env.CLAUDERUST_SKILL_LIBRARY || '';
const skip = noCopy || (!catalog && 'CLAUDERUST_SKILL_LIBRARY is not set (npm run e2e sets it for the dev copy it starts)');
const ev = cdp ? cdp.ev : null;
const shots = process.env.CLAUDERUST_PLUGIN_SHOTS || '';
const S = JSON.stringify;
// where the copy keeps personal skills: its CLAUDE_CONFIG_DIR, beside the catalog
const skillsDir = catalog && path.join(path.dirname(catalog), 'skills');
const SKILL = 'e2e-plug-skill';
const STARTED = `document.readyState === 'complete' && !!document.querySelector('#sidebar .nav') && !!document.querySelector('#view .composer, #view .chat-col')`;

let mock = null;
let locked = null;
let restore = null;

async function waitFor(what, expr, ms = 20000) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < ms) {
    last = await ev(expr);
    if (last) return last;
    await sleep(100);
  }
  const page = await ev(`(location.href + ' ' + (document.querySelector('.modal-scrim')?.innerText || document.querySelector('#view')?.innerText || '')).slice(0, 800)`).catch((e) => e.message);
  throw new Error(`timed out waiting for ${what}; last: ${S(last)}; the page: ${page}`);
}

const q = (sel) => `document.querySelector(${S(sel)})`;
const row = (key) => q(`#view .pl-row[data-key="${key}"]`);
const rows = () => ev(`[...document.querySelectorAll('#view [data-sec=yours] .pl-row')].map((r) => r.dataset.key)`);
const search = (text) => ev(`(() => { const i = ${q('#view .pl-search input')}; i.value = ${S(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const openPage = async (params = { filter: 'all' }) => {
  await ev(`document.querySelectorAll('.modal-scrim [data-close]').forEach((b) => b.click())`);
  await ev(`__e2e.emit('navigate', { name: 'plugins', params: ${S(params)} })`);
  await waitFor('the page and its servers', `__e2e.store.route.name === 'plugins' && !!${row('server:e2eplug')}`);
};

async function reload() {
  await cdp.send('Page.reload', { ignoreCache: true });
  await sleep(500);
  await waitFor('the app to start', STARTED, 60000);
  await ev(PRELUDE);
}

before(async () => {
  if (skip) return;
  mock = await startMock();
  // a remote server that takes nobody without a sign-in
  locked = http.createServer((req, res) => { req.resume(); res.writeHead(401, { 'www-authenticate': 'Bearer realm="e2e"', 'content-length': 0 }).end(); });
  await new Promise((r) => locked.listen(0, '127.0.0.1', r));
  fs.mkdirSync(path.join(skillsDir, SKILL), { recursive: true });
  fs.writeFileSync(path.join(skillsDir, SKILL, 'SKILL.md'), `---\nname: ${SKILL}\ndescription: Keep plugin notes tidy.\n---\n# ${SKILL}\n`);
  await ev(PRELUDE);
  const settings = await ev(`__e2e.invoke('get_settings')`);
  const patch = { base_url: mock.url, chat_engine: 'api', notifications: false, language: 'en', theme: 'dark', disabled_mcp_servers: [] };
  const old = Object.fromEntries(Object.keys(patch).map((k) => [k, settings[k]]));
  const mcp = (await ev(`__e2e.invoke('mcp_status')`)).config;
  restore = async () => {
    await ev(`__e2e.invoke('save_settings', { patch: ${S(old)} })`);
    await ev(`__e2e.invoke('mcp_save_config', { config: ${S(S(mcp))} })`);
  };
  await ev(`__e2e.invoke('save_settings', { patch: ${S(patch)} })`);
  const servers = { e2eplug: { url: `${mock.url}/mcp` }, e2elocked: { url: `http://127.0.0.1:${locked.address().port}/mcp` } };
  await ev(`__e2e.invoke('mcp_save_config', { config: ${S(S({ mcpServers: servers }))} })`);
  await waitFor('both servers started', `__e2e.invoke('mcp_status').then((s) => ['e2eplug', 'e2elocked'].every((n) => s.servers.some((x) => x.name === n && x.status !== 'starting')))`, 30000);
  await reload();
});

after(async () => {
  if (skip) return;
  try {
    await ev(PRELUDE);
    await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
    await ev(`document.querySelectorAll('.modal-scrim [data-close]').forEach((b) => b.click())`).catch(() => {});
    if (restore) await restore();
    await reload();
    await ev(`__e2e.emit('navigate', { name: 'new' })`);
  } finally {
    cdp.close();
    await mock.close();
    await new Promise((r) => locked.close(r));
    fs.rmSync(path.join(skillsDir, SKILL), { recursive: true, force: true });
  }
});

test('the page opens from the sidebar with a connected server, a skill and the catalogs, each with a logo', { skip, timeout: 60000 }, async () => {
  await ev(`__e2e.emit('navigate', { name: 'new' })`);
  await waitFor('the sidebar entry', `!!${q('#sidebar [data-nav=plugins]')}`);
  await ev(`${q('#sidebar [data-nav=plugins]')}.click()`);
  await waitFor('the connected server', `${row('server:e2eplug')}?.dataset.state === 'connected'`);
  assert.equal(await ev(`${q('#sidebar [data-nav=plugins]')}.getAttribute('aria-current')`), 'page');
  assert.equal(await ev(`${row('server:e2eplug')}.querySelector('.pl-st').textContent`), await ev(`__e2e.t('pl_st_connected')`));
  assert.equal(await ev(`${row('server:e2eplug')}.querySelector('.pl-meta').textContent`), `${await ev(`__e2e.t('pl_kind_connector')`)} · 127.0.0.1`);
  await waitFor('the skill', `${row(`skill:personal:${SKILL}`)}?.dataset.state === 'on'`);
  // the catalogs in the grid: connectors, extensions, the skill library
  await waitFor('the catalogs', `['connectors', 'extensions', 'skills'].every((k) => document.querySelectorAll('#view [data-sec=' + k + '] .pl-card').length > 0)`);
  assert.equal(await ev(`document.querySelectorAll('#view [data-sec=connectors] .pl-card').length`), 6, 'six until Show all');
  // every row and card has one logo of a fixed size with a name; here a tile (the dev copy fetches no site icon)
  const logos = await ev(`[...document.querySelectorAll('#view .pl-row, #view .pl-card')].map((r) => { const l = r.querySelectorAll('.pl-logo'); const b = l[0] && l[0].getBoundingClientRect(); return [l.length, Math.round(b.width), Math.round(b.height), !!(l[0].getAttribute('alt') || l[0].getAttribute('aria-label'))]; })`);
  assert.ok(logos.length > 10 && logos.every((x) => S(x) === S([1, 32, 32, true])), S(logos));
  assert.equal(await ev(`${row('server:e2eplug')}.querySelector('.pl-logo').getAttribute('aria-label')`), await ev(`__e2e.t('pl_logo_alt', { name: 'e2eplug' })`));
  // "Show all" opens a catalog in full, with its categories
  await ev(`${q('#view [data-sec=connectors] [data-a=all]')}.click()`);
  await waitFor('the connectors in full', `__e2e.store.route.params.section === 'connectors' && document.querySelectorAll('#view [data-sec=connectors] .pl-card').length > 6 && !!document.querySelector('#view .cd-cats')`);
  await ev(`${q('#view [data-a=back]')}.click()`);
  await waitFor('the page again', `!__e2e.store.route.params.section && !!${row('server:e2eplug')}`);
});

test('the filter and the search narrow the list; an empty search says so, and Esc empties it', { skip, timeout: 60000 }, async () => {
  await openPage();
  await ev(`${q('#view .pl-filter [data-f=skills]')}.click()`);
  await waitFor('skills only', `[...document.querySelectorAll('#view [data-sec=yours] .pl-row')].every((r) => r.dataset.key.startsWith('skill:'))`);
  assert.ok((await rows()).includes(`skill:personal:${SKILL}`));
  assert.deepEqual(await ev(`['connectors', 'extensions', 'skills'].map((k) => document.querySelector('#view [data-sec=' + k + ']').hidden)`), [true, true, false], 'the skill library only');
  assert.equal(await ev(`${q('#view .pl-filter [data-f=skills]')}.getAttribute('aria-pressed')`), 'true');
  await ev(`${q('#view .pl-filter [data-f=connectors]')}.click()`);
  await waitFor('servers only', `(() => { const k = [...document.querySelectorAll('#view [data-sec=yours] .pl-row')].map((r) => r.dataset.key); return k.includes('server:e2eplug') && k.every((x) => x.startsWith('server:')); })()`);
  await ev(`${q('#view .pl-filter [data-f=all]')}.click()`);
  await search('e2eplug');
  await waitFor('the one server', `(() => { const k = [...document.querySelectorAll('#view [data-sec=yours] .pl-row')].map((r) => r.dataset.key); return k.length === 1 && k[0] === 'server:e2eplug'; })()`);
  assert.deepEqual(await ev(`['connectors', 'extensions', 'skills'].map((k) => document.querySelector('#view [data-sec=' + k + ']').hidden)`), [true, true, true], 'no catalog entry matches');
  await search('zz-no-such-plugin');
  const said = await waitFor('the no-match line', `(() => { const n = document.querySelector('#view .pl-nomatch'); return n && !n.hidden && n.textContent; })()`);
  assert.equal(said, await ev(`__e2e.t('pl_no_match', { q: 'zz-no-such-plugin' })`));
  // Esc in the search field empties it, and the list comes back
  await ev(`(() => { const i = ${q('#view .pl-search input')}; i.focus(); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); })()`);
  await waitFor('the list back', `${q('#view .pl-search input')}.value === '' && !!${row('server:e2eplug')} && document.querySelector('#view .pl-nomatch').hidden`);
});

test('a server that needs a sign-in offers Sign in, one whose sign-in expired Reconnect', { skip, timeout: 60000 }, async () => {
  await openPage();
  await waitFor('the locked server', `${row('server:e2elocked')}?.dataset.state === 'signin'`);
  assert.deepEqual(await ev(`[${row('server:e2elocked')}.querySelector('.pl-st').textContent, ${row('server:e2elocked')}.querySelector('[data-a=signin]').textContent]`),
    [await ev(`__e2e.t('pl_st_signin')`), await ev(`__e2e.t('mcp_sign_in')`)]);
  // (the button is not pressed: it opens the system browser.) Expired: stored tokens the server no longer takes, which a
  // test can't put in the system's credential store; the page's own row drawn from such a server's status
  const expired = await ev(`Promise.all([import('./js/plugins_model.js'), import('./js/plugins_page.js')]).then(([m, pg]) => {
    const p = m.buildPlugins({ status: { config: { mcpServers: { old: { url: 'https://mcp.expired.example/mcp' } } }, servers: [{ name: 'old', transport: 'http', status: 'needs_auth', signed_in: true, tools: [], server_info: {} }] } })[0];
    const el = pg.pluginRow(p);
    document.querySelector('#view [data-sec=yours] .pl-list').appendChild(el);
    const out = [el.dataset.state, el.querySelector('.pl-st').textContent, el.querySelector('[data-a=signin]').textContent, el.querySelector('.pl-meta').textContent];
    el.remove();
    return out;
  })`);
  assert.deepEqual(expired, ['expired', await ev(`__e2e.t('pl_st_expired')`), await ev(`__e2e.t('pl_reconnect')`), `${await ev(`__e2e.t('pl_kind_connector')`)} · mcp.expired.example`]);
});

test('a plugin\'s detail has its overview and its permission groups, and a bulk change is saved', { skip, timeout: 60000 }, async () => {
  await openPage();
  await ev(`${row('server:e2eplug')}.querySelector('[data-a=open]').click()`);
  await waitFor('the detail', `__e2e.store.route.params.id === 'server:e2eplug' && !!document.querySelector('#view #pl-perm .tool-groups')`);
  assert.equal(await ev(`document.querySelector('#view .pl-dtitle h1').textContent`), 'e2eplug');
  assert.ok((await ev(`document.querySelector('#view .pl-facts').innerText`)).includes(`127.0.0.1`), 'its address');
  const group = `document.querySelector('#view #pl-perm .tool-group[data-g=write] .tg-head .policy-btn')`;
  const pick = async (p) => {
    await ev(`${group}.click()`);
    await waitFor('the menu', `!!document.querySelector('.popover [role=menuitemradio]')`);
    await ev(`[...document.querySelectorAll('.popover [role=menuitemradio]')].find((b) => b.textContent.trim() === __e2e.t('policy_${p}')).click()`);
  };
  await pick('deny');
  await waitFor('the denial saved', `__e2e.invoke('get_settings').then((s) => s.tool_policies['e2eplug/echo'] === 'deny')`);
  assert.equal(await ev(`${group}.dataset.p`), 'deny');
  await pick('ask');
  await waitFor('back to ask', `__e2e.invoke('get_settings').then((s) => (s.tool_policies['e2eplug/echo'] || 'ask') === 'ask')`);
  // the menu holds what the kind can do; turned off, its state says so
  await ev(`${q('#view .pl-dacts [data-a=menu]')}.click()`);
  const items = await waitFor('the menu', `[...document.querySelectorAll('.popover [role=menuitem]')].map((b) => b.textContent.trim()).join('|')`);
  for (const k of ['pl_turn_off', 'edit', 'cc_remove']) assert.ok(items.split('|').includes(await ev(`__e2e.t(${S(k)})`)), `${k} in ${items}`);
  await ev(`__e2e.key('Escape', { code: 'Escape' })`);
  await ev(`(() => { const s = ${q('#view .pl-dacts .switch input')}; s.click(); })()`);
  await waitFor('turned off', `${q('#view .pl-dacts .pl-st')}?.textContent === __e2e.t('pl_st_off')`, 30000);
  await ev(`(() => { const s = ${q('#view .pl-dacts .switch input')}; s.click(); })()`);
  await waitFor('on again', `__e2e.invoke('mcp_status').then((s) => s.servers.find((x) => x.name === 'e2eplug')?.status === 'connected')`, 30000);
});

test('the old ways in lead here: /mcp, /skills, Settings → Developer and Settings → Skills', { skip, timeout: 60000 }, async () => {
  const pressed = (f) => `__e2e.store.route.name === 'plugins' && ${q(`#view .pl-filter [data-f=${f}]`)}?.getAttribute('aria-pressed') === 'true'`;
  for (const [cmd, f] of [['/mcp', 'connectors'], ['/skills', 'skills']]) {
    await ev(`__e2e.emit('navigate', { name: 'new' })`);
    await waitFor('the new chat composer', `!!document.querySelector('#view .welcome .composer textarea')`);
    assert.ok(await ev(`__e2e.type(${S(cmd)})`), cmd);
    await waitFor(`${cmd} on the Plugins page`, pressed(f));
  }
  await ev(`__e2e.emit('open-settings', 'developer')`);
  await waitFor('the way to the Plugins page', `!!document.querySelector('.settings-body .dev-pointer [data-a=plugins]')`);
  await waitFor('the raw configuration, still there', `[...document.querySelectorAll('.settings-body .dev-config .btn')].map((b) => b.textContent).includes(__e2e.t('edit_config'))`);
  assert.equal(await ev(`!!document.querySelector('.settings-nav [data-tab=skills]')`), false, 'no Skills page in Settings');
  await ev(`document.querySelector('.settings-body .dev-pointer [data-a=plugins]').click()`);
  await waitFor('Settings closed on the Plugins page', `!document.querySelector('.modal-scrim') && __e2e.store.route.name === 'plugins'`);
  await ev(`__e2e.emit('navigate', { name: 'new' })`);
  await ev(`__e2e.emit('open-settings', 'skills')`);
  await waitFor('Settings → Skills on the Plugins page', `!document.querySelector('.modal-scrim') && ${pressed('skills')}`);
  await ev(`${q('#view .pl-filter [data-f=all]')}.click()`);
});

/** Save the view as `name`.png at `width` × `height`. */
async function shot(name, width, height) {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await sleep(700);
  const png = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(png.result.data, 'base64'));
}

test('screenshots of the page and of a plugin\'s detail: dark and light, Turkish, wide and narrow', { skip: skip || (!shots && 'CLAUDERUST_PLUGIN_SHOTS is not set'), timeout: 120000 }, async () => {
  fs.mkdirSync(shots, { recursive: true });
  try {
    for (const theme of ['dark', 'light']) {
      await ev(`__e2e.emit('save-settings', { language: 'tr', theme: ${S(theme)} })`);
      await waitFor('Turkish', `document.documentElement.lang === 'tr' && document.documentElement.dataset.theme === ${S(theme)}`);
      for (const [size, w, h] of [['wide', 1400, 1500], ['narrow', 560, 1500]]) {
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
        await openPage({ filter: 'all' });
        await waitFor('the catalogs', `['connectors', 'extensions', 'skills'].every((k) => document.querySelectorAll('#view [data-sec=' + k + '] .pl-card').length > 0)`);
        await shot(`plugins-${theme}-tr-${size}`, w, h);
        await ev(`__e2e.emit('navigate', { name: 'plugins', params: { id: 'server:e2eplug' } })`);
        await waitFor('the detail', `!!document.querySelector('#view #pl-perm .tool-groups')`);
        await shot(`plugin-detail-${theme}-tr-${size}`, w, Math.min(h, 1100));
      }
    }
  } finally {
    await cdp.send('Emulation.clearDeviceMetricsOverride');
    await ev(`__e2e.emit('save-settings', { language: 'en', theme: 'dark' })`);
  }
});

test('no uncaught errors in the page', { skip }, () => {
  assert.deepEqual(cdp.exceptions, []);
});

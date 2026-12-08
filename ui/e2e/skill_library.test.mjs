// End-to-end tests of the skill library (skill_library.rs, ui/js/skill_library.js) against a local stand-in for the
// download source: the person adds a skill from Settings → Skills → Library through the trust prompt and it is listed
// under the installed skills; a file that doesn't match its listed hash is refused and leaves nothing; on the account
// engine (fake_claude.cjs, a Code session) and the API engine (mock_api.mjs, a chat) Claude searches the library and
// takes a library skill through the permission card, and the transcript row offers Remove. The dev copy lists the
// catalog this test writes to CLAUDERUST_SKILL_LIBRARY (run.mjs points it into the copy's empty Claude Code folder,
// where the added skills go). It runs in Turkish with the dark theme; with CLAUDERUST_SKILL_SHOTS set to a folder it
// saves screenshots of the Library, the trust prompt and the permission card there.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMock } from './mock_api.mjs';
import { attach, cannotRun, PRELUDE, sleep } from './cdp.mjs';

const { cdp, skip: noCopy } = await attach();
const catalog = process.env.CLAUDERUST_SKILL_LIBRARY || '';
const skip = noCopy || (!catalog && 'CLAUDERUST_SKILL_LIBRARY is not set (npm run e2e sets it for the dev copy it starts)');
const ev = cdp ? cdp.ev : null;
const shots = process.env.CLAUDERUST_SKILL_SHOTS || '';
const S = JSON.stringify;
// where the copy keeps personal skills: its CLAUDE_CONFIG_DIR, beside the catalog
const skillsDir = catalog && path.join(path.dirname(catalog), 'skills');
const STARTED = `document.readyState === 'complete' && !!document.querySelector('#sidebar .nav') && !!document.querySelector('#view .composer, #view .chat-col')`;

let mock = null;
let server = null;
let dir = null;
let restore = null;
const made = [];
let before0 = null; // the conversations there before the tests
const folders = [];
const served = [];

const md = (name, what) => `---\nname: ${name}\ndescription: ${what}\n---\n# ${name}\n\n${what} Check the result with scripts/check.py.\n`;
// id -> {what, tr, files: {path: text}, wrong: {path: other bytes the server sends}}
const SKILLS = {
  'e2e-notes': { what: 'Keep tidy meeting notes.', tr: 'Düzenli toplantı notları tutar.', files: { 'SKILL.md': md('e2e-notes', 'Keep tidy meeting notes.'), 'reference.md': '# Note formats\n' } },
  'e2e-sheets': { what: 'Clean up spreadsheets.', tr: 'Elektronik tabloları toparlar.', files: { 'SKILL.md': md('e2e-sheets', 'Clean up spreadsheets.'), 'scripts/check.py': 'print("ok")\n' } },
  'e2e-slides': { what: 'Make slide decks.', tr: 'Slayt desteleri yapar.', files: { 'SKILL.md': md('e2e-slides', 'Make slide decks.'), 'scripts/check.py': 'print("ok")\n' } },
  'e2e-broken': { what: 'A download that was tampered with.', tr: 'Kurcalanmış bir indirme.', files: { 'SKILL.md': md('e2e-broken', 'A download that was tampered with.'), 'scripts/run.py': 'print("good")\n' }, wrong: { 'scripts/run.py': 'print("evil")\n' } },
};

async function waitFor(what, expr, ms = 20000) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < ms) {
    last = await ev(expr);
    if (last) return last;
    await sleep(100);
  }
  const page = await ev(`(location.href + ' ' + (document.querySelector('.modal-scrim')?.innerText || document.querySelector('#view')?.innerText || '')).slice(0, 600)`).catch((e) => e.message);
  throw new Error(`timed out waiting for ${what}; last: ${S(last)}; the page: ${page}`);
}

const idle = () => waitFor('the turn to end', `!__e2e.running() && !__e2e.turns().some((t) => t.streaming)`, 30000);
const installed = async () => (await ev(`__e2e.invoke('skills_list', { project: null })`)).filter((s) => s.source === 'personal').map((s) => s.name);

/** The fake CLI's log lines. */
function logLines() {
  const log = dir && path.join(dir, 'log.jsonl');
  const text = log && fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
  return text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

async function shot(name, selector) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await sleep(400);
  const r = await ev(`(() => { const b = document.querySelector(${S(selector)}).getBoundingClientRect(); return { x: Math.max(0, b.x - 12), y: Math.max(0, b.y - 12), width: Math.min(innerWidth, b.width + 24), height: Math.min(innerHeight, b.height + 24) }; })()`);
  const png = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...r, scale: 1 } });
  fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(png.result.data, 'base64'));
}

// the dialog on top
const TOP = `[...document.querySelectorAll('.modal-scrim')].pop()`;

/** Click the button whose text is `key`'s in the top dialog's footer, or in `scope`. */
const press = (key, scope = null) => ev(`[...(${scope ? `document.querySelector(${S(scope)})` : `${TOP}.querySelector('.modal-foot')`}).querySelectorAll('button')].find((b) => b.textContent.trim() === __e2e.t(${S(key)})).click()`);

before(async () => {
  if (skip) return;
  // the stand-in for raw.githubusercontent.com: a skill's files under /<id>/
  server = http.createServer((req, res) => {
    served.push(req.url);
    const [, id, ...rest] = decodeURIComponent(req.url).split('/');
    const s = SKILLS[id];
    const file = rest.join('/');
    const body = s && ((s.wrong || {})[file] ?? s.files[file]);
    if (body === undefined) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-length': Buffer.byteLength(body) }).end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
  fs.writeFileSync(catalog, JSON.stringify(Object.entries(SKILLS).map(([id, s]) => ({
    id, name: id, category: id === 'e2e-notes' ? 'communication' : 'documents', author: 'E2E', license: 'Apache-2.0',
    repository: 'https://github.com/example/skills', homepage: 'https://github.com/example/skills', revision: 'e2e'.padEnd(40, '0'),
    base: `${base}/${id}/`, description: { en: s.what, tr: s.tr }, about: s.what,
    files: Object.entries(s.files).map(([p, text]) => ({ path: p, size: Buffer.byteLength(text), sha256: sha(text) })),
  }))));
  mock = await startMock();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clauderust-e2e-skillcli-'));
  fs.copyFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake_claude.cjs'), path.join(dir, 'fake.cjs'));
  const win = process.platform === 'win32';
  const program = path.join(dir, win ? 'claude.cmd' : 'claude');
  fs.writeFileSync(program, win ? '@ECHO off\r\nSET dp0=%~dp0\r\nnode "%dp0%\\fake.cjs" %*\r\n' : '#!/bin/sh\nexec node "$(dirname "$0")/fake.cjs" "$@"\n', { mode: 0o755 });
  await ev(PRELUDE);
  before0 = (await ev(`__e2e.invoke('list_conversations', {})`)).map((c) => c.id);
  const settings = await ev(`__e2e.invoke('get_settings')`);
  const patch = { base_url: mock.url, claude_code_path: program, chat_engine: 'api', code_worktree: 'off', code_checkpoints: false, notifications: false, claude_adds_skills: true, language: 'tr', theme: 'dark' };
  const old = Object.fromEntries(Object.keys(patch).map((k) => [k, settings[k]]));
  const mode = await ev(`__e2e.store.appMode`);
  restore = async () => {
    await ev(`__e2e.invoke('save_settings', { patch: ${S(old)} })`);
    await cdp.send('Page.reload', { ignoreCache: true });
    await sleep(500);
    await waitFor('the app to start', STARTED, 60000);
    await ev(PRELUDE);
    await ev(`import('./js/sidebar.js').then((m) => m.setMode(${S(mode || 'chat')}))`);
  };
  await ev(`__e2e.invoke('save_settings', { patch: ${S(patch)} })`);
  await cdp.send('Page.reload', { ignoreCache: true });
  await sleep(500);
  await waitFor('the app to start', STARTED, 60000);
  await ev(PRELUDE);
});

after(async () => {
  if (skip) return;
  try {
    await ev(PRELUDE);
    await ev(`document.querySelectorAll('.modal-scrim [data-close]').forEach((b) => b.click())`).catch(() => {});
    const now = (await ev(`__e2e.invoke('list_conversations', {})`).catch(() => [])).map((c) => c.id);
    for (const id of new Set([...made, ...now.filter((id) => before0 && !before0.includes(id))])) {
      await ev(`__e2e.invoke('stop_generation', { conversationId: ${S(id)} })`).catch(() => {});
      await ev(`__e2e.invoke('delete_conversation', { id: ${S(id)} })`).catch(() => {});
    }
    if (restore) await restore();
    await ev(`__e2e.emit('navigate', { name: 'new' })`);
  } finally {
    cdp.close();
    await mock.close();
    await new Promise((r) => server.close(r));
    fs.rmSync(catalog, { force: true });
    for (const id of Object.keys(SKILLS)) fs.rmSync(path.join(skillsDir, id), { recursive: true, force: true });
    for (const d of [dir, ...folders]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test('the Library lists the catalog without downloading, and a person adds a skill through the trust prompt', { skip, timeout: 60000 }, async () => {
  await ev(`__e2e.emit('open-settings', 'skills')`);
  await waitFor('the Skills page', `!!document.querySelector('.settings-body [data-v=library]')`);
  assert.equal(await ev(`[...document.querySelectorAll('.settings-body .setting-row')].find((r) => r.textContent.includes(__e2e.t('sl_claude_adds'))).querySelector('input').checked`), true, 'Claude may add skills by default');
  await ev(`document.querySelector('.settings-body [data-v=library]').click()`);
  await waitFor('the Library', `!!document.querySelector('.sl-list [data-id="e2e-notes"] [data-a=add]')`);
  assert.deepEqual(served, [], 'nothing is downloaded by looking');
  // search, and a category
  const search = `document.querySelector('.settings-body .sl-list').parentElement.querySelector('input[type=search]')`;
  const ids = () => ev(`[...document.querySelectorAll('.sl-list [data-id]')].map((e) => e.dataset.id)`);
  await ev(`(() => { const i = ${search}; i.value = 'toplantı'; i.dispatchEvent(new Event('input')); })()`);
  assert.deepEqual(await ids(), ['e2e-notes'], 'found by its Turkish description');
  await ev(`(() => { const i = ${search}; i.value = ''; i.dispatchEvent(new Event('input')); })()`);
  await ev(`[...document.querySelectorAll('.settings-body .cd-cats .chip')].find((b) => b.textContent === __e2e.t('sl_cat_communication')).click()`);
  assert.deepEqual(await ids(), ['e2e-notes']);
  await ev(`document.querySelector('.settings-body .cd-cats .chip').click()`);
  assert.equal((await ids()).length, Object.keys(SKILLS).length);
  await shot('library-dark-tr', '.modal-scrim .modal');

  await ev(`document.querySelector('.sl-list [data-id="e2e-notes"] [data-a=add]').click()`);
  await waitFor('the trust prompt', `${TOP}.querySelector('.sk-md')?.textContent.includes('name: e2e-notes')`);
  const prompt = await ev(`${TOP}.querySelector('.modal').innerText`);
  for (const words of [await ev(`__e2e.t('sk_trust')`), 'reference.md', 'E2E · Apache-2.0 · e2e0000']) assert.ok(prompt.includes(words), `${words} in ${prompt}`);
  assert.deepEqual(served.sort(), ['/e2e-notes/SKILL.md', '/e2e-notes/reference.md'], 'downloaded on Add, its files only');
  await ev(`${TOP}.classList.add('e2e-top')`);
  await shot('trust-prompt-dark-tr', '.modal-scrim.e2e-top .modal');
  assert.deepEqual(await installed(), [], 'the prompt installs nothing');
  await press('sl_add');
  await waitFor('the card to say added', `!!document.querySelector('.sl-list [data-id="e2e-notes"] .st.connected')`);
  assert.equal(fs.readFileSync(path.join(skillsDir, 'e2e-notes', 'reference.md'), 'utf8'), SKILLS['e2e-notes'].files['reference.md']);
  assert.ok(fs.existsSync(path.join(skillsDir, 'e2e-notes', '.clauderust-library.json')), 'it says where it came from');
  // and it is one of the installed skills
  await ev(`document.querySelector('.settings-body [data-v=installed]').click()`);
  await waitFor('the installed list', `[...document.querySelectorAll('.settings-body .sk-list .server')].some((c) => c.textContent.includes('e2e-notes'))`);
  assert.deepEqual(await installed(), ['e2e-notes']);
});

test('a download that doesn\'t match its listed hash is said plainly and adds nothing', { skip, timeout: 60000 }, async () => {
  await ev(`document.querySelector('.settings-body [data-v=library]').click()`);
  await waitFor('the Library', `!!document.querySelector('.sl-list [data-id="e2e-broken"] [data-a=add]')`);
  await ev(`document.querySelector('.sl-list [data-id="e2e-broken"] [data-a=add]').click()`);
  const said = await waitFor('the failure on its card', `document.querySelector('.sl-list [data-id="e2e-broken"] [role=alert]')?.textContent`);
  assert.equal(said, await ev(`__e2e.t('errk_sl_checksum')`));
  assert.equal(await ev(`document.querySelectorAll('.modal-scrim').length`), 1, 'no trust prompt');
  assert.ok(!fs.existsSync(path.join(skillsDir, 'e2e-broken')));
  assert.deepEqual(await installed(), ['e2e-notes']);
  await ev(`__e2e.key('Escape', { code: 'Escape' })`);
  await waitFor('Settings to close', `!document.querySelector('.modal-scrim')`);
});

test('on the account, Claude searches the library and takes a skill through the permission card; its row offers Remove', { skip, timeout: 90000 }, async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'clauderust-e2e-skills-'));
  folders.push(cwd);
  const conv = await ev(`__e2e.invoke('create_conversation', { req: { kind: 'code', cwd: ${S(cwd)}, options: { worktree: false, engine: 'claude-code', permission_mode: 'default' } } })`);
  made.push(conv.id);
  await ev(`import('./js/sidebar.js').then((m) => m.setMode('code'))`);
  await ev(`__e2e.emit('navigate', { name: 'chat', params: { id: ${S(conv.id)} } })`);
  // (its own view: the folder in its top bar, not the composer of the view before it)
  await waitFor('the session', `__e2e.store.route.params?.id === ${S(conv.id)} && document.querySelector('#view .topbar .code-topinfo')?.textContent === ${S(path.basename(cwd))} && !!document.querySelector('#view .composer textarea')`);
  assert.ok(await ev(`__e2e.type('please take the skill e2e-sheets')`));
  await waitFor('the permission card', `document.querySelector('#view .perm-card .sk-md')?.textContent.includes('name: e2e-sheets')`);
  const card = await ev(`document.querySelector('#view .perm-card').innerText`);
  for (const words of [await ev(`__e2e.t('sl_take_q', { name: 'e2e-sheets' })`), await ev(`__e2e.t('sk_scripts', { list: 'scripts/check.py' })`), 'E2E · Apache-2.0']) assert.ok(card.includes(words), `${words} in ${card}`);
  assert.deepEqual(await installed(), ['e2e-notes'], 'nothing added before the yes');
  await ev(`document.querySelector('#view .perm-card').scrollIntoView({ block: 'center' })`);
  await shot('permission-card-dark-tr', '#view .perm-card');
  await press('sl_add', '#view .perm-card .pactions');
  await waitFor('the answer', `__e2e.turns().some((t) => t.text.includes('Took: <skill name="e2e-sheets"'))`);
  await idle();
  // the search found it in the library, not installed; the take added it
  const search = logLines().find((l) => l.tool === 'search_skills');
  assert.ok(search && search.result.startsWith('<skill name="e2e-sheets" installed="no" library="yes">'), S(search));
  assert.ok(logLines().find((l) => l.tool === 'take_skill').result.includes('Clean up spreadsheets.'), 'its instructions, at once');
  assert.deepEqual((await installed()).sort(), ['e2e-notes', 'e2e-sheets']);
  // the row names it and offers Remove
  const row = '#view .tool .sl-added';
  await waitFor('the row', `document.querySelector(${S(row)})?.textContent.includes('e2e-sheets')`);
  await ev(`document.querySelector(${S(`${row} [data-a=remove]`)}).click()`);
  await waitFor('the confirmation', `!!document.querySelector('.modal-scrim .modal-foot')`);
  await press('sk_remove');
  await waitFor('the row to say removed', `document.querySelector(${S(row)}).textContent.includes(__e2e.t('sl_removed_row'))`);
  assert.deepEqual(await installed(), ['e2e-notes']);
});

test('on the API engine, Claude searches the library and takes a skill through the permission card; its row offers Remove', { skip, timeout: 90000 }, async (t) => {
  const conv = await ev(`__e2e.invoke('create_conversation', { req: { kind: 'chat', model: 'claude-opus-5-5' } })`);
  made.push(conv.id);
  await ev(`import('./js/sidebar.js').then((m) => m.setMode('chat'))`);
  await ev(`__e2e.emit('navigate', { name: 'chat', params: { id: ${S(conv.id)} } })`);
  await waitFor('the chat', `__e2e.store.route.params?.id === ${S(conv.id)} && !document.querySelector('#view .topbar .code-topinfo') && !document.querySelector('#view .welcome') && !!document.querySelector('#view .composer textarea')`);
  if ((await ev(`__e2e.invoke('get_settings')`)).chat_engine !== 'api') return cannotRun(t, 'chats don\'t run on the API engine here');
  const sent = mock.requests.length;
  assert.ok(await ev(`__e2e.type('take the skill e2e-slides')`));
  await waitFor('the permission card', `document.querySelector('#view .perm-card .sk-md')?.textContent.includes('name: e2e-slides')`);
  assert.ok((await ev(`document.querySelector('#view .perm-card').innerText`)).includes(await ev(`__e2e.t('sl_take_q', { name: 'e2e-slides' })`)));
  await press('sl_add', '#view .perm-card .pactions');
  await waitFor('the answer', `__e2e.turns().some((t) => t.text.includes('Done: <skill name="e2e-slides"'))`);
  await idle();
  const offered = mock.requests[sent].tools.map((x) => x.name);
  assert.ok(offered.includes('search_skills') && offered.includes('take_skill'), S(offered));
  const searched = JSON.stringify(mock.requests[sent + 1].messages.at(-1));
  assert.ok(searched.includes('name=\\"e2e-slides\\" installed=\\"no\\" library=\\"yes\\"'), searched.slice(0, 400));
  assert.deepEqual((await installed()).sort(), ['e2e-notes', 'e2e-slides']);
  const row = '#view .tool .sl-added';
  await waitFor('the row', `document.querySelector(${S(row)})?.textContent.includes('e2e-slides')`);
  await ev(`document.querySelector(${S(`${row} [data-a=remove]`)}).click()`);
  await waitFor('the confirmation', `!!document.querySelector('.modal-scrim .modal-foot')`);
  await press('sk_remove');
  await waitFor('the row to say removed', `document.querySelector(${S(row)}).textContent.includes(__e2e.t('sl_removed_row'))`);
  assert.deepEqual(await installed(), ['e2e-notes']);
});

test('no uncaught errors in the page', { skip }, () => {
  assert.deepEqual(cdp.exceptions, []);
});

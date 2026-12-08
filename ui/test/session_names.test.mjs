// npm run test:ui — the agent names its session (sessions.rs set_session_title) and a
// scratch folder has no line under the title: the row's lines, the folder line of a
// started session's card and permission card, and the tool's step wording.
import './stub_globals.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setLanguage, t } from '../js/i18n.js';
import { store } from '../js/store.js';
import { rowSub, isScratch } from '../js/sidebar_org.js';
import { stepSummary, stepLine } from '../js/parts.js';
import { sessionCardHtml, sessionPermission, noteRowsHtml } from '../js/session_card.js';
import { source } from './source.mjs';

const SCRATCH = 'C:\\Users\\me\\AppData\\Local\\Claude-Data\\claude_x\\scratch-workspaces\\acd571b1-2bbb\\37445491-20ae\\scratch-2026-11-29-c383eb';

test('a scratch folder is one Claude Desktop made, and nothing else is', () => {
  assert.equal(isScratch(SCRATCH), true);
  assert.equal(isScratch('/Users/me/Library/Application Support/Claude/scratch-workspaces/a/b/scratch-2026-09-24-f9ce97'), true);
  assert.equal(isScratch(`${SCRATCH}\\`), true, 'a trailing separator');
  for (const p of ['D:\\work\\app', 'D:\\work\\scratch-2026-11-29-c383eb', 'C:\\scratch-workspaces\\scratch-notes', 'C:\\scratch-workspaces\\a\\scratch-2026-11-29-c383ebx',
    'C:\\scratch-workspaces\\a\\scratch-2026-11-29-zzzzzz', 'C:\\scratch-workspaces\\a\\scratch-2026-11-29-c383eb\\src', 'scratch-2026-11-29-c383eb', '', null, undefined]) {
    assert.equal(isScratch(p), false, String(p));
  }
});

test('the row: a scratch session has one line, a project its folder, a worktree where it runs', () => {
  assert.deepEqual(rowSub({ id: 's', kind: 'code', cwd: SCRATCH }, null), { text: '', state: false }, 'no second line');
  assert.deepEqual(rowSub({ id: 'p', kind: 'code', cwd: 'D:\\work\\app' }, null), { text: 'app', state: false });
  assert.deepEqual(rowSub({ id: 'w', kind: 'code', cwd: 'C:\\data\\worktrees\\app-1a2b' }, null), { text: 'app-1a2b', state: false });
  // a session started in its parent's scratch folder still says how it is doing
  assert.deepEqual(rowSub({ id: 'c', kind: 'code', cwd: SCRATCH }, { id: 's', cwd: SCRATCH }, 'Idle'), { text: 'Idle', state: true });
  assert.deepEqual(rowSub({ id: 'c', kind: 'code', cwd: SCRATCH }, { id: 'p', cwd: 'D:\\work\\app' }, 'Idle'), { text: '', state: false });
});

test("a started session's card and permission card leave a scratch folder's name out", () => {
  setLanguage('en');
  const card = sessionCardHtml({ result: { id: 'c', title: 'T', folder: SCRATCH, branch: '' }, row: null, state: 'idle', gone: false, brief: '' });
  assert.ok(!card.includes('sess-where') && !card.includes('scratch-2026'), card);
  const wt = sessionCardHtml({ result: { id: 'c', title: 'T', folder: SCRATCH, branch: 'claude/fix' }, row: null, state: 'idle', gone: false, brief: '' });
  assert.match(wt, /<div class="sess-where" title="[^"]*scratch-2026-11-29-c383eb · claude\/fix">claude\/fix<\/div>/, 'the whole path stays in the tooltip');
  const perm = sessionPermission({ kind: 'session', input: { title: 'T' }, session: { folder: SCRATCH, worktree: false } });
  assert.match(perm.detail, />In this folder<\/div>/);
});

test("a note names the session that sent it by its name now", () => {
  setLanguage('en');
  store.conversations = [{ id: 'c1', title: 'Its own name' }];
  assert.match(noteRowsHtml({ items: [{ from: 'c1', title: 'Given by the parent', kind: 'turn_ended', state: 'idle', text: 'done' }] }), /<span class="note-title">Its own name<\/span>/);
  assert.match(noteRowsHtml({ items: [{ from: 'gone', title: 'Then', kind: 'message', text: 'x' }] }), /<span class="note-title">Then<\/span>/, 'not listed: the name it had');
  store.conversations = [];
});

const tool = (name, more = {}) => ({ kind: 'tool', id: `t${Math.random()}`, tool: name, name, input: { title: 'Fix the flaky tests' }, status: 'done', ...more });

test('naming the session folds into the step line with no row of its own, in both languages', () => {
  setLanguage('en');
  assert.equal(stepSummary([tool('set_session_title')]), 'Named the session');
  assert.equal(stepSummary([tool('Read', { input: { file_path: 'a' } }), tool('set_session_title'), tool('set_session_title')]), 'Read a file, named the session', 'said once');
  assert.deepEqual([stepLine([tool('set_session_title')], true).text, stepLine([tool('set_session_title')], true).arg], ['Named the session', 'Fix the flaky tests']);
  assert.equal(stepLine([tool('set_session_title')]).empty, true, 'nothing to open: the title shows it');
  assert.equal(stepLine([tool('set_session_title', { server: 'clauderust_session' })]).empty, true, 'the account engine: our server');
  assert.equal(stepLine([tool('set_session_title', { status: 'error' })]).empty, false, 'a failed one shows');
  assert.equal(stepLine([tool('set_session_title', { server: 'other' })]).empty, false, "another server's tool of the same name");
  setLanguage('tr');
  assert.equal(stepSummary([tool('set_session_title')]), 'Oturuma ad verdi');
  assert.equal(stepSummary([tool('Bash'), tool('set_session_title')]), 'Bir komut çalıştırdı, oturuma ad verdi');
  assert.equal(stepLine([tool('set_session_title')], true).text, 'Oturuma ad verildi');
  setLanguage('en');
});

test('every new string has English and Turkish text', () => {
  const keys = ['steps_sess_title', 'sess_titled', 'scratch_folder'];
  setLanguage('en');
  const en = Object.fromEntries(keys.map((k) => [k, t(k)]));
  setLanguage('tr');
  for (const k of keys) {
    assert.ok(en[k] && en[k] !== k, `English: ${k}`);
    assert.ok(t(k) && t(k) !== k && t(k) !== en[k], `Turkish: ${k}`);
  }
  setLanguage('en');
});

test('the top bar, the sessions page and the import list leave a scratch folder out too', () => {
  const chat = source('../js/chat.js');
  assert.match(chat, /const chip = isScratch\(c\.cwd\)\n\s*\? h\(`<button class="crumb" title="\$\{esc\(`\$\{t\('scratch_folder'\)\} — \$\{c\.cwd\}`\)\}" aria-label="\$\{esc\(t\('scratch_folder'\)\)\}">\$\{icon\('terminal', 15\)\}<\/button>`\)/);
  const code = source('../js/code.js');
  assert.match(code, /const k = isScratch\(s\.cwd\) \? '' : s\.cwd \|\| '';/);
  assert.match(code, /\$\{grouped \|\| !s\.cwd \|\| isScratch\(s\.cwd\) \? '' :/);
  assert.match(code, /filter\(\(f\) => f && !isScratch\(f\)\)/, 'no scratch folder among the recent folders to start in');
  assert.match(source('../js/importer.js'), /\$\{isScratch\(s\.cwd\) \? '' : `\$\{icon\('folder', 12\)\}/);
});

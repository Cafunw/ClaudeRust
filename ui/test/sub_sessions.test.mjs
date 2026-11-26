// npm run test:ui — sessions Claude starts (sessions.rs): a child under its
// parent in the sidebar, the card in the parent's transcript and its states,
// the note rows, the permission card's wording, and escaping of what the
// model wrote (titles, briefs, notes).
import './stub_globals.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setLanguage, t } from '../js/i18n.js';
import { store } from '../js/store.js';
import { nestChildren, rowSub } from '../js/sidebar_org.js';
import { source } from './source.mjs';
import {
  SESSION_SERVER, DO_HERE, isSessionTool, startResult, childOf, sentTo, stateOf, stateLabel, taskStatus,
  sessionCardHtml, noteRowsHtml, showsBubble, sessionPermission, permissionAnswer,
} from '../js/session_card.js';

test('a message row names the session it went to, before the sidebar list has loaded too', () => {
  const p = { input: { to: 'c1', message: 'go on' }, result: { text: 'Sent to "Fix the tests" (idle).' } };
  assert.equal(sentTo(p, [{ id: 'c1', title: 'Renamed' }]), 'Renamed', 'the list has the newest title');
  assert.equal(sentTo(p, []), 'Fix the tests', 'from the result');
  assert.equal(sentTo({ input: { to: 'c1' } }, []), 'c1', 'no result yet');
  assert.equal(sentTo({ input: { to: 'c1' }, result: { text: 'No session c1 among …' } }, []), 'c1', 'an error');
});

const conv = (id, parent_id = null, created_at = 0) => ({ id, parent_id, created_at });
const order = (list) => nestChildren(list).map((e) => `${e.c.id}:${e.depth}`);

test('a child comes right after its parent, a grandchild after the child', () => {
  // the list is newest first, so children (made later) come before their parent
  const list = [conv('g', 'c1', 30), conv('c2', 'p', 20), conv('c1', 'p', 10), conv('x'), conv('p')];
  assert.deepEqual(order(list), ['x:0', 'p:0', 'c1:1', 'g:2', 'c2:1'], 'children by created_at, the grandchild under its parent');
});

test('the tree line knows where it ends and where the outer line runs on', () => {
  // p has c1 (with g1 and g2 under it) and c2; q has one child
  const list = [conv('p'), conv('c1', 'p', 10), conv('g1', 'c1', 11), conv('g2', 'c1', 12), conv('c2', 'p', 20), conv('q'), conv('d', 'q', 30)];
  const marks = nestChildren(list).map((e) => `${e.c.id}:${e.last ? 'last' : '-'}:${e.rail ? 'rail' : '-'}`);
  assert.deepEqual(marks, ['p:-:-', 'c1:-:-', 'g1:-:rail', 'g2:last:rail', 'c2:last:-', 'q:-:-', 'd:last:-']);
  // the last child's own children: the outer line has ended
  const late = nestChildren([conv('p'), conv('c1', 'p', 10), conv('g', 'c1', 11)]).map((e) => `${e.c.id}:${e.last}:${e.rail}`);
  assert.deepEqual(late, ['p:false:false', 'c1:true:false', 'g:true:false']);
});

test('a child in its parent\'s folder shows its state under its title, one elsewhere its folder', () => {
  const parent = { id: 'p', kind: 'code', cwd: 'D:\\work\\app' };
  assert.deepEqual(rowSub({ id: 'c', kind: 'code', cwd: 'D:\\work\\app' }, parent, 'Idle'), { text: 'Idle', state: true });
  assert.deepEqual(rowSub({ id: 'c', kind: 'code', cwd: 'D:\\work\\app' }, parent, ''), { text: '', state: true }, 'no words: no second line');
  assert.deepEqual(rowSub({ id: 'c', kind: 'code', cwd: 'C:\\wt\\app-1' }, parent, 'Idle'), { text: 'app-1', state: false }, 'a worktree says where it runs');
  assert.deepEqual(rowSub(parent, null), { text: 'app', state: false }, 'a top-level row: its folder');
  assert.deepEqual(rowSub({ id: 'x', kind: 'chat' }, null), { text: '', state: false });
});

test('a list without children comes out as it was', () => {
  const list = [conv('a'), conv('b'), conv('c')];
  assert.deepEqual(order(list), ['a:0', 'b:0', 'c:0']);
  assert.deepEqual(nestChildren([]), []);
});

test('a child whose parent is not shown (deleted, archived, in no list) stays where it was', () => {
  assert.deepEqual(order([conv('a'), conv('orphan', 'gone'), conv('b')]), ['a:0', 'orphan:0', 'b:0']);
});

test('a pinned parent keeps its place first, its children follow it', () => {
  // the sidebar passes pinned first, then sections, starred, recents
  const list = [conv('pinned'), conv('other'), conv('kid', 'pinned', 5)];
  assert.deepEqual(order(list), ['pinned:0', 'kid:1', 'other:0']);
});

test('sessions that name each other as parent are still drawn, once each', () => {
  assert.deepEqual(order([conv('a', 'b'), conv('b', 'a'), conv('self', 'self')]), ['self:0', 'a:0', 'b:1']);
});

test('only our start_session is drawn as a session card, on both engines', () => {
  assert.equal(isSessionTool({ tool: 'start_session', server: null }), true, 'API engine: no server');
  assert.equal(isSessionTool({ tool: 'start_session', server: SESSION_SERVER }), true, 'account engine: our SDK server');
  assert.equal(isSessionTool({ tool: 'start_session', server: 'someone_else' }), false, "another server's tool of that name");
  assert.equal(isSessionTool({ tool: 'send_message', server: 'slack' }, 'send_message'), false, "a Slack tool isn't ours");
  assert.equal(isSessionTool({ tool: 'send_message', server: SESSION_SERVER }, 'send_message'), true);
  assert.equal(isSessionTool({ tool: 'Bash' }), false);
  assert.equal(isSessionTool(null), false);
});

test("the card's child comes from the tool's JSON result, and from nothing else", () => {
  const ok = { status: 'done', result: { text: JSON.stringify({ id: 'c1', name: 'fix-tests', title: 'Fix the tests', state: 'working' }) } };
  assert.equal(childOf(ok), 'c1');
  assert.equal(startResult(ok).title, 'Fix the tests');
  assert.equal(childOf({ status: 'done', result: { text: 'Sessions started by a started session can\'t start more.' } }), null, 'an error text');
  assert.equal(childOf({ status: 'error', result: { text: JSON.stringify({ id: 'c1' }) } }), null, 'a failed call');
  assert.equal(childOf({ status: 'running' }), null, 'no result yet');
  assert.equal(childOf({ status: 'done', result: { text: '{"title":"no id"}' } }), null);
  assert.equal(childOf({ status: 'done', result: { text: '[1]' } }), null);
});

test("a session's state: a pending prompt, then a running turn, then the backend's", () => {
  store.running.clear();
  store.permissions.clear();
  assert.equal(stateOf({ id: 'c1', state: 'idle' }), 'idle');
  store.running.add('c1');
  assert.equal(stateOf({ id: 'c1', state: 'idle' }), 'working');
  store.permissions.set('r1', { request_id: 'r1', conversation_id: 'c1' });
  assert.equal(stateOf({ id: 'c1', state: 'idle' }), 'needs_you');
  store.permissions.set('r2', { request_id: 'r2', conversation_id: 'other' });
  store.permissions.delete('r1');
  assert.equal(stateOf({ id: 'c1', state: 'idle' }), 'working', "another session's prompt isn't this one's");
  store.running.clear();
  store.permissions.clear();
  assert.equal(stateOf({ id: 'c1', state: 'something new' }), 'something new');
  assert.equal(stateOf({ id: 'c1' }), null);
  assert.equal(stateOf(null), null);
});

test('every state has words in both languages; an unknown one has none', () => {
  for (const lang of ['en', 'tr']) {
    setLanguage(lang);
    for (const s of ['starting', 'working', 'needs_you', 'idle', 'failed', 'stopped', 'archived']) assert.ok(stateLabel(s) && !stateLabel(s).startsWith('sess_'), `${lang} ${s}`);
    assert.equal(stateLabel('exploded'), '');
    assert.equal(stateLabel(null), '');
  }
  setLanguage('en');
  assert.equal(stateLabel('working'), t('sess_running'));
  assert.equal(stateLabel('needs_you'), t('sess_waiting'));
});

test("the Tasks pane's status names are the ones its rows are styled by", () => {
  const css = source('../css/app.css');
  for (const s of ['working', 'needs_you', 'starting', 'idle', 'failed', 'stopped', 'archived', 'exploded', null]) {
    const st = taskStatus(s);
    assert.ok(st === 'running' || css.includes(`.task-row.${st} .dot`), `${s} -> ${st}`);
  }
  assert.equal(taskStatus('working'), 'running');
  assert.equal(taskStatus('needs_you'), 'running');
  assert.equal(taskStatus('failed'), 'failed');
  assert.equal(taskStatus('stopped'), 'killed');
  assert.equal(taskStatus('idle'), 'completed');
});

const result = { id: 'c1', title: 'Fix the tests', folder: 'D:\\work\\app', branch: 'clauderust/c1' };

test('the card: title, state, folder and branch, Open, and Stop only while the session works', () => {
  setLanguage('en');
  const working = sessionCardHtml({ result, row: null, state: 'working', gone: false, brief: 'Run them' });
  assert.match(working, /class="sess-name" title="Fix the tests">Fix the tests</);
  assert.match(working, /<span class="sess-chip working">Working<\/span>/);
  assert.match(working, /<div class="sess-where" title="D:\\work\\app · clauderust\/c1">app · clauderust\/c1<\/div>/);
  assert.match(working, /data-a="open" aria-label="Open: Fix the tests"/);
  assert.match(working, /data-a="stop" aria-label="Stop: Fix the tests"/);
  assert.match(working, /<details class="sess-brief"><summary data-a="brief">Brief<\/summary><pre>Run them<\/pre><\/details>/, 'the brief, closed');
  const waiting = sessionCardHtml({ result, row: null, state: 'needs_you', gone: false, brief: '' });
  assert.match(waiting, /sess-chip needs_you">Needs you</);
  assert.match(waiting, /data-a="stop"/, 'a session waiting on a prompt still works: it can be stopped');
  assert.ok(!waiting.includes('<details'), 'no brief, no fold');
  for (const s of ['idle', 'failed', 'stopped', 'archived', 'starting']) {
    const html = sessionCardHtml({ result, row: null, state: s, gone: false, brief: '' });
    assert.ok(!html.includes('data-a="stop"'), `no Stop when ${s}`);
    assert.match(html, /data-a="open"/);
    assert.match(html, new RegExp(`sess-chip ${s}"`));
  }
});

test("the family's row wins over the start result; an unknown state draws no chip", () => {
  const html = sessionCardHtml({ result, row: { id: 'c1', title: 'Renamed', cwd: 'E:\\other', branch: '' }, state: 'later-state', gone: false, brief: '' });
  assert.match(html, />Renamed</);
  assert.match(html, />other</);
  assert.ok(!html.includes('sess-chip'), 'no chip for a state this build does not know');
  assert.ok(!html.includes('class="sess-where" title="E:\\other · '), 'no branch: the folder alone');
  const bare = sessionCardHtml({ result: { id: 'c1' }, row: null, state: null, gone: false, brief: '' });
  assert.match(bare, />Session</, 'no title at all: "Session"');
  assert.ok(!bare.includes('sess-where'), 'no folder, no line');
});

test('a deleted session says so, with nothing to open or stop', () => {
  setLanguage('en');
  const html = sessionCardHtml({ result, row: null, state: 'working', gone: true, brief: '' });
  assert.match(html, /<div class="sess-gone">This session was deleted\.<\/div>/);
  assert.ok(!html.includes('data-a="open"') && !html.includes('data-a="stop"') && !html.includes('sess-chip'));
});

test('titles, folders and briefs the model wrote are text, never markup', () => {
  const evil = { id: 'c1', title: '<img src=x onerror=alert(1)>"&', folder: 'C:\\<b>', branch: 'a"b' };
  const html = sessionCardHtml({ result: evil, row: null, state: 'working', gone: false, brief: '</pre><script>x()</script>' });
  assert.ok(!html.includes('<img') && !html.includes('<script') && !html.includes('<b>'), html);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;&quot;&amp;/);
  assert.match(html, /&lt;\/pre&gt;&lt;script&gt;x\(\)&lt;\/script&gt;/);
  assert.match(html, /a&quot;b/);
  const long = 'x'.repeat(5000);
  assert.ok(sessionCardHtml({ result: { id: 'c', title: long }, row: null, state: 'idle', gone: false, brief: '' }).includes(`class="sess-name" title="${long}"`), 'a long title is cut by CSS, whole in the tooltip');
});

test('a note row per item: whose note, its state, its text; a message has no state', () => {
  setLanguage('en');
  const note = { items: [
    { from: 'c1', title: 'Fix <tests>', kind: 'turn_ended', state: 'failed', text: 'It broke & <stopped>' },
    { from: 'c2', title: 'Docs', kind: 'message', state: null, text: 'Which branch?' },
  ] };
  const html = noteRowsHtml(note);
  assert.equal((html.match(/class="note-row /g) || []).length, 2);
  assert.match(html, /<span class="note-from"><span class="note-w">Note from <\/span><span class="note-title">Fix &lt;tests&gt;<\/span><\/span><span class="sess-chip failed">Failed<\/span>/);
  assert.match(html, /<div class="note-text">It broke &amp; &lt;stopped&gt;<\/div>/);
  assert.match(html, /note-row message.*<span class="note-w">Message from <\/span><span class="note-title">Docs<\/span><\/span><\/div><div class="note-text">Which branch\?<\/div>/s);
  assert.ok(!html.includes('<tests>') && !html.includes('<stopped>'));
  assert.match(noteRowsHtml({ items: [{ kind: 'turn_ended', state: 'odd', title: '', text: '' }] }), /<span class="note-title">Session<\/span><\/span><\/div><\/div>/, 'no title, no text, an unknown state: still a row');
  // Turkish puts the title first: what kind of row it is stays outside the part a long title cuts
  setLanguage('tr');
  assert.match(noteRowsHtml({ kind: 'brief', from: 'p', title: 'Ana <oturum>' }), /<span class="note-from"><span class="note-title">Ana &lt;oturum&gt;<\/span><span class="note-w"> oturumundan görev<\/span><\/span>/);
  assert.match(noteRowsHtml({ items: [{ kind: 'message', title: 'x'.repeat(300), text: 'y' }] }), /x<\/span><span class="note-w"> oturumundan mesaj<\/span>/);
  setLanguage('en');
});

test("a delivery alone shows no bubble; the person's words with notes and a brief do", () => {
  assert.equal(noteRowsHtml(null), '');
  assert.equal(noteRowsHtml('x'), '');
  assert.equal(noteRowsHtml({ items: 'nope' }), '');
  assert.equal(showsBubble(undefined), true, 'an ordinary message');
  assert.equal(showsBubble({ kind: 'brief', from: 'p', title: 'P' }), true, "the child's brief is its first message");
  assert.equal(showsBubble({ items: [] }), false, 'notes the app delivered');
  assert.equal(showsBubble({ items: [], with_message: true }), true, 'notes that rode along with a message');
});

test('the permission card: the question, the title, where it runs, the brief, and Start / Do it here / Deny', () => {
  setLanguage('en');
  const p = { kind: 'session', input: { title: 'Fix <it>', brief: 'Do & see' }, session: { folder: 'D:\\work\\app', worktree: true, model: 'claude-opus-5-5', permission_mode: 'acceptEdits' } };
  const card = sessionPermission(p);
  assert.match(card.title, /Start a new session\?$/);
  assert.match(card.detail, /<div class="sess-perm-title">Fix &lt;it&gt;<\/div>/);
  assert.match(card.detail, /title="D:\\work\\app">app · In its own worktree · opus-5-5 · Auto-accept edits<\/div>/);
  assert.match(card.detail, /<pre class="sess-perm-brief">Do &amp; see<\/pre>/);
  assert.deepEqual(card.buttons.map((b) => b[0]), ['once', 'here', 'deny']);
  assert.equal(card.buttons[0][2], 'primary', 'Enter takes the first: Start session');
  assert.deepEqual(card.buttons.map((b) => b[1]), ['Start session', 'Do it here', 'Deny']);
  assert.match(sessionPermission({ ...p, session: { ...p.session, worktree: false } }).detail, /In this folder/);
  assert.match(sessionPermission({ ...p, session: { ...p.session, worktree: null } }).detail, /Worktree as set in Settings/);
  assert.match(sessionPermission({ kind: 'session' }).detail, /Worktree as set in Settings/, 'no preview: still a card');
  setLanguage('tr');
  assert.deepEqual(sessionPermission(p).buttons.map((b) => b[1]), ['Oturumu başlat', 'Burada yap', t('deny')]);
  setLanguage('en');
});

test('"Do it here" denies with words for Claude; the other buttons answer as they are', () => {
  assert.deepEqual(permissionAnswer('here'), ['deny', DO_HERE]);
  assert.equal(DO_HERE, 'The person wants this done here, in this session, instead of in a new one.');
  assert.deepEqual(permissionAnswer('once'), ['once']);
  assert.deepEqual(permissionAnswer('deny'), ['deny']);
  const chat = source('../js/chat.js');
  assert.match(chat, /else if \(p\.kind === 'session'\) \{\n\s*\(\{ title, detail, buttons \} = sessionPermission\(p\)\);/);
  assert.match(chat, /respond\(p, \.\.\.permissionAnswer\(d\)\);/);
});

test('every new string has English and Turkish text', () => {
  const keys = ['sess_start_q', 'sess_start', 'sess_do_here', 'sess_where_same', 'sess_where_worktree', 'sess_where_setting', 'sess_brief', 'sess_label', 'sess_open', 'sess_stop', 'sess_state_starting', 'sess_state_idle', 'sess_state_failed', 'sess_state_stopped', 'sess_state_archived', 'sess_started_by', 'sess_task_from', 'sess_note_from', 'sess_message_from', 'sess_sent', 'sess_listed', 'sess_gone'];
  setLanguage('en');
  const en = Object.fromEntries(keys.map((k) => [k, t(k, { title: 'X' })]));
  setLanguage('tr');
  for (const k of keys) {
    assert.ok(en[k] && en[k] !== k, `English: ${k}`);
    const tr = t(k, { title: 'X' });
    assert.ok(tr && tr !== k && tr !== en[k], `Turkish: ${k} (${tr})`);
  }
  assert.equal(t('sess_started_by', { title: 'Ana' }), 'Başlatan: Ana');
  setLanguage('en');
});

test('the UI is wired: tool parts, the sidebar, the top bar and the Tasks pane', () => {
  const parts = source('../js/parts.js');
  assert.match(parts, /if \(isSessionTool\(p\)\) renderSessionCard\(el, p, ctx, renderTool\);\n\s*else \{ renderTool\(el, p\); mountApp\(el, p, ctx\); \}/);
  const sidebar = source('../js/sidebar.js');
  assert.match(sidebar, /const tree = nestChildren\(shown\);/);
  assert.match(sidebar, /chatLink\(e\.c, e\.depth, byId\.get\(e\.c\.parent_id\), \{ last: e\.last, rail: e\.rail, end: i === kids\.length - 1 \}\)/);
  assert.match(sidebar, /const sub = rowSub\(c, parent, depth \? stateLabel\(stateOf\(\{ id: c\.id, state: c\.state \}\)\) : ''\);/);
  assert.match(source('../js/chat.js'), /if \(c\.parent_id\) cur\.topEl\.append\(startedBy\(c\)\);/);
  const tasks = source('../js/panes/tasks.js');
  assert.match(tasks, /id: 'sess-' \+ c\.id, kind: 'session'/);
  assert.match(tasks, /on\('sessions-changed', /);
  const css = source('../css/app.css');
  for (const sel of ['.sess-card {', '.sess-chip.working::before', '.note-row {', '.chat-link.child {', '.topbar > .crumb.sess-parent']) assert.ok(css.includes(sel), sel);
  // the tree: a branch into each child, the line on to its next sibling, the outer line beside a grandchild
  for (const sel of ['.chat-link.child::before {', '.chat-link.child:not(.last)::after {', '.chat-link.child.rail {', '.chat-link.child.end {']) assert.ok(css.includes(sel), sel);
  assert.match(css, /\.chat-link\.child \{[^}]*margin-bottom: 0;/, 'no gap inside a family');
  assert.ok(!/\.sess-[\w-]+[^{]*\{[^}]*font-weight:\s*(?!400|600)\d/.test(css), 'weights 400 and 600 only');
});

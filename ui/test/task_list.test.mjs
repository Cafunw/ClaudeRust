// npm run test:ui — the agent's task list above the composer (task_list.js): the bar's words, each task's state
// (and the stopped one) in both languages, when the list opens and folds, and the task tools in the step lines.
import './stub_globals.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setLanguage } from '../js/i18n.js';
import { taskState, barText, isOpen, finished, listHtml, paneTaskList } from '../js/task_list.js';
import { stepSummary, stepLine } from '../js/parts.js';

const task = (content, status, more = {}) => ({ id: null, content, activeForm: content, status, ...more });
const LIST = [
  task('Inspect workspace and available tooling', 'completed'),
  task('Write core libs', 'in_progress', { activeForm: 'Writing core libs' }),
  task('Write window manager', 'pending'),
];
const DONE = LIST.map((x) => ({ ...x, status: 'completed' }));

test('the bar says how far it is and what is in progress, in English and Turkish', () => {
  setLanguage('en');
  assert.deepEqual(barText(LIST, true), { count: '1 of 3 done', now: 'Writing core libs' });
  // the turn stopped or failed: where it stopped, not what it "does"
  assert.deepEqual(barText(LIST, false), { count: '1 of 3 done', now: 'Stopped: Write core libs' });
  assert.deepEqual(barText(LIST.map((x) => ({ ...x, status: 'pending' })), true), { count: '0 of 3 done', now: '' });
  assert.deepEqual(barText(DONE, false), { count: 'All tasks done', now: '' });
  assert.deepEqual(barText(DONE, true), { count: '3 of 3 done', now: '' }, 'the turn still runs: not yet folded');
  setLanguage('tr');
  assert.deepEqual(barText(LIST, true), { count: '3 görevin 1 tanesi bitti', now: 'Writing core libs' });
  assert.deepEqual(barText(LIST, false), { count: '3 görevin 1 tanesi bitti', now: 'Durdu: Write core libs' });
  assert.equal(barText(DONE, false).count, 'Tüm görevler bitti');
  setLanguage('en');
});

test('each task is done, in progress, stopped or to do, and says so in words', () => {
  assert.deepEqual(LIST.map((x) => taskState(x, true)), ['done', 'active', 'pending']);
  assert.deepEqual(LIST.map((x) => taskState(x, false)), ['done', 'stopped', 'pending'], 'no turn runs: it does not spin for ever');
  setLanguage('en');
  const en = listHtml(LIST, true, 'tl-list');
  assert.match(en, /^<ul class="tl-list" id="tl-list" aria-label="Claude&#39;s task list">/);
  assert.equal((en.match(/<li /g) || []).length, 3, 'one line per task');
  assert.match(en, /class="tl-item done" title="Inspect workspace and available tooling">.*<span class="sr-only">Done: <\/span>/);
  assert.match(en, /class="tl-item active".*class="spinner".*In progress: /);
  assert.match(en, /class="tl-item pending".*To do: /);
  assert.match(listHtml(LIST, false), /class="tl-item stopped".*Stopped: <\/span><span class="tl-text">Write core libs/);
  setLanguage('tr');
  const tr = listHtml(LIST, false);
  for (const word of ['Bitti: ', 'Durdu: ', 'Yapılacak: ', 'Claude&#39;un görev listesi']) assert.ok(tr.includes(word), word);
  assert.match(listHtml(LIST, true), /Sürüyor: /);
  setLanguage('en');
  // the text is the agent's: escaped, never markup
  assert.match(listHtml([task('<b>x</b> & "y"', 'pending')], true), /&lt;b&gt;x&lt;\/b&gt; &amp; &quot;y&quot;/);
});

test('a list opens by itself, folds when finished, and keeps what the person chose', () => {
  assert.equal(isOpen(undefined, LIST, true), true, 'a new list opens by itself');
  assert.equal(isOpen(undefined, LIST, false), true, 'stopped: still open to read');
  assert.equal(finished(DONE, false), true);
  assert.equal(isOpen(undefined, DONE, false), false, 'all done and the turn over: one line');
  assert.equal(isOpen(undefined, DONE, true), true, 'all done but the turn goes on: still open');
  const key = `\n${LIST[0].content}`;
  const folded = { key, finished: false, open: false };
  assert.equal(isOpen(folded, LIST, true), false, 'folded away while it is worked on: stays so');
  assert.equal(isOpen(folded, DONE, false), false, 'and once finished');
  // once finished it folds whatever was chosen while it was worked on; opened again then, it stays open
  assert.equal(isOpen({ key, finished: false, open: true }, DONE, false), false);
  assert.equal(isOpen({ key, finished: true, open: true }, DONE, false), true);
  // the next list is a new one: it opens by itself
  assert.equal(isOpen(folded, [task('Another list', 'pending')], true), true);
  // the CLI's tasks are told apart by their id too
  const cli = [task('Same', 'pending', { id: '4' })];
  assert.equal(isOpen({ key: '1\nSame', finished: false, open: false }, cli, true), true);
});

test("the Tasks pane shows the conversation's list at its top, and nothing once it has left", async () => {
  setLanguage('en');
  const lists = { c1: LIST, c2: null };
  window.__TAURI__.core.invoke = async (cmd, args) => {
    if (cmd === 'plan_state') return { todos: lists[args.conversationId], plan: null };
    throw new Error(`no backend for ${cmd}`);
  };
  assert.equal(paneTaskList('c1'), '', 'not known yet: loaded');
  assert.equal(paneTaskList('c2'), '');
  await new Promise((r) => setTimeout(r, 10));
  const pane = paneTaskList('c1');
  assert.match(pane, /^<section class="tl-pane"><div class="tl-pane-head"><span class="tl-pane-title">Claude&#39;s task list<\/span><span class="muted">1 of 3 done<\/span>/);
  // no turn runs there: the task in progress shows as stopped
  assert.match(pane, /Stopped: Write core libs/);
  assert.equal(paneTaskList('c2'), '', 'no list: none is shown');
});

test('the task tools fold into the step line, with no rows of their own unless one failed', () => {
  setLanguage('en');
  const tool = (name, more = {}) => ({ kind: 'tool', id: `t${Math.random()}`, tool: name, name, input: {}, status: 'done', ...more });
  assert.equal(stepSummary([tool('TaskCreate'), tool('TaskCreate'), tool('TaskUpdate')]), 'Updated the to-do list');
  assert.equal(stepSummary([tool('TaskList'), tool('TaskGet')]), 'Checked the to-do list');
  assert.equal(stepSummary([tool('Read', { input: { file_path: 'a' } }), tool('TodoWrite')]), 'Read a file, updated the to-do list');
  assert.equal(stepLine([tool('TaskCreate'), tool('TaskUpdate')]).empty, true, 'nothing to open: the list is above the box');
  assert.equal(stepLine([tool('TaskCreate'), tool('Bash')]).empty, false);
  assert.equal(stepLine([tool('TaskUpdate', { status: 'error' })]).empty, false, 'a failed one shows');
  // another server's tool of the same name is not the agent's list
  assert.equal(stepLine([tool('TaskCreate', { server: 'jira' })]).empty, false);
  setLanguage('tr');
  assert.equal(stepSummary([tool('TaskCreate')]), 'Yapılacaklar listesini güncelledi');
  assert.equal(stepSummary([tool('TaskList')]), 'Yapılacaklar listesine baktı');
  setLanguage('en');
});

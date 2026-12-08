// npm run test:ui — a reply's steps fold into one line (parts.js): which parts
// join a group, what ends one, what stays outside, and what the line says.
import './stub_globals.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setLanguage } from '../js/i18n.js';
import { isStep, stepRuns, stepSummary, stepLine } from '../js/parts.js';

const text = { kind: 'text', html: '<p>x</p>' };
const think = (ms, more = {}) => ({ kind: 'thinking', raw: 'hm', thinking_ms: ms, ...more });
const tool = (name, input = {}, more = {}) => ({ kind: 'tool', id: `t${Math.random()}`, tool: name, name, input, status: 'done', ...more });
const mcp = (server, name) => tool(name, {}, { server, name: `mcp__${server}__${name}` });
const search = (more = {}) => ({ kind: 'search', query: 'q', status: 'done', results: [], ...more });
const fetched = { kind: 'fetch', url: 'https://example.com', status: 'done' };

test('the steps between two texts are one group, and one step alone is one too', () => {
  assert.deepEqual(stepRuns([text, think(1000), tool('Bash'), tool('Read'), text]), [0, [1, 2, 3], 4]);
  assert.deepEqual(stepRuns([tool('Bash'), text, search(), text, fetched]), [[0], 1, [2], 3, [4]]);
  assert.deepEqual(stepRuns([text, text]), [0, 1], 'texts are never grouped');
  assert.deepEqual(stepRuns([]), []);
});

test('what the person must see or act on stays outside and ends a run', () => {
  const asking = tool('Bash', { command: 'rm -rf build' }, { status: 'awaiting_permission' });
  assert.equal(isStep(asking), false, 'a tool waiting for permission');
  assert.deepEqual(stepRuns([think(1), asking, tool('Read')]), [[0], 1, [2]]);
  const started = tool('start_session', { title: 'A' }, { result: { text: JSON.stringify({ id: 'kid', title: 'A' }) } });
  assert.equal(isStep(started), false, 'the card of a session it started');
  assert.equal(isStep(tool('start_session', { title: 'A' }, { status: 'running', result: null })), true, 'not yet started: a step');
  assert.equal(isStep(tool('start_session', {}, { status: 'error', result: { text: 'refused' } })), true, 'refused: a step (it failed)');
  for (const p of [{ kind: 'notice', code: 'error', error: {} }, { kind: 'notice', code: 'stopped' }, { kind: 'files', files: [] }, text]) {
    assert.equal(isStep(p), false, p.kind);
  }
  assert.deepEqual(stepRuns([tool('Bash'), { kind: 'notice', code: 'stopped' }]), [[0], 1]);
  assert.equal(isStep(tool('Bash', {}, { status: 'error' })), true, 'a failed step stays in its group (the line says so)');
});

test('the line says what was done, in English', () => {
  setLanguage('en');
  assert.equal(stepSummary([tool('Bash'), tool('Bash')]), 'Ran 2 commands');
  assert.equal(stepSummary([tool('Bash')]), 'Ran a command');
  assert.equal(stepSummary([tool('Read', { file_path: 'a' }), tool('Read', { file_path: 'b' }), tool('Read', { file_path: 'a' })]), 'Read 2 files', 'a file read twice is one file');
  assert.equal(stepSummary([tool('Grep'), tool('Glob'), tool('Grep')]), 'Searched the code');
  assert.equal(stepSummary([tool('Edit', { file_path: 'a' }), tool('MultiEdit', { file_path: 'b' }), tool('Edit', { file_path: 'c' })]), 'Edited 3 files');
  assert.equal(stepSummary([tool('Write', { file_path: 'a' })]), 'Wrote a file');
  assert.equal(stepSummary([search(), search(), tool('WebSearch')]), 'Searched the web 3 times');
  assert.equal(stepSummary([search(), tool('load_tools')]), 'Searched the web, loaded tools');
  assert.equal(stepSummary([fetched, tool('WebFetch')]), 'Fetched 2 pages');
  assert.equal(stepSummary([tool('Agent'), tool('Task')]), 'Ran 2 agents');
  assert.equal(stepSummary([tool('conversation_search'), tool('recent_chats')]), 'Looked through past sessions');
  assert.equal(stepSummary([tool('TodoWrite'), tool('ExitPlanMode')]), 'Updated the to-do list, made a plan');
  assert.equal(stepSummary([mcp('github', 'get_issue')]), 'Used github');
  assert.equal(stepSummary([mcp('github', 'get_issue'), mcp('github', 'list_prs'), mcp('slack', 'send')]), 'Used github 2 times, used slack');
  assert.equal(stepSummary([tool('Read', { file_path: 'a' }), tool('Read', { file_path: 'b' }), tool('Bash')]), 'Read 2 files, ran a command');
  assert.equal(stepSummary([tool('start_session'), tool('send_message'), tool('list_sessions')]), 'Started a session, sent a message to a session, listed the sessions');
  assert.equal(stepSummary([tool('Skill'), tool('KillShell')]), 'Used 2 tools');
  assert.equal(stepSummary([tool('Mystery')]), 'Used a tool');
  // the API engine's code execution is a command
  assert.equal(stepSummary([tool('bash_code_execution', {}, { server: 'anthropic' })]), 'Ran a command');
});

test('thinking is not counted beside other steps; alone it says how long', () => {
  setLanguage('en');
  assert.equal(stepSummary([think(3000), tool('Bash'), think(2000)]), 'Ran a command');
  assert.equal(stepSummary([think(3000)]), 'Thought for 3s');
  assert.equal(stepSummary([think(3000), think(4000)]), 'Thought for 7s');
  assert.equal(stepSummary([think(undefined)]), 'Thought process', 'untimed');
});

test('the line says it in Turkish, with no English plural forms', () => {
  setLanguage('tr');
  assert.equal(stepSummary([tool('Bash'), tool('Bash')]), '2 komut çalıştırdı');
  assert.equal(stepSummary([tool('Bash')]), 'Bir komut çalıştırdı');
  assert.equal(stepSummary([tool('Read', { file_path: 'a' }), tool('Read', { file_path: 'b' }), tool('Bash')]), '2 dosya okudu, bir komut çalıştırdı');
  assert.equal(stepSummary([tool('Grep')]), 'Kodda arama yaptı');
  assert.equal(stepSummary([tool('Edit', { file_path: 'a' }), tool('Edit', { file_path: 'b' }), tool('Edit', { file_path: 'c' })]), '3 dosyayı düzenledi');
  assert.equal(stepSummary([tool('Write', { file_path: 'a' })]), 'Bir dosya yazdı');
  assert.equal(stepSummary([search(), search(), search(), tool('load_tools')]), 'Web’de 3 kez arama yaptı, araçları yükledi');
  assert.equal(stepSummary([fetched]), 'Bir sayfa getirdi');
  assert.equal(stepSummary([tool('Agent')]), 'Bir alt ajan çalıştırdı');
  assert.equal(stepSummary([tool('TodoWrite'), mcp('GitHub', 'get_issue')]), 'Yapılacaklar listesini güncelledi, GitHub aracını kullandı', 'a name keeps its case');
  assert.equal(stepSummary([mcp('github', 'a'), mcp('github', 'b')]), 'github araçlarını 2 kez kullandı');
  assert.equal(stepSummary([tool('Skill'), tool('Skill')]), '2 araç kullandı');
  assert.equal(stepSummary([think(3000)]), '3 sn düşündü');
  for (const s of [stepSummary([tool('Bash'), tool('Bash')]), stepSummary([tool('Read', { file_path: 'a' }), tool('Read', { file_path: 'b' })])]) {
    assert.ok(!/\d+ \S+(lar|ler)\b/.test(s), `no plural after a number: ${s}`);
  }
  setLanguage('en');
});

test('while the reply works, the line is the current step; then the summary', () => {
  setLanguage('en');
  const steps = [think(2000), tool('Bash', { command: 'npm test' }, { status: 'running' })];
  assert.deepEqual(stepLine(steps, true), { text: 'Bash', arg: 'npm test', live: true, failed: 0, solo: false, empty: false });
  assert.equal(stepLine([...steps.slice(0, 1), { ...steps[1], status: 'done' }], false).text, 'Ran a command');
  assert.equal(stepLine([think(null, { streaming: true })], true).text, 'Thinking…');
  assert.deepEqual(stepLine([search({ status: 'running', query: 'rust' })], true), { text: 'Searching the web', arg: 'rust', live: true, failed: 0, solo: false, empty: false });
  assert.equal(stepLine([fetched], true).text, 'Fetched');
});

test('a failed step is said on the line, never hidden behind the summary', () => {
  setLanguage('en');
  const l = stepLine([tool('Bash'), tool('Bash', {}, { status: 'error' }), search({ status: 'error' })], false);
  assert.equal(l.text, 'Ran 2 commands, searched the web');
  assert.equal(l.failed, 2);
  assert.equal(stepLine([tool('Bash', {}, { status: 'error' })], true).failed, 1, 'while it works too');
  assert.equal(stepLine([tool('Bash', {}, { status: 'cancelled' })], false).failed, 0, 'a cancelled step did not fail');
});

test('one thinking alone is its own line; without its text it has nothing to open', () => {
  setLanguage('en');
  assert.deepEqual(stepLine([think(4000)], false), { text: 'Thought for 4s', arg: '', live: false, failed: 0, solo: true, empty: false });
  assert.equal(stepLine([think(4000, { raw: '' })], false).empty, true, 'omitted by the API');
  assert.equal(stepLine([think(4000, { raw: '', redacted: true })], false).empty, false, 'encrypted: it says so');
  assert.equal(stepLine([think(null, { raw: '', streaming: true })], true).empty, false, 'still thinking');
  assert.equal(stepLine([think(1), think(1)], false).solo, false);
});

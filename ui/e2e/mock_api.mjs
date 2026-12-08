// A local stand-in for the Claude API and one MCP server, for the e2e smoke
// test (dev/mock_api.py has more canned replies; this one needs no Python and
// lets the test see what the app sent).
//
// Streaming Messages requests are answered by the last user message:
//   "slow steps ..."              -> 20 words at 100 ms each and a read of <cwd>/a.txt (Code sessions), then a step
//                                    that says what the person sent beside the read's result ("Next step saw: …")
//   "slow short ..."              -> 20 words at 100 ms each
//   "slow ..."                    -> 400 words at 50 ms each (to test Stop)
//   "long ..."                    -> about 1,500 words of markdown at 10 ms a word (streaming cost)
//   "think ..."                   -> streamed thinking, then a short answer
//   "tasks ..." / "slow tasks ..." -> a TodoWrite list of three, worked through (Code sessions; TASKS below)
//   "... cite ..."                -> a web search, then text that cites two pages (cited_text)
//   "... echo ..."                -> calls the MCP server's echo tool, if offered
//   "... write the file ..."      -> calls Write on <cwd>/e2e.txt (Code sessions)
//   "... start a session ..."     -> calls start_session (sessions.rs; Code sessions), brief "e2e api child brief"
//   "... name this session <title>" -> calls set_session_title (sessions.rs; Code sessions) with <title>
//   "... search sessions for <word> ..."   -> calls conversation_search for <word> (past_chats.rs), if offered;
//   "... search my history for <word> ..."    "my history" searches the session's own (scope "this")
//   "take the skill <name>"       -> calls search_skills, then take_skill (skill_library.rs), then "Done: <the result>"
//   "... broken artifact ..."     -> an HTML artifact whose script throws
//   "... artifact ..."            -> an HTML artifact: a fragment with no colours of its own
//   a tool result                 -> "Done: <the result>"
//   anything else                 -> "Answer <n> to <text>. ..." in pieces
// A request for the next message the person may send (prompt_suggest.rs) gets SUGGESTION (TR_SUGGESTION when the
// exchange is in Turkish) and is kept in `suggestions`; any other non-streaming request gets a title.
// A side question (/btw, side_question.rs: Claude Code's reminder, then the question) is kept in `sides`, not in
// `requests`, and streams "Side answer to <question>: …" in pieces.
import http from 'node:http';
import path from 'node:path';

export const TEST_KEY = 'sk-ant-test';
export const TITLE = 'E2E smoke chat';
export const ARTIFACT_ERROR = 'e2e artifact failure';
export const SUGGESTION = 'Show me an example of that';
export const TR_SUGGESTION = 'Bunu adım adım, gerçek bir örnekle ve kısa bir özetle göster';

const artifact = (identifier, body) => `Here it is.\n\n<antArtifact identifier="${identifier}" type="text/html" title="E2E ${identifier}">\n${body}\n</antArtifact>\n\nDone.`;
const PAGE = artifact('page', '<h1 id="e2e-title">Hello from the artifact</h1>\n<p id="e2e-text">This text has to be readable in either theme.</p>');
const BROKEN = artifact('broken', `<p>Before the error.</p>\n<script>throw new Error('${ARTIFACT_ERROR}')</script>`);

const MODELS = [['claude-opus-5-5', 'Claude Opus 5.5'], ['claude-sonnet-5-5', 'Claude Sonnet 5.5'], ['claude-haiku-5-5', 'Claude Haiku 5.5']]
  .map(([id, display_name]) => ({ id, display_name, type: 'model', created_at: '2026-01-01T00:00:00Z' }));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// "tasks …" / "slow tasks …" in a Code session: a TodoWrite list of three [task, its activeForm], worked through
// one call at a time (the statuses of each round), with a pause mid-work (4 s; 15 s when slow)
export const TASKS = [
  ['Inspect workspace and available tooling', 'Inspecting the workspace'],
  ['Write core libs (gfx, ui, sha256, config, logo)', 'Writing core libs'],
  ['Write window manager, topbar, dock, login', 'Writing the window manager'],
];
const TASK_ROUNDS = [
  ['in_progress', 'pending', 'pending'],
  ['completed', 'in_progress', 'pending'],
  ['completed', 'completed', 'in_progress'],
  ['completed', 'completed', 'completed'],
];

// a reply with every kind of block markdown has, many times over
const LONG = Array.from({ length: 12 }, (_, i) => `## Part ${i + 1}\n\nThis paragraph has **bold words**, *italic words*, \`inline code\` and a [link](https://example.com/${i}) in it, `
  + 'and it goes on for a while so that a streamed reply wraps over several lines in the chat column. '.repeat(3)
  + `\n\n- the first point of part ${i + 1}\n- a second point with **bold** text\n  - and a nested one\n\n`
  + `\`\`\`rust\nfn part_${i}(x: u32) -> u32 {\n    x * ${i + 2} // a comment\n}\n\`\`\`\n\n| Column | Value |\n| --- | --- |\n| a | ${i} |\n| b | ${i * 2} |\n\n`).join('');

export const CITED = {
  url: 'https://blog.rust-lang.org/2026/', title: 'Rust Blog',
  // markup in a page's passage must come out as text
  text: 'Rust 1.95 <b>shipped</b> on "time" & with faster builds.',
};
// longer than the app shows
const LONG_PASSAGE = `Example News reports ${'that compile times kept falling all year, '.repeat(20)}end.`;

function json(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

/** The text of a user message, without the app's reminders. */
function userText(content) {
  if (typeof content === 'string') return content;
  return content.filter((b) => b.type === 'text' && !b.text.startsWith('<system-reminder>')).map((b) => b.text).join('\n');
}

/** The question of a side question (the blocks after Claude Code's side-question reminder), or null. */
export function sideQuestion(body) {
  const blocks = Array.isArray(body.messages?.at(-1)?.content) ? body.messages.at(-1).content : [];
  const at = blocks.findIndex((b) => b.type === 'text' && b.text.startsWith('<system-reminder>This is a side question'));
  return at < 0 ? null : blocks.slice(at + 1).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
}

function resultText(r) {
  return typeof r.content === 'string' ? r.content : (r.content || []).map((c) => c.text || '').join('');
}

function mcp(body, res, mock) {
  // notifications get no answer
  if (body.id === undefined || body.id === null) { res.writeHead(202).end(); return; }
  let result = {};
  if (body.method === 'initialize') result = { protocolVersion: body.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'e2e', version: '1' } };
  else if (body.method === 'tools/list') result = { tools: mock.mcpTools };
  else if (body.method === 'tools/call') {
    mock.mcpCalls.push(body.params);
    result = { content: [{ type: 'text', text: String((body.params.arguments || {}).text ?? '') }] };
  }
  json(res, 200, { jsonrpc: '2.0', id: body.id, result });
}

async function stream(res, body, mock) {
  let gone = false;
  res.on('close', () => { if (!res.writableFinished) gone = true; });
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const send = (ev) => res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
  let index = 0;
  const text = async (pieces, delay) => {
    send({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
    for (const p of pieces) {
      if (gone) return;
      send({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: p } });
      await sleep(delay);
    }
    send({ type: 'content_block_stop', index });
    index++;
  };
  const tool = (id, name, input) => {
    send({ type: 'content_block_start', index, content_block: { type: 'tool_use', id, name, input: {} } });
    send({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } });
    send({ type: 'content_block_stop', index });
    index++;
  };
  const n = mock.requests.length;
  send({ type: 'message_start', message: { id: `msg_${n}`, type: 'message', role: 'assistant', model: body.model, content: [], usage: { input_tokens: 10, output_tokens: 1 } } });
  const side = sideQuestion(body);
  if (side !== null) {
    await text(`Side answer to ${side}: the **reply** goes on.`.split(/(?<= )/), 150);
    if (gone) { mock.aborted++; return; }
    send({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 9 } });
    send({ type: 'message_stop' });
    res.end();
    return;
  }
  const last = body.messages[body.messages.length - 1];
  const result = Array.isArray(last.content) && last.content.find((b) => b.type === 'tool_result');
  const asked = userText(last.content);
  const tools = (body.tools || []).map((t) => t.name);
  const echo = tools.find((t) => t.endsWith('__echo'));
  let stop = 'end_turn';
  // "steps…" in a Code session (mock.cwd): thinking and two reads, then the answer; "steps more" goes on with a
  // search of the code and a read that fails before it answers
  const askedAt = body.messages.findLastIndex((m) => m.role === 'user' && userText(m.content).trim());
  const prompt = askedAt < 0 ? '' : userText(body.messages[askedAt].content);
  const rounds = body.messages.slice(askedAt + 1).filter((m) => Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_result')).length;
  const steps = /^steps\b/i.test(prompt) && mock.cwd;
  const tasks = /^(slow )?tasks\b/i.test(prompt) && mock.cwd;
  // the person's last message that isn't a tool's result (what they sent beside one is in the same message)
  const lastAsk = body.messages.findLast((m) => m.role === 'user' && !(Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_result')));
  const slowSteps = lastAsk && /^slow steps\b/i.test(userText(lastAsk.content)) && mock.cwd;
  if (slowSteps && !result) {
    await text(Array.from({ length: 20 }, (_, i) => `s${i} `), 100);
    tool(`toolu_slow_${n}`, 'Read', { file_path: path.join(mock.cwd, 'a.txt') });
    stop = 'tool_use';
  } else if (slowSteps) await text([`Next step saw: ${userText(last.content) || 'nothing'}.`], 30);
  else if (/^slow short\b/i.test(asked)) await text(Array.from({ length: 20 }, (_, i) => `w${i} `), 100);
  else if (steps && rounds < (/\bmore\b/i.test(prompt) ? 2 : 1)) {
    if (rounds === 0) {
      send({ type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '' } });
      for (const p of 'I should read both notes before I answer. '.repeat(4).split(/(?<= )/)) {
        send({ type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: p } });
        await sleep(15);
      }
      send({ type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: 'sig' } });
      send({ type: 'content_block_stop', index });
      index++;
      tool(`toolu_ra_${n}`, 'Read', { file_path: path.join(mock.cwd, 'a.txt') });
      tool(`toolu_rb_${n}`, 'Read', { file_path: path.join(mock.cwd, 'b.txt') });
    } else {
      await text(['Both notes say hello. ', 'Let me look through the rest of the folder.'], 30);
      tool(`toolu_glob_${n}`, 'Glob', { pattern: '*.txt' });
      tool(`toolu_grep_${n}`, 'Grep', { pattern: 'hello' });
      tool(`toolu_rc_${n}`, 'Read', { file_path: path.join(mock.cwd, 'missing.txt') });
    }
    stop = 'tool_use';
  } else if (steps && result) await text(['The folder holds two notes that say hello; ', 'nothing else in it mentions them.'], 30);
  else if (tasks && rounds < TASK_ROUNDS.length) {
    // mid-work (one done, one in progress, one to do): a pause before the next update, to look at it or Stop it
    if (rounds === 2) await text(Array.from({ length: /^slow/i.test(prompt) ? 150 : 40 }, (_, i) => `t${i} `), 100);
    if (gone) { mock.aborted++; return; }
    tool(`toolu_todo_${n}`, 'TodoWrite', { todos: TASK_ROUNDS[rounds].map((status, i) => ({ content: TASKS[i][0], activeForm: TASKS[i][1], status })) });
    stop = 'tool_use';
  } else if (tasks) await text(['All three tasks are done.'], 30);
  else if (/^take the skill ([\w-]+)/i.test(prompt) && tools.includes('take_skill') && rounds < 2) {
    const name = /^take the skill ([\w-]+)/i.exec(prompt)[1];
    if (rounds === 0) tool(`toolu_skills_${n}`, 'search_skills', { query: name });
    else tool(`toolu_take_${n}`, 'take_skill', { name });
    stop = 'tool_use';
  }
  else if (result) await text([`Done: ${resultText(result)}`], 0);
  else if (/^slow/i.test(asked)) await text(Array.from({ length: 400 }, (_, i) => `w${i} `), 50);
  else if (/^long/i.test(asked)) await text(LONG.split(/(?<= )/), 10);
  else if (/^think/i.test(asked)) {
    send({ type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '' } });
    for (const p of 'Let me reason about this step by step before I answer. '.repeat(6).split(/(?<= )/)) {
      if (gone) return;
      send({ type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: p } });
      await sleep(15);
    }
    send({ type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: 'sig' } });
    send({ type: 'content_block_stop', index });
    index++;
    await text('After thinking it through, the answer is 42.'.split(/(?<= )/), 30);
  }
  else if (/\bcite\b/i.test(asked)) {
    send({ type: 'content_block_start', index, content_block: { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: {} } });
    send({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: '{"query":"rust news"}' } });
    send({ type: 'content_block_stop', index });
    index++;
    send({ type: 'content_block_start', index, content_block: { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_1', content: [
      { type: 'web_search_result', url: CITED.url, title: CITED.title, encrypted_content: 'x' },
      { type: 'web_search_result', url: 'https://www.example.com/news', title: 'Example News', encrypted_content: 'y' }] } });
    send({ type: 'content_block_stop', index });
    index++;
    const cited = (words, citation) => {
      send({ type: 'content_block_start', index, content_block: { type: 'text', text: '', citations: [] } });
      send({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: words } });
      send({ type: 'content_block_delta', index, delta: { type: 'citations_delta', citation: { type: 'web_search_result_location', encrypted_index: 'z', ...citation } } });
      send({ type: 'content_block_stop', index });
      index++;
    };
    cited('Rust shipped a release this year', { url: CITED.url, title: CITED.title, cited_text: CITED.text });
    await text([', and builds got faster'], 0);
    cited(' across the board', { url: 'https://www.example.com/news', title: 'Example News', cited_text: LONG_PASSAGE });
    await text(['.'], 0);
  }
  else if (/\becho\b/i.test(asked) && echo) {
    await text(['Let me echo it.'], 0);
    tool('toolu_echo', echo, { text: 'hi' });
    stop = 'tool_use';
  } else if (/write the file/i.test(asked) && tools.includes('Write') && mock.cwd) {
    await text(["I'll write it."], 0);
    tool('toolu_write', 'Write', { file_path: path.join(mock.cwd, 'e2e.txt'), content: 'written by the e2e test\n' });
    stop = 'tool_use';
  } else if (/\bstart a session\b/i.test(asked) && tools.includes('start_session')) {
    await text(["I'll start one."], 0);
    tool(`toolu_start_${n}`, 'start_session', { title: 'E2E API child', brief: 'e2e api child brief', worktree: false });
    stop = 'tool_use';
  } else if (/\bname this session \S/i.test(asked) && tools.includes('set_session_title')) {
    tool(`toolu_title_${n}`, 'set_session_title', { title: /\bname this session (.+)/i.exec(asked)[1] });
    stop = 'tool_use';
  } else if (/\bsearch (sessions|my history) for \S/i.test(asked) && tools.includes('conversation_search')) {
    const [, where, word] = /\bsearch (sessions|my history) for (\S+)/i.exec(asked);
    tool(`toolu_search_${n}`, 'conversation_search', { query: word, ...(where === 'my history' ? { scope: 'this' } : {}) });
    stop = 'tool_use';
  } else if (/broken artifact/i.test(asked)) await text(BROKEN.split(/(?<=\n)/), 80);
  else if (/\bartifact\b/i.test(asked)) await text(PAGE.split(/(?<=\n)/), 80);
  else await text(`Answer ${n} to ${asked}. The mock streams this reply in pieces.`.split(/(?<= )/), 80);
  if (gone) { mock.aborted++; return; }
  send({ type: 'message_delta', delta: { stop_reason: stop }, usage: { output_tokens: 5 } });
  send({ type: 'message_stop' });
  res.end();
}

export const ECHO_TOOL = { name: 'echo', description: 'Echo the text back', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } };

/** Start the mock on a free port. `requests` gets the body of every
 *  streaming Messages request but side questions (`sides`), and `suggestions` of every request for a suggested next message; set `cwd` for
 *  the Write tool's folder, `noTitles` to refuse title requests, and `mcpTools` for the MCP server's tools. */
export async function startMock() {
  const mock = { url: '', requests: [], sides: [], suggestions: [], mcpCalls: [], mcpTools: [ECHO_TOOL], aborted: 0, rejected: 0, cwd: null, noTitles: false, close: null };
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch { json(res, 400, { error: 'not JSON' }); return; }
    if (req.url === '/mcp') {
      if (req.method === 'POST') mcp(body, res, mock); else res.writeHead(405).end();
      return;
    }
    if (!req.url.startsWith('/v1/')) { res.writeHead(404).end(); return; }
    // only the test key: anything else means the dev copy isn't set up for
    // this test (the key is compared, never kept)
    if (req.headers['x-api-key'] !== TEST_KEY) {
      mock.rejected++;
      json(res, 401, { type: 'error', error: { type: 'authentication_error', message: 'the e2e mock takes only the test key' } });
      return;
    }
    if (req.method === 'GET' && req.url.startsWith('/v1/models')) { json(res, 200, { data: MODELS, has_more: false, first_id: MODELS[0].id, last_id: MODELS[MODELS.length - 1].id }); return; }
    if (req.method !== 'POST') { res.writeHead(405).end(); return; }
    if (!body.stream && String(body.system || '').startsWith('You predict the next message')) {
      mock.suggestions.push(body);
      const tr = /[çğıöşü]/i.test(userText(body.messages.at(-1).content));
      json(res, 200, { id: 'msg_suggest', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: tr ? TR_SUGGESTION : SUGGESTION }], stop_reason: 'end_turn', usage: { input_tokens: 50, output_tokens: 8 } });
      return;
    }
    if (!body.stream && mock.noTitles) {
      json(res, 400, { type: 'error', error: { type: 'invalid_request_error', message: 'the e2e mock writes no titles now' } });
      return;
    }
    if (!body.stream) {
      json(res, 200, { id: 'msg_title', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: TITLE }], stop_reason: 'end_turn', usage: { input_tokens: 5, output_tokens: 2 } });
      return;
    }
    (sideQuestion(body) === null ? mock.requests : mock.sides).push(body);
    await stream(res, body, mock);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  mock.url = `http://127.0.0.1:${server.address().port}`;
  mock.close = () => new Promise((r) => { server.closeAllConnections(); server.close(r); });
  return mock;
}

// A stand-in for the Claude Code CLI, for the e2e tests of a chat on the Claude account (account.test.mjs):
// the dev copy runs it through its Claude Code path setting (a claude.cmd shim beside a copy of this file),
// exactly as it runs an npm-installed CLI. No model runs and nothing is spent. It answers what the app asks:
//   --version, auth status --json      -> a signed-in CLI 2.1
//   -p --output-format json            -> a title (an error when CLAUDE_CODE_MAX_OUTPUT_TOKENS leaves no room for
//                                          the ~255 tokens Haiku 5.5 thinks, as the real CLI does); for a <draft>
//                                          (Improve my message) "Rewritten: <draft>", or with "cut" in it the last
//                                          piece of an answer the CLI resumed after a cut (num_turns 2)
//   -p --input-format stream-json      -> a turn per message of the person's, as long as its input is open:
//       "/<command> ..."               -> the command run by the CLI itself, as the real one runs /context or /goal:
//                                         a reply of its own ("Ran /<command> ... in the CLI."), no model call
//       "... artifact ..."             -> an HTML artifact
//       "... echo ..."                 -> calls the e2e MCP server's echo tool, after asking permission
//       "... start a session ..."      -> calls the app's start_session (sessions.rs), after asking permission unless
//                                         its mode is bypassPermissions, and says "Started: <id>" or "Not started: <why>";
//                                         "start a slow session" gives a brief the child answers slowly, "start a
//                                         nested session" one that makes the child start one too
//       "... name this session <title>" -> calls the app's set_session_title (sessions.rs) with <title> without asking
//                                         (in --allowedTools), and says "Named: <result>"
//       "... search sessions for <word> ..." -> calls the app's conversation_search (past_chats.rs) for <word> without
//                                         asking (the app allows its own tools), and says "Found <n> hits."
//       "... take the skill <name> ..." -> calls the skill library's search_skills, then take_skill (after asking permission
//                                         unless its mode is bypassPermissions), and says "Found: … Took: <result's first line>"
//       "... get flagged ..."          -> the turn fails as Sonnet 5.5's safeguards flagged it (the text of the owner's screenshot)
//       "... expired sign-in ..."      -> the turn fails on an OAuth session that expired and couldn't be refreshed
//       "... hit the usage limit ..."  -> the turn fails on the plan's usage limit, which resets 5pm
//       "... make tasks ..."           -> as the real CLI keeps its task list: three TaskCreate calls (each result
//                                         names the task's id), then TaskUpdate calls that work through them by id,
//                                         with a 4 s pause mid-work; an interrupt (Stop) ends it there
//       "... slow steps ..."           -> 20 words at 100 ms each and a Bash call, then a step that says what
//                                         messages sent meanwhile it took ("Next step saw: <them>." or "nothing")
//       "... slow short ..."           -> 20 words at 100 ms each
//       "... slow ..."                 -> 150 words at 100 ms each (to test Stop)
//       "... big context ..."          -> an answer whose usage leaves 150k tokens in the context (the app's own
//                                         automatic compaction, /auto-compact)
//       notes from linked sessions     -> "Noted: <the start of the first note>"
//       anything else                  -> "Account answer to <text>. ..." in pieces
//     with fast mode asked for (fastMode in the flag settings), each turn's init says it is off, as on an
//     account without it, unless the message says "fast works"
//     a message with shouldQuery false (an earlier conversation) is taken in, unanswered (its result's total: the running
//     total a resumed CLI restores, 0.001 as each turn here reports, and the side questions it answered, 0.002 each), a
//     generate_session_title request gets "E2E account chat", and initialize gets COMMANDS
//     a side_question request (/btw) is answered 1.5 s later, beside a turn that goes on: "Side answer from the CLI
//     to <question>." (logged with the history it got); a control_cancel_request withdraws it unanswered
//     with --prompt-suggestions, a turn that ended well is followed 300 ms later by a prompt_suggestion line,
//     "Tell me more about <the start of the text>"
//     as the real CLI (2.1.326, capability msg_lifecycle_v1): a message that comes while a turn runs waits; one with
//     a uuid is said `command_lifecycle` queued, then started when a step takes it or, once the turn ended (its
//     result counts it in queued_turn_count), when it starts the next turn
// Each start, with its arguments, what it read and its exit, is logged to log.jsonl beside it, with its pid.
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const argv = process.argv.slice(2);
const log = (o) => fs.appendFileSync(path.join(__dirname, 'log.jsonl'), JSON.stringify({ pid: process.pid, ...o }) + '\n');
process.on('exit', (code) => log({ exit: code }));
const write = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const has = (flag) => argv.includes(flag);
/** Whether the flag settings file (`--settings <path>`) turns fast mode on. */
function fastAsked() {
  try { return has('--settings') && JSON.parse(fs.readFileSync(argv[argv.indexOf('--settings') + 1], 'utf8')).fastMode === true; } catch { return false; }
}
log({ argv, max_out: process.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS || null });

if (has('--version')) {
  process.stdout.write('2.1.326 (Claude Code)\n');
} else if (argv[0] === 'auth') {
  write({ loggedIn: true, authMethod: 'claude.ai', email: 'e2e@example.com', subscriptionType: 'max' });
} else if (has('--output-format') && argv[argv.indexOf('--output-format') + 1] === 'json') {
  let input = '';
  process.stdin.on('data', (d) => (input += d)).on('end', () => {
    log({ one_shot: input.slice(0, 200) });
    const room = Number(process.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS) >= 300;
    const draft = /<draft>\n([\s\S]*)\n<\/draft>/.exec(input);
    if (draft && room) {
      const cut = /\bcut\b/.test(draft[1]);
      return write({ type: 'result', subtype: 'success', is_error: false, num_turns: cut ? 2 : 1, result: cut ? 'only the last piece' : `Rewritten: ${draft[1]}`, usage: { input_tokens: 120, output_tokens: 270 } });
    }
    write(room
      ? { type: 'result', subtype: 'success', is_error: false, result: 'Title: E2E account chat', usage: { input_tokens: 120, output_tokens: 270 } }
      : { type: 'result', subtype: 'success', is_error: true, result: `API Error: Claude's response exceeded the ${process.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS} output token maximum.` });
  });
} else {
  turns();
}

// failures as Claude Code 2.1.326 ends a turn on them, word for word (claudecode.rs turn_error's tests have them too):
// [what the person's message asks for, the CLI's text, the API's status]
const FAILURES = [
  [/\bget flagged\b/i, "API Error: Sonnet 5.5's safeguards flagged this session (https://www.anthropic.com/legal/aup). You may be seeing this for the first time on a Sonnet model: Sonnet 5.5 is more capable and has stronger safeguards as a result, which can sometimes flag non-cybersecurity work. We're improving these safeguards to reduce the amount of incorrectly flagged messages. Claude Code can't respond to your last message with Sonnet 5.5.\n\nTry rephrasing the request in a new session or change your model.\n\nLearn more: https://support.claude.com/en/articles/8106465\n\nDetails: `[cyber]`\n\nRequest ID: req_e2e\n\nMessage ID: msg_e2e", null],
  [/\bexpired sign-in\b/i, 'Failed to authenticate: OAuth session expired and could not be refreshed', null],
  [/\bhit the usage limit\b/i, 'You’ve hit your limit · resets 5pm (Europe/Istanbul)', 429],
];

// initialize's commands, as the installed CLI (2.1.326) lists them, shortened, and one it doesn't have yet
const COMMANDS = [
  { name: 'goal', description: 'Set a goal — keep working until the condition is met', argumentHint: '', builtin: true },
  { name: 'clear', description: 'Start a new session with empty context; previous session stays on disk (resumable with /resume)', argumentHint: '[name]', aliases: ['reset', 'new'], builtin: true },
  { name: 'color', description: 'Set the prompt bar color for this session', argumentHint: '[red|blue|green|yellow|purple|orange|pink|cyan|default]', builtin: true },
  { name: 'e2e-future', description: 'A command a newer CLI adds', argumentHint: '<what>', builtin: true },
];

function turns() {
  const sid = `e2e-${process.pid}`;
  const waiting = new Map();
  // the messages that came while a turn ran, and whether one runs
  const queued = [];
  let busy = false;
  // an interrupt (the app's Stop) came: the task steps end where they are
  let stopped = false;
  // side questions being answered (request id -> their timer), and what those answered cost
  const sides = new Map();
  let sideCost = 0;
  const lifecycle = (item, state) => item.uuid && write({ type: 'command_lifecycle', command_uuid: item.uuid, state, uuid: `lc-${item.uuid}-${state}`, session_id: sid });
  let n = 0;
  // the app's answer to our request `id`
  const ask = (request) => new Promise((resolve) => {
    const id = `fake-${++n}`;
    waiting.set(id, resolve);
    write({ type: 'control_request', request_id: id, request });
  });
  const stream = (event) => write({ type: 'stream_event', event, parent_tool_use_id: null, session_id: sid });
  const message = (id, content) => write({ type: 'assistant', message: { id, type: 'message', role: 'assistant', model: 'claude-opus-5-5', content, usage: { input_tokens: 10, output_tokens: 5 } }, parent_tool_use_id: null, session_id: sid, uuid: `${id}-uuid` });
  let m = 0;
  const say = async (text, delay) => {
    const id = `msg_${process.pid}_${++m}`;
    stream({ type: 'message_start', message: { id, type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], usage: { input_tokens: 10, output_tokens: 1 } } });
    stream({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
    for (const piece of text.split(/(?<=[ \n])/)) {
      stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } });
      await sleep(delay);
    }
    stream({ type: 'content_block_stop', index: 0 });
    message(id, [{ type: 'text', text }]);
    stream({ type: 'message_stop' });
  };
  const turn = async (text, notes) => {
    // fast mode asked for (the flag settings' fastMode): off as on an account without it, unless the message says "fast works"
    const fast = fastAsked() ? { fast_mode_state: /\bfast works\b/i.test(text) ? 'on' : 'off', fast_mode_disabled_reason: 'e2e_no_fast' } : {};
    write({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5-5', tools: [], mcp_servers: [], capabilities: ['msg_lifecycle_v1'], ...fast });
    if (!notes && text.startsWith('/')) {
      // as the real CLI runs a command of its own: a synthetic reply, then a result with no model turn
      const said = `Ran ${text} in the CLI.`;
      write({ type: 'assistant', message: { id: `msg_${process.pid}_${++m}`, type: 'message', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: said }], usage: { input_tokens: 0, output_tokens: 0 } }, parent_tool_use_id: null, session_id: sid, uuid: `cmd-${m}` });
      write({ type: 'result', subtype: 'success', is_error: false, duration_ms: 5, num_turns: 0, result: said, session_id: sid, total_cost_usd: 0, usage: { input_tokens: 0, output_tokens: 0 } });
      return;
    }
    const failure = !notes && FAILURES.find(([asks]) => asks.test(text));
    if (failure) {
      // as the real CLI: a synthetic reply that says the failure, then a result that is an error
      const [, said, status] = failure;
      write({ type: 'assistant', message: { id: `msg_${process.pid}_${++m}`, type: 'message', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: said }], usage: { input_tokens: 0, output_tokens: 0 } }, parent_tool_use_id: null, session_id: sid, uuid: `fail-${m}`, error: 'unknown' });
      write({ type: 'result', subtype: 'success', is_error: true, duration_ms: 300, num_turns: 1, result: said, terminal_reason: 'api_error', api_error_status: status, session_id: sid, total_cost_usd: 0, usage: { input_tokens: 0, output_tokens: 0 } });
      return;
    }
    if (notes) {
      // the first note's text: the line after its <note …> line
      const lines = notes.split('\n');
      const at = lines.findIndex((l) => l.startsWith('<note '));
      await say(`Noted: ${(lines[at + 1] || '').slice(0, 30)}`, 0);
    } else if (/\bstart a (slow |nested )?session\b/i.test(text)) {
      const kind = /\bslow\b/i.test(text) ? 'slow' : /\bnested\b/i.test(text) ? 'nested' : '';
      const input = {
        title: kind === 'slow' ? 'E2E slow child' : kind === 'nested' ? 'E2E nested' : 'E2E child',
        brief: kind === 'slow' ? 'e2e slow child brief' : kind === 'nested' ? 'please start a nested session' : 'e2e child brief',
        worktree: false,
      };
      const call = { type: 'tool_use', id: `toolu_start_${process.pid}_${++m}`, name: 'mcp__clauderust_session__start_session', input };
      message(`msg_${process.pid}_start${m}`, [{ type: 'text', text: 'Starting a session.' }, call]);
      // as the real CLI: a bypassPermissions session doesn't ask
      const answer = argv.includes('bypassPermissions') ? { response: { behavior: 'allow' } } : await ask({ subtype: 'can_use_tool', tool_name: call.name, input, tool_use_id: call.id });
      let result = answer.response?.message || 'The user denied this tool call.';
      let failed = true;
      if (answer.response?.behavior === 'allow') {
        const r = await ask({ subtype: 'mcp_message', server_name: 'clauderust_session', message: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'start_session', arguments: input } } });
        result = r.response?.mcp_response?.result?.content?.[0]?.text ?? 'no answer';
        failed = !!r.response?.mcp_response?.result?.isError;
      }
      log({ tool: 'start_session', result });
      // as the real CLI: a denied or failed call's result is an error
      write({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: call.id, content: result, ...(failed ? { is_error: true } : {}) }] }, parent_tool_use_id: null, session_id: sid, uuid: `${call.id}-result` });
      let id = null;
      try { id = JSON.parse(result).id; } catch { /* an error text */ }
      await say(id ? `Started: ${id}` : `Not started: ${result}`, 0);
    } else if (/\bmake tasks\b/i.test(text)) {
      stopped = false;
      // a step: the calls, then their results, as the CLI writes them
      const step = async (calls, results) => {
        const id = `msg_${process.pid}_${++m}`;
        message(id, calls);
        write({ type: 'user', message: { role: 'user', content: calls.map((c, i) => ({ type: 'tool_result', tool_use_id: c.id, content: results[i] })) }, parent_tool_use_id: null, session_id: sid, uuid: `${id}-result` });
        await sleep(300);
      };
      const update = (taskId, status) => ({ type: 'tool_use', id: `toolu_tu_${process.pid}_${++m}`, name: 'TaskUpdate', input: { taskId, status } });
      const tasks = [
        ['Inspect workspace and available tooling', 'Inspecting the workspace'],
        ['Write core libs (gfx, ui, sha256, config, logo)', 'Writing core libs'],
        ['Write window manager, topbar, dock, login', 'Writing the window manager'],
      ];
      await say('Planning the work.', 0);
      await step(tasks.map(([subject, activeForm], i) => ({ type: 'tool_use', id: `toolu_tc_${process.pid}_${i}`, name: 'TaskCreate', input: { subject, description: subject, activeForm } })),
        tasks.map(([subject], i) => `Task #${i + 1} created successfully: ${subject}`));
      await step([update('1', 'in_progress')], ['Updated task #1 status']);
      await step([update('1', 'completed'), update('2', 'in_progress')], ['Updated task #1 status', 'Updated task #2 status']);
      for (let i = 0; i < 40 && !stopped; i++) await sleep(100);
      if (!stopped) {
        await step([update('2', 'completed'), update('3', 'in_progress')], ['Updated task #2 status', 'Updated task #3 status']);
        await step([update('3', 'completed')], ['Updated task #3 status']);
        await say('All three tasks are done.', 0);
      }
    } else if (/\bname this session \S/i.test(text)) {
      const input = { title: /\bname this session (.+)/i.exec(text)[1] };
      const call = { type: 'tool_use', id: `toolu_title_${process.pid}_${++m}`, name: 'mcp__clauderust_session__set_session_title', input };
      message(`msg_${process.pid}_title${m}`, [call]);
      const r = await ask({ subtype: 'mcp_message', server_name: 'clauderust_session', message: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'set_session_title', arguments: input } } });
      const result = r.response?.mcp_response?.result?.content?.[0]?.text ?? 'no answer';
      log({ tool: 'set_session_title', result });
      write({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: call.id, content: result }] }, parent_tool_use_id: null, session_id: sid, uuid: `${call.id}-result` });
      await say(`Named: ${result}`, 0);
    } else if (/\bsearch sessions for \S/i.test(text)) {
      const input = { query: /\bsearch sessions for (\S+)/i.exec(text)[1] };
      const call = { type: 'tool_use', id: `toolu_search_${process.pid}_${++m}`, name: 'mcp__past_chats__conversation_search', input };
      message(`msg_${process.pid}_search${m}`, [{ type: 'text', text: 'Searching.' }, call]);
      const r = await ask({ subtype: 'mcp_message', server_name: 'past_chats', message: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'conversation_search', arguments: input } } });
      const result = r.response?.mcp_response?.result?.content?.[0]?.text ?? 'no answer';
      log({ tool: 'conversation_search', result });
      write({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: call.id, content: result }] }, parent_tool_use_id: null, session_id: sid, uuid: `${call.id}-result` });
      await say(`Found ${(result.match(/<hit /g) || []).length} hits.`, 0);
    } else if (/\btake the skill ([\w-]+)/i.test(text)) {
      const name = /\btake the skill ([\w-]+)/i.exec(text)[1];
      // as the real CLI: the search is in --allowedTools, a take asks (unless bypassPermissions)
      const use = async (tool, input, asks) => {
        const call = { type: 'tool_use', id: `toolu_skill_${process.pid}_${++m}`, name: `mcp__skill_library__${tool}`, input };
        message(`msg_${process.pid}_skill${m}`, [call]);
        const answer = asks && !argv.includes('bypassPermissions') ? await ask({ subtype: 'can_use_tool', tool_name: call.name, input, tool_use_id: call.id }) : { response: { behavior: 'allow' } };
        let result = answer.response?.message || 'The user denied this tool call.';
        let failed = true;
        if (answer.response?.behavior === 'allow') {
          const r = await ask({ subtype: 'mcp_message', server_name: 'skill_library', message: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: input } } });
          result = r.response?.mcp_response?.result?.content?.[0]?.text ?? 'no answer';
          failed = !!r.response?.mcp_response?.result?.isError;
        }
        log({ tool, result: result.slice(0, 400) });
        write({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: call.id, content: result, ...(failed ? { is_error: true } : {}) }] }, parent_tool_use_id: null, session_id: sid, uuid: `${call.id}-result` });
        return result;
      };
      const found = await use('search_skills', { query: name }, false);
      const took = await use('take_skill', { name }, true);
      await say(`Found: ${found.split('\n')[0].slice(0, 60)} Took: ${took.split('\n')[0].slice(0, 80)}`, 0);
    } else if (/\bslow steps\b/i.test(text)) {
      await say(Array.from({ length: 20 }, (_, i) => `w${i}`).join(' '), 100);
      const call = { type: 'tool_use', id: `toolu_steps_${process.pid}_${++m}`, name: 'Bash', input: { command: 'echo e2e', description: 'A step' } };
      message(`msg_${process.pid}_steps${m}`, [call]);
      write({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: call.id, content: 'e2e' }] }, parent_tool_use_id: null, session_id: sid, uuid: `${call.id}-result` });
      // what came meanwhile goes in beside the tool's result, as the real CLI takes it at its next step
      const taken = queued.splice(0);
      for (const item of taken) lifecycle(item, 'started');
      log({ step_took: taken.map((x) => x.text) });
      await say(`Next step saw: ${taken.map((x) => x.text).join(' | ') || 'nothing'}.`, 0);
    } else if (/\bslow short\b/i.test(text)) {
      await say(Array.from({ length: 20 }, (_, i) => `w${i}`).join(' '), 100);
    } else if (/\bslow\b/i.test(text)) {
      await say(Array.from({ length: 150 }, (_, i) => `w${i}`).join(' '), 100);
    } else if (/\bartifact\b/i.test(text)) {
      await say('Here it is.\n\n<antArtifact identifier="account-page" type="text/html" title="E2E account page">\n<h1>Made on the account</h1>\n</antArtifact>\n\nDone.', 40);
    } else if (/\becho\b/i.test(text)) {
      const call = { type: 'tool_use', id: 'toolu_echo', name: 'mcp__e2e__echo', input: { text: 'hi' } };
      message(`msg_${process.pid}_tool`, [{ type: 'text', text: 'Let me echo it.' }, call]);
      const answer = await ask({ subtype: 'can_use_tool', tool_name: call.name, input: call.input, tool_use_id: call.id });
      let result = 'The user denied this tool call.';
      if (answer.response?.behavior === 'allow') {
        const r = await ask({ subtype: 'mcp_message', server_name: 'e2e', message: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'echo', arguments: call.input } } });
        result = r.response?.mcp_response?.result?.content?.[0]?.text ?? 'no answer';
      }
      write({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: call.id, content: result }] }, parent_tool_use_id: null, session_id: sid, uuid: `${call.id}-result` });
      await say(`Done: ${result}`, 0);
    } else {
      await say(`Account answer to ${text}. The fake CLI streams this reply in pieces.`, 80);
    }
    const usage = { input_tokens: /\bbig context\b/i.test(text) ? 150000 : 10, output_tokens: 5 };
    write({ type: 'result', subtype: 'success', is_error: false, duration_ms: 1200, num_turns: 1, result: '', session_id: sid, total_cost_usd: 0.001, usage, queued_turn_count: queued.length });
    // as the real CLI: after the result, from a request of its own
    if (has('--prompt-suggestions')) setTimeout(() => write({ type: 'prompt_suggestion', suggestion: `Tell me more about ${text.slice(0, 30)}`, uuid: `suggestion-${m}`, session_id: sid }), 300);
  };
  // a turn, then the next of those that came meanwhile
  const run = async (item) => {
    busy = true;
    await turn(item.text, item.notes);
    busy = false;
    const next = queued.shift();
    if (next) {
      lifecycle(next, 'started');
      run(next);
    }
  };
  readline.createInterface({ input: process.stdin }).on('line', (line) => {
    let v;
    try { v = JSON.parse(line); } catch { return; }
    log({ in: v.type, subtype: v.request?.subtype });
    if (v.type === 'control_response') {
      const resolve = waiting.get(v.response?.request_id);
      waiting.delete(v.response?.request_id);
      if (resolve) resolve(v.response);
    } else if (v.type === 'control_request' && v.request?.subtype === 'side_question') {
      // as the real CLI (2.1.326): answered on its own, beside a turn that goes on
      const q = v.request.question || '';
      log({ side_question: q.slice(0, 300), history: v.request.history || null, busy, resumed: has('--resume'), persists: !has('--no-session-persistence') });
      sides.set(v.request_id, setTimeout(() => {
        sides.delete(v.request_id);
        sideCost += 0.002;
        write({ type: 'control_response', response: { subtype: 'success', request_id: v.request_id, response: { response: `Side answer from the CLI to ${q.split('\n').pop()}.`, synthetic: false } } });
      }, 1500));
    } else if (v.type === 'control_cancel_request') {
      clearTimeout(sides.get(v.request_id));
      if (sides.delete(v.request_id)) write({ type: 'control_response', response: { subtype: 'error', request_id: v.request_id, error: 'Side question cancelled' } });
    } else if (v.type === 'control_request') {
      if (v.request?.subtype === 'interrupt') stopped = true;
      const response = { get_settings: { applied: {} }, generate_session_title: { title: 'E2E account chat' }, initialize: { commands: COMMANDS } }[v.request?.subtype] || {};
      write({ type: 'control_response', response: { subtype: 'success', request_id: v.request_id, response } });
    } else if (v.type === 'user' && v.shouldQuery === false) {
      // a message of an earlier conversation, taken in without an answer
      write({ type: 'result', subtype: 'success', is_error: false, num_turns: 0, result: '', session_id: sid, total_cost_usd: (has('--resume') ? 0.001 : 0) + sideCost, usage: { input_tokens: 0, output_tokens: 0 } });
    } else if (v.type === 'user') {
      const blocks = (v.message.content || []).filter((b) => b.type === 'text');
      const text = blocks.filter((b) => !b.text.startsWith('<')).map((b) => b.text).join('\n');
      const notes = (blocks.find((b) => b.text.startsWith('<session-notes>')) || {}).text || null;
      log({ said: text, notes: !!notes, origin: v.origin ? v.origin.kind : null, uuid: v.uuid || null });
      const item = { text, notes, uuid: v.uuid || null };
      if (busy) {
        queued.push(item);
        lifecycle(item, 'queued');
      } else run(item);
    }
  }).on('close', () => process.exit(0));
}

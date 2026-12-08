// npm run test:ui — Claude Desktop's built-in commands (commands_desktop.js) and the CLI's own list in the "/" menu
// (slash.js cliExtras): their names, both languages, what typing filters, and what each resolves to on each engine.
import './stub_globals.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setLanguage, t } from '../js/i18n.js';
import { on } from '../js/store.js';
import { allCommands, builtinCommands, cliExtras, handle } from '../js/slash.js';
import { matchCommands } from '../js/suggest.js';
import '../js/commands_builtin.js';
import '../js/context_ui.js';
import '../js/hooks_ui.js';
import '../js/commands_agent.js';
import '../js/commands_desktop.js';

// toasts land here (util.js toast builds one element in a root)
const toasts = [];
document.querySelector = (sel) => (sel === '.toast-root' ? { appendChild: (el) => toasts.push(el.text) } : null);
document.createElement = () => {
  const tpl = {};
  Object.defineProperty(tpl, 'innerHTML', { set(v) { tpl.content = { firstElementChild: { text: v.replace(/<[^>]+>/g, '').replace(/&#39;/g, "'"), style: {}, remove() {}, querySelector: () => null } }; } });
  return tpl;
};
const events = [];
for (const name of ['open-settings', 'navigate', 'conversations-changed']) on(name, (p) => events.push([name, p]));

/** Answer backend calls with `fn(cmd, args)`; returns the calls made. */
function backend(fn) {
  const calls = [];
  window.__TAURI__.core.invoke = async (cmd, args) => { calls.push([cmd, args]); return fn(cmd, args); };
  return calls;
}

// the commands the installed CLI (2.1.326) listed for a session, shortened: some the app has, some it doesn't,
// and those with no place outside a terminal or no place at all
const CLI_LIST = [
  { name: 'clear', description: 'Start a new session with empty context', argument_hint: '[name]', aliases: ['reset', 'new'] },
  { name: 'context', description: 'Show current context usage', argument_hint: '' },
  { name: 'goal', description: 'Set a goal — keep working until the condition is met', argument_hint: '' },
  { name: 'team-onboarding', description: 'Help teammates ramp on Claude Code with a guide from your usage', argument_hint: '' },
  { name: 'claude-api', description: 'Reference for the Claude API.\nTRIGGER — read FIRST', argument_hint: '' },
  { name: 'some-future-command', description: 'What a newer CLI adds', argument_hint: '<what>' },
  { name: 'color', description: 'Set the prompt bar color for this session', argument_hint: '[red|blue]' },
  { name: 'focus', description: 'Toggle focus view', argument_hint: '[on|off]' },
  { name: 'heapdump', description: 'Dump the JS heap to the Desktop', argument_hint: '' },
  { name: 'autocompact', description: 'Configure auto-compaction', argument_hint: '' },   // the app's own /auto-compact stands in for it
  { name: '__remote-workflow', description: 'Run the workflow script (server-launched sessions only)', argument_hint: '' },
  { name: 'workflow-launch-exec', description: 'Execute a server-launched workflow handoff', argument_hint: '' },
  { name: 'agents', description: '(removed) Ask Claude to create/manage subagents', argument_hint: '' },
];
const composer = (state = {}) => {
  const persisted = [];
  return { persisted, state: { model: 'claude-opus-5-5', ...state }, cliCommands: () => CLI_LIST, persist(p) { persisted.push(p); Object.assign(this.state, p); } };
};
const ACCOUNT = { kind: 'code', engine: 'claude-code', conversationId: 'c1', cwd: '/w' };
const API = { kind: 'code', engine: 'builtin', conversationId: 'c1', cwd: '/w' };
const CHAT = { kind: 'chat', engine: 'builtin', conversationId: 'c2' };

const ADDED = ['rename', 'branch', 'copy', 'export', 'diff', 'plan', 'fast', 'config', 'mcp', 'theme', 'skills', 'plugins', 'keybindings', 'login', 'logout', 'resume', 'artifacts'];
const CLI_ONLY = ['goal', 'loop', 'code-review', 'simplify', 'security-review', 'batch', 'deep-research', 'debug', 'insights', 'output-style', 'list-agents', 'reload-skills', 'reload-plugins'];

test('each added command has its own one-line description in English and in Turkish', () => {
  const all = builtinCommands({ kind: 'code', engine: 'claude-code' });
  for (const name of [...ADDED, ...CLI_ONLY, 'context']) {
    const c = all.find((x) => x.name === name);
    assert.ok(c, `/${name} is offered in a code session on the account`);
    setLanguage('en');
    const en = c.description();
    setLanguage('tr');
    const tr = c.description();
    setLanguage('en');
    assert.ok(en && !en.startsWith('cmd_') && !en.includes('\n'), `/${name} en: ${en}`);
    assert.ok(tr && !tr.startsWith('cmd_') && tr !== en, `/${name} tr: ${tr}`);
  }
  // the messages a command says where it doesn't work, in both languages
  for (const k of ['cmd_code_only', 'cmd_account_only', 'cmd_api_only', 'cmd_empty', 'renamed', 'plan_on', 'fast_on', 'fast_off', 'fast_na']) {
    setLanguage('tr');
    const tr = t(k, { cmd: '/x', title: 'y' });
    setLanguage('en');
    assert.ok(tr !== k && tr !== t(k, { cmd: '/x', title: 'y' }), k);
  }
});

test('the menu of a code session on the account adds the CLI\'s other commands, with its own words', async () => {
  backend((cmd) => (cmd === 'slash_list' ? [{ name: 'ship', description: 'Ship it', source: 'project' }] : null));
  const all = await allCommands({ ...ACCOUNT, composer: composer() });
  const cli = all.filter((c) => c.kind === 'cli');
  assert.deepEqual(cli.map((c) => c.name), ['team-onboarding', 'claude-api', 'some-future-command'], 'those the app knows, and the terminal\'s, internal and removed ones, are left out');
  assert.deepEqual(cli.find((c) => c.name === 'some-future-command'), { name: 'some-future-command', description: 'What a newer CLI adds', hint: '<what>', kind: 'cli' });
  assert.equal(cli.find((c) => c.name === 'claude-api').description, 'Reference for the Claude API.', 'the first line');
  assert.deepEqual(all.filter((c) => c.name === 'goal').map((c) => c.kind), ['builtin'], 'the app\'s own entry, in its languages');
  assert.deepEqual(all.filter((c) => c.name === 'ship').map((c) => c.kind), ['custom']);
  // a custom command of the same name as one of the CLI's wins
  assert.deepEqual(cliExtras([{ name: 'ship', description: 'x' }, { name: 'new-one' }], new Set(['ship'])).map((c) => c.name), ['new-one']);
  assert.deepEqual(cliExtras(undefined, new Set()), [], 'before the CLI said');
});

test('the API engine and chats offer what they can do; typing filters by name, the ones it starts first', async () => {
  backend(() => []);
  const api = (await allCommands({ ...API, composer: composer() })).map((c) => c.name);
  for (const n of ['rename', 'diff', 'plan', 'fast', 'config', 'mcp', 'context', 'export']) assert.ok(api.includes(n), `/${n} on the API engine`);
  for (const n of [...CLI_ONLY, 'team-onboarding', 'ultracode']) assert.ok(!api.includes(n), `/${n} not on the API engine`);
  const chat = (await allCommands({ ...CHAT, composer: composer() })).map((c) => c.name);
  for (const n of ['rename', 'branch', 'copy', 'export', 'fast', 'theme', 'resume', 'artifacts']) assert.ok(chat.includes(n), `/${n} in a chat`);
  for (const n of ['diff', 'plan', 'goal', 'clear']) assert.ok(!chat.includes(n), `/${n} not in a chat`);

  const account = await allCommands({ ...ACCOUNT, composer: composer() });
  const typed = (q) => matchCommands(account, q).map((c) => c.name);
  const re = typed('re');
  for (const n of ['rename', 'resume', 'reload-skills', 'code-review', 'security-review']) assert.ok(re.includes(n), `/${n} for "/re"`);
  const inside = re.findIndex((n) => !n.startsWith('re'));
  assert.ok(inside > 0 && re.slice(inside).every((n) => !n.startsWith('re')), 'the names it starts come first');
  assert.deepEqual(re.slice(0, inside), [...re.slice(0, inside)].sort(), 'in order');
  assert.deepEqual(typed('GOA'), ['goal']);
  assert.deepEqual(typed('future'), ['some-future-command']);
  assert.deepEqual(matchCommands(await allCommands({ ...API, composer: composer() }), 'goa'), []);
});

test('what each command resolves to on the account engine and on the API engine', async () => {
  const calls = backend((cmd) => (cmd === 'create_conversation' ? { id: 'c-new' } : null));
  events.length = 0;
  toasts.length = 0;
  const acc = { ...ACCOUNT, composer: composer() };
  const api = { ...API, composer: composer() };
  // passed to the CLI as typed
  assert.deepEqual(await handle('/goal ship the release', acc), { prompt: '/goal ship the release' });
  assert.deepEqual(await handle('/code-review high 42', acc), { prompt: '/code-review high 42' });
  assert.deepEqual(await handle('/context', acc), { prompt: '/context' });
  assert.deepEqual(await handle('/mcp reconnect github', acc), { prompt: '/mcp reconnect github' });
  assert.deepEqual(await handle('/config theme=dark', acc), { prompt: '/config theme=dark' });
  assert.equal(await handle('/some-future-command x', acc), null, 'one the app doesn\'t know goes as typed');
  // the API engine says where they work, and keeps what was typed
  assert.deepEqual(await handle('/goal ship the release', api), { keep: true });
  assert.match(toasts.at(-1), /^\/goal needs Claude Code on your Claude account/);
  assert.deepEqual(await handle('/ultracode on', api), { keep: true });
  assert.match(toasts.at(-1), /^\/ultracode needs Claude Code/);
  assert.deepEqual(await handle('/diff', { ...CHAT }), { keep: true });
  assert.equal(toasts.at(-1), '/diff works in Code sessions.');
  assert.deepEqual(await handle('/hooks', acc), { keep: true });
  assert.equal(toasts.at(-1), '/hooks isn’t available in sessions on your Claude account.');
  // mapped onto the app on both engines
  events.length = 0;
  for (const ctx of [acc, api]) {
    assert.deepEqual(await handle('/config', ctx), { handled: true });
    assert.deepEqual(await handle('/settings', ctx), { handled: true }, 'its alias');
    assert.deepEqual(await handle('/theme', ctx), { handled: true });
    assert.deepEqual(await handle('/skills', ctx), { handled: true });
    assert.deepEqual(await handle('/login', ctx), { handled: true });
    assert.deepEqual(await handle('/resume', ctx), { handled: true });
    assert.deepEqual(await handle('/artifacts', ctx), { handled: true });
  }
  const opened = (p) => events.filter(([n]) => n === 'open-settings').map(([, tab]) => tab);
  assert.deepEqual(opened(), ['code', 'code', 'appearance', 'account', 'code', 'code', 'appearance', 'account']);
  // /skills shows the Plugins page's skills
  assert.deepEqual(events.filter(([n]) => n === 'navigate').map(([, p]) => [p.name, (p.params || {}).filter]), [['plugins', 'skills'], ['sessions', undefined], ['artifacts', undefined], ['plugins', 'skills'], ['sessions', undefined], ['artifacts', undefined]]);
  events.length = 0;
  assert.deepEqual(await handle('/mcp', api), { handled: true });
  assert.deepEqual(await handle('/config theme=dark', api), { handled: true }, 'Settings, and a word on why');
  // /mcp: the Plugins page's connectors
  assert.deepEqual(opened(), ['code']);
  assert.deepEqual(events.filter(([n]) => n === 'navigate').map(([, p]) => [p.name, p.params.filter]), [['plugins', 'connectors']]);
  assert.match(toasts.at(-1), /^\/config key=value needs Claude Code/);
  assert.deepEqual(await handle('/context', { ...CHAT, engine: 'claude-code', conversationId: null }), { keep: true }, 'a chat on the account: the app\'s view, which needs a session');
  // /plan sets the mode and sends the task in it; /fast is the model menu's switch
  for (const ctx of [acc, api]) {
    assert.deepEqual(await handle('/plan add a cache', ctx), { prompt: 'add a cache' });
    assert.deepEqual(ctx.composer.persisted.at(-1), { permission_mode: 'plan' });
  }
  const fast = composer({ fast: false });
  const noFast = await handle('/fast', { ...API, composer: fast });
  assert.deepEqual(noFast, { keep: true }, 'a model the app doesn\'t know has no fast mode');
  assert.equal(toasts.at(-1), 'This model doesn’t have fast mode.');
  assert.deepEqual(await handle('/fast off', { ...API, composer: fast }), { handled: true });
  assert.deepEqual(fast.persisted, [{ fast: false }]);
  // /clear's other names start a new session instead of resetting the CLI's under this one
  assert.deepEqual(await handle('/reset', acc), { handled: true });
  assert.deepEqual(await handle('/new', acc), { handled: true });
  assert.equal(calls.filter(([c]) => c === 'create_conversation').length, 2);
  // /rename on both engines
  calls.length = 0;
  for (const ctx of [acc, CHAT]) assert.deepEqual(await handle('/rename  Release notes ', ctx), { handled: true });
  assert.deepEqual(calls.map(([c, a]) => [c, a.req]), [['update_conversation', { id: 'c1', title: 'Release notes' }], ['update_conversation', { id: 'c2', title: 'Release notes' }]]);
  assert.equal(toasts.at(-1), 'Renamed to “Release notes”.');
  // a session's commands, before there is one
  assert.deepEqual(await handle('/rename x', { ...ACCOUNT, conversationId: null }), { keep: true });
  assert.equal(toasts.at(-1), t('cmd_needs_session', { cmd: '/rename' }));
  assert.deepEqual(await handle('/export pdf', CHAT), { keep: true }, 'a format it can\'t write');
});

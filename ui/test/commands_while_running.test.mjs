// npm run test:ui — the app's commands are the app's, whatever is running (slash.js runsNow, commandOf,
// resolveTyped): typed while Claude responds, one that only changes or shows something runs at once, one that sends a
// prompt or can't run during a turn waits in the queue and is run as a command when its turn comes; none goes to
// the model as typed. Commands the app passes on to the Claude Code CLI on purpose still go to it.
import './stub_globals.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setLanguage, t } from '../js/i18n.js';
import { builtinCommands, commandOf, runsNow, resolveTyped } from '../js/slash.js';
import '../js/commands_builtin.js';
import '../js/context_ui.js';
import '../js/hooks_ui.js';
import '../js/commands_agent.js';
import '../js/commands_desktop.js';
import '../js/memory_ui.js';
import '../js/todos_ui.js';
import '../js/watch_ui.js';
import '../js/routines.js';
import '../js/shortcuts.js';
import '../js/rewind.js';
import '../js/usage_ui.js';

const toasts = [];
document.querySelector = (sel) => (sel === '.toast-root' ? { appendChild: (el) => toasts.push(el.text) } : null);
document.querySelectorAll = () => [];
document.createElement = () => {
  const tpl = {};
  Object.defineProperty(tpl, 'innerHTML', { set(v) { tpl.content = { firstElementChild: { text: v.replace(/<[^>]+>/g, '').replace(/&#39;/g, "'"), style: {}, remove() {}, querySelector: () => null } }; } });
  return tpl;
};

/** Answer backend calls with `fn(cmd, args)`; returns the calls made. */
function backend(fn) {
  const calls = [];
  window.__TAURI__.core.invoke = async (cmd, args) => { calls.push([cmd, args]); return fn(cmd, args); };
  return calls;
}

// they only change or show something: at once, even while a reply runs
const NOW = ['auto-compact', 'model', 'effort', 'fast', 'ultracode', 'permissions', 'theme', 'skills', 'keybindings', 'login', 'logout', 'config',
  'mcp', 'context', 'cost', 'usage', 'budget', 'rename', 'copy', 'export', 'diff', 'terminal', 'changes', 'tasks', 'workflows', 'artifacts', 'plugins',
  'resume', 'help', 'shortcuts', 'todos', 'hooks', 'memory', 'watch', 'schedule', 'doctor'];
// they send a prompt or can't run during a turn: they wait their turn
const WAIT = ['compact', 'clear', 'branch', 'plan', 'rewind', 'review', 'tour', 'recap', 'init', 'goal', 'loop', 'code-review', 'simplify',
  'security-review', 'batch', 'deep-research', 'debug', 'insights', 'output-style', 'list-agents', 'reload-skills', 'reload-plugins'];

test('which of the app\'s commands run at once while Claude responds, and which wait their turn', () => {
  for (const name of NOW) {
    assert.ok(commandOf(`/${name}`), name);
    assert.ok(runsNow(`/${name}`), name);
  }
  for (const name of WAIT) {
    assert.ok(commandOf(`/${name}`), name);
    assert.ok(!runsNow(`/${name}`), name);
  }
  assert.ok(runsNow('/auto-compact 10') && runsNow('  /model ') && runsNow('/name New title') && runsNow('/settings'), 'with arguments and aliases');
  assert.ok(!runsNow('/reset') && !runsNow('/new') && commandOf('/reset').name === 'clear', '/clear by its other names');
  // what isn't one of the app's: a message, or a command of the CLI's that the app doesn't know (passed on as typed)
  for (const text of ['hello', 'auto-compact 10', '/e2e-future x', '/', 'use /auto-compact 10']) {
    assert.equal(commandOf(text), null, text);
    assert.ok(!runsNow(text), text);
  }
});

test('every command of the app, in every kind of session, is one or the other', () => {
  const all = new Set();
  for (const ctx of [{ kind: 'chat' }, { kind: 'code' }, { kind: 'chat', engine: 'claude-code' }, { kind: 'code', engine: 'claude-code' }]) {
    for (const c of builtinCommands(ctx)) all.add(c.name);
  }
  for (const name of all) assert.ok(NOW.includes(name) !== WAIT.includes(name), `/${name} is classified`);
  for (const name of [...NOW, ...WAIT]) assert.ok(all.has(name), `/${name} is registered`);
});

test('a command waiting in the queue runs as a command when its turn comes, never sent as typed', async () => {
  setLanguage('en');
  const conv = { options: {} };
  const ctx = { kind: 'code', engine: 'claude-code', conversationId: 'c1', cwd: '/p', conv };
  // /auto-compact 10: set on the session, nothing to send
  toasts.length = 0;
  let calls = backend((cmd) => (cmd === 'usage_stats' ? { auto_compact_cli: true } : {}));
  assert.deepEqual(await resolveTyped({ text: '/auto-compact 10' }, ctx), { handled: true });
  assert.deepEqual(calls.find(([c]) => c === 'update_conversation')[1], { req: { id: 'c1', options: { auto_compact: 10 } } });
  assert.equal(conv.options.auto_compact, 10);
  assert.equal(toasts.at(-1), `${t('ac_own_at', { n: 10 })} ${t('ac_low')}`);
  // one that can't run as typed: kept, not sent
  calls = backend(() => ({}));
  assert.deepEqual(await resolveTyped({ text: '/auto-compact 5' }, ctx), { keep: true });
  assert.ok(!calls.some(([c]) => c === 'update_conversation'));
  // one that sends a prompt: only its prompt goes, with what was attached
  const recap = await resolveTyped({ text: '/recap the tests', atts: [{ id: 'a1' }] }, ctx);
  assert.deepEqual(recap, { text: `${t('recap_p')}\n\n${t('recap_for', { what: 'the tests' })}`, atts: [{ id: 'a1' }] });
  // passed on to the account's CLI on purpose: as typed
  assert.deepEqual(await resolveTyped({ text: '/compact' }, ctx), { text: '/compact', atts: [] });
  assert.deepEqual(await resolveTyped({ text: '/goal tests pass' }, ctx), { text: '/goal tests pass', atts: [] });
  // what a command already handed back, and plain messages: as they are
  assert.deepEqual(await resolveTyped({ text: '/context', resolved: true }, ctx), { text: '/context', atts: [] });
  assert.deepEqual(await resolveTyped({ text: 'Try fixing it' }, ctx), { text: 'Try fixing it', atts: [] });
  // on the API engine /compact is the app's own: it compacts, nothing is sent
  calls = backend(() => ({}));
  const r = await resolveTyped({ text: '/compact' }, { kind: 'code', engine: 'builtin', conversationId: 'c2', cwd: '/p', conv: { options: {} } });
  assert.ok(r.handled, JSON.stringify(r));
  assert.deepEqual(calls.map(([c]) => c), ['compact_conversation']);
});

test('what is said when a command waits or is typed in an edit, in both languages', () => {
  setLanguage('en');
  assert.equal(t('cmd_waits', { cmd: '/compact' }), '/compact runs when the reply ends.');
  assert.equal(t('cmd_not_in_edit', { cmd: '/auto-compact' }), '/auto-compact is a command: type it in the message box.');
  setLanguage('tr');
  assert.equal(t('cmd_waits', { cmd: '/compact' }), '/compact, yanıt bitince çalışır.');
  assert.equal(t('cmd_not_in_edit', { cmd: '/auto-compact' }), '/auto-compact bir komut: mesaj kutusuna yazın.');
  setLanguage('en');
});

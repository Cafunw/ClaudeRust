// Slash command registry. Built-in commands register here (with a run()
// handler); custom commands come from .claude/commands via the backend and
// expand into a prompt.
import { t } from './i18n.js';
import { call } from './api.js';
import { esc, modal, toast } from './util.js';

const builtins = [];
let hashHandler = null;

/** Handler for messages starting with "# " (quick memory). Resolves true (handled), false (send it) or null (cancelled). */
export function registerHashHandler(fn) { hashHandler = fn; }
export async function handleHash(text, ctx) { return hashHandler ? hashHandler(text, ctx) : false; }

/**
 * Register a built-in command.
 * { name, description: () => string, hint?, aliases?: [name], kinds?: ['code','chat'], engines?: ['builtin','claude-code'],
 *   run: async (args, ctx) => undefined | string }  — a returned string is sent as the prompt.
 */
export function registerCommand(c) {
  const i = builtins.findIndex((x) => x.name === c.name);
  if (i >= 0) builtins[i] = c; else builtins.push(c);
}

const offered = (c, ctx) => (!c.kinds || c.kinds.includes(ctx.kind || 'chat')) && (!c.engines || c.engines.includes(ctx.engine || 'builtin'));

export function builtinCommands(ctx) {
  return builtins.filter((c) => offered(c, ctx));
}

// The Claude Code CLI's commands with no use outside a terminal (its prompt bar's colour, its focus view, a heap
// dump), in sessions the app never starts, or that the app has its own command for (/auto-compact for autocompact).
const CLI_HIDDEN = new Set(['autocompact', 'color', 'focus', 'heapdump', 'workflow-launch-exec']);

/** Of the commands the CLI offers a session (`cli`: name, description, argument_hint), those to add to the menu:
 *  not `known` to the app, nor hidden, internal or removed. They go to the CLI as typed. */
export function cliExtras(cli, known) {
  return (cli || [])
    .filter((c) => c && c.name && !known.has(c.name) && !CLI_HIDDEN.has(c.name) && !c.name.startsWith('_') && !/^\(removed\)/.test(c.description || ''))
    .map((c) => ({ name: c.name, description: String(c.description || '').split('\n')[0], hint: c.argument_hint || '', kind: 'cli' }));
}

let customCache = { key: '', at: 0, list: [] };
export async function customCommands(ctx) {
  const key = `${ctx.conversationId || ''}|${ctx.cwd || ''}`;
  if (customCache.key === key && Date.now() - customCache.at < 5000) return customCache.list;
  let list = [];
  try { list = await call('slash_list', { conversationId: ctx.conversationId || null, cwd: ctx.cwd || null }); } catch { list = []; }
  customCache = { key, at: Date.now(), list };
  return list;
}

/** All commands for the menu: [{ name, description, hint, kind: 'builtin'|'custom'|'cli', source }]. */
export async function allCommands(ctx) {
  const b = builtinCommands(ctx).map((c) => ({ name: c.name, description: c.description(), hint: c.hint || '', kind: 'builtin' }));
  const custom = (ctx.kind === 'code' ? await customCommands(ctx) : []).filter((c) => !b.some((x) => x.name === c.name))
    .map((c) => ({ name: c.name, description: c.description, hint: c.argument_hint || '', kind: 'custom', source: c.source }));
  // a code session on the account: the CLI's own commands the app doesn't know, a newer CLI's included
  const cli = ctx.kind === 'code' && ctx.engine === 'claude-code' && ctx.composer && ctx.composer.cliCommands
    ? cliExtras(ctx.composer.cliCommands(), new Set([...builtins.map((c) => c.name), ...custom.map((c) => c.name)]))
    : [];
  return [...b, ...custom, ...cli];
}

export function parse(text) {
  const m = /^\/([\w:.-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  return m ? { name: m[1], args: (m[2] || '').trim() } : null;
}

/** The app's own command that `text` names (by its name or an alias), or null. */
export function commandOf(text) {
  const p = parse(String(text || ''));
  return p ? builtins.find((c) => c.name === p.name || (c.aliases || []).includes(p.name)) || null : null;
}

// The app's commands that only change or show something: they run at once, even while Claude responds. The others
// send a prompt or can't run during a turn (/compact, /clear, /branch, /rewind, /plan, /init, the CLI's own…): typed
// then, they wait in the queue and are run as commands when their turn comes (chat.js sendQueued).
const RUN_NOW = new Set(['auto-compact', 'doctor', 'model', 'effort', 'fast', 'ultracode', 'permissions', 'theme', 'skills', 'keybindings', 'login', 'logout',
  'config', 'mcp', 'context', 'cost', 'usage', 'budget', 'rename', 'copy', 'export', 'diff', 'terminal', 'changes', 'tasks', 'workflows',
  'artifacts', 'plugins', 'resume', 'help', 'shortcuts', 'todos', 'hooks', 'memory', 'watch', 'schedule', 'btw']);

/** Whether `text` is one of the app's commands that runs at once while a turn runs. */
export const runsNow = (text) => RUN_NOW.has((commandOf(text) || {}).name);

/**
 * Handle a message that starts with "/". Returns { handled: true } when a
 * built-in ran, { prompt } when the text should be sent (possibly
 * expanded), or null when it isn't a command.
 */
/** Commands that act on an existing session's state. */
const SESSION_ONLY = new Set(['compact', 'context', 'cost', 'budget', 'clear', 'hooks', 'memory', 'todos', 'watch', 'rename', 'branch', 'copy', 'export', 'btw']);

export async function handle(text, ctx) {
  const p = parse(text);
  if (!p) return null;
  const b = commandOf(text);
  // one of the app's, not for this kind of session or engine: say so rather than send it as a message
  if (b && !offered(b, ctx)) {
    const cmd = `/${p.name}`;
    toast(b.kinds && !b.kinds.includes(ctx.kind || 'chat') ? t('cmd_code_only', { cmd }) : t(b.engines.includes('claude-code') ? 'cmd_account_only' : 'cmd_api_only', { cmd }));
    return { keep: true };
  }
  if (b) {
    // a command that works on a session, run before there is one (the Code
    // page's box): keep what was typed and say why nothing happens
    if (SESSION_ONLY.has(b.name) && !ctx.conversationId) {
      toast(t('cmd_needs_session', { cmd: `/${p.name}` }));
      return { keep: true };
    }
    const r = await b.run(p.args, ctx);
    if (typeof r === 'string') return { prompt: r };
    // false: the command failed; keep what was typed
    if (r === false) return { keep: true };
    // a command can also hand back attachments to send with its prompt
    if (r && typeof r === 'object' && typeof r.prompt === 'string') return { prompt: r.prompt, attachments: r.attachments || [] };
    return { handled: true };
  }
  if (ctx.kind === 'code') {
    try {
      const expanded = await call('slash_expand', { conversationId: ctx.conversationId || null, cwd: ctx.cwd || null, name: p.name, args: p.args });
      if (expanded != null) return { prompt: expanded, display: text };
    } catch { /* fall through */ }
  }
  return null;
}

/** What to do with `text` and `atts` that weren't sent from the box when typed (queued while a turn ran, written by a
 *  button), as the box does with what is typed: { handled } (the app ran it), { keep } (it couldn't run as typed) or
 *  { text, atts } to send; one of the app's commands is never sent as typed. `resolved`: what a command handed back. */
export async function resolveTyped({ text, atts = [], resolved }, ctx) {
  if (resolved || !text.trim().startsWith('/')) return { text, atts };
  const r = await handle(text, ctx);
  if (r && (r.handled || r.keep)) return r;
  if (r && r.prompt) return { text: r.prompt, atts: [...atts, ...(r.attachments || [])] };
  return { text, atts };
}

registerCommand({
  name: 'help',
  description: () => t('cmd_help'),
  run: async (_a, ctx) => {
    const cmds = await allCommands(ctx);
    modal({
      title: t('cmd_help_title'),
      body: `<div class="cmd-help">${cmds.map((c) => `<div class="cmd-row"><code>/${esc(c.name)}${c.hint ? ' ' + esc(c.hint) : ''}</code><span>${esc(c.description || '')}</span>${c.kind === 'custom' ? `<span class="muted"> · ${esc(c.source)}</span>` : ''}</div>`).join('')}
        <p class="muted" style="margin-top:12px">${t('cmd_help_custom')}</p></div>`,
    });
  },
});

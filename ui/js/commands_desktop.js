// Claude Desktop's built-in commands (Claude Code's, in its "/" menu) that the app had no command for. Each does
// what the app already does (a menu, a page of Settings, a pane), or goes to the Claude Code CLI as typed on the
// account engine; a newer CLI's other commands reach the menu from its own list (slash.js cliExtras).
import { t } from './i18n.js';
import { call } from './api.js';
import { emit, modelInfo } from './store.js';
import { toast, errorToast, promptDialog } from './util.js';
import { registerCommand } from './slash.js';
import * as workspace from './workspace.js';

/** The open conversation's turns when it is the command's, else []. */
async function turnsOf(ctx) {
  const c = (await import('./chat.js')).current();
  return c && c.id === ctx.conversationId ? c.order.map((id) => c.turns.get(id)).filter(Boolean) : [];
}

const onCli = (ctx) => ctx.engine === 'claude-code' && ctx.kind === 'code';

registerCommand({
  name: 'rename',
  aliases: ['name'],
  description: () => t('cmd_rename'),
  hint: '[name]',
  run: async (args, ctx) => {
    const title = (args || (await promptDialog(t('rename'), (ctx.conv && ctx.conv.title) || '')) || '').trim();
    if (!title) return;
    try { await call('update_conversation', { req: { id: ctx.conversationId, title } }); } catch (e) { errorToast(e); return false; }
    if (ctx.conv) ctx.conv.title = title;
    emit('conversations-changed');
    toast(t('renamed', { title }));
  },
});

// a copy of the conversation as it is now, which goes on in a new one (the fork button of an answer, at the end)
registerCommand({
  name: 'branch',
  description: () => t('cmd_branch'),
  hint: '[name]',
  run: async (args, ctx) => {
    const messageId = ((await turnsOf(ctx)).at(-1)?.msg_ids || []).at(-1);
    if (!messageId) { toast(t('cmd_empty'), 'error'); return false; }
    try {
      const r = await call('fork_conversation', { conversationId: ctx.conversationId, messageId });
      if (args) await call('update_conversation', { req: { id: r.conversation_id, title: args } });
      emit('conversations-changed');
      emit('navigate', { name: 'chat', params: { id: r.conversation_id } });
      toast(t('forked'));
    } catch (e) { errorToast(e); return false; }
  },
});

// /copy [N]: the latest answer, or the Nth latest
registerCommand({
  name: 'copy',
  description: () => t('cmd_copy'),
  hint: '[N]',
  run: async (args, ctx) => {
    const n = Math.max(1, parseInt(args, 10) || 1);
    const answers = (await turnsOf(ctx)).filter((x) => x.role === 'assistant');
    const { turnPlainText } = await import('./parts.js');
    const text = answers.length >= n ? turnPlainText(answers[answers.length - n]) : '';
    if (!text) { toast(t('cmd_empty'), 'error'); return false; }
    try { await call('copy_text', { text }); toast(t('copied')); } catch (e) { errorToast(e); return false; }
  },
});

const EXPORTS = ['md', 'html', 'json'];
registerCommand({
  name: 'export',
  description: () => t('cmd_export'),
  hint: '[md|html|json]',
  run: async (args, ctx) => {
    const fmt = (args || 'md').toLowerCase().replace(/^\./, '');
    if (!EXPORTS.includes(fmt)) { toast(t('effort_unknown', { arg: args, options: EXPORTS.join(', ') }), 'error'); return false; }
    await (await import('./chat.js')).exportConv(ctx.conv || { id: ctx.conversationId }, fmt);
  },
});

registerCommand({ name: 'diff', description: () => t('cmd_diff'), kinds: ['code'], run: () => { workspace.show('changes'); } });

// /plan [task]: plan mode from now on, and the task, if given, sent in it
registerCommand({
  name: 'plan',
  description: () => t('cmd_plan'),
  hint: '[task]',
  kinds: ['code'],
  run: (args, ctx) => {
    if (!ctx.composer) return;
    ctx.composer.persist({ permission_mode: 'plan' });
    if (args) return args;
    toast(t('plan_on'));
  },
});

// /fast [on|off] (no argument toggles), as the switch in the model menu
registerCommand({
  name: 'fast',
  description: () => t('cmd_fast'),
  hint: '[on|off]',
  run: (args, ctx) => {
    const c = ctx.composer;
    if (!c) return;
    const a = (args || '').trim().toLowerCase();
    const on = a === 'on' ? true : a === 'off' ? false : !c.state.fast;
    const m = modelInfo(c.state.model);
    if (on && !(m.fast_price || m.fast)) { toast(t('fast_na'), 'error'); return false; }
    c.persist({ fast: on });
    toast(t(on ? 'fast_on' : 'fast_off'));
  },
});

// /config key=value is the CLI's; with nothing after it, as in Claude Desktop, it opens Settings
registerCommand({
  name: 'config',
  aliases: ['settings'],
  description: () => t('cmd_config'),
  hint: '[key=value]',
  run: (args, ctx) => {
    if (args && onCli(ctx)) return `/config ${args}`;
    if (args) toast(t('cmd_account_only', { cmd: '/config key=value' }));
    emit('open-settings', ctx.kind === 'code' ? 'code' : 'general');
  },
});

// /mcp: the CLI's own servers and their state on the account; the app's on the Plugins page otherwise
registerCommand({
  name: 'mcp',
  description: () => t('cmd_mcp'),
  hint: '[reconnect|enable|disable <server>]',
  run: (args, ctx) => (onCli(ctx) ? `/mcp ${args}`.trim() : emit('navigate', { name: 'plugins', params: { filter: 'connectors' } })),
});

// pages of Settings
for (const [name, tab] of [['theme', 'appearance'], ['keybindings', 'shortcuts'], ['login', 'account'], ['logout', 'account']]) {
  registerCommand({ name, description: () => t(`cmd_${name}`), run: () => { emit('open-settings', tab); } });
}

// the Plugins page: everything that extends Claude; /skills with the skills shown
registerCommand({ name: 'plugins', description: () => t('cmd_plugins'), run: () => { emit('navigate', { name: 'plugins' }); } });
registerCommand({ name: 'skills', description: () => t('cmd_skills'), run: () => { emit('navigate', { name: 'plugins', params: { filter: 'skills' } }); } });

registerCommand({ name: 'resume', aliases: ['continue'], description: () => t('cmd_resume'), run: (_a, ctx) => { emit('navigate', { name: ctx.kind === 'code' ? 'sessions' : 'chats' }); } });
registerCommand({ name: 'artifacts', description: () => t('cmd_artifacts'), run: () => { emit('navigate', { name: 'artifacts' }); } });

// Claude Code's own, with nothing in the app behind them: the CLI runs them as typed (a code session on the
// account); elsewhere slash.js says where they work
const CLI_ONLY = {
  goal: '[condition | clear]',
  loop: '[interval] [prompt]',
  'code-review': '[level] [--fix] [PR | branch | path]',
  simplify: '[target]',
  'security-review': '',
  batch: '<instruction>',
  'deep-research': '<question>',
  debug: '[issue]',
  insights: '',
  'output-style': '[style]',
  'list-agents': '',
  'reload-skills': '',
  'reload-plugins': '',
};
for (const [name, hint] of Object.entries(CLI_ONLY)) {
  registerCommand({ name, hint, description: () => t(`cmd_${name.replace(/-/g, '_')}`), kinds: ['code'], engines: ['claude-code'], run: (args) => `/${name} ${args}`.trim() });
}

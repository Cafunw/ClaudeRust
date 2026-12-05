// Context window meter (topbar), /compact, and the "earlier conversation
// summarized" divider.
import { t } from './i18n.js';
import { call, on } from './api.js';
import { h, esc, toast, errorToast, fmtTokens, fmtUsd, modal, showMenu } from './util.js';
import { registerCommand } from './slash.js';
import { errorText } from './neterr.js';
import { store } from './store.js';

/** A topbar element showing context use and cost; refreshes itself. */
export function contextMeter(conversationId, onClick) {
  const el = h(`<button class="ctx-meter" title=""><svg viewBox="0 0 20 20" width="16" height="16"><circle cx="10" cy="10" r="8" class="trk"/><circle cx="10" cy="10" r="8" class="val" transform="rotate(-90 10 10)"/></svg><span class="pct"></span><span class="cost"></span></button>`);
  el.onclick = onClick;
  el.dataset.conv = conversationId;
  updateMeter(el);
  return el;
}

export async function updateMeter(el) {
  let u;
  try { u = await call('usage_stats', { conversationId: el.dataset.conv }); } catch { return; }
  const used = u.context_tokens || 0;
  const win = u.context_window || 0;
  const pct = win ? Math.min(100, Math.round((used / win) * 100)) : 0;
  const circ = 2 * Math.PI * 8;
  const val = el.querySelector('.val');
  val.setAttribute('stroke-dasharray', `${(circ * pct) / 100} ${circ}`);
  el.classList.toggle('warn', pct >= 70);
  // (a boolean: toggle() with an undefined second argument flips the class)
  el.classList.toggle('full', !!(u.auto_compact_pct && pct >= u.auto_compact_pct));
  el.classList.toggle('empty', !used);
  el.querySelector('.pct').textContent = used ? `${pct}%` : '';
  el.querySelector('.cost').textContent = u.cost_usd ? fmtUsd(u.cost_usd) : '';
  const own = u.auto_compact_own;
  const ac = own == null ? '' : `\n${t(own === false ? 'ac_own_off' : own === true ? 'ac_own_on' : 'ac_own_at', { n: own })}`;
  el.title = `${t('context_used')}: ${fmtTokens(used)} / ${fmtTokens(win)}${u.pending_compact ? ` · ${t('compact_pending')}` : ''}\n${t('cost')}: ${fmtUsd(u.cost_usd)}${ac}`;
}

/** Refresh the meters of `convId` (all of them without one): a session
 *  finishing in the background doesn't change the one on screen. */
export function refreshMeters(convId) {
  document.querySelectorAll('.ctx-meter').forEach((el) => { if (!convId || el.dataset.conv === convId) updateMeter(el); });
}

/** Divider shown before a message whose earlier context was summarized; with no `summary` (the account's CLI keeps
 *  its own) it only says so. */
export function compactDivider(summary, auto) {
  const tag = summary == null ? 'div' : 'button';
  const el = h(`<div class="compact-divider"><${tag} class="cd-head"><span class="line"></span><span class="lab">${esc(auto ? t('compact_divider_auto') : t('compact_divider'))}</span><span class="line"></span></${tag}><div class="cd-body hidden"></div></div>`);
  if (summary == null) return el;
  el.querySelector('.cd-head').onclick = async () => {
    const b = el.querySelector('.cd-body');
    if (b.classList.contains('hidden') && !b.dataset.done) {
      b.dataset.done = '1';
      try { b.innerHTML = await call('render_markdown', { text: summary || '' }); } catch { b.textContent = summary || ''; }
      b.classList.add('md');
    }
    b.classList.toggle('hidden');
  };
  return el;
}

registerCommand({
  name: 'compact',
  description: () => t('cmd_compact'),
  hint: '[instructions]',
  run: async (args, ctx) => {
    if (ctx.engine === 'claude-code') return `/compact ${args}`.trim();
    if (!ctx.conversationId) return undefined;
    try {
      await call('compact_conversation', { conversationId: ctx.conversationId, instructions: args || null });
      const chat = await import('./chat.js');
      chat.showPendingCompact();
    } catch (e) { errorToast(e); }
    return undefined;
  },
});

// /auto-compact [on|off|10–95|default]: this session's own automatic compaction, kept with it (`options.auto_compact`,
// read by the backend's engine::own_auto_compact, which takes the same values); none follows the app's setting. A
// percentage is the app's own trigger on both engines (engine::compact_after_turn): after a turn at or past it, the
// app compacts the session.
export const AUTO_COMPACT_MIN = 10;
export const AUTO_COMPACT_MAX = 95;
/** Below it a threshold compacts often: the confirmation says what that costs. */
const AUTO_COMPACT_LOW = 50;

/** What `/auto-compact <args>` asks for: {} (the menu), { value } (true, false, a percentage, or null for the
 *  app's setting) or { error } (what it takes). "%70" and "70%" are 70. */
export function parseAutoCompact(args) {
  const a = String(args || '').trim().toLowerCase();
  if (!a) return {};
  if (a === 'on' || a === 'off') return { value: a === 'on' };
  if (a === 'default' || a === 'reset') return { value: null };
  const m = /^%(\d+)$|^(\d+)%?$/.exec(a);
  const n = m ? Number(m[1] || m[2]) : NaN;
  if (n >= AUTO_COMPACT_MIN && n <= AUTO_COMPACT_MAX) return { value: n };
  return { error: t('ac_invalid', { min: AUTO_COMPACT_MIN, max: AUTO_COMPACT_MAX }) };
}

/** A stored value as the backend takes it: undefined (the app's setting) for anything it doesn't. */
const ownOf = (v) => (typeof v === 'boolean' || (Number.isInteger(v) && v >= AUTO_COMPACT_MIN && v <= AUTO_COMPACT_MAX) ? v : undefined);

/** This session's automatic compaction in a sentence: `own` its own value (undefined: none), `app` the setting's
 *  percentage (0: off), `cli` a session on the account (where on and the default are Claude Code's own). */
export function autoCompactState(own, app, cli) {
  if (own === false) return t('ac_own_off');
  if (own === true) return cli ? t('ac_own_on') : t('ac_own_at', { n: app || 85 });
  if (typeof own === 'number') return t('ac_own_at', { n: own });
  if (cli) return t('ac_app_cli');
  return app ? t('ac_app_at', { n: app }) : t('ac_app_off');
}

/** What /auto-compact says once `value` is set: the state, and for a low threshold what it costs. */
export function autoCompactSaid(value, app, cli) {
  const said = autoCompactState(ownOf(value), app, cli);
  return typeof value === 'number' && value < AUTO_COMPACT_LOW ? `${said} ${t('ac_low')}` : said;
}

registerCommand({
  name: 'auto-compact',
  description: () => t('cmd_auto_compact'),
  hint: `[on|off|${AUTO_COMPACT_MIN}-${AUTO_COMPACT_MAX}|default]`,
  run: async (args, ctx) => {
    if (!ctx.conversationId) { toast(t('cmd_needs_session', { cmd: '/auto-compact' })); return false; }
    const p = parseAutoCompact(args);
    // what was typed stays, to be put right
    if (p.error) { toast(p.error, 'error'); return false; }
    // whether its turns run on the account, as the backend decides it (a chat's engine is the app's setting)
    const u = await call('usage_stats', { conversationId: ctx.conversationId }).catch(() => ({}));
    const cli = u.auto_compact_cli ?? ctx.engine === 'claude-code';
    const app = Number(store.settings.auto_compact_pct ?? 85);
    const set = async (value) => {
      await call('update_conversation', { req: { id: ctx.conversationId, options: { auto_compact: value } } });
      if (ctx.conv) ctx.conv.options = { ...(ctx.conv.options || {}), auto_compact: value };
      refreshMeters(ctx.conversationId);
      toast(autoCompactSaid(value, app, cli));
    };
    if ('value' in p) {
      try { await set(p.value); } catch (e) { errorToast(e); }
      return undefined;
    }
    const own = ownOf(((ctx.conv && ctx.conv.options) || {}).auto_compact);
    const pick = (value, label, sub) => ({ label, sub, checked: value === null ? own === undefined : own === value, onClick: () => set(value) });
    const steps = [...new Set([70, 85, 95, ...(typeof own === 'number' ? [own] : [])])].sort((a, b) => a - b);
    showMenu(ctx.composer ? ctx.composer.el : null, [
      { header: autoCompactState(own, app, cli) },
      pick(null, t('ac_menu_default'), cli ? t('ac_sub_cli') : app ? t('ac_sub_at', { n: app }) : t('ac_menu_off')),
      pick(true, t('ac_menu_on'), cli ? t('ac_sub_cli_on') : t('ac_sub_at', { n: app || 85 })),
      pick(false, t('ac_menu_off')),
      ...steps.map((n) => pick(n, t('ac_pct', { n }), t('ac_sub_pct', { n }))),
    ], { placement: 'top-start', width: 300 });
    return undefined;
  },
});

/** Is `convId` the conversation on screen? (Events without one: yes.) */
async function isOpen(convId) {
  if (!convId) return true;
  const chat = await import('./chat.js');
  const c = chat.current();
  return !!c && c.id === convId;
}

// Compaction toasts are about the open conversation only: a background
// session compacting shouldn't announce itself over another one. A failed
// /compact the user asked for is still reported.
on('compacting', async ({ conversation_id: id, auto }) => {
  if (await isOpen(id)) toast(auto ? t('compacting_auto') : t('compacting'));
});
on('compacted', async ({ conversation_id: id, error, error_info: info, auto }) => {
  refreshMeters(id);
  const open = await isOpen(id);
  if (error) { if (open || !auto) toast(`${t('compact_failed')}: ${errorText(info || error)}`, 'error'); } else if (open) toast(auto ? t('compacted_auto') : t('compacted'));
});
on('generation-state', ({ conversation_id: id, running }) => { if (!running) refreshMeters(id); });

/** /context's sentence on automatic compaction: the app's threshold, and whether it is this session's own
 *  (`/auto-compact`); on the account without one (`auto_compact_cli`), that the CLI compacts on its own. */
export function autoCompactNote(d) {
  const own = d.auto_compact_own != null ? '_own' : '';
  if (d.auto_compact_pct) return t('ctx_autocompact' + own, { n: d.auto_compact_pct });
  return d.auto_compact_cli && d.auto_compact_own !== false ? t('ctx_autocompact_cli') : t('ctx_no_autocompact' + own);
}

// right after a compaction the session is still at or past its threshold: said once (engine::after_turn)
on('auto-compact-low', async ({ conversation_id: id, pct }) => { if (await isOpen(id)) toast(t('ac_too_low', { n: pct })); });

const CTX_COLORS = { system: '#8e5cc2', memory: '#2f8a8a', tools: '#4a7bd0', mcp_tools: '#5a6b8c', messages: '#c96442', tool_calls: '#b07a10', summary: '#3a9a5b' };

async function openContext(ctx) {
  if (!ctx.conversationId) return;
  let d;
  try { d = await call('context_breakdown', { conversationId: ctx.conversationId }); } catch (e) { errorToast(e); return; }
  const win = d.window || 1;
  const pct = (n) => Math.max(0, (n / win) * 100);
  const free = Math.max(0, win - d.used);
  const bar = d.categories.map((c) => `<span style="width:${pct(c.tokens).toFixed(2)}%;background:${CTX_COLORS[c.name] || '#999'}" title="${esc(t('ctx_' + c.name))}: ${fmtTokens(c.tokens)}"></span>`).join('');
  const body = h(`<div class="ctx-view">
    <div class="ctx-total"><b>${fmtTokens(d.used)}</b> / ${fmtTokens(win)} ${esc(t('ctx_tokens'))} · ${pct(d.used).toFixed(1)}%${d.measured ? '' : ` · <span class="muted">${esc(t('ctx_estimated'))}</span>`}</div>
    <div class="ctx-bar">${bar}</div>
    <table class="kv">${d.categories.map((c) => `<tr><td><i class="ctx-dot" style="background:${CTX_COLORS[c.name] || '#999'}"></i>${esc(t('ctx_' + c.name))}</td><td>${fmtTokens(c.tokens)} · ${pct(c.tokens).toFixed(1)}%</td></tr>`).join('')}
      <tr><td><i class="ctx-dot" style="background:var(--border)"></i>${esc(t('ctx_free'))}</td><td>${fmtTokens(free)} · ${pct(free).toFixed(1)}%</td></tr></table>
    <p class="muted small ctx-autocompact">${esc(autoCompactNote(d))}</p></div>`);
  modal({ title: t('ctx_title'), body });
}

// a code session on the account: the CLI's own /context, its breakdown of what it sends (as Claude Desktop prints it),
// and the app's own threshold, which the CLI doesn't know of
registerCommand({
  name: 'context',
  description: () => t('cmd_context'),
  run: (a, ctx) => {
    if (!(ctx.engine === 'claude-code' && ctx.kind === 'code')) return openContext(ctx);
    const own = ownOf(((ctx.conv && ctx.conv.options) || {}).auto_compact);
    if (typeof own === 'number') toast(t('ac_own_at', { n: own }));
    return `/context ${a}`.trim();
  },
});

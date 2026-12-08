// What an MCP server's detail on the Plugins page holds besides its overview, moved here from Settings → Developer:
// its tools in two folding permission groups with one choice per group and for the whole server, its logs, and the
// editor of the raw MCP configuration (claude_desktop_config.json), which Settings → Developer keeps too.
import { t } from './i18n.js';
import { icon } from './icons.js';
import { call } from './api.js';
import { store, emit } from './store.js';
import { esc, h, modal, button, toast, errorToast, confirmDialog, showMenu } from './util.js';
import { toolLabelHtml } from './mcp_tool_info.js';
import { toolGroup, toolPolicy, groupPolicy, policyPatch } from './settings_values.js';

// which tool groups of which server are open ("server/group"), while the Plugins page is shown
const openGroups = new Map();

/** Forget which groups were opened (the page was left). */
export const forgetOpenGroups = () => openGroups.clear();

/** A dropdown of the tool policies for `name` (what it sets), showing `get()` ('mixed' when a
 *  group's tools differ); `pick(p)` sets one. `sync()` shows the value again. */
function policyButton(name, get, pick) {
  const b = h(`<button class="policy-btn" aria-haspopup="menu" aria-expanded="false"><span class="pv"></span>${icon('chevDown', 14)}</button>`);
  b.sync = () => {
    const v = get();
    b.dataset.p = v;
    b.firstChild.textContent = t('policy_' + v);
    b.setAttribute('aria-label', `${name}: ${t('policy_' + v)}`);
  };
  b.onclick = () => showMenu(b, ['ask', 'allow', 'deny'].map((p) => ({ label: t('policy_' + p), checked: p === get(), onClick: () => pick(p) })), { placement: 'bottom-end', width: 160 });
  b.sync();
  return b;
}

/** Server `s`'s tools in two folding groups (read-only, write/delete), each and the whole server set with one choice. */
export function toolPolicies(s) {
  // what this view has set, ahead of the saved settings coming back
  const pols = { ...(store.settings.tool_policies || {}) };
  const ctls = [];
  const set = async (tools, p, bulk) => {
    if (bulk && groupPolicy(pols, s.name, tools) === p) return;
    if (bulk && p === 'allow' && tools.some((x) => toolGroup(x) === 'write')
      && !(await confirmDialog(t(tools.length === 1 ? 'policy_allow_confirm_one' : 'policy_allow_confirm', { n: tools.length, server: s.name }), { okLabel: t('policy_allow') }))) return;
    // one patch of just these tools: the backend merges per tool, so an "always allow"
    // given meanwhile from a prompt isn't overwritten
    const patch = policyPatch(s.name, tools, p);
    Object.assign(pols, patch);
    emit('save-settings', { tool_policies: patch });
    for (const c of ctls) c.sync();
  };
  const control = (name, tools, bulk) => {
    const b = policyButton(name, () => (bulk ? groupPolicy(pols, s.name, tools) : toolPolicy(pols, s.name, tools[0])), (p) => set(tools, p, bulk));
    ctls.push(b);
    return b;
  };
  const box = h('<div class="tool-groups"></div>');
  const groups = ['read', 'write'].map((g) => [g, s.tools.filter((x) => toolGroup(x) === g)]).filter(([, tools]) => tools.length);
  if (groups.length > 1) {
    const all = h(`<div class="tg-head"><span class="tg-name">${esc(t('tg_all'))} <span class="tg-n">${s.tools.length}</span></span></div>`);
    all.appendChild(control(t('tg_all'), s.tools, true));
    box.appendChild(all);
  }
  for (const [g, tools] of groups) {
    const key = `${s.name}/${g}`;
    const name = t('tg_' + g);
    const open = openGroups.get(key) ?? (g === 'write' || s.tools.length <= 8);
    const el = h(`<div class="tool-group" data-g="${g}"><div class="tg-head"><button class="tg-name" aria-expanded="${open}">${esc(name)} <span class="tg-n">${tools.length}</span>${icon('chevRight', 14)}</button></div><div class="tg-body${open ? '' : ' hidden'}"></div></div>`);
    const toggle = el.querySelector('.tg-name');
    const body = el.querySelector('.tg-body');
    toggle.onclick = () => {
      const now = body.classList.toggle('hidden') === false;
      toggle.setAttribute('aria-expanded', String(now));
      openGroups.set(key, now);
    };
    el.firstChild.appendChild(control(name, tools, true));
    for (const tool of tools) {
      const r = h(`<div class="tool-policy">${toolLabelHtml(tool)}</div>`);
      r.appendChild(control(tool.title || tool.name, [tool], false));
      body.appendChild(r);
    }
    box.appendChild(el);
  }
  return box;
}

/** Server `s`'s logs (the lines mcp_status keeps), or null when it has none. */
export function serverLogs(s) {
  if (!s.logs || !s.logs.length) return null;
  const el = h(`<div class="logs"></div>`);
  el.textContent = s.logs.join('\n');
  return el;
}

/** The editor of the MCP configuration file; `redraw(status)` once it is saved (the servers restart). */
export function editConfig(status, redraw) {
  const ta = h(`<textarea class="textarea code" spellcheck="false" style="height:52vh" aria-label="claude_desktop_config.json"></textarea>`);
  // a file that doesn't parse is opened as it is, to be fixed, never
  // replaced by the empty config it reads as
  ta.value = status.config_text ?? JSON.stringify(status.config, null, 2);
  const example = `{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/path/to/folder"]
    },
    "remote-example": { "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer …" } }
  }
}`;
  const body = h('<div></div>');
  if (status.config_problem) body.appendChild(h(`<div class="notice error" style="margin:0 0 10px">${icon('alert', 15)}<div class="grow small">${esc(status.config_problem)}</div></div>`));
  body.append(ta, h(`<details class="help"><summary>${esc(t('example'))}</summary><pre class="mono" style="white-space:pre-wrap">${esc(example)}</pre></details>`));
  const saveB = button(t('save_restart'), 'primary', async () => {
    try { const r = await call('mcp_save_config', { config: ta.value }); toast(t('config_saved')); m.close(); redraw(r); } catch (e) { errorToast(e); }
  });
  const m = modal({ title: 'claude_desktop_config.json', body, footer: [button(t('cancel'), '', () => m.close()), saveB], wide: true, cls: 'tall' });
  m.el.style.height = 'auto';
}

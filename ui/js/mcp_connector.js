// "Add custom connector" (the Plugins page's Add): a remote MCP server by name
// and URL, with a bearer token for servers that take a fixed one; the rest
// sign in with OAuth in the browser (mcp_oauth.rs), which the dialog offers
// once the server asks for it. Written to the MCP config with
// mcp_save_config, which restarts the servers.
import { t } from './i18n.js';
import { icon } from './icons.js';
import { call } from './api.js';
import { esc, h, modal, button, toast, confirmDialog, errorToast } from './util.js';
import { store } from './store.js';
import { errorNotice } from './neterr.js';

const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$|\.localhost$/;

/** Why connector `c` ({name, url}) can't be saved, as an i18n key, or null;
 *  `taken`: the names of the other servers. Plain http only for this computer. */
export function connectorProblem(c, taken) {
  const name = c.name.trim();
  if (!name) return 'cc_err_name';
  if (taken.includes(name)) return 'cc_err_taken';
  let u;
  try { u = new URL(c.url.trim()); } catch { return 'cc_err_url'; }
  if (u.protocol === 'https:' || (u.protocol === 'http:' && LOCAL.test(u.hostname))) return null;
  return u.protocol === 'http:' ? 'cc_err_https' : 'cc_err_url';
}

const authKey = (headers) => Object.keys(headers || {}).find((k) => k.toLowerCase() === 'authorization');

/** The mcpServers entry for connector `c` ({url, token, keepToken, clientId}),
 *  keeping what the entry it replaces (`old`) has besides: other headers,
 *  options, and with `keepToken` its saved token (a reference to the
 *  credential store, which mcp_save_config resolves; a new token goes there too). */
export function connectorEntry(c, old = {}) {
  const e = { ...old, url: c.url.trim() };
  const headers = { ...(old.headers || {}) };
  const k = authKey(headers);
  const token = (c.token || '').trim();
  if (k && (token || !c.keepToken)) delete headers[k];
  if (token) headers.Authorization = /^(bearer|basic)\s/i.test(token) ? token : `Bearer ${token}`;
  if (Object.keys(headers).length) e.headers = headers; else delete e.headers;
  const clientId = (c.clientId || '').trim();
  const oauth = { ...(old.oauth || {}) };
  if (clientId) oauth.clientId = clientId; else delete oauth.clientId;
  if (Object.keys(oauth).length) e.oauth = oauth; else delete e.oauth;
  return e;
}

/** Entry `e`'s Authorization header without "Bearer ": the dialog only asks whether there is one. */
export function connectorToken(e) {
  const k = authKey(e.headers);
  return k ? String(e.headers[k]).replace(/^bearer\s+/i, '') : '';
}

const configWith = (status, servers) => JSON.stringify({ ...(status.config || {}), mcpServers: servers }, null, 2);

/** The dialog that adds a connector, or edits server `name`'s; `status` is
 *  mcp_status's reply and `redraw(status)` shows the servers again;
 *  `preset` ({name, url}) fills a new one in (the connector directory). */
export function connectorDialog(status, redraw, name = null, preset = null) {
  if (status.config_problem) { toast(t('cc_config_broken'), 'error'); return; }
  let servers = { ...((status.config || {}).mcpServers || {}) };
  let old = name ? servers[name] || {} : {};
  // a saved token is never shown again: it's only replaced or removed
  let keepToken = !!connectorToken(old);
  const body = h(`<div class="cc-form">
    <div class="field"><label class="label" for="cc-name">${esc(t('cc_name'))}</label><input class="input" id="cc-name" placeholder="${esc(t('cc_name_ph'))}"></div>
    <div class="field"><label class="label" for="cc-url">${esc(t('cc_url'))}</label><input class="input mono" id="cc-url" placeholder="https://example.com/mcp" spellcheck="false"></div>
    <div class="field"><label class="label" for="cc-token">${esc(t('cc_token'))} <span class="muted">(${esc(t('optional'))})</span></label><div class="row" style="gap:8px"><input class="input mono" id="cc-token" type="password" autocomplete="off" style="flex:1;min-width:0"><button class="btn sm ghost${keepToken ? '' : ' hidden'}" type="button" data-a="forget">${esc(t('cc_token_forget'))}</button></div>
      <div class="help">${esc(t(['windows', 'macos'].includes(store.platform) ? 'cc_token_help_store' : 'cc_token_help_file'))}</div></div>
    <details class="help"><summary>${esc(t('advanced'))}</summary><div class="field" style="margin-top:10px"><label class="label" for="cc-client">${esc(t('cc_client_id'))}</label><input class="input mono" id="cc-client" spellcheck="false"><div class="help">${esc(t('cc_client_id_help'))}</div></div></details>
    <div class="cc-out" aria-live="polite"></div></div>`);
  const field = (id) => body.querySelector(`#cc-${id}`);
  field('name').value = name || (preset && preset.name) || '';
  field('url').value = old.url || (preset && preset.url) || '';
  const forget = body.querySelector('[data-a=forget]');
  const showSaved = () => { field('token').placeholder = keepToken ? t('cc_token_saved') : ''; forget.classList.toggle('hidden', !keepToken); };
  showSaved();
  forget.onclick = () => { keepToken = false; field('token').value = ''; showSaved(); };
  field('client').value = (old.oauth && old.oauth.clientId) || '';
  const out = body.querySelector('.cc-out');
  const say = (el) => { out.replaceChildren(el); el.style.marginTop = '12px'; };
  const primary = (label) => { save.disabled = false; save.textContent = label; };

  const save = button(t(name ? 'save' : 'cc_add'), 'primary', async () => {
    if (save.dataset.signin) return signIn();
    const c = { name: field('name').value.trim(), url: field('url').value, token: field('token').value, keepToken, clientId: field('client').value };
    const problem = connectorProblem(c, Object.keys(servers).filter((k) => k !== name));
    out.replaceChildren();
    if (problem) { say(h(`<div class="notice error">${icon('alert', 15)}<div class="grow small">${esc(t(problem))}</div></div>`)); return; }
    const next = { ...servers };
    if (name && name !== c.name) delete next[name];
    next[c.name] = connectorEntry(c, old);
    save.disabled = true;
    save.textContent = t('connecting');
    let st;
    try { st = await call('mcp_save_config', { config: configWith(status, next) }); } catch (e) { say(errorNotice(e)); primary(t(name ? 'save' : 'cc_add')); return; }
    // saved: from here on the dialog edits this server, as written (its token a reference now)
    status = st; servers = { ...((st.config && st.config.mcpServers) || next) }; name = c.name; old = servers[c.name] || next[c.name];
    keepToken = !!connectorToken(old);
    field('token').value = '';
    showSaved();
    redraw(st);
    const s = st.servers.find((x) => x.name === c.name) || {};
    if (s.status === 'needs_auth') {
      say(h(`<p class="small" style="margin:0">${esc(t('cc_needs_signin_at', { name: c.name, domain: new URL(c.url.trim()).host }))}</p>`));
      save.dataset.signin = '1';
      primary(t('mcp_sign_in'));
    } else if (s.error) {
      say(errorNotice(s.error_info || s.error));
      primary(t('save'));
    } else {
      m.close();
      toast(s.status === 'connected' ? t('cc_added', { name: c.name }) : t('config_saved'));
    }
  });
  const signIn = async () => {
    save.disabled = true;
    save.textContent = t('mcp_signing_in');
    try { await call('mcp_oauth_sign_in', { server: name }); } catch (e) { say(errorNotice(e)); primary(t('mcp_sign_in')); return; }
    m.close();
    toast(t('cc_added', { name }));
    try { redraw(await call('mcp_status')); } catch (e) { errorToast(e); }
  };
  body.querySelectorAll('input').forEach((x) => x.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); save.click(); } }));
  const m = modal({ title: t(name ? 'cc_edit_title' : 'cc_title'), body, footer: [button(t('cancel'), '', () => m.close()), save] });
  setTimeout(() => field(name ? 'url' : 'name').focus(), 30);
}

/** Remove remote server `s` (an mcp_status entry) from the config, and its sign-in. */
export async function removeConnector(status, s, redraw) {
  if (status.config_problem) { toast(t('cc_config_broken'), 'error'); return; }
  if (!(await confirmDialog(t('cc_remove_confirm', { name: s.name }), { okLabel: t('cc_remove') }))) return;
  // the sign-in is kept per server name and URL: it would come back with a server added again by that name
  if (s.signed_in) await call('mcp_oauth_sign_out', { server: s.name }).catch(() => {});
  const servers = { ...((status.config || {}).mcpServers || {}) };
  delete servers[s.name];
  redraw(await call('mcp_save_config', { config: configWith(status, servers) }));
  toast(t('cc_removed', { name: s.name }));
}

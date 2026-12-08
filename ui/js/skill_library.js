// The skill library (skill_library.rs): what the Plugins page shows of its entries (their language, search, state),
// the trust prompt for exactly what Add downloaded (checked against its listed hashes), whose markup installing a
// skill from a file shares, the permission card for a skill Claude wants to add, and the row a skill Claude added
// leaves in the transcript, with Remove.
import { t } from './i18n.js';
import { icon } from './icons.js';
import { call } from './api.js';
import { esc, h, modal, button, toast, errorToast, confirmDialog, humanSize } from './util.js';

export const SKILL_SERVER = 'skill_library';

const SCRIPT = /\.(py|sh|bash|zsh|js|mjs|cjs|ts|ps1|psm1|bat|cmd|vbs|rb|pl|php|exe|dll|so|dylib|bin|jar)$/i;

/** The files of a skill (paths, or {path}) that are programs or scripts. */
export function scriptFiles(files) {
  return (files || []).map((f) => (typeof f === 'string' ? f : f.path)).filter((p) => p && (SCRIPT.test(p) || /(^|[\\/])scripts[\\/]./i.test(p)));
}

/** "Anthropic · Apache-2.0 · c82f95b": who made library entry `e`, its licence and its revision. */
export const entryFacts = (e) => [e.author, e.license, String(e.revision || '').slice(0, 7)].filter(Boolean).join(' · ');

/** What the trust prompt shows of skill preview `p` (skills.rs preview, with `entry` and `update` from the library):
 *  the warnings, name, description, SKILL.md, files and where it goes. `place`: HTML put before SKILL.md. */
export function trustHtml(p, place = '') {
  const files = p.files || [];
  const scripts = scriptFiles(files);
  return `<div>
    <div class="notice warn">${icon('shield', 15)}<div class="grow small">${esc(t('sk_trust'))}</div></div>
    ${scripts.length ? `<div class="notice error">${icon('alert', 15)}<div class="grow small">${esc(t('sk_scripts', { list: scripts.join(', ') }))}</div></div>` : ''}
    ${p.update ? `<div class="notice">${icon('info', 15)}<div class="grow small">${esc(t('sl_replaces'))}</div></div>` : p.exists ? `<div class="notice error">${icon('alert', 15)}<div class="grow small">${esc(t('sk_exists', { name: p.name }))}</div></div>` : ''}
    <p style="margin:0 0 4px;font-weight:600">${esc(p.name || '')}</p>
    ${p.description ? `<p class="small" style="margin:0 0 12px">${esc(p.description)}</p>` : ''}
    ${p.entry ? `<p class="small muted" style="margin:-8px 0 12px">${esc(entryFacts(p.entry))}</p>` : ''}
    ${place}
    <div class="label">SKILL.md</div><pre class="sk-md mono small">${esc(p.skill_md || '')}</pre>
    <div class="label" style="margin-top:12px">${esc(t('sk_files', { n: files.length }))}${p.total_size != null ? ` · ${esc(humanSize(p.total_size))}` : ''}</div>
    <ul class="sk-files mono small">${files.map((f) => `<li>${esc(f.path)} <span class="muted">${esc(humanSize(f.size || 0))}</span></li>`).join('')}</ul>
    ${p.target ? `<p class="small muted mono" style="margin:8px 0 0;word-break:break-all">${esc(p.target)}</p>` : ''}</div>`;
}

/** Entry `e` as the Library shows it: its description and category in language `lang`. */
export function localizeSkill(e, lang) {
  const d = e.description;
  const description = typeof d === 'string' ? d : (d && (d[lang] || d.en)) || '';
  return { ...e, description, categoryLabel: t('sl_cat_' + e.category) };
}

/** What entry `e`'s card says and offers: `action` 'add' | 'update' | 'added' | 'taken', the `label` of its button
 *  or state, and `remove` (an added one can be removed). */
export function entryStatus(e) {
  if (e.state === 'added') return { action: 'added', label: e.enabled === false ? `${t('sl_added')} · ${t('sl_off')}` : t('sl_added'), remove: true };
  if (e.state === 'update') return { action: 'update', label: t('sl_update'), remove: true };
  if (e.state === 'taken') return { action: 'taken', label: t('sl_taken'), remove: false };
  return { action: 'add', label: t('sl_add'), remove: false };
}

/** The trust prompt for download `p` (skill_library_download's reply): Add installs exactly that (`done(skill)`
 *  after), Cancel or closing it deletes the download. A failure goes to `failed(error)`. */
export function trustDialog(p, done, failed) {
  let added = false;
  const ok = button(t(p.update ? 'sl_update' : 'sl_add'), 'primary', async () => {
    ok.disabled = true;
    try {
      const s = await call('skill_library_install', { id: p.entry.id, path: p.path, sha256: p.sha256 });
      added = true;
      m.close();
      await done(s);
    } catch (e) { added = true; m.close(); failed(e); }
  });
  const m = modal({
    title: t('sl_add_title'), body: h(trustHtml(p)), wide: true,
    footer: [button(t('cancel'), '', () => m.close()), ok],
    onClose: () => { if (!added) call('skill_library_discard', { path: p.path }).catch(() => {}); },
  });
  return m;
}

// ---- Claude's tools in the transcript

/** Whether tool part `p` is the library's `name` tool: no server on the API engine, ours on the account engine. */
export const isSkillTool = (p, name = 'take_skill') => !!p && p.tool === name && (!p.server || p.server === SKILL_SERVER);

/** What a take_skill part did: {name, added} (`added`: Claude added the skill from the library), or null before its
 *  result, on an error or a denial. */
export function takeResult(p) {
  if (!p || p.status === 'error' || !p.result || typeof p.result.text !== 'string') return null;
  const m = /^<skill name="([^"]*)"[^>]*?( added_now="true")?>/.exec(p.result.text);
  return m ? { name: m[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&amp;/g, '&'), added: !!m[2] } : null;
}

/** The permission card for kind "skill" (a skill Claude wants to add from the library): its title, detail and buttons. */
export function skillPermission(p) {
  const s = p.skill || {};
  return {
    title: `${icon('book', 17)} ${esc(t('sl_take_q', { name: s.name || (p.input || {}).name || '' }))}`,
    detail: `<div class="sl-perm">${trustHtml(s)}</div>`,
    buttons: [['once', t('sl_add'), 'primary'], ['deny', t('deny'), 'ghost']],
  };
}

/** Draw take_skill part `p` in `el` as the plain tool card (`plain`) and, when Claude added the skill, a row under it
 *  that names the skill and offers Remove. */
export function renderSkillTake(el, p, plain) {
  plain(el, p);
  const r = takeResult(p);
  if (!r || !r.added) return;
  const row = h(`<div class="notice sl-added" role="group">${icon('book', 15)}<div class="grow small">${esc(t('sl_added_row', { name: r.name }))}</div><button class="btn sm ghost" data-a="remove">${esc(t('sk_remove'))}</button></div>`);
  row.querySelector('[data-a=remove]').onclick = async (ev) => {
    if (!(await confirmDialog(t('sk_remove_confirm', { name: r.name }), { okLabel: t('sk_remove') }))) return;
    try {
      await call('skill_library_remove', { id: r.name });
      toast(t('sk_removed', { name: r.name }));
      // shortcut: the row says so until the transcript is drawn again, which offers Remove anew (it then says why it can't)
      ev.target.replaceWith(h(`<span class="small muted">${esc(t('sl_removed_row'))}</span>`));
    } catch (e) { errorToast(e); }
  };
  el.appendChild(row);
}

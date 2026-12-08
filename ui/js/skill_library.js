// The skill library (skill_library.rs): the Library view of Settings → Skills (search, categories, Add / Update /
// Remove; Add downloads the skill only then, checked against its listed hashes, and shows the trust prompt for
// exactly what was downloaded), the trust prompt's markup the Skills page shares, the permission card for a skill
// Claude wants to add, and the row a skill Claude added leaves in the transcript, with Remove.
import { t, currentLanguage } from './i18n.js';
import { icon } from './icons.js';
import { call } from './api.js';
import { esc, h, modal, button, toast, errorToast, confirmDialog, humanSize, hasWords } from './util.js';
import { notRegistered } from './optional_cmd.js';
import { errorText } from './neterr.js';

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

// ---- the Library view

/** Entry `e` as the Library shows it: its description and category in language `lang`. */
export function localizeSkill(e, lang) {
  const d = e.description;
  const description = typeof d === 'string' ? d : (d && (d[lang] || d.en)) || '';
  return { ...e, description, categoryLabel: t('sl_cat_' + e.category) };
}

/** Entries whose name, description (the person's language, or the skill's own) or category hold every word of `q`
 *  (any case, Turkish İ/ı too), in `category` when one is picked. */
export function filterLibrary(list, q, category = '') {
  return list.filter((e) => (!category || e.category === category) && hasWords(`${e.name} ${e.description} ${e.about || ''} ${e.categoryLabel}`, q));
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
function trustDialog(p, done, failed) {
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

/** The Library in `root`; `changed()` after a skill was added, updated or removed (the installed list redraws). */
export async function renderLibrary(root, changed = () => {}) {
  root.replaceChildren(h(`<p class="small muted" style="margin:0 0 12px">${esc(t('sl_desc'))}</p>`));
  const search = h(`<div class="search-box sk-filter">${icon('search', 15)}<input class="input" type="search" placeholder="${esc(t('sl_search'))}" aria-label="${esc(t('sl_search'))}"></div>`);
  const input = search.querySelector('input');
  const cats = h(`<div class="cd-cats" role="group" aria-label="${esc(t('cd_categories'))}"></div>`);
  const out = h('<div class="cd-list sl-list" role="list" aria-live="polite"></div>');
  root.append(search, cats, out);
  let list = null;
  let category = '';
  let busy = null; // the id being downloaded
  const errors = {};
  const load = async () => { list = (await call('skill_library')).map((e) => localizeSkill(e, currentLanguage())); };
  out.innerHTML = '<div style="padding:6px 0"><span class="spinner"></span></div>';
  try { await load(); } catch (e) {
    out.replaceChildren(h(`<div class="empty-state" style="padding:30px">${esc(notRegistered(e) ? t('sl_unavailable') : errorText(e))}</div>`));
    return;
  }
  for (const c of ['', ...new Set(list.map((e) => e.category))]) {
    const b = h(`<button class="chip" aria-pressed="${!c}">${esc(c ? t('sl_cat_' + c) : t('cd_all'))}</button>`);
    b.onclick = () => {
      category = c;
      cats.querySelectorAll('.chip').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      draw();
    };
    cats.appendChild(b);
  }
  const after = async () => { await load().catch(errorToast); draw(); changed(); };

  const add = async (e) => {
    busy = e.id;
    delete errors[e.id];
    draw();
    let p;
    try { p = await call('skill_library_download', { id: e.id }); } catch (err) {
      busy = null;
      errors[e.id] = errorText(err);
      draw();
      return;
    }
    busy = null;
    draw();
    trustDialog(p, async (s) => { toast(t(p.update ? 'sl_updated_toast' : 'sl_added_toast', { name: (s && s.name) || e.name })); await after(); }, (err) => { errors[e.id] = errorText(err); draw(); });
  };
  const remove = async (e) => {
    if (!(await confirmDialog(t('sk_remove_confirm', { name: e.name }), { okLabel: t('sk_remove') }))) return;
    try { await call('skill_library_remove', { id: e.id }); toast(t('sk_removed', { name: e.name })); } catch (err) { errors[e.id] = errorText(err); }
    await after();
  };

  const draw = () => {
    out.replaceChildren();
    const shown = filterLibrary(list, input.value, category);
    if (!shown.length) out.appendChild(h(`<div class="empty-state" role="status" style="padding:30px">${esc(t('sl_none'))}</div>`));
    for (const e of shown) {
      const st = entryStatus(e);
      const right = busy === e.id
        ? `<span class="small muted" role="status"><span class="spinner"></span> ${esc(t('sl_downloading'))}</span>`
        : st.action === 'add' || st.action === 'update'
          ? `<button class="btn sm primary" data-a="add" ${busy ? 'disabled' : ''} aria-label="${esc(st.label)}: ${esc(e.name)}">${esc(st.label)}</button>`
          : `<span class="${st.action === 'added' ? 'st connected' : 'small muted'}">${esc(st.label)}</span>`;
      const card = h(`<div class="server" role="listitem" data-id="${esc(e.id)}"><div class="head">${icon('book', 16)}<div class="grow" style="min-width:0">
        <div style="font-weight:600">${esc(e.name)} <span class="cd-cat">${esc(e.categoryLabel)}</span>${st.action === 'update' ? ` <span class="cd-cat">${esc(t('sl_update_available'))}</span>` : ''}</div>
        <div class="small">${esc(e.description)}</div>
        <div class="small muted">${esc(entryFacts(e))} · ${esc(t('sl_files', { n: e.files }))} · ${esc(humanSize(e.size || 0))}</div>
        ${errors[e.id] ? `<div class="small" role="alert" style="color:var(--danger);margin-top:4px">${esc(errors[e.id])}</div>` : ''}</div>
        <button class="btn sm ghost" data-a="source">${esc(t('sl_source'))}</button>${right}
        ${st.remove ? `<button class="icon-btn sm" data-a="remove" title="${esc(t('sk_remove'))}" aria-label="${esc(t('sk_remove'))}: ${esc(e.name)}">${icon('trash', 15)}</button>` : ''}</div></div>`);
      card.querySelector('[data-a=source]').onclick = () => call('open_external', { url: e.homepage }).catch(errorToast);
      const a = card.querySelector('[data-a=add]');
      if (a) a.onclick = () => add(e);
      const r = card.querySelector('[data-a=remove]');
      if (r) r.onclick = () => remove(e);
      out.appendChild(card);
    }
  };
  input.addEventListener('input', draw);
  draw();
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

// Skills (skills.rs) as the Plugins page uses them: the folders of Code sessions whose project skills it can list,
// installing a .zip/.skill after a look at what it holds, and "Create skill" as a drafted chat.
import { t } from './i18n.js';
import { call } from './api.js';
import { emit } from './store.js';
import { esc, h, modal, button, toast, errorToast, promptDialog } from './util.js';
import { trustHtml } from './skill_library.js';

export { scriptFiles } from './skill_library.js';

/** The folders of Code sessions, the open conversation's first, each once. */
export function sessionFolders(convs, currentId) {
  const withCwd = (convs || []).filter((c) => c.cwd);
  const cur = withCwd.find((c) => c.id === currentId);
  return [...new Set([...(cur ? [cur.cwd] : []), ...withCwd.map((c) => c.cwd)])];
}

const folderName = (p) => String(p).split(/[\\/]/).filter(Boolean).pop() || p;

/** Pick a .zip/.skill, show what it holds, and install exactly that file only on a second, explicit click. */
export async function installSkill(project, redraw) {
  const path = await call('skill_pick_file');
  if (!path) return;
  const body = h('<div></div>');
  const into = h(`<select class="select" style="width:auto" aria-label="${esc(t('sk_into'))}"><option value="personal">${esc(t('sk_src_user'))}</option>${project ? `<option value="project">${esc(t('sk_src_project', { dir: folderName(project) }))}</option>` : ''}</select>`);
  let p = null;
  const ok = button(t('install'), 'primary', async () => {
    ok.disabled = true;
    try {
      const r = await call('skill_install', { path, scope: into.value, project, sha256: p.sha256 });
      toast(t('sk_installed', { name: (r && r.name) || p.name }));
      m.close();
      redraw();
    } catch (e) { errorToast(e); ok.disabled = false; }
  });
  const show = async () => {
    ok.disabled = true;
    try { p = await call('skill_install_preview', { path, scope: into.value, project }); } catch (e) { errorToast(e); m.close(); return; }
    body.replaceChildren(h(trustHtml(p, `<div class="row small" style="gap:8px;margin-bottom:10px"><span class="muted">${esc(t('sk_into'))}</span></div>`)));
    body.querySelector('.row.small').appendChild(into);
    ok.disabled = !!p.exists;
  };
  into.addEventListener('change', show);
  const m = modal({ title: t('sk_install_title'), body, wide: true, footer: [button(t('cancel'), '', () => m.close()), ok] });
  await show();
}

/** "Create skill": a new chat that asks Claude to draft the SKILL.md. */
export async function createSkill() {
  const what = await promptDialog(t('sk_create_title'), '', { multiline: true, placeholder: t('sk_create_ph'), okLabel: t('sk_create_go') });
  if (!what || !what.trim()) return;
  emit('navigate', { name: 'new', params: { text: t('sk_create_msg', { what: what.trim() }) } });
}

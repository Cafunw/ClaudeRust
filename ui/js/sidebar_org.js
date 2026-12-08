// The sidebar's own organisation (sidebar_cmds.rs): pins, the archive,
// unread marks and sections, and moving a conversation into a section by
// dragging it there.
import { call } from './api.js';
import { notRegistered } from './optional_cmd.js';

/** The lists the sidebar draws from this mode's `convs`: pinned (newest pin
 *  first), each section's, starred, and the rest. A conversation is in one
 *  of them only, in that order of precedence. */
export function groupConversations(convs, sections) {
  const known = new Set(sections.map((s) => s.id));
  const pinned = convs.filter((c) => c.pinned_at).sort((a, b) => b.pinned_at - a.pinned_at);
  const free = convs.filter((c) => !c.pinned_at);
  const inSection = (c) => c.section_id && known.has(c.section_id);
  return {
    pinned,
    sections: sections.map((s) => ({ section: s, items: free.filter((c) => c.section_id === s.id) })),
    starred: free.filter((c) => c.starred && !inSection(c)),
    recents: free.filter((c) => !c.starred && !inSection(c)),
  };
}

/** `list` with each session Claude started right after its parent, when the
 *  parent is in `list` too: [{c, depth, last, rail}], children by `created_at`,
 *  grandchildren after their parent; the rest where they were, at depth 0.
 *  `last`: no more sessions of the same parent follow (the tree line ends there);
 *  `rail`: the line of the parent's own parent runs on beside it (more of its
 *  parent's siblings follow). */
export function nestChildren(list) {
  const ids = new Set(list.map((c) => c.id));
  const nested = (c) => !!c.parent_id && c.parent_id !== c.id && ids.has(c.parent_id);
  const kids = new Map();
  for (const c of list) if (nested(c)) kids.set(c.parent_id, [...(kids.get(c.parent_id) || []), c]);
  for (const k of kids.values()) k.sort((a, b) => (a.created_at || 0) - (b.created_at || 0));
  const out = [];
  const seen = new Set();
  // shortcut: one outer line (`rail`) is enough while sessions nest two levels deep (sessions.rs MAX_DEPTH)
  const put = (c, depth, last = false, rail = false) => {
    if (seen.has(c.id)) return;
    seen.add(c.id);
    out.push({ c, depth, last, rail });
    const k = (kids.get(c.id) || []).filter((x) => !seen.has(x.id));
    k.forEach((x, i) => put(x, depth + 1, i === k.length - 1, depth >= 1 && !last));
  };
  for (const c of list) if (!nested(c)) put(c, 0);
  // parents that point at each other (no root among them): drawn from where the first one was
  for (const c of list) put(c, 0);
  return out;
}

/** Whether `path` is a scratch folder Claude Desktop made for a session started without a project
 *  (`…/scratch-workspaces/<id>/<id>/scratch-2026-11-29-c383eb`; its sessions come here by import): no project to name. */
export function isScratch(path) {
  const parts = String(path || '').split(/[\\/]/).filter(Boolean);
  return /^scratch-\d{4}-\d{2}-\d{2}-[0-9a-f]{6}$/i.test(parts[parts.length - 1] || '') && parts.slice(0, -1).includes('scratch-workspaces');
}

/** What a row shows under its title: a Code session's folder (none for a scratch folder: a one-line row), or, for a
 *  session Claude started in its parent's folder (`parent`), its state in words (`state`) instead of the same folder again. */
export function rowSub(c, parent, state = '') {
  if (parent && c.cwd && c.cwd === parent.cwd) return { text: state, state: true };
  return { text: c.kind === 'code' && c.cwd && !isScratch(c.cwd) ? c.cwd.split(/[\\/]/).filter(Boolean).pop() || c.cwd : '', state: false };
}

/** Where a conversation dropped on `zone` (a drop zone's section id, '' for
 *  outside any section, undefined for no zone) goes: a section id, null to
 *  take it out of its section, or undefined when nothing changes. */
export function dropTarget(from, zone) {
  if (zone === undefined) return undefined;
  const to = zone || null;
  return to === (from || null) ? undefined : to;
}

/** Whether a press that moved (dx, dy) is a drag rather than a click. */
export const isDrag = (dx, dy) => dx * dx + dy * dy >= 36;

// ---- the backend (null where this build doesn't have it)

let supported = null;

/** This mode's sections, or null when the backend has none (an older build). */
export async function loadSections(kind) {
  if (supported === false) return null;
  try {
    const list = await call('sections_list', { kind });
    supported = true;
    return list;
  } catch (e) {
    if (notRegistered(e)) supported = false;
    return supported ? [] : null;
  }
}

export const orgSupported = () => supported === true;

export const setPinned = (id, pinned) => call('conversation_set_pinned', { id, pinned });
export const setArchived = (id, archived) => call('conversation_set_archived', { id, archived });
export const setUnread = (id, unread) => call('conversation_set_unread', { id, unread });
export const setSection = (id, sectionId) => call('conversation_set_section', { id, sectionId });
export const createSection = (kind, name) => call('section_create', { kind, name });
export const renameSection = (id, name) => call('section_rename', { id, name });
export const deleteSection = (id) => call('section_delete', { id });
export const listArchived = (kind) => call('list_archived_conversations', { kind });

/** Tell the backend which conversation is on screen (null: none), so it marks it read. */
export function opened(id) {
  if (supported !== false) call('conversation_opened', { id: id || null }).catch(() => {});
}

// ---- dragging a conversation onto a section (pointer events: the WebView's
// own drag and drop is taken by native file drops on Windows)

/** Make `link` (a conversation's row) draggable onto `[data-drop]` zones;
 *  `onDrop(zone)` gets the zone's section id ('' for none). */
export function draggable(link, onDrop) {
  link.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('.more')) return;
    const x0 = e.clientX;
    const y0 = e.clientY;
    let ghost = null;
    let over = null;
    const zoneAt = (x, y) => { const el = document.elementFromPoint(x, y); return el && el.closest('[data-drop]'); };
    const move = (ev) => {
      if (!ghost && !isDrag(ev.clientX - x0, ev.clientY - y0)) return;
      if (!ghost) {
        ghost = link.cloneNode(true);
        ghost.classList.add('drag-ghost');
        ghost.style.width = `${link.offsetWidth}px`;
        document.body.appendChild(ghost);
        link.classList.add('dragging');
      }
      ghost.style.transform = `translate(${ev.clientX + 8}px, ${ev.clientY + 4}px)`;
      const z = zoneAt(ev.clientX, ev.clientY);
      if (z !== over) { if (over) over.classList.remove('drop-over'); over = z; if (over) over.classList.add('drop-over'); }
    };
    const up = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', up);
      if (!ghost) return;
      ghost.remove();
      link.classList.remove('dragging');
      if (over) over.classList.remove('drop-over');
      // the click that ends a drag (it comes before any timer) doesn't open the conversation
      const block = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
      link.addEventListener('click', block, true);
      setTimeout(() => link.removeEventListener('click', block, true));
      onDrop(over ? over.dataset.drop : undefined);
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', up);
  });
}

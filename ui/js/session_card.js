// Sessions Claude starts (sessions.rs start_session): the card in the parent's
// transcript (title, live state, Open, Stop, the brief), the rows for the notes
// and messages linked sessions send, the permission card's wording, and the
// family cache the card and the Tasks pane read (command sessions_family).
import { icon } from './icons.js';
import { t } from './i18n.js';
import { esc, errorToast } from './util.js';
import { call, on } from './api.js';
import { store, emit, on as onUi, modelInfo } from './store.js';
import { isScratch } from './sidebar_org.js';

export const SESSION_SERVER = 'clauderust_session';
// what "Do it here" tells Claude (it is for the model, not shown)
export const DO_HERE = 'The person wants this done here, in this session, instead of in a new one.';
const STATES = ['starting', 'working', 'needs_you', 'idle', 'failed', 'stopped', 'archived'];

/** Whether tool part `p` is our `name` tool: no server on the API engine, ours on the account engine. */
export const isSessionTool = (p, name = 'start_session') => !!p && p.tool === name && (!p.server || p.server === SESSION_SERVER);

/** start_session's result object ({id, name, title, folder, branch, …}), or null before it, on an error or a denial. */
export function startResult(p) {
  if (!p || p.status === 'error' || !p.result || typeof p.result.text !== 'string') return null;
  try {
    const r = JSON.parse(p.result.text);
    return r && typeof r === 'object' && typeof r.id === 'string' && r.id ? r : null;
  } catch { return null; }
}

/** The started session's id, or null. */
export const childOf = (p) => (startResult(p) || {}).id || null;

/** Whom send_message `p` went to: the title the sidebar lists, else the one its result names (`Sent to "<title>" (…).`),
 *  else the id (drawn before the list has loaded, the result still names it). */
export function sentTo(p, list = store.conversations || []) {
  const to = (p && p.input && p.input.to) || '';
  const named = /^Sent to "(.*)" \(/.exec((p && p.result && p.result.text) || '');
  return (list.find((c) => c.id === to) || {}).title || (named && named[1]) || to;
}

/** A session's state now: the app's own live view first (a pending prompt, a turn running), else the backend's. */
export function stateOf(row) {
  if (!row || !row.id) return null;
  if ([...store.permissions.values()].some((x) => x.conversation_id === row.id)) return 'needs_you';
  if (store.running.has(row.id)) return 'working';
  return row.state ?? null;
}

/** The words for a state ('' for one this build doesn't know). */
export function stateLabel(state) {
  if (state === 'working') return t('sess_running');
  if (state === 'needs_you') return t('sess_waiting');
  return STATES.includes(state) ? t(`sess_state_${state}`) : '';
}

/** The Tasks pane's status for a state (the names its rows are styled by). */
export function taskStatus(state) {
  if (state === 'working' || state === 'needs_you' || state === 'starting') return 'running';
  if (state === 'failed') return 'failed';
  if (state === 'stopped') return 'killed';
  return 'completed';
}

const live = (s) => s === 'working' || s === 'needs_you';
const lastPart = (path) => String(path || '').split(/[\\/]/).filter(Boolean).pop() || String(path || '');

/** The card's inner HTML. `result`: start_session's result; `row`: the family row (null when not known);
 *  `gone`: the family is known and has no such session; `brief`: the brief Claude gave it. */
export function sessionCardHtml({ result, row, state, gone, brief }) {
  const title = (row && row.title) || result.title || t('sess_label');
  // the family's row is the newest word on where it runs; the start result only until it comes
  const folder = (row && row.cwd !== undefined ? row.cwd : result.folder) || '';
  const branch = (row && row.branch !== undefined ? row.branch : result.branch) || '';
  const label = gone ? '' : stateLabel(state);
  const where = [isScratch(folder) ? '' : lastPart(folder), branch].filter(Boolean).join(' · ');
  return `<div class="sess-head">${icon('sparkle', 15)}<span class="sess-name" title="${esc(title)}">${esc(title)}</span>${label ? `<span class="sess-chip ${esc(state)}">${esc(label)}</span>` : ''}</div>
    ${where ? `<div class="sess-where" title="${esc([folder, branch].filter(Boolean).join(' · '))}">${esc(where)}</div>` : ''}
    ${gone ? `<div class="sess-gone">${esc(t('sess_gone'))}</div>` : `<div class="sess-actions"><button class="btn sm" data-a="open" aria-label="${esc(`${t('sess_open')}: ${title}`)}">${icon('external', 13)} ${esc(t('sess_open'))}</button>${live(state) ? `<button class="btn sm ghost" data-a="stop" aria-label="${esc(`${t('sess_stop')}: ${title}`)}">${icon('stop', 13)} ${esc(t('sess_stop'))}</button>` : ''}</div>`}
    ${brief ? `<details class="sess-brief"><summary data-a="brief">${esc(t('sess_brief'))}</summary><pre>${esc(brief)}</pre></details>` : ''}`;
}

/** The rows a user turn shows for `note` (its meta.session_note): '' for none. */
export function noteRowsHtml(note) {
  if (!note || typeof note !== 'object') return '';
  // only the title gives way to a narrow row: the words around it (before it in English, after it in Turkish) stay
  const from = (key, title) => {
    const [pre, post = ''] = t(key, { title: '\u0000' }).split('\u0000');
    return `${pre ? `<span class="note-w">${esc(pre)}</span>` : ''}<span class="note-title">${esc(title || t('sess_label'))}</span>${post ? `<span class="note-w">${esc(post)}</span>` : ''}`;
  };
  // the sender's name now (a session names itself), else the one it had then
  const named = (id, title) => ((store.conversations || []).find((c) => c.id === id) || {}).title || title;
  if (note.kind === 'brief') return `<div class="note-row brief"><div class="note-head">${icon('sparkle', 13)}<span class="note-from">${from('sess_task_from', named(note.from, note.title))}</span></div></div>`;
  return (Array.isArray(note.items) ? note.items : []).filter((it) => it && typeof it === 'object').map((it) => {
    const msg = it.kind === 'message';
    const label = msg ? '' : stateLabel(it.state);
    return `<div class="note-row ${msg ? 'message' : 'turn'}"><div class="note-head">${icon(msg ? 'chat' : 'sparkle', 13)}<span class="note-from">${from(msg ? 'sess_message_from' : 'sess_note_from', named(it.from, it.title))}</span>${label ? `<span class="sess-chip ${esc(it.state)}">${esc(label)}</span>` : ''}</div>${it.text ? `<div class="note-text">${esc(it.text)}</div>` : ''}</div>`;
  }).join('');
}

/** Whether a user turn with `note` shows the person's bubble too (a delivery alone has no words of theirs). */
export const showsBubble = (note) => !(note && Array.isArray(note.items) && !note.with_message);

/** The permission card for kind "session": its title (HTML), detail (HTML) and buttons. */
export function sessionPermission(p) {
  const input = p.input || {};
  const s = p.session || {};
  const where = s.worktree === true ? t('sess_where_worktree') : s.worktree === false ? t('sess_where_same') : t('sess_where_setting');
  const line = [s.folder && !isScratch(s.folder) ? lastPart(s.folder) : '', where, s.model ? modelInfo(s.model).name : '', s.permission_mode ? t(`mode_${s.permission_mode}`) : ''].filter(Boolean);
  return {
    title: `${icon('sparkle', 17)} ${esc(t('sess_start_q'))}`,
    detail: `${input.title ? `<div class="sess-perm-title">${esc(input.title)}</div>` : ''}<div class="sess-perm-where" title="${esc(s.folder || '')}">${esc(line.join(' · '))}</div>${input.brief ? `<pre class="sess-perm-brief">${esc(input.brief)}</pre>` : ''}`,
    buttons: [['once', t('sess_start'), 'primary'], ['here', t('sess_do_here'), ''], ['deny', t('deny'), 'ghost']],
  };
}

/** What a permission button answers: [decision, message?]. "Do it here" is a denial that says why. */
export const permissionAnswer = (d) => (d === 'here' ? ['deny', DO_HERE] : [d]);

// ---- the family of each parent whose sessions are on screen

const families = new Map(); // parent id -> {parent, children} (null: the backend has none)
const fetching = new Map(); // parent id -> promise

/** Fetch a parent's family again (and redraw its cards). */
export function fetchFamily(parentId) {
  if (fetching.has(parentId)) return fetching.get(parentId);
  const p = call('sessions_family', { conversationId: parentId })
    .then((f) => { families.set(parentId, f && Array.isArray(f.children) ? f : { parent: null, children: [] }); return families.get(parentId); })
    .catch((e) => { if (!families.has(parentId)) families.set(parentId, null); throw e; })
    .finally(() => { fetching.delete(parentId); redrawCards(); });
  fetching.set(parentId, p);
  return p;
}

/** The cached family (undefined: not asked yet, a fetch starts; null: unavailable). */
function familyOf(parentId) {
  if (!parentId) return null;
  if (!families.has(parentId)) fetchFamily(parentId).catch(() => {});
  return families.get(parentId);
}

/** Draw tool part `p` as a session card in `el`, or as the plain tool card (`plain`) before a result or after a failure. */
export function renderSessionCard(el, p, ctx, plain) {
  const result = startResult(p);
  if (!result) {
    delete el.dataset.child;
    el.removeAttribute('role');
    el.removeAttribute('aria-label');
    el.onclick = null;
    el.__sess = null;
    el.__html = null;
    plain(el, p);
    return;
  }
  const parentId = (ctx && ctx.conversationId) || '';
  el.__sess = { p, parentId };
  if (!el.classList.contains('sess-card')) { el.className = 'sess-card'; el.__html = null; }
  el.dataset.child = result.id;
  el.setAttribute('role', 'group');
  el.onclick = (e) => {
    const b = e.target.closest('button[data-a]');
    if (!b) return;
    if (b.dataset.a === 'open') emit('navigate', { name: 'chat', params: { id: result.id } });
    else if (b.dataset.a === 'stop') call('stop_generation', { conversationId: result.id }).catch(errorToast);
  };
  drawCard(el);
}

function drawCard(el) {
  const { p, parentId } = el.__sess;
  const result = startResult(p);
  const fam = familyOf(parentId);
  const row = fam ? fam.children.find((c) => c && c.id === result.id) || null : null;
  const listed = (store.conversations || []).find((c) => c.id === result.id);
  // no row (not fetched yet, or no backend for it): only the app's live view of the state
  const shown = row ? { ...row, title: (listed && listed.title) || row.title } : { id: result.id, title: (listed && listed.title) || result.title, state: null };
  const state = stateOf(shown);
  const html = sessionCardHtml({ result, row: shown, state, gone: !!fam && !row, brief: (p.input || {}).brief || '' });
  el.setAttribute('aria-label', `${t('sess_label')}: ${shown.title || result.title || ''}`);
  if (el.__html === html) return;
  // drawn again under a focused button or an open brief: they stay so
  const focused = el.contains(document.activeElement) ? document.activeElement.dataset.a : null;
  const open = !!el.querySelector('details.sess-brief[open]');
  el.__html = html;
  el.innerHTML = html;
  if (open) el.querySelector('details.sess-brief')?.setAttribute('open', '');
  if (focused) (el.querySelector(`[data-a="${focused}"]`) || el.querySelector('[data-a="open"]'))?.focus();
}

/** Redraw every session card on screen (live states). */
export function redrawCards() {
  if (typeof document === 'undefined' || !document.querySelectorAll) return;
  for (const el of document.querySelectorAll('.sess-card[data-child]')) if (el.__sess) drawCard(el);
}

/** The parents whose cards are on screen. */
const parentsOnScreen = () => new Set(document.querySelectorAll ? [...document.querySelectorAll('.sess-card[data-child]')].map((el) => el.__sess && el.__sess.parentId).filter(Boolean) : []);

onUi('running-changed', redrawCards);
// a session deleted, archived or renamed from the sidebar
onUi('conversations-changed', () => { for (const id of parentsOnScreen()) fetchFamily(id).catch(() => {}); });
// a session was made, started or ended a turn, or a note went in (sessions.rs changed)
on('sessions-changed', ({ conversation_id }) => {
  if (families.has(conversation_id) || parentsOnScreen().has(conversation_id)) fetchFamily(conversation_id).catch(() => {});
});

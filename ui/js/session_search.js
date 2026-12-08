// The past-sessions tools in the transcript (past_chats.rs): each call is a step that names what was searched or
// read, and opens to its hits, each a link that opens that session at that message.
import { t } from './i18n.js';
import { icon } from './icons.js';
import { esc } from './util.js';
import { store, emit } from './store.js';

const TOOLS = new Set(['conversation_search', 'recent_chats', 'read_conversation']);

/** Whether part `p` is one of these tools: the API engine's own, or the account engine's through the app's server. */
export function isPastTool(p) {
  return !!p && TOOLS.has(p.tool) && (!p.server || p.server === 'past_chats');
}

const unescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

function attrs(s) {
  const o = {};
  for (const [, k, v] of s.matchAll(/(\w+)="([^"]*)"/g)) o[k] = unescape(v);
  return o;
}

/** The hits of a search's result (or the sessions of a recent list): [{ session, message, title, kind, folder, date,
 *  from, excerpt }]. The text is the tool's own, fenced: only its closing tags in a body were escaped. */
export function parseHits(text) {
  const out = [];
  for (const [, a, body] of String(text || '').matchAll(/<(?:hit|session) ([^>]*)>\n([\s\S]*?)\n<\/(?:hit|session)>/g)) {
    const o = attrs(a);
    out.push({
      session: o.session || o.id || '', message: o.message || '', title: o.title || '', kind: o.kind || 'chat',
      folder: o.folder || '', date: o.date || o.updated || '', from: o.from || '',
      excerpt: body.replace(/&lt;\/(session|hit|message|recent-sessions)/g, '</$1'),
    });
  }
  return out;
}

/** What a read returned: its session's attributes and the id of the first message shown, or null. */
export function parseRead(text) {
  const m = /<session-excerpt ([^>]*)>/.exec(String(text || ''));
  if (!m) return null;
  const first = /<message n="\d+" id="([^"]*)"/.exec(text);
  return { ...attrs(m[1]), first: first ? unescape(first[1]) : '' };
}

/** The step's line: what was searched or read. */
export function pastSummary(p) {
  const i = p.input || {};
  if (p.tool === 'recent_chats') return { name: t('recent_chats_tool'), arg: '' };
  if (p.tool === 'read_conversation') {
    const r = parseRead(p.result && p.result.text);
    if (!i.session_id) return { name: t('ps_read_this'), arg: '' };
    return { name: t('ps_read'), arg: (r && r.title) || '' };
  }
  const key = i.scope === 'this' ? 'ps_searched_this' : i.scope === 'family' ? 'ps_searched_family' : 'searched_chats';
  return { name: t(key), arg: i.query ? `“${i.query}”` : '' };
}

const base = (f) => String(f || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop();

function hitHtml(x) {
  const from = x.from ? t(`ps_from_${x.from.replace(' ', '_')}`) : '';
  const meta = [from, x.date, base(x.folder)].filter(Boolean).join(' · ');
  return `<button class="ps-hit" type="button" data-session="${esc(x.session)}" data-message="${esc(x.message)}" title="${esc(t('ps_open', { title: x.title }))}">${icon(x.kind === 'code' ? 'terminal' : 'chat', 14)}<span class="ps-main"><span class="ps-title">${esc(x.title)}</span><span class="ps-meta">${esc(meta)}</span>${x.excerpt ? `<span class="ps-ex">${esc(x.excerpt)}</span>` : ''}</span></button>`;
}

/** The step's body: a search's hits, a recent list's sessions, or the session a read was of; a failure as it said. */
export function pastBody(p) {
  const text = (p.result && p.result.text) || '';
  if (!p.result) return '';
  if (p.status === 'error') return `<div class="tool-section"><pre>${esc(text)}</pre></div>`;
  if (p.tool === 'read_conversation') {
    const r = parseRead(text);
    if (!r) return `<div class="tool-section muted small">${esc(text)}</div>`;
    const shown = String(r.shown || '').split('-').map(Number);
    const meta = t('ps_messages', { from: shown[0] + 1, to: shown[1] + 1, total: r.messages });
    return `<div class="tool-section ps-hits">${hitHtml({ session: r.session, message: (p.input && p.input.message_id) || r.first, title: r.title, kind: r.kind, folder: r.folder, date: meta, from: '' })}</div>`;
  }
  const hits = parseHits(text);
  if (!hits.length) return `<div class="tool-section muted small">${esc(t('ps_no_hits'))}</div>`;
  return `<div class="tool-section ps-hits">${hits.map(hitHtml).join('')}</div>`;
}

/** Open session `id` at `message` (in the open one too: it is not loaded again). */
export function openHit(id, message) {
  const same = store.route.name === 'chat' && store.route.params && store.route.params.id === id;
  emit('navigate', { name: 'chat', params: { id, ...(message ? { message } : {}), ...(same ? { reload: false } : {}) } });
}

/** A step's hits open their sessions (once per element: it is drawn again as the turn changes). */
export function bindHits(el) {
  if (el.__ps) return;
  el.__ps = true;
  el.addEventListener('click', (e) => {
    const b = e.target.closest('.ps-hit');
    if (!b || !el.contains(b)) return;
    e.stopPropagation();
    openHit(b.dataset.session, b.dataset.message);
  });
}

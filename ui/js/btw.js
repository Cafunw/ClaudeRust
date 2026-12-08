// /btw <question>: a quick side question about the conversation, as Claude Code's /btw. It is answered from what the
// conversation holds so far, by its model, with no tools, beside a reply that goes on undisturbed; neither the
// question nor the answer becomes part of the conversation (side_question.rs). The card sits above the composer
// (never over the reply being written): the question, the answer as it comes, Copy and Close. Esc closes it, a new
// /btw replaces it, and it goes when the conversation is left. The side questions of this visit go with the next one,
// as Claude Code's earlier exchanges do; the composer keeps the focus throughout.
import { t } from './i18n.js';
import { call, on } from './api.js';
import { on as onStore, store } from './store.js';
import { esc, h, morph, toast } from './util.js';
import { icon } from './icons.js';
import { registerCommand } from './slash.js';
import { copyText, decorate, errorMessage } from './parts.js';
import { announce } from './a11y.js';

/** The most earlier side exchanges a side question sees (Claude Code's newest 20). */
export const MAX_HISTORY = 20;

let card = null;           // { id, convId, question, status, text, html, error, el, poll }
const history = new Map(); // conversation id -> [{ question, response }] of this visit
let seq = 0;

/** The question typed after `/btw` ('' for none). */
export const questionOf = (args) => String(args || '').trim();

/** The card's head: the question, Copy (once there is an answer) and Close. */
export function headHtml(s) {
  return `<span class="btw-label">/btw</span><span class="btw-q" title="${esc(s.question)}">${esc(s.question)}</span>`
    + `<button type="button" class="icon-btn sm btw-copy" aria-label="${esc(t('copy'))}" title="${esc(t('copy'))}"${s.status === 'done' ? '' : ' disabled'}>${icon('copy', 14)}</button>`
    + `<button type="button" class="icon-btn sm btw-close" aria-label="${esc(t('close'))}" title="${esc(t('close'))} (Esc)">${icon('x', 14)}</button>`;
}

/** The card's body for its state: 'asking' (nothing yet), 'streaming' and 'done' (the answer, as HTML the backend
 *  rendered from its markdown), or 'error' (the failure in the app's words). */
export function bodyHtml(s) {
  if (s.status === 'error') return `<div class="btw-error">${icon('alert', 14)}<span>${esc(errorMessage(s.error))}</span></div>`;
  if (s.html) return s.html;
  return `<div class="btw-wait"><span class="spinner tiny"></span><span>${esc(t('btw_answering'))}</span></div>`;
}

/** The whole card for side question `s` ({ question, status, html, error }). */
export function cardHtml(s) {
  return `<div class="btw-head">${headHtml(s)}</div><div class="btw-body md" aria-busy="${s.status === 'asking' || s.status === 'streaming'}">${bodyHtml(s)}</div><div class="btw-foot">${esc(t('btw_note'))}</div>`;
}

function draw() {
  const { el } = card;
  if (!el.firstChild) el.innerHTML = cardHtml(card);
  morph(el.querySelector('.btw-head'), headHtml(card));
  const body = el.querySelector('.btw-body');
  body.setAttribute('aria-busy', String(card.status === 'asking' || card.status === 'streaming'));
  morph(body, bodyHtml(card)).forEach(decorate);
}

/** Above the composer of the conversation shown. */
function mount(el, ctx) {
  const slot = (ctx && ctx.composer && ctx.composer.el && ctx.composer.el.closest('.composer-slot')) || document.querySelector('#view .chat-bottom .composer-slot');
  if (slot) slot.before(el);
}

/** Close the card; one still being answered stops. */
export function closeCard() {
  if (!card) return;
  const c = card;
  card = null;
  clearInterval(c.poll);
  if (c.status === 'asking' || c.status === 'streaming') call('side_question_cancel', { id: c.id }).catch(() => {});
  c.el.remove();
}

function ask(question, ctx) {
  closeCard();
  const convId = ctx.conversationId;
  const id = `btw-${Date.now().toString(36)}-${++seq}`;
  const el = h(`<section class="btw-card" role="region" aria-label="${esc(t('btw_region'))}"></section>`);
  el.addEventListener('click', (e) => {
    if (e.target.closest('.btw-close')) closeCard();
    else if (e.target.closest('.btw-copy') && card && card.el === el && card.text) copyText(card.text).then(() => toast(t('copied')));
  });
  card = { id, convId, question, status: 'asking', text: '', html: '', error: null, el };
  draw();
  mount(el, ctx);
  announce(t('btw_asked', { q: question }));
  // left for a page that isn't the conversation: it goes (and stops)
  card.poll = setInterval(() => { if (card && card.id === id && !el.isConnected) closeCard(); }, 1000);
  const earlier = (history.get(convId) || []).slice(-MAX_HISTORY);
  call('side_question', { conversationId: convId, id, question, history: earlier }).then((r) => {
    if (!card || card.id !== id) return;
    Object.assign(card, { status: 'done', text: r.text, html: r.html });
    draw();
    if (!r.synthetic) history.set(convId, [...earlier, { question, response: r.text }].slice(-MAX_HISTORY));
    announce(t('btw_said', { text: r.text }));
  }).catch((e) => {
    if (!card || card.id !== id || (e && e.kind === 'cancelled')) return;
    Object.assign(card, { status: 'error', error: e });
    draw();
    announce(errorMessage(e));
  });
}

registerCommand({
  name: 'btw',
  description: () => t('cmd_btw'),
  get hint() { return t('btw_hint'); },
  run: (args, ctx) => {
    const question = questionOf(args);
    // with nothing to ask: what it takes, and the box keeps what was typed
    if (!question) { toast(t('btw_usage')); return false; }
    ask(question, ctx);
  },
});

// the answer as it streams (the API engine; Claude Code's comes whole)
on('side-question', (p) => {
  if (!card || p.id !== card.id || card.status === 'done' || card.status === 'error') return;
  Object.assign(card, { status: 'streaming', html: p.html });
  draw();
});

// the conversation left (for another, or any other page): the card and this visit's side questions go
onStore('route-changed', () => {
  const r = store.route;
  const here = r.name === 'chat' ? r.params.id : null;
  for (const k of [...history.keys()]) if (k !== here) history.delete(k);
  if (card && card.convId !== here) closeCard();
});
// the same conversation drawn again (its view is built anew): the card goes back above its composer
onStore('conversation-opened', ({ id }) => {
  if (!card || id !== card.convId) return;
  const el = card.el;
  setTimeout(() => { if (card && card.el === el && !el.isConnected) mount(el); });
});

// Esc closes it before anything else takes the key (the composer's Esc would stop the reply), unless a dialog,
// menu or the composer's suggestions are open
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !card || !card.el.isConnected || e.isComposing) return;
  if (document.querySelector('.modal-scrim, .popover, .suggest-pop')) return;
  e.preventDefault();
  e.stopPropagation();
  closeCard();
}, true);

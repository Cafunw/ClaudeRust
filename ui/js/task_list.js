// The agent's own task list, pinned above the composer while there is one: a bar that says how far it is ("3 of 7
// done" and the task in progress) and opens to the checklist. The agent's task tools make it (TodoWrite on the API
// engine; TaskCreate and TaskUpdate on Claude Code's) and plan_state (tasklist.rs) reads it from the branch's
// messages, so it is right after a reload, a restart, a Stop or on another branch. The person reads it; it is
// the agent's, not theirs to edit.
import { t, currentLanguage } from './i18n.js';
import { icon } from './icons.js';
import { call, on } from './api.js';
import { onTurn } from './turnstream.js';
import { store } from './store.js';
import { esc, debounce } from './util.js';
import { announce } from './a11y.js';

const TOOLS = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate']);
const lists = new Map();   // conversation id -> its tasks, or null
const choices = new Map(); // conversation id -> { key, finished, open }: what the person chose, while the app runs
const said = new Map();    // conversation id -> { key, words } last announced
const seqs = new Map();    // conversation id -> the latest load's number
const listeners = new Set();
let shown = null;          // { id, slot, running, turnSig }

/** How task `x` is drawn: done, active, stopped (in progress while no turn runs: after a Stop, a failure or a
 *  restart it doesn't spin for ever) or pending. */
export function taskState(x, running) {
  if (x.status === 'completed') return 'done';
  if (x.status === 'in_progress') return running ? 'active' : 'stopped';
  return 'pending';
}

/** Every task done and the turn over: the list folds to one line, until the next list or message. */
export const finished = (tasks, running) => !running && tasks.every((x) => x.status === 'completed');

/** What tells one list from the next: its first task. */
const keyOf = (tasks) => `${tasks[0].id || ''}\n${tasks[0].content}`;

/** Whether the list shows open: as the person chose for this list in this state (worked on, or finished), else
 *  open while it is worked on (a new list opens by itself) and folded once it is finished. */
export function isOpen(choice, tasks, running) {
  const fin = finished(tasks, running);
  return choice && choice.key === keyOf(tasks) && choice.finished === fin ? choice.open : !fin;
}

/** The bar's words: how far it is, and the task in progress (what it does now, or where it stopped). */
export function barText(tasks, running) {
  if (finished(tasks, running)) return { count: t('tl_all_done'), now: '' };
  const done = tasks.filter((x) => x.status === 'completed').length;
  const cur = tasks.find((x) => x.status === 'in_progress');
  const now = !cur ? '' : running ? cur.activeForm || cur.content : t('tl_stopped', { x: cur.content });
  return { count: t('tl_count', { done, n: tasks.length }), now };
}

const MARKS = {
  done: `<span class="tl-mark done">${icon('check', 10)}</span>`,
  active: '<span class="tl-mark active"><span class="spinner"></span></span>',
  stopped: '<span class="tl-mark stopped"></span>',
  pending: '<span class="tl-mark pending"></span>',
};

/** The bar's mark: the list's state at a glance. */
function barMark(tasks, running) {
  if (finished(tasks, running)) return MARKS.done;
  const cur = tasks.find((x) => x.status === 'in_progress');
  return cur ? MARKS[taskState(cur, running)] : `<span class="tl-mark">${icon('list', 14)}</span>`;
}

/** The checklist: one line per task (cut to it, whole in its tooltip), its state in words for a screen reader. */
export function listHtml(tasks, running, id = '') {
  return `<ul class="tl-list"${id ? ` id="${esc(id)}"` : ''} aria-label="${esc(t('tl_list'))}">${tasks.map((x) => {
    const s = taskState(x, running);
    return `<li class="tl-item ${s}" title="${esc(x.content)}"><span aria-hidden="true">${MARKS[s]}</span><span class="sr-only">${esc(t(`tl_state_${s}`))}: </span><span class="tl-text">${esc(x.content)}</span></li>`;
  }).join('')}</ul>`;
}

/** Whether a turn runs in `id` now. */
export const runningIn = (id) => (shown && shown.id === id ? shown.running : store.running.has(id));

/** Conversation `id`'s list as the Tasks pane shows it at its top ('' without one); loaded when not known yet. */
export function paneTaskList(id) {
  if (!lists.has(id)) { load(id); return ''; }
  const tasks = lists.get(id);
  if (!tasks) return '';
  const { count, now } = barText(tasks, runningIn(id));
  return `<section class="tl-pane"><div class="tl-pane-head"><span class="tl-pane-title">${esc(t('tl_list'))}</span><span class="muted">${esc(count)}</span></div>${now ? `<div class="tl-pane-now muted ellipsis">${esc(now)}</div>` : ''}${listHtml(tasks, runningIn(id))}</section>`;
}

/** Call `fn(conversationId)` when a conversation's list changes. */
export function onTaskList(fn) { listeners.add(fn); }

/** Show conversation `id`'s list in `slot`, above its composer, or show it again (its view reloaded: another
 *  branch, an edit, a turn's end); `running`: whether a turn runs there now. */
export function showTaskList(slot, id, running) {
  const again = !!shown && shown.id === id && shown.slot === slot;
  // (`fresh`: what the first load of a view finds was there before, not news)
  shown = { id, slot, running: !!running, turnSig: again ? shown.turnSig : null, fresh: !again || shown.fresh };
  draw();
  load(id);
}

function draw() {
  if (!shown) return;
  const { id, slot, running } = shown;
  const tasks = lists.get(id);
  if (!tasks) { slot.innerHTML = ''; return; }
  const open = isOpen(choices.get(id), tasks, running);
  const fin = finished(tasks, running);
  const { count, now } = barText(tasks, running);
  let box = slot.querySelector('.tl');
  if (!box) {
    // drawn once, then its texts change: focus on the bar stays
    slot.innerHTML = `<div class="tl"><button class="tl-bar" type="button" aria-controls="tl-list"><span class="tl-bar-mark" aria-hidden="true"></span><span class="tl-count"></span><span class="tl-now"></span>${icon('chevRight', 14, 'class="chev"')}</button><div class="tl-body"></div></div>`;
    box = slot.firstElementChild;
    box.firstElementChild.addEventListener('click', toggle);
  }
  const sig = JSON.stringify([tasks, running, open, currentLanguage()]);
  if (box.__sig === sig) return;
  box.__sig = sig;
  box.classList.toggle('open', open);
  box.classList.toggle('finished', fin);
  const bar = box.firstElementChild;
  bar.setAttribute('aria-expanded', String(open));
  bar.setAttribute('aria-label', `${t('tl_list')}: ${count}${now ? `, ${now}` : ''}`);
  bar.title = now;
  bar.querySelector('.tl-bar-mark').innerHTML = barMark(tasks, running);
  bar.querySelector('.tl-count').textContent = count;
  bar.querySelector('.tl-now').textContent = now;
  box.lastElementChild.innerHTML = open ? listHtml(tasks, running, 'tl-list') : '';
}

function toggle() {
  if (!shown) return;
  const tasks = lists.get(shown.id);
  if (!tasks) return;
  const open = isOpen(choices.get(shown.id), tasks, shown.running);
  choices.set(shown.id, { key: keyOf(tasks), finished: finished(tasks, shown.running), open: !open });
  draw();
}

/** What a screen reader hears of a change: a new list, how far it is (not each step's words), all done. */
function speakNow() {
  if (!shown || !shown.slot.isConnected) return;
  const tasks = lists.get(shown.id);
  if (!tasks) return;
  const key = keyOf(tasks);
  const last = said.get(shown.id);
  const words = barText(tasks, shown.running).count;
  said.set(shown.id, { key, words });
  if (!last || last.key !== key) announce(t('tl_new', { n: tasks.length }));
  else if (last.words !== words) announce(words);
}
const speak = debounce(speakNow, 1200);

async function load(id) {
  const seq = (seqs.get(id) || 0) + 1;
  seqs.set(id, seq);
  let s;
  try { s = await call('plan_state', { conversationId: id }); } catch { return; }
  if (seqs.get(id) !== seq) return;
  const tasks = Array.isArray(s.todos) && s.todos.length ? s.todos : null;
  const changed = JSON.stringify(lists.get(id) ?? null) !== JSON.stringify(tasks);
  lists.set(id, tasks);
  if (shown && shown.id === id) {
    if (shown.fresh) {
      shown.fresh = false;
      if (tasks) said.set(id, { key: keyOf(tasks), words: barText(tasks, shown.running).count });
    }
    draw();
    if (!tasks) said.delete(id);
    else if (said.get(id)?.words !== barText(tasks, shown.running).count || said.get(id)?.key !== keyOf(tasks)) speak();
  }
  if (changed) for (const fn of listeners) fn(id);
}
const loadSoon = debounce((id) => load(id), 150);

// a task tool's call goes on or ends: the list as it stands now
onTurn(({ conversation_id, turn }) => {
  if (!shown || shown.id !== conversation_id) return;
  const sig = ((turn && turn.parts) || []).filter((p) => p.kind === 'tool' && !p.server && TOOLS.has(p.tool)).map((p) => `${p.id}:${p.status}`).join();
  if (sig === shown.turnSig) return;
  shown.turnSig = sig;
  if (sig) loadSoon(conversation_id);
});

// a turn starts (a finished list leaves with the person's message) or ends (what was in progress stopped)
on('generation-state', ({ conversation_id, running }) => {
  if (shown && shown.id === conversation_id) {
    shown.running = !!running;
    draw();
  }
  if (lists.has(conversation_id) || (shown && shown.id === conversation_id)) load(conversation_id);
});

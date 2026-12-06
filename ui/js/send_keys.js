// What Enter does in the message box (composer.js), with "send with Enter" on or off, while Claude works or not:
// send (while it works: to it now), queue (sent when the turn ends), fork (the conversation copied, the message
// sent in the copy), a new line, or nothing of the app's (null: the box's own, Shift+Enter's new line).
import { label } from './keymap.js';

/** The bindings of the four actions: `now` is the existing send key. */
export function sendBindings(sendOnEnter) {
  return sendOnEnter
    ? { now: 'Enter', queue: 'Shift+Enter', fork: 'Ctrl+Alt+Enter', newline: 'Alt+Enter' }
    : { now: 'Mod+Enter', queue: 'Mod+Shift+Enter', fork: 'Ctrl+Alt+Enter', newline: 'Enter' };
}

/** The action of keydown `e` in the box. Composition input (an IME) is never one. */
export function sendAction(e, { sendOnEnter, running }) {
  if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return null;
  const mod = e.ctrlKey || e.metaKey;
  if (e.ctrlKey && e.altKey && !e.metaKey && !e.shiftKey) return 'fork';
  if (e.altKey && !mod && !e.shiftKey) return 'newline';
  if (e.altKey) return null;
  if (sendOnEnter) {
    if (mod) return null;
    if (e.shiftKey) return running ? 'queue' : null;
    return 'now';
  }
  if (!mod) return null;
  return e.shiftKey && running ? 'queue' : 'now';
}

/** Where what is in the box goes when `how` ("now", "queue", "fork") is asked for: "fork", "steer" (to the running
 *  turn now), "queue" (sent when it ends), or "send" (sent, or handled as a command, as when nothing runs). `live`:
 *  Claude works (not idle on a workflow); `command`: the text names one of the app's commands, `runsNow`: one that
 *  runs at once even then; `hash`: a "# note" for memory. The app's commands are never sent as typed: a fork or
 *  "send now" leaves them to the command path. */
export function route(how, { live, text, command, runsNow, hash, canSteer, canFork }) {
  if (how === 'fork' && canFork && !hash && !command) return 'fork';
  if (live && how === 'now' && canSteer && !hash && !text.trim().startsWith('/')) return 'steer';
  if (live && !hash && !runsNow) return 'queue';
  return 'send';
}

/** A message the running turn refused (steer_message's `steer_unavailable`) is queued: what the person is told
 *  then (the key of it; null for "idle", a turn that just ended, when it goes at once). Null when `e` isn't one. */
export function steerFallback(e) {
  if (!e || e.kind !== 'steer_unavailable') return null;
  const reason = e.params && e.params.reason;
  return { say: reason === 'idle' ? null : `steer_q_${reason}` };
}

/** The keys as shown (⌘ and ⌥ on macOS). */
export function sendLabels(sendOnEnter) {
  const b = sendBindings(sendOnEnter);
  return Object.fromEntries(Object.entries(b).map(([k, v]) => [k, label(v)]));
}

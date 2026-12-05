// A suggested next message after a reply, as Claude Code suggests one: the composer shows it as ghost text in
// the empty box, and Tab (or →) puts it in the box as ordinary text; Enter does what it always does. Typing,
// pasting, attaching, a command, a send or another conversation dismisses it, and it is never sent by itself.
// Where it comes from (prompt_suggest.rs): the account's CLI writes its own (the `prompt-suggestion` event);
// otherwise `suggest_prompt` asks the fast model.

/** Whether the setting is on (Settings → Features; on unless switched off). */
export const suggestionsOn = (settings) => !!settings && settings.prompt_suggestions !== false;

/** Whether to ask for one now that a turn ended in the open conversation `conv`: the setting on, a turn that
 *  didn't fail, a chat that leaves a trace (not incognito), and nothing typed or waiting to be sent. (What
 *  else rules one out the backend knows: a reply stopped, refused or cut off, prompt_suggest.rs.) */
export function shouldAsk({ settings, conv, error, text, queued }) {
  return suggestionsOn(settings) && !error && !!conv && conv.incognito !== true && !String(text || '').trim() && !queued;
}

/** Whether the keydown `e` takes a suggestion that shows: Tab alone, or → in the empty box (as in Claude Code). */
export function takesSuggestion(e, empty) {
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return false;
  return (e.key === 'Tab' && !e.shiftKey) || (e.key === 'ArrowRight' && !e.shiftKey && empty);
}

/** One composer's suggestion, without the page (composer.js draws it). */
export function suggestion() {
  // a reply ended well and nothing happened since: a suggestion that comes may show
  let open = false;
  let text = '';
  return {
    /** A reply ended well: the suggestion for it may come. */
    expect() { open = true; text = ''; },
    /** `s` came: whether it shows (`on`: the setting; `empty`: nothing typed or attached; `running`: a turn). */
    offer(s, { on, empty, running }) {
      if (!open || !on || !empty || running || !String(s || '').trim()) return false;
      text = String(s).trim();
      return true;
    },
    /** Typed, pasted, attached, a command, sent, a turn started, switched off: gone, and none comes after it.
     *  Whether one showed. */
    dismiss() { const was = !!text; open = false; text = ''; return was; },
    /** Tab: the text that goes in the box (none shows after it), or null when none shows. */
    take() { const s = text; if (!s) return null; open = false; text = ''; return s; },
    shown: () => text,
  };
}

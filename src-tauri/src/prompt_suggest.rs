//! A suggested next message after a reply, as Claude Code suggests one: the composer shows it as ghost text in
//! the empty box and Tab takes it (ui/js/prompt_suggest.js). On the API the fast model writes it from the last
//! exchange (`commands::suggest_prompt`); the account's CLI writes its own (`--prompt-suggestions`, claudecode.rs).

use crate::db::Message;
use crate::render;

/// The fast model's instructions: the person's next message, never an answer.
pub const PROMPT: &str = "You predict the next message the user will send in this conversation with Claude, so they can send it with one key. Reply with that message only, written as the user would type it: one short line (at most 12 words), in the language the user writes in, specific to what was just said, with no quotes, labels or explanation. Never answer the user's message yourself. If no next message is likely, reply with nothing.";

/// What the suggestion may cost to write (a short line; a model that thinks counts its thinking here too).
pub const MAX_TOKENS: u32 = 256;

/// The longest suggestion shown: a longer one is an answer, not a message to send.
const MAX_CHARS: usize = 200;

/// Whether a suggestion fits after `reply`, the last row of a turn: an answer that ended normally. Not after one
/// that failed, was stopped, refused, cut off or stopped at the turn's budget, nor one that ends waiting for the
/// person (a tool call not yet answered: a permission, a question).
pub fn ends_well(reply: &Message) -> bool {
    let m = &reply.meta;
    let ended = matches!(m["stop_reason"].as_str(), Some("end_turn" | "stop_sequence"));
    let waits = reply.content.as_array().and_then(|a| a.last()).is_some_and(|b| b["type"] == "tool_use");
    reply.role == "assistant" && ended && !waits && m["error"].is_null() && m["stopped"] != true && m["budget_stop"].is_null()
}

/// The last exchange of `path` (the conversation up to its last row) for `PROMPT`: the person's last message and
/// the answers after it. None when no suggestion fits there (`ends_well`), or there is no text to go on.
pub fn input(path: &[Message]) -> Option<String> {
    path.last().filter(|r| ends_well(r))?;
    let at = path.iter().rposition(|m| m.role == "user" && !render::is_tool_result_msg(m))?;
    let asked = render::plain_text(&path[at].content);
    let answered: Vec<String> = path[at + 1..].iter().filter(|m| m.role == "assistant").map(|m| render::plain_text(&m.content)).filter(|t| !t.trim().is_empty()).collect();
    if asked.trim().is_empty() || answered.is_empty() {
        return None;
    }
    // the start of a long message and the end of a long answer: what comes next follows from them
    Some(format!("<user>\n{}\n</user>\n\n<assistant>\n{}\n</assistant>", crate::util::truncate_chars(asked.trim(), 2_000), tail(answered.join("\n\n").trim(), 4_000)))
}

/// The last `max` characters of `s`, marked as cut when they are not all of it.
fn tail(s: &str, max: usize) -> String {
    let n = s.chars().count();
    if n <= max {
        return s.to_string();
    }
    format!("…{}", s.chars().skip(n - max).collect::<String>())
}

/// The suggestion in what the model wrote: its first line, without quotes or a label. None when it wrote
/// nothing, or something too long to be a message.
pub fn clean(text: &str) -> Option<String> {
    let line = text.lines().map(str::trim).find(|l| !l.is_empty())?;
    let line = line.strip_prefix("User:").unwrap_or(line).trim();
    let quotes: &[char] = &['"', '\'', '`', '“', '”', '‘', '’', '«', '»'];
    let line = line.trim_matches(quotes).trim();
    (!line.is_empty() && line.chars().count() <= MAX_CHARS).then(|| line.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn row(role: &str, content: Value, meta: Value) -> Message {
        Message { id: format!("{role}-{}", content), conversation_id: "c".into(), parent_id: None, role: role.into(), content, meta, created_at: 0 }
    }
    fn text(s: &str) -> Value {
        json!([{"type": "text", "text": s}])
    }
    fn done() -> Value {
        json!({"stop_reason": "end_turn"})
    }

    #[test]
    fn the_prompt_is_the_last_exchange() {
        let path = [
            row("user", text("first question"), json!({})),
            row("assistant", text("first answer"), done()),
            row("user", json!([{"type": "text", "text": "<system-reminder>today</system-reminder>"}, {"type": "text", "text": "Plan a trip to Izmir"}]), json!({})),
            row("assistant", json!([{"type": "text", "text": "Let me look."}, {"type": "tool_use", "id": "t", "name": "web_search", "input": {}}]), json!({"stop_reason": "tool_use"})),
            row("user", json!([{"type": "tool_result", "tool_use_id": "t", "content": "results"}]), json!({"tool_results": true})),
            row("assistant", text("Here is a 3-day plan."), done()),
        ];
        let got = input(&path).unwrap();
        assert_eq!(got, "<user>\nPlan a trip to Izmir\n</user>\n\n<assistant>\nLet me look.\n\nHere is a 3-day plan.\n</assistant>");
        assert!(!got.contains("first") && !got.contains("system-reminder") && !got.contains("results"), "{got}");
    }

    #[test]
    fn a_long_answer_keeps_its_end() {
        let long = format!("{}THE END", "x".repeat(10_000));
        let got = input(&[row("user", text("go"), json!({})), row("assistant", text(&long), done())]).unwrap();
        assert!(got.ends_with("THE END\n</assistant>") && got.contains("<assistant>\n…x"), "{}", &got[..80]);
        assert!(got.chars().count() < 4_100);
    }

    #[test]
    fn none_after_a_reply_it_would_not_fit() {
        let asked = row("user", text("hi"), json!({}));
        let skipped = [
            json!({"stop_reason": "end_turn", "error": {"kind": "overloaded", "message": "x"}}),
            json!({"stop_reason": null, "stopped": true}),
            json!({"stop_reason": "end_turn", "stopped": true}),
            json!({"stop_reason": "refusal"}),
            json!({"stop_reason": "max_tokens"}),
            json!({"stop_reason": "pause_turn"}),
            json!({"stop_reason": "end_turn", "budget_stop": {"budget": 1.0, "spent": 1.2}}),
            json!({}),
        ];
        for meta in skipped {
            assert_eq!(input(&[asked.clone(), row("assistant", text("an answer"), meta.clone())]), None, "{meta}");
        }
        // waiting for the person: a tool call not yet answered
        let asks = row("assistant", json!([{"type": "text", "text": "Which one?"}, {"type": "tool_use", "id": "q", "name": "AskUserQuestion", "input": {}}]), done());
        assert_eq!(input(&[asked.clone(), asks]), None);
        // the last row is the person's (the reply never came), or there is nothing to go on
        assert_eq!(input(std::slice::from_ref(&asked)), None);
        assert_eq!(input(&[asked.clone(), row("assistant", json!([]), done())]), None);
        assert_eq!(input(&[row("assistant", text("hello"), done())]), None);
        assert!(input(&[asked, row("assistant", text("an answer"), json!({"stop_reason": "stop_sequence"}))]).is_some());
    }

    #[test]
    fn the_suggestion_is_one_clean_line() {
        assert_eq!(clean("  \"Show me the code\"  \nbecause...").as_deref(), Some("Show me the code"));
        assert_eq!(clean("User: “Bunu Türkçe anlat”").as_deref(), Some("Bunu Türkçe anlat"));
        assert_eq!(clean("\n\nyes, do it\n").as_deref(), Some("yes, do it"));
        assert_eq!(clean(""), None);
        assert_eq!(clean("  \n \"\" "), None);
        assert_eq!(clean(&"word ".repeat(60)), None, "an answer, not a message");
    }
}

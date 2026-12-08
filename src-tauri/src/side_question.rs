//! Side questions (`/btw`), as Claude Code asks them: a quick question about the conversation, answered from what is
//! in it so far, by its model, with no tools, beside whatever runs there (never interrupting it). Neither the
//! question nor the answer becomes part of the conversation: nothing of them is stored, so no later request, export,
//! search or compaction has them. What it costs is added to the conversation's cost. The account engine asks Claude
//! Code itself (`claudecode::side_question`); the API engine sends the stored conversation and the question as a
//! request of its own, which reads the conversation's prompt cache.

use crate::anthropic::Accumulator;
use crate::db::{Conversation, Message};
use crate::error::{AppError, AppResult};
use crate::state::AppState;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Runtime, State};
use tokio_util::sync::CancellationToken;

/// Claude Code's words to the model before a side question (2.1.326), word for word.
pub const REMINDER: &str = "<system-reminder>This is a side question from the user. You must answer this question directly in a single response.

IMPORTANT CONTEXT:
- You are a separate, lightweight agent spawned to answer this one question
- The main agent is NOT interrupted - it continues working independently in the background
- You share the conversation context but are a completely separate instance
- Do NOT reference being interrupted or what you were \"previously doing\" - that framing is incorrect

CRITICAL CONSTRAINTS:
- You have NO tools available - you cannot read files, run commands, search, or take any actions
- Do NOT write tool calls or tool output as text (for example invoke or function_calls XML blocks) - nothing you write here is executed; if answering would need reading files, running commands, or searching, say that can't be checked from a side question and suggest asking in the main conversation
- This is a one-off response - there will be no follow-up turns
- You can ONLY provide information based on what you already know from the conversation context
- NEVER say things like \"Let me try...\", \"I'll now...\", \"Let me check...\", or promise to take any action
- If you don't know the answer, say so - do not offer to look it up or investigate

Simply answer the question with the information you have.</system-reminder>

";

/// Claude Code's note for an answer that was cut off.
const CUT_NOTE: &str = "_(This answer was cut off before it finished. Ask again to retry.)_";

/// The most earlier side exchanges a side question sees (Claude Code's newest 20).
const HISTORY: usize = 20;

/// How often a streaming answer is shown again.
const EMIT_EVERY: Duration = Duration::from_millis(80);

/// An earlier side question of this visit to the conversation and its answer: the next side question sees them.
#[derive(serde::Deserialize, serde::Serialize, Clone, Debug, Default)]
pub struct Exchange {
    pub question: String,
    pub response: String,
}

/// Side questions being answered, by the id the UI gave them: Close (or a new `/btw`) stops one.
static ASKED: LazyLock<parking_lot::Mutex<HashMap<String, CancellationToken>>> = LazyLock::new(Default::default);

/// Takes a side question off `ASKED` however it ends.
struct Asked(String);

impl Drop for Asked {
    fn drop(&mut self) {
        ASKED.lock().remove(&self.0);
    }
}

/// `/btw <question>` (ui/js/btw.js): the answer as markdown and HTML, and whether it is only Claude Code's note (the
/// model tried to use a tool, say). On the API engine it also streams, as `side-question` events
/// `{conversation_id, id, html}`. Refused with a reason before the conversation has a message, and with local models.
#[tauri::command]
pub async fn side_question(app: AppHandle, state: State<'_, Arc<AppState>>, conversation_id: String, id: String, question: String, history: Option<Vec<Exchange>>) -> AppResult<Value> {
    ask(&app, state.inner(), &conversation_id, &id, &question, history.unwrap_or_default()).await
}

/// Close on a side question still being answered: it stops (Claude Code's own request is withdrawn).
#[tauri::command]
pub fn side_question_cancel(id: String) {
    if let Some(c) = ASKED.lock().get(&id) {
        c.cancel();
    }
}

async fn ask<R: Runtime>(app: &AppHandle<R>, st: &Arc<AppState>, conversation_id: &str, id: &str, question: &str, mut history: Vec<Exchange>) -> AppResult<Value> {
    let question = question.trim();
    if question.is_empty() {
        return Err(AppError::coded("btw_empty", Value::Null, "/btw takes a question: /btw <question>"));
    }
    let conv = st.db.conv_get(conversation_id)?;
    let path = match conv.current_leaf.as_deref() {
        Some(leaf) => st.db.path_to(leaf)?,
        None => vec![],
    };
    if !path.iter().any(|m| m.role == "user") {
        return Err(AppError::coded("btw_no_conversation", Value::Null, "There's no conversation to ask about yet: send a first message."));
    }
    if conv.model.starts_with(crate::oai::PREFIX) {
        return Err(AppError::coded("btw_local_model", Value::Null, "Side questions aren't available with local models."));
    }
    history.drain(..history.len().saturating_sub(HISTORY));
    let cancel = CancellationToken::new();
    ASKED.lock().insert(id.to_string(), cancel.clone());
    let _asked = Asked(id.to_string());
    let math = st.settings.read().latex_enabled;
    let html = |text: &str| crate::markdown::render(text, crate::markdown::Opts { math, breaks: false });
    let (text, synthetic) = if crate::claudecode::uses_cli(st, &conv).await {
        let earlier: Vec<Value> = history.iter().map(|x| json!(x)).collect();
        let a = crate::claudecode::side_question(st, &conv, &path, question, &earlier, &cancel).await?;
        if let Some(c) = a.cost {
            add_cost(st, &conv.id, None, c);
        }
        (a.text, a.synthetic)
    } else {
        let show = |text: &str| {
            let _ = app.emit("side-question", json!({"conversation_id": conv.id, "id": id, "html": html(text)}));
        };
        ask_api(st, &conv, &path, question, &history, &cancel, show).await?
    };
    Ok(json!({"text": text, "html": html(&text), "synthetic": synthetic}))
}

/// A side question on the API engine: the conversation's request as its next turn would send it, without the reply
/// being written (as in Claude Code), then the question; `show` gets the answer as it streams. What it cost goes on
/// the conversation's last answer (`add_cost`).
async fn ask_api(st: &Arc<AppState>, conv: &Conversation, path: &[Message], question: &str, history: &[Exchange], cancel: &CancellationToken, mut show: impl FnMut(&str)) -> AppResult<(String, bool)> {
    let settings = st.settings.read().clone();
    let rc = crate::engine::build_request_context(st, conv, &settings).await?;
    let path = settled(st, &conv.id, path);
    let (mut body, mut betas) = crate::engine::base_body(&rc, &settings, conv, crate::engine::build_messages(path, &rc));
    shape(&mut body, history, question);
    let client = st.client()?;
    let mut last = Instant::now() - EMIT_EVERY;
    let mut on_event = |acc: &Accumulator, changed: Option<usize>| {
        if changed.is_some() && last.elapsed() >= EMIT_EVERY {
            last = Instant::now();
            show(&answer_text(&acc.content()));
        }
    };
    let out = crate::engine::stream_with_recovery(st, &client, &mut body, &mut betas, cancel, &mut on_event).await?;
    let model = out.acc.model().unwrap_or_else(|| rc.model_id.clone());
    add_cost(st, &conv.id, Some(&out.acc.usage), crate::commands::usage_cost(&model, &Value::Object(out.acc.usage.clone())));
    if let Some(e) = out.error {
        return Err(e);
    }
    answer_of(&out.acc.content(), out.acc.stop_reason.as_deref())
}

/// `path` without the reply a turn is writing there now (its turn writes it again and again; a side question doesn't
/// see it, as in Claude Code).
fn settled<'a>(st: &AppState, conv_id: &str, path: &'a [Message]) -> &'a [Message] {
    match path.split_last() {
        Some((last, rest)) if last.role == "assistant" && st.runs.lock().contains_key(conv_id) => rest,
        _ => path,
    }
}

/// The side question's request, from the conversation's (`engine::base_body`): its prompt cache is read up to the
/// conversation's end and not written past it (Claude Code's `skipCacheWrite`); then this visit's earlier side
/// exchanges, and the question with Claude Code's reminder. The tools stay as the turns send them, so the cache holds
/// (nothing the model calls runs: `answer_of`), except that tools the API would run itself are switched off.
pub fn shape(body: &mut Value, history: &[Exchange], question: &str) {
    let cached = body.as_object_mut().and_then(|o| o.remove("cache_control")).is_some();
    let Some(msgs) = body["messages"].as_array_mut() else { return };
    if cached {
        let block = msgs.last_mut().and_then(|m| m["content"].as_array_mut()).and_then(|c| c.iter_mut().rev().find(|b| !matches!(b["type"].as_str(), Some("thinking" | "redacted_thinking"))));
        if let Some(b) = block {
            b["cache_control"] = json!({"type": "ephemeral"});
        }
    }
    let text = |t: &str| json!({"type": "text", "text": t});
    for x in history {
        push(msgs, "user", vec![text(&x.question)]);
        push(msgs, "assistant", vec![text(&x.response)]);
    }
    push(msgs, "user", vec![text(REMINDER), text(question)]);
    if body["tools"].as_array().is_some_and(|t| t.iter().any(server_tool)) {
        body["tool_choice"] = json!({"type": "none"});
    }
}

/// A message to the end of `msgs`, joined to the last one when it has the same role (the API wants them alternating).
fn push(msgs: &mut Vec<Value>, role: &str, mut blocks: Vec<Value>) {
    if let Some(c) = msgs.last_mut().filter(|m| m["role"] == role).and_then(|m| m["content"].as_array_mut()) {
        c.append(&mut blocks);
    } else {
        msgs.push(json!({"role": role, "content": blocks}));
    }
}

/// A tool the API runs by itself when the model calls it (web search and fetch, code execution).
fn server_tool(t: &Value) -> bool {
    t["type"].as_str().is_some_and(|ty| ["web_search", "web_fetch", "code_execution"].iter().any(|s| ty.starts_with(s)))
}

/// The text of a response's blocks.
fn answer_text(blocks: &[Value]) -> String {
    blocks.iter().filter(|b| b["type"] == "text").filter_map(|b| b["text"].as_str()).collect::<Vec<_>>().join("\n\n").trim().to_string()
}

/// The answer in a side question's response, with Claude Code's notes (2.1.326): when the model called a tool
/// instead of answering (nothing ran), and when the answer was cut off. True when it is only a note.
pub fn answer_of(blocks: &[Value], stop_reason: Option<&str>) -> AppResult<(String, bool)> {
    let text = answer_text(blocks);
    let tool = blocks.iter().find(|b| matches!(b["type"].as_str(), Some("tool_use" | "server_tool_use")));
    let note = tool.map(|t| format!("(The model tried to call {} instead of answering directly. Try rephrasing or ask in the main conversation.)", t["name"].as_str().unwrap_or("a tool")));
    if text.is_empty() {
        return note.map(|n| (n, true)).ok_or_else(|| AppError::coded("btw_no_answer", Value::Null, "No answer came for this side question."));
    }
    let cut = (stop_reason == Some("max_tokens")).then(|| CUT_NOTE.to_string());
    Ok(([Some(text), note, cut].into_iter().flatten().collect::<Vec<_>>().join("\n\n"), false))
}

/// Adds what a side question cost to the conversation's: to its branch's last answer, as that answer's sub-agents'
/// usage is (`subagent_usage`), or, on an answer of Claude Code's, to the cost it reported (`cost_usd`). Not to the
/// reply a turn is writing (it writes over it): when that is the only answer, once its turn is over.
fn add_cost(st: &Arc<AppState>, conv_id: &str, usage: Option<&Map<String, Value>>, dollars: f64) {
    if dollars <= 0.0 && usage.is_none_or(|u| u.is_empty()) {
        return;
    }
    fn target(st: &AppState, conv_id: &str) -> Option<Message> {
        let leaf = st.db.conv_get(conv_id).ok()?.current_leaf?;
        let path = st.db.path_to(&leaf).ok()?;
        settled(st, conv_id, &path).iter().rev().find(|m| m.role == "assistant").cloned()
    }
    if let Some(m) = target(st, conv_id) {
        put_cost(st, m, usage, dollars);
        return;
    }
    let (st, conv_id, usage) = (st.clone(), conv_id.to_string(), usage.cloned());
    tauri::async_runtime::spawn(async move {
        // (a turn gives up long before this)
        let until = Instant::now() + Duration::from_secs(3600);
        while st.runs.lock().contains_key(&conv_id) && Instant::now() < until {
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        if let Some(m) = target(&st, &conv_id) {
            put_cost(&st, m, usage.as_ref(), dollars);
        }
    });
}

fn put_cost(st: &AppState, mut m: Message, usage: Option<&Map<String, Value>>, dollars: f64) {
    if m.meta["engine"] == crate::claudecode::ENGINE {
        m.meta["cost_usd"] = json!(m.meta["cost_usd"].as_f64().unwrap_or(0.0) + dollars);
    } else if let Some(u) = usage {
        if !m.meta["subagent_usage"].is_object() {
            m.meta["subagent_usage"] = json!({});
        }
        if let Some(into) = m.meta["subagent_usage"].as_object_mut() {
            add_usage(into, u);
        }
    } else {
        // shortcut: Claude Code's dollars on an answer of the API engine (the conversation changed engines since) are
        // left out, as that answer's cost comes from its usage; add a cost field of its own if this ever matters
        return;
    }
    let _ = st.db.msg_update(&m.id, &m.content, &m.meta);
}

/// Token counts added up (and `speed`, which prices fast mode apart, kept), as a response's sub-agents' are.
fn add_usage(into: &mut Map<String, Value>, usage: &Map<String, Value>) {
    for (k, v) in usage {
        if let Some(n) = v.as_u64() {
            let prev = into.get(k).and_then(Value::as_u64).unwrap_or(0);
            into.insert(k.clone(), json!(prev + n));
        } else if v.is_string() {
            into.insert(k.clone(), v.clone());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::util::{new_id, now_ms};

    fn test_state() -> Arc<AppState> {
        let dir = std::env::temp_dir().join(format!("cr-btw-{}", new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        Arc::new(AppState::new(crate::db::Db::open_in_memory().unwrap(), dir.clone(), dir.join("mcp.json")))
    }

    /// A local Messages API: keeps each request's body and streams `answer` (text, or a tool call when it starts
    /// with "tool:").
    async fn api(answer: &'static str) -> (String, Arc<parking_lot::Mutex<Vec<Value>>>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        std::env::set_var("NO_PROXY", "127.0.0.1");
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let bodies = Arc::new(parking_lot::Mutex::new(vec![]));
        let kept = bodies.clone();
        tokio::spawn(async move {
            while let Ok((mut s, _)) = listener.accept().await {
                let kept = kept.clone();
                tokio::spawn(async move {
                    let mut buf = vec![];
                    let mut chunk = [0u8; 16384];
                    let body = loop {
                        let Ok(k) = s.read(&mut chunk).await else { return };
                        buf.extend_from_slice(&chunk[..k]);
                        let Some(h) = buf.windows(4).position(|w| w == b"\r\n\r\n").map(|i| i + 4) else { continue };
                        let head = String::from_utf8_lossy(&buf[..h]).to_ascii_lowercase();
                        let len = head.lines().find_map(|l| l.strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap_or(0))).unwrap_or(0);
                        if buf.len() >= h + len || k == 0 {
                            break serde_json::from_slice::<Value>(&buf[h..]).unwrap_or_default();
                        }
                    };
                    kept.lock().push(body);
                    let block = match answer.strip_prefix("tool:") {
                        Some(name) => json!({"type": "tool_use", "id": "toolu_1", "name": name, "input": {}}),
                        None => json!({"type": "text", "text": ""}),
                    };
                    let mut events = vec![
                        json!({"type": "message_start", "message": {"id": "msg_btw", "type": "message", "role": "assistant", "model": "claude-opus-5-5", "content": [], "usage": {"input_tokens": 12, "cache_read_input_tokens": 900, "output_tokens": 1}}}),
                        json!({"type": "content_block_start", "index": 0, "content_block": block}),
                    ];
                    if !answer.starts_with("tool:") {
                        events.push(json!({"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": answer}}));
                    }
                    events.push(json!({"type": "content_block_stop", "index": 0}));
                    events.push(json!({"type": "message_delta", "delta": {"stop_reason": "end_turn"}, "usage": {"output_tokens": 30}}));
                    events.push(json!({"type": "message_stop"}));
                    let _ = s.write_all(b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ntransfer-encoding: chunked\r\nconnection: close\r\n\r\n").await;
                    for ev in &events {
                        let data = format!("event: {}\ndata: {ev}\n\n", ev["type"].as_str().unwrap_or(""));
                        let _ = s.write_all(format!("{:x}\r\n{data}\r\n", data.len()).as_bytes()).await;
                    }
                    let _ = s.write_all(b"0\r\n\r\n").await;
                    let _ = s.flush().await;
                });
            }
        });
        (format!("http://{addr}"), bodies)
    }

    /// A chat on the API engine with one exchange, pointed at `base`.
    fn chat(st: &AppState, base: String) -> Conversation {
        *st.api_key.write() = Some("sk-ant-test".into());
        st.settings.write().base_url = base;
        let conv = st.db.conv_create("chat", "claude-opus-5-5", None, None, &json!({})).unwrap();
        let mut parent = None;
        for (role, text, meta) in [("user", "Plan a trip to Izmir", json!({})), ("assistant", "Here is a 3-day plan.", json!({"model": "claude-opus-5-5", "stop_reason": "end_turn", "usage": {"input_tokens": 100, "output_tokens": 50}}))] {
            let m = Message { id: new_id(), conversation_id: conv.id.clone(), parent_id: parent.clone(), role: role.into(), content: json!([{"type": "text", "text": text}]), meta, created_at: now_ms() };
            st.db.msg_insert(&m).unwrap();
            st.db.conv_set_leaf(&conv.id, Some(&m.id)).unwrap();
            parent = Some(m.id);
        }
        st.db.conv_get(&conv.id).unwrap()
    }

    #[tokio::test]
    async fn the_api_engine_sends_the_stored_conversation_then_the_question_and_stores_only_its_cost() {
        let st = test_state();
        let (base, bodies) = api("Day 2 is the old town.").await;
        let conv = chat(&st, base);
        let before = st.db.path_to(conv.current_leaf.as_deref().unwrap()).unwrap();
        let app = tauri::test::mock_app();
        let earlier = vec![Exchange { question: "How many days?".into(), response: "Three.".into() }];
        let got = ask(app.handle(), &st, &conv.id, "q1", "  what is on day 2?  ", earlier).await.unwrap();
        assert_eq!(got["text"], "Day 2 is the old town.");
        assert_eq!(got["synthetic"], false);
        assert!(got["html"].as_str().unwrap().contains("old town"));

        // the stored conversation as a turn sends it, the earlier side exchange, then the question with the reminder
        let body = bodies.lock()[0].clone();
        assert_eq!(body["model"], "claude-opus-5-5");
        let msgs = body["messages"].as_array().unwrap();
        let said: Vec<(String, String)> = msgs.iter().map(|m| (m["role"].as_str().unwrap().to_string(), m["content"].as_array().unwrap().iter().filter_map(|b| b["text"].as_str()).collect::<Vec<_>>().join("|"))).collect();
        assert_eq!(said[..4], [
            ("user".to_string(), "Plan a trip to Izmir".to_string()),
            ("assistant".into(), "Here is a 3-day plan.".into()),
            ("user".into(), "How many days?".into()),
            ("assistant".into(), "Three.".into()),
        ]);
        assert_eq!(said.len(), 5);
        let last = msgs[4]["content"].as_array().unwrap();
        assert_eq!(last.len(), 2);
        assert!(last[0]["text"].as_str().unwrap().starts_with("<system-reminder>This is a side question from the user."));
        assert!(last[0]["text"].as_str().unwrap().contains("You have NO tools available"));
        assert_eq!(last[1]["text"], "what is on day 2?");
        // the cache is never written past the conversation (where it is marked: the_request_keeps_the_turns_tools…)
        assert!(body.get("cache_control").is_none());
        assert!(msgs[4]["content"].as_array().unwrap().iter().all(|b| b.get("cache_control").is_none()));

        // nothing of it in the conversation: the same rows, the same leaf; its usage is on the last answer
        let leaf = st.db.conv_get(&conv.id).unwrap().current_leaf.unwrap();
        let after = st.db.path_to(&leaf).unwrap();
        assert_eq!(after.len(), before.len());
        for (a, b) in after.iter().zip(&before) {
            assert_eq!((&a.id, &a.content), (&b.id, &b.content));
        }
        assert_eq!(after[1].meta["usage"], before[1].meta["usage"]);
        assert_eq!(after[1].meta["subagent_usage"], json!({"input_tokens": 12, "cache_read_input_tokens": 900, "output_tokens": 30}));
        assert!(!ASKED.lock().contains_key("q1"));
    }

    #[tokio::test]
    async fn a_tool_call_runs_nothing_and_is_said() {
        let st = test_state();
        let (base, _) = api("tool:web_fetch").await;
        let conv = chat(&st, base);
        let app = tauri::test::mock_app();
        let got = ask(app.handle(), &st, &conv.id, "q2", "check the weather there", vec![]).await.unwrap();
        assert_eq!(got["text"], "(The model tried to call web_fetch instead of answering directly. Try rephrasing or ask in the main conversation.)");
        assert_eq!(got["synthetic"], true);
        assert_eq!(st.db.path_to(&conv.current_leaf.unwrap()).unwrap().len(), 2);
    }

    #[tokio::test]
    async fn refused_without_a_conversation_or_a_question() {
        let st = test_state();
        let app = tauri::test::mock_app();
        let conv = st.db.conv_create("chat", "claude-opus-5-5", None, None, &json!({})).unwrap();
        let e = ask(app.handle(), &st, &conv.id, "q3", "anything?", vec![]).await.unwrap_err();
        assert_eq!(e.kind(), "btw_no_conversation");
        let e = ask(app.handle(), &st, &conv.id, "q4", "   ", vec![]).await.unwrap_err();
        assert_eq!(e.kind(), "btw_empty");
    }

    #[test]
    fn the_request_keeps_the_turns_tools_but_switches_off_those_the_api_runs() {
        let msgs = json!([{"role": "user", "content": [{"type": "text", "text": "go"}]}, {"role": "assistant", "content": [{"type": "thinking", "thinking": "x", "signature": "s"}, {"type": "tool_use", "id": "t", "name": "Read", "input": {}}]}, {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t", "content": "ok"}]}]);
        let tools = json!([{"name": "Read", "description": "d", "input_schema": {"type": "object"}}]);
        // mid-turn: the question joins the last message (a tool's result), after the cache's mark
        let mut body = json!({"model": "m", "messages": msgs, "tools": tools, "cache_control": {"type": "ephemeral"}});
        shape(&mut body, &[], "why?");
        assert_eq!(body["tools"], tools);
        assert!(body.get("tool_choice").is_none());
        let last = body["messages"][2]["content"].as_array().unwrap();
        assert_eq!(body["messages"].as_array().unwrap().len(), 3);
        assert_eq!((last[0]["type"].as_str(), last[0]["cache_control"]["type"].as_str()), (Some("tool_result"), Some("ephemeral")));
        assert_eq!(last[2]["text"], "why?");
        // web search on: switched off for the side question
        let mut body = json!({"model": "m", "messages": [{"role": "assistant", "content": [{"type": "text", "text": "hi"}]}], "tools": [{"type": "web_search_20250305", "name": "web_search"}]});
        shape(&mut body, &[], "and?");
        assert_eq!(body["tool_choice"], json!({"type": "none"}));
        assert!(body["messages"][0]["content"][0].get("cache_control").is_none(), "no cache asked for: none marked");
    }

    #[test]
    fn a_cut_answer_says_so() {
        let blocks = [json!({"type": "text", "text": "It is"})];
        assert_eq!(answer_of(&blocks, Some("max_tokens")).unwrap().0, format!("It is\n\n{CUT_NOTE}"));
        assert_eq!(answer_of(&blocks, Some("end_turn")).unwrap(), ("It is".to_string(), false));
        assert_eq!(answer_of(&[], Some("end_turn")).unwrap_err().kind(), "btw_no_answer");
    }

    #[test]
    fn a_cost_goes_on_the_last_settled_answer() {
        let st = test_state();
        let conv = chat(&st, String::new());
        let u = |n: u64| json!({"input_tokens": n, "output_tokens": 1, "speed": "fast"}).as_object().unwrap().clone();
        add_cost(&st, &conv.id, Some(&u(10)), 0.1);
        add_cost(&st, &conv.id, Some(&u(5)), 0.1);
        let path = st.db.path_to(&conv.current_leaf.clone().unwrap()).unwrap();
        assert_eq!(path[1].meta["subagent_usage"], json!({"input_tokens": 15, "output_tokens": 2, "speed": "fast"}));
        // on an answer of Claude Code's: the dollars it reports
        let mut m = path[1].clone();
        m.meta = json!({"engine": crate::claudecode::ENGINE, "cost_usd": 0.25});
        st.db.msg_update(&m.id, &m.content, &m.meta).unwrap();
        add_cost(&st, &conv.id, None, 0.5);
        assert_eq!(st.db.msg_get(&m.id).unwrap().meta["cost_usd"], 0.75);
        // while a turn writes the reply, not on it
        st.runs.lock().insert(conv.id.clone(), CancellationToken::new());
        let writing = Message { id: new_id(), conversation_id: conv.id.clone(), parent_id: Some(m.id.clone()), role: "assistant".into(), content: json!([]), meta: json!({"engine": crate::claudecode::ENGINE}), created_at: now_ms() };
        st.db.msg_insert(&writing).unwrap();
        st.db.conv_set_leaf(&conv.id, Some(&writing.id)).unwrap();
        add_cost(&st, &conv.id, None, 0.25);
        assert_eq!(st.db.msg_get(&m.id).unwrap().meta["cost_usd"], 1.0);
        assert!(st.db.msg_get(&writing.id).unwrap().meta.get("cost_usd").is_none());
    }
}

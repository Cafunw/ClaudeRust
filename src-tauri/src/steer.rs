//! Messages sent to a turn while it runs (Enter in the composer while Claude works): stored once the agent takes
//! them. The API engine's loop takes them before its next request to the model (engine.rs), the account engine
//! hands them to its CLI at once and stores each when the CLI says it started on it (claudecode.rs). A turn that
//! ends while one waits goes on with it as the next turn; those a turn never took (a Stop, a failure) go back to
//! the composer (`steer-returned`), so none is lost or sent twice.
use crate::db::Message;
use parking_lot::Mutex;
use serde_json::json;
use std::collections::HashMap;
use std::sync::LazyLock;
use tauri::{AppHandle, Emitter, Runtime};

struct Inbox {
    msgs: Vec<Message>,
    /// why a message can't go to the turn now (it is queued instead): "cli_old", "busy"
    why_not: Option<&'static str>,
}

static OPEN: LazyLock<Mutex<HashMap<String, Inbox>>> = LazyLock::new(Default::default);

/// The turn of `conv_id` takes messages from now on, until the guard is dropped; `why_not` while it can't yet.
pub fn open<R: Runtime>(app: &AppHandle<R>, conv_id: &str, why_not: Option<&'static str>) -> Guard<R> {
    OPEN.lock().insert(conv_id.to_string(), Inbox { msgs: vec![], why_not });
    Guard { app: app.clone(), conv_id: conv_id.to_string(), held: vec![] }
}

pub fn set_why_not(conv_id: &str, why_not: Option<&'static str>) {
    if let Some(b) = OPEN.lock().get_mut(conv_id) {
        b.why_not = why_not;
    }
}

/// Hand `m` to the running turn of `conv_id`, or say why it can't take it now ("idle": no turn that takes
/// messages runs).
pub fn push(conv_id: &str, m: Message) -> Result<(), &'static str> {
    match OPEN.lock().get_mut(conv_id) {
        None => Err("idle"),
        Some(b) => match b.why_not {
            Some(r) => Err(r),
            None => {
                b.msgs.push(m);
                Ok(())
            }
        },
    }
}

/// The messages waiting for the turn of `conv_id`, in the order they were sent.
pub fn take(conv_id: &str) -> Vec<Message> {
    OPEN.lock().get_mut(conv_id).map(|b| std::mem::take(&mut b.msgs)).unwrap_or_default()
}

/// Whether messages wait for the turn of `conv_id`.
pub fn waiting(conv_id: &str) -> bool {
    OPEN.lock().get(conv_id).is_some_and(|b| !b.msgs.is_empty())
}

/// The turn ends unless a message waits for it: false (and it takes messages still) when one does.
pub fn end_unless_waiting(conv_id: &str) -> bool {
    let mut open = OPEN.lock();
    if open.get(conv_id).is_some_and(|b| !b.msgs.is_empty()) {
        return false;
    }
    open.remove(conv_id);
    true
}

/// While a turn takes messages; dropped, it takes none any more and hands back those it never took.
pub struct Guard<R: Runtime> {
    app: AppHandle<R>,
    conv_id: String,
    /// messages the turn holds without having stored them (written to a CLI that hasn't started on them)
    pub held: Vec<Message>,
}

impl<R: Runtime> Drop for Guard<R> {
    fn drop(&mut self) {
        let left = OPEN.lock().remove(&self.conv_id).map(|b| b.msgs).unwrap_or_default();
        let ids: Vec<String> = self.held.drain(..).chain(left).map(|m| m.id).collect();
        if !ids.is_empty() {
            let _ = self.app.emit("steer-returned", json!({"conversation_id": self.conv_id, "ids": ids}));
        }
    }
}

/// Store `m`, which the turn took, after `parent` (the last row the turn stored); its attachments (their staged
/// ids in `meta.staged`, kept until now so a message handed back still has them) are used up. `meta.typed` is
/// what the person typed, for search.
pub fn store(st: &crate::state::AppState, conv_id: &str, mut m: Message, parent: &str) -> crate::error::AppResult<Message> {
    let (staged, typed) = match m.meta.as_object_mut() {
        Some(o) => (o.remove("staged").unwrap_or_default(), o.remove("typed").unwrap_or_default()),
        None => Default::default(),
    };
    m.parent_id = Some(parent.to_string());
    m.created_at = crate::util::now_ms();
    st.db.msg_insert(&m)?;
    st.db.conv_set_leaf(conv_id, Some(&m.id))?;
    let _ = st.db.fts_index(conv_id, &m.id, typed.as_str().unwrap_or_default());
    let mut kept = st.staged.lock();
    for id in staged.as_array().into_iter().flatten().filter_map(|v| v.as_str()) {
        kept.remove(id);
    }
    Ok(m)
}

/// Tell the window that the turn of `conv_id` took message `id` (it is stored now).
pub fn taken<R: Runtime>(app: &AppHandle<R>, conv_id: &str, id: &str) {
    let _ = app.emit("steer-taken", json!({"conversation_id": conv_id, "message_id": id}));
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::Listener;

    fn msg(id: &str) -> Message {
        Message { id: id.into(), conversation_id: "c".into(), parent_id: None, role: "user".into(), content: json!([]), meta: json!({}), created_at: 0 }
    }

    #[test]
    fn a_turn_takes_messages_while_it_runs_once_each_and_hands_back_those_it_never_took() {
        let app = tauri::test::mock_app();
        let back = std::sync::Arc::new(Mutex::new(vec![]));
        let sink = back.clone();
        app.listen_any("steer-returned", move |e| sink.lock().push(serde_json::from_str::<serde_json::Value>(e.payload()).unwrap()));
        let conv = "steer-test-conv";
        assert_eq!(push(conv, msg("a")), Err("idle"), "no turn runs");
        let mut g = open(app.handle(), conv, Some("cli_old"));
        assert_eq!(push(conv, msg("a")), Err("cli_old"), "not yet: it is queued instead");
        set_why_not(conv, None);
        push(conv, msg("a")).unwrap();
        push(conv, msg("b")).unwrap();
        assert!(waiting(conv));
        assert!(!end_unless_waiting(conv), "a turn that ends with one waiting goes on with it");
        assert_eq!(take(conv).iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["a", "b"]);
        assert!(take(conv).is_empty(), "each is taken once");
        assert!(end_unless_waiting(conv));
        assert_eq!(push(conv, msg("c")), Err("idle"), "a turn that ended takes none");
        drop(g);
        assert!(back.lock().is_empty(), "it took them all");
        // stopped with one waiting and one written to its CLI but never started on: both go back
        g = open(app.handle(), conv, None);
        push(conv, msg("d")).unwrap();
        g.held.push(msg("e"));
        drop(g);
        assert_eq!(*back.lock(), vec![json!({"conversation_id": conv, "ids": ["e", "d"]})]);
        assert_eq!(push(conv, msg("f")), Err("idle"));
    }

    #[test]
    fn a_message_taken_is_stored_after_the_last_row_and_its_attachments_are_used_up() {
        let dir = std::env::temp_dir().join(format!("cr-steer-{}", crate::util::new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        let st = crate::state::AppState::new(crate::db::Db::open_in_memory().unwrap(), dir.clone(), dir.join("mcp.json"));
        let conv = st.db.conv_create("chat", "claude-opus-5-5", None, None, &json!({})).unwrap();
        let first = Message { conversation_id: conv.id.clone(), content: json!([{"type": "text", "text": "hi"}]), ..msg(&crate::util::new_id()) };
        st.db.msg_insert(&first).unwrap();
        let mut m = msg(&crate::util::new_id());
        m.conversation_id = conv.id.clone();
        m.content = json!([{"type": "text", "text": "and this too"}]);
        m.meta = json!({"attachments": [], "staged": ["s1"], "typed": "and this too"});
        let stored = store(&st, &conv.id, m, &first.id).unwrap();
        let row = st.db.msg_get(&stored.id).unwrap();
        assert_eq!(row.parent_id.as_deref(), Some(first.id.as_str()));
        assert_eq!(row.meta, json!({"attachments": []}), "what was kept for it until now isn't stored");
        assert_eq!(st.db.conv_get(&conv.id).unwrap().current_leaf.as_deref(), Some(stored.id.as_str()));
        let _ = std::fs::remove_dir_all(dir);
    }
}

//! The agent's own task list, from either engine's task tools, in one shape.
//!
//! The API engine's agent keeps it with TodoWrite (codetools.rs), which sends the whole list each time; the
//! installed Claude Code CLI (2.1.326) with TaskCreate, which adds one task (its id comes back in the result:
//! "Task #3 created successfully: …"), and TaskUpdate, which changes one by id or drops it with status
//! "deleted" (TodoWrite only when its tasks are off). Both are read from the branch's messages, as the CLI
//! rebuilds its own list from a transcript, so a reload, a restart, a compaction (whose messages stay in the
//! branch) and another branch each show the list as it stood there.

use crate::db::Message;
use serde_json::{json, Value};

const STATUSES: [&str; 3] = ["pending", "in_progress", "completed"];

struct Task {
    /// the id the CLI gave it; none for TodoWrite's, or until its TaskCreate's result names it
    id: Option<String>,
    /// the TaskCreate call that made it
    call: String,
    content: String,
    active: String,
    status: String,
}

/// The first string of `input`'s `keys` that has text (the CLI takes these aliases too).
fn field(input: &Value, keys: &[&str]) -> Option<String> {
    keys.iter().filter_map(|k| input[*k].as_str()).map(str::trim).find(|s| !s.is_empty()).map(String::from)
}

fn result_text(b: &Value) -> String {
    match &b["content"] {
        Value::String(s) => s.clone(),
        Value::Array(a) => a.iter().filter_map(|c| c["text"].as_str()).collect(),
        _ => String::new(),
    }
}

/// The task list at the end of `path`: `[{id, content, activeForm, status}]` in order, each status pending,
/// in_progress or completed (any other, such as cancelled, is dropped). A TaskCreate after every task was
/// completed starts a new list, as the CLI resets a finished one; a finished list also leaves with the next
/// message of the person's. Null when there is no list.
pub fn of(path: &[Message]) -> Value {
    let mut tasks: Vec<Task> = vec![];
    let finished = |tasks: &[Task]| !tasks.is_empty() && tasks.iter().all(|t| t.status == "completed");
    for m in path {
        let blocks = m.content.as_array().map(Vec::as_slice).unwrap_or_default();
        // the person's message (not the tools' results going back): a finished list leaves with it
        if m.role == "user" && !blocks.iter().any(|b| b["type"] == "tool_result") && finished(&tasks) {
            tasks.clear();
        }
        for b in blocks {
            let input = &b["input"];
            match (b["type"].as_str(), b["name"].as_str()) {
                (Some("tool_use"), Some("TodoWrite")) => {
                    let Some(list) = input["todos"].as_array() else { continue };
                    tasks = list
                        .iter()
                        .filter_map(|t| {
                            let content = field(t, &["content"])?;
                            let status = t["status"].as_str().filter(|s| STATUSES.contains(s))?;
                            Some(Task { id: None, call: String::new(), active: field(t, &["activeForm"]).unwrap_or_else(|| content.clone()), content, status: status.into() })
                        })
                        .collect();
                }
                (Some("tool_use"), Some("TaskCreate")) => {
                    let Some(content) = field(input, &["subject", "title", "name"]) else { continue };
                    if finished(&tasks) {
                        tasks.clear();
                    }
                    let active = field(input, &["activeForm", "active_form"]).unwrap_or_else(|| content.clone());
                    tasks.push(Task { id: None, call: b["id"].as_str().unwrap_or("").into(), content, active, status: "pending".into() });
                }
                (Some("tool_use"), Some("TaskUpdate")) => {
                    // an id no task has (a list the CLI reset, one never made here): nothing to invent
                    let Some(id) = field(input, &["taskId", "id", "task_id"]) else { continue };
                    let Some(i) = tasks.iter().position(|t| t.id.as_deref() == Some(id.as_str())) else { continue };
                    match input["status"].as_str() {
                        Some("deleted") => {
                            tasks.remove(i);
                            continue;
                        }
                        Some(s) if STATUSES.contains(&s) => tasks[i].status = s.into(),
                        _ => {}
                    }
                    if let Some(c) = field(input, &["subject", "title", "name"]) {
                        tasks[i].content = c;
                    }
                    if let Some(a) = field(input, &["activeForm", "active_form"]) {
                        tasks[i].active = a;
                    }
                }
                (Some("tool_result"), _) => {
                    let call = b["tool_use_id"].as_str().unwrap_or("");
                    let Some(i) = tasks.iter().position(|t| t.id.is_none() && !t.call.is_empty() && t.call == call) else { continue };
                    if b["is_error"] == true {
                        tasks.remove(i);
                        continue;
                    }
                    let text = result_text(b);
                    let Some(id) = text.strip_prefix("Task #").and_then(|r| r.split_once(' ')).filter(|(_, rest)| rest.starts_with("created successfully")).map(|(id, _)| id.to_string()) else { continue };
                    // a task of an earlier CLI session that had the same id is gone: this one is the CLI's now
                    if let Some(old) = tasks.iter().position(|t| t.id.as_deref() == Some(id.as_str())) {
                        tasks.remove(old);
                    }
                    if let Some(t) = tasks.iter_mut().find(|t| t.call == call) {
                        t.id = Some(id);
                    }
                }
                _ => {}
            }
        }
    }
    if tasks.is_empty() {
        return Value::Null;
    }
    Value::Array(tasks.into_iter().map(|t| json!({"id": t.id, "content": t.content, "activeForm": t.active, "status": t.status})).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn m(role: &str, content: Value) -> Message {
        Message { id: String::new(), conversation_id: "c".into(), parent_id: None, role: role.into(), content, meta: json!({}), created_at: 0 }
    }
    fn create(id: &str, subject: &str) -> Value {
        json!({"type": "tool_use", "id": id, "name": "TaskCreate", "input": {"subject": subject, "description": "d"}})
    }
    fn created(call: &str, n: &str, subject: &str) -> Value {
        json!({"type": "tool_result", "tool_use_id": call, "content": format!("Task #{n} created successfully: {subject}")})
    }
    fn update(input: Value) -> Value {
        json!({"type": "tool_use", "id": "u", "name": "TaskUpdate", "input": input})
    }
    fn todo(list: Value) -> Value {
        json!({"type": "tool_use", "id": "t", "name": "TodoWrite", "input": {"todos": list}})
    }
    /// [content, status] of each task.
    fn seen(v: &Value) -> Vec<(String, String)> {
        v.as_array().into_iter().flatten().map(|t| (t["content"].as_str().unwrap().into(), t["status"].as_str().unwrap().into())).collect()
    }
    fn pairs(list: &[(&str, &str)]) -> Vec<(String, String)> {
        list.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect()
    }

    #[test]
    fn todowrite_replaces_the_whole_list() {
        let path = vec![
            m("user", json!([{"type": "text", "text": "do it"}])),
            m("assistant", json!([todo(json!([{"content": "Read", "status": "in_progress", "activeForm": "Reading"}, {"content": "Write", "status": "pending"}]))])),
            m("user", json!([{"type": "tool_result", "tool_use_id": "t", "content": "ok"}])),
            m("assistant", json!([todo(json!([{"content": "Read", "status": "completed"}, {"content": "Test", "status": "in_progress"}, {"content": "Old", "status": "cancelled"}]))])),
        ];
        let first = of(&path[..2]);
        assert_eq!(seen(&first), pairs(&[("Read", "in_progress"), ("Write", "pending")]));
        assert_eq!(first[0]["activeForm"], "Reading");
        // with no activeForm, its content; no id
        assert_eq!(first[1]["activeForm"], "Write");
        assert!(first[1]["id"].is_null());
        // the second call replaces it; a cancelled task is dropped
        assert_eq!(seen(&of(&path)), pairs(&[("Read", "completed"), ("Test", "in_progress")]));
        assert!(of(&path[..1]).is_null(), "no list: none is invented");
    }

    #[test]
    fn tasks_are_created_then_updated_by_id_and_removed() {
        let path = vec![
            m("user", json!([{"type": "text", "text": "build it"}])),
            m("assistant", json!([create("c1", "Inspect"), create("c2", "Write libs"), create("c3", "Test")])),
            m("user", json!([created("c1", "1", "Inspect"), created("c2", "2", "Write libs"), created("c3", "3", "Test")])),
            m("assistant", json!([update(json!({"taskId": "1", "status": "completed"})), update(json!({"task_id": "2", "status": "in_progress", "active_form": "Writing libs"}))])),
            m("assistant", json!([update(json!({"taskId": "3", "status": "deleted"})), update(json!({"taskId": "9", "status": "completed"}))])),
        ];
        // created, in the order of the calls, before their results came back
        assert_eq!(seen(&of(&path[..2])), pairs(&[("Inspect", "pending"), ("Write libs", "pending"), ("Test", "pending")]));
        let v = of(&path[..4]);
        assert_eq!(seen(&v), pairs(&[("Inspect", "completed"), ("Write libs", "in_progress"), ("Test", "pending")]));
        assert_eq!((v[1]["id"].as_str(), v[1]["activeForm"].as_str()), (Some("2"), Some("Writing libs")));
        // deleted is dropped; an id no task has changes nothing
        assert_eq!(seen(&of(&path)), pairs(&[("Inspect", "completed"), ("Write libs", "in_progress")]));
    }

    #[test]
    fn a_failed_create_is_dropped_and_an_unknown_update_ignored() {
        let path = vec![
            m("assistant", json!([create("c1", "One"), create("c2", "Two"), update(json!({"taskId": "1", "status": "in_progress"}))])),
            m("user", json!([created("c1", "1", "One"), {"type": "tool_result", "tool_use_id": "c2", "content": "blank subject", "is_error": true}])),
        ];
        // the update came before task 1 had its id: nothing to update yet
        assert_eq!(seen(&of(&path)), pairs(&[("One", "pending")]));
    }

    #[test]
    fn a_finished_list_leaves_with_the_next_list_or_message() {
        let done = vec![
            m("assistant", json!([create("c1", "One"), create("c2", "Two")])),
            m("user", json!([created("c1", "1", "One"), created("c2", "2", "Two")])),
            m("assistant", json!([update(json!({"taskId": "1", "status": "completed"})), update(json!({"taskId": "2", "status": "completed"}))])),
            m("user", json!([{"type": "tool_result", "tool_use_id": "u", "content": "Updated task #2 status"}])),
        ];
        // the tools' results don't end it: it shows, all done
        assert_eq!(seen(&of(&done)), pairs(&[("One", "completed"), ("Two", "completed")]));
        // a new create starts a new list (the CLI goes on with its ids)
        let mut next = done.iter().map(|x| m(&x.role, x.content.clone())).collect::<Vec<_>>();
        next.push(m("assistant", json!([create("c3", "Three")])));
        next.push(m("user", json!([created("c3", "3", "Three")])));
        assert_eq!(seen(&of(&next)), pairs(&[("Three", "pending")]));
        // the person's next message: gone
        let mut said = done.iter().map(|x| m(&x.role, x.content.clone())).collect::<Vec<_>>();
        said.push(m("user", json!([{"type": "text", "text": "thanks"}])));
        assert!(of(&said).is_null());
        // an unfinished list stays through it
        let mut open = done[..2].iter().map(|x| m(&x.role, x.content.clone())).collect::<Vec<_>>();
        open.push(m("user", json!([{"type": "text", "text": "go on"}])));
        assert_eq!(seen(&of(&open)), pairs(&[("One", "pending"), ("Two", "pending")]));
    }

    #[test]
    fn a_new_cli_session_reusing_an_id_replaces_the_old_task() {
        let path = vec![
            m("assistant", json!([create("c1", "Old")])),
            m("user", json!([created("c1", "1", "Old")])),
            m("assistant", json!([create("c2", "New")])),
            m("user", json!([created("c2", "1", "New")])),
            m("assistant", json!([update(json!({"taskId": "1", "status": "in_progress", "subject": "New, renamed"}))])),
        ];
        assert_eq!(seen(&of(&path)), pairs(&[("New, renamed", "in_progress")]));
    }

    #[test]
    fn create_takes_the_cli_s_aliases() {
        let path = vec![
            m("assistant", json!([{"type": "tool_use", "id": "c1", "name": "TaskCreate", "input": {"title": "Aliased", "active_form": "Aliasing"}}])),
            m("user", json!([{"type": "tool_result", "tool_use_id": "c1", "content": [{"type": "text", "text": "Task #4 created successfully: Aliased"}]}])),
        ];
        let v = of(&path);
        assert_eq!((v[0]["content"].as_str(), v[0]["activeForm"].as_str(), v[0]["id"].as_str()), (Some("Aliased"), Some("Aliasing"), Some("4")));
    }
}

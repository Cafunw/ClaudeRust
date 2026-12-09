//! The skill library: a curated list of public skills shipped in the binary (skill_library.json), never fetched when it
//! is only looked at. Each entry is one skill folder of a public repository at a fixed commit, every file with its size
//! and SHA-256 (anthropics/skills at c82f95b, read on 2026-12-08 and checked against git's own blob ids). A skill is
//! downloaded only when the person presses Add, or when Claude takes it under the session's permission mode: file by
//! file from that commit, each one checked against its listed size and hash, then packed into a .skill archive that
//! the usual trust prompt (skills::preview) shows and skills::install adds as a personal skill. A marker file in the
//! added folder says which entry and revision it is, so the list can say added, update or name taken.
//!
//! Claude reaches the library through `search_skills` and `take_skill`: the API engine offers them as its own tools,
//! the account engine as an SDK-hosted MCP server (`SERVER`), the way past_chats.rs offers its tools. A take returns
//! the skill's SKILL.md and file list (so it works at once on every engine, also where the CLI has no skills of its
//! own); one that adds a skill from the library asks through the permission card unless the mode is auto or
//! bypassPermissions, never adds what isn't listed, and never takes a skill the person turned off. (Claude Code 2.1.326
//! doesn't see a personal skill added while it runs, probed with a mock API: only `/reload-skills` or its next start
//! lists it. A code session's CLI starts anew each turn, so its own Skill tool lists the skill from the next turn on.)

use crate::codetools::Perm;
use crate::db::Conversation;
use crate::error::{AppError, AppResult};
use crate::mcp::McpTool;
use crate::settings::Settings;
use crate::skills::{self, Skill};
use crate::state::AppState;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio_util::sync::CancellationToken;

const LIST: &str = include_str!("skill_library.json");
pub const CATEGORIES: [&str; 4] = ["documents", "design", "development", "communication"];
/// The SDK-hosted server that carries the tools to the CLI (`mcp__skill_library__take_skill`).
pub const SERVER: &str = "skill_library";
pub const NAMES: [&str; 2] = ["search_skills", "take_skill"];
/// In the folder of a skill added from the library: {id, revision} of its entry.
const MARKER: &str = ".clauderust-library.json";
/// The most of SKILL.md, or of one of the skill's files, a take gives the model.
const MAX_TEXT_BYTES: u64 = 256 * 1024;
/// Words a search leaves out.
const STOP: [&str; 24] = ["the", "and", "for", "with", "to", "of", "in", "on", "an", "my", "me", "it", "is", "or", "by", "this", "that", "from", "use", "make", "need", "want", "help", "how"];

fn list() -> Vec<Value> {
    // debug builds only: a test can list skills on a local server
    #[cfg(debug_assertions)]
    if let Some(s) = std::env::var_os("CLAUDERUST_SKILL_LIBRARY").and_then(|p| std::fs::read_to_string(p).ok()) {
        return serde_json::from_str(&s).unwrap_or_default();
    }
    serde_json::from_str(LIST).unwrap_or_default()
}

fn by_id(id: &str) -> AppResult<Value> {
    list().into_iter().find(|e| e["id"] == id).ok_or_else(|| AppError::coded("sl_unknown", json!({"name": id}), format!("“{id}” isn't in the skill library.")))
}

/// Where library skills go: the person's own skills (a test: a project folder).
const PERSONAL: (&str, Option<&str>) = ("personal", None);

fn mine(place: (&str, Option<&str>)) -> Vec<Skill> {
    skills::list(place.1).into_iter().filter(|s| s.source == place.0).collect()
}

/// Entry `e` against `installed` (the skills where library skills go): "add" (none of its name), "added" (added
/// from it, this revision), "update" (from an older one) or "taken" (another skill has its name); and that skill.
fn state_of<'a>(e: &Value, installed: &'a [Skill]) -> (&'static str, Option<&'a Skill>) {
    let Some(s) = installed.iter().find(|s| e["name"] == s.name.as_str()) else { return ("add", None) };
    let m: Value = std::fs::read_to_string(Path::new(&s.path).join(MARKER)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    let state = match (m["id"] == e["id"], m["revision"] == e["revision"]) {
        (false, _) => "taken",
        (true, true) => "added",
        (true, false) => "update",
    };
    (state, Some(s))
}

/// The library as the Skills page shows it: each entry with the number of its `files` and their total `size`
/// instead of the list, its `state` (state_of) and, when a skill has its name, whether that one is `enabled`.
fn entries(library: Vec<Value>, installed: &[Skill]) -> Vec<Value> {
    library
        .into_iter()
        .map(|mut e| {
            let (state, s) = state_of(&e, installed);
            let files = e["files"].as_array().cloned().unwrap_or_default();
            e["size"] = json!(files.iter().filter_map(|f| f["size"].as_u64()).sum::<u64>());
            e["files"] = json!(files.len());
            e["state"] = json!(state);
            e["enabled"] = json!(s.map(|s| s.enabled));
            e
        })
        .collect()
}

// ------------------------------------------------------------------ download and add

/// Whether `url` may be downloaded: https, or (debug builds, for tests) http on this machine.
fn allowed(url: &str) -> bool {
    url::Url::parse(url).is_ok_and(|u| u.scheme() == "https" || (cfg!(debug_assertions) && u.scheme() == "http" && matches!(u.host_str(), Some("127.0.0.1" | "localhost"))))
}

/// A listed file's path: plain relative parts only.
fn safe_path(p: &str) -> bool {
    !p.is_empty() && p.split('/').all(|part| !part.is_empty() && part != "." && part != ".." && part.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '+')))
}

fn downloads(data_dir: &Path) -> PathBuf {
    data_dir.join("skill-library")
}

/// Download entry `e`'s files into a new folder in `root`, each checked against its listed size and SHA-256, and
/// pack them into one .skill archive there: its path. Nothing is left behind when a file fails.
async fn download(e: &Value, root: &Path, cancel: &CancellationToken) -> AppResult<PathBuf> {
    let base = e["base"].as_str().unwrap_or_default();
    if !allowed(base) || !base.ends_with('/') {
        return Err(AppError::coded("sl_not_https", Value::Null, format!("Only https downloads are allowed: {base}")));
    }
    let id = e["id"].as_str().unwrap_or_default();
    let dir = root.join(format!("{id}-{}", &crate::util::new_id()[..8]));
    std::fs::create_dir_all(&dir)?;
    let r = fetch_all(e, base, &dir, cancel).await;
    if r.is_err() {
        let _ = std::fs::remove_dir_all(&dir);
    }
    r
}

async fn fetch_all(e: &Value, base: &str, dir: &Path, cancel: &CancellationToken) -> AppResult<PathBuf> {
    // raw.githubusercontent.com serves a commit's files without redirects: none is followed
    let client = crate::mcp_oauth::download_client(reqwest::redirect::Policy::none(), base.starts_with("https://"))?;
    let path = dir.join(format!("{}.skill", e["id"].as_str().unwrap_or("skill")));
    let part = dir.join("part");
    let mut zip = zip::ZipWriter::new(std::fs::File::create(&path)?);
    let stored = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    for f in e["files"].as_array().into_iter().flatten() {
        let rel = f["path"].as_str().unwrap_or_default();
        let size = f["size"].as_u64().unwrap_or_default();
        if !safe_path(rel) {
            return Err(AppError::coded("sl_checksum", json!({"path": rel}), format!("The skill library lists a file it can't download: {rel}")));
        }
        let (n, sha) = crate::node_runtime::fetch_to(&client, &format!("{base}{rel}"), &part, size, cancel, &|_, _| {}).await?;
        if n != size || f["sha256"].as_str() != Some(sha.as_str()) {
            return Err(AppError::coded("sl_checksum", json!({"path": rel}), format!("{rel} doesn't have the size and SHA-256 the skill library lists ({n} bytes, {sha}); nothing was added.")));
        }
        zip.start_file(rel, stored).map_err(std::io::Error::other)?;
        std::io::copy(&mut std::fs::File::open(&part)?, &mut zip)?;
    }
    zip.finish().map_err(std::io::Error::other)?;
    let _ = std::fs::remove_file(&part);
    Ok(path)
}

/// The trust prompt's facts (skills::preview) for archive `zip`, downloaded for entry `e`: also its `path`, the
/// entry's facts, and whether it `update`s the version added before.
fn preview_of(e: &Value, zip: &Path, installed: &[Skill]) -> AppResult<Value> {
    let mut p = skills::preview(zip, PERSONAL.0, PERSONAL.1)?;
    if p["name"] != e["name"] {
        return Err(AppError::coded("sl_name", json!({"name": e["name"]}), format!("The downloaded skill is named “{}”, not “{}”.", p["name"].as_str().unwrap_or_default(), e["name"].as_str().unwrap_or_default())));
    }
    p["path"] = json!(zip.display().to_string());
    p["update"] = json!(state_of(e, installed).0 == "update");
    p["entry"] = json!({"id": e["id"], "name": e["name"], "author": e["author"], "license": e["license"], "revision": e["revision"], "repository": e["repository"], "homepage": e["homepage"]});
    Ok(p)
}

/// Download entry `e` and read it for the trust prompt; nothing is left when that fails.
async fn stage(data_dir: &Path, e: &Value) -> AppResult<Value> {
    let zip = download(e, &downloads(data_dir), &CancellationToken::new()).await?;
    let (e2, z) = (e.clone(), zip.clone());
    let r = crate::extensions::on_pool(move || preview_of(&e2, &z, &mine(PERSONAL))).await;
    if r.is_err() {
        discard(data_dir, &zip);
    }
    r
}

/// Delete the download folder of archive `zip` (only one in the library's downloads).
fn discard(data_dir: &Path, zip: &Path) {
    if let Some(dir) = zip.parent().filter(|d| d.parent() == Some(downloads(data_dir).as_path())) {
        let _ = std::fs::remove_dir_all(dir);
    }
}

/// Add archive `zip` (`sha256`, as previewed) downloaded for entry `e` to the skills of `place`: a new one, or an
/// update of the one added from an older revision; never over another skill of that name.
fn add(e: &Value, zip: &Path, sha256: &str, place: (&str, Option<&str>)) -> AppResult<Skill> {
    let installed = mine(place);
    let name = e["name"].as_str().unwrap_or_default();
    let s = match state_of(e, &installed) {
        ("add", _) => skills::install(zip, place.0, place.1, sha256)?,
        ("update", Some(old)) => {
            if std::fs::symlink_metadata(&old.path)?.file_type().is_symlink() {
                return Err(AppError::coded("sl_taken", json!({"name": name}), format!("{} is a link to a folder elsewhere; it isn't updated.", old.path)));
            }
            skills::install_as(zip, place.0, place.1, sha256, true)?
        }
        ("added", _) => return Err(AppError::coded("sl_added", json!({"name": name}), format!("“{name}” is already added."))),
        _ => return Err(AppError::coded("sl_taken", json!({"name": name}), format!("Another skill named “{name}” is already installed; remove it to add this one."))),
    };
    std::fs::write(Path::new(&s.path).join(MARKER), json!({"id": e["id"], "revision": e["revision"]}).to_string())?;
    Ok(s)
}

/// Remove the skill added from entry `e` (an older revision too) from `place`.
fn remove(e: &Value, place: (&str, Option<&str>)) -> AppResult<()> {
    let installed = mine(place);
    match state_of(e, &installed) {
        ("added" | "update", Some(s)) => skills::uninstall(&s.name, place.0, place.1),
        _ => Err(AppError::coded("sl_not_added", json!({"name": e["name"]}), format!("“{}” wasn't added from the skill library.", e["name"].as_str().unwrap_or_default()))),
    }
}

// ------------------------------------------------------------------ Claude's tools

pub fn definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "search_skills",
            "description": "Search the person's skills and the app's skill library for skills that fit what the task needs. A skill is a folder of instructions (SKILL.md), sometimes with scripts and reference files, for one kind of task: for example Word, Excel, PowerPoint or PDF files, design and generative art, MCP servers, web app testing, the Claude API, internal communications. Returns each match's name and description, whether it is installed (and turned on) and whether it is in the library. Use take_skill to use one.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "What the task needs, in a few words (for example \"fill a PDF form\", \"slide deck\")."},
                    "max_results": {"type": "integer", "description": "Maximum number of results (default 8, max 20)."}
                },
                "required": ["query"]
            }
        }),
        json!({
            "name": "take_skill",
            "description": "Take a skill for the task at hand: returns its instructions (SKILL.md) and the list of its files, to follow from then on. An installed skill that is turned on is returned as it is. A skill that is only in the skill library is first added to the person's skills (the person may be asked to allow it, and can turn it off or remove it later). A skill the person turned off can't be taken. With `file`, returns the text of one of an installed skill's files (a path relative to its folder, as the file list gives it).",
            "input_schema": {
                "type": "object",
                "properties": {
                    "name": {"type": "string", "description": "The skill's name, as search_skills gives it."},
                    "file": {"type": "string", "description": "Optional: one of the skill's files to read, relative to its folder (for example \"reference.md\")."}
                },
                "required": ["name"]
            }
        }),
    ]
}

/// The tools as the account engine's SDK-hosted server lists them (a take can change things).
pub fn mcp_tools() -> Vec<McpTool> {
    crate::mcp::app_tools(SERVER, definitions()).into_iter().map(|t| McpTool { read_only: t.name == "search_skills", ..t }).collect()
}

/// What a take does: use an installed skill, add a library one first, or refuse.
#[derive(Debug)]
enum Plan {
    Ready(Skill),
    Install(Value),
    Refused(String),
}

/// What taking skill `name` does, with `installed` (every skill there is) and `library`; `off`: the person turned
/// a skill of that name off; `claude_adds`: the setting that lets Claude add from the library.
fn plan(name: &str, installed: &[Skill], library: &[Value], off: bool, claude_adds: bool) -> Plan {
    let name = name.trim();
    let same: Vec<&Skill> = installed.iter().filter(|s| s.name == name).collect();
    if let Some(s) = same.iter().find(|s| s.enabled) {
        return Plan::Ready((*s).clone());
    }
    if off || !same.is_empty() {
        return Plan::Refused(format!("The person turned the skill “{name}” off, so it can't be used. Don't add it again; if it would help, tell them they can turn it on in Settings → Skills."));
    }
    let Some(e) = library.iter().find(|e| e["name"] == name) else {
        return Plan::Refused(format!("“{name}” is neither one of the person's skills nor in the skill library; search_skills lists what there is."));
    };
    if !claude_adds {
        return Plan::Refused(format!("“{name}” is in the skill library but not added, and the person turned off adding skills by Claude. If it would help, suggest they add it in Settings → Skills → Library."));
    }
    Plan::Install(e.clone())
}

fn project_of(conv: &Conversation) -> Option<&str> {
    conv.cwd.as_deref().filter(|_| conv.kind == "code")
}

fn plan_for(conv: &Conversation, settings: &Settings, input: &Value) -> Plan {
    let name = input["name"].as_str().unwrap_or_default().trim();
    let project = project_of(conv);
    plan(name, &skills::list(project), &list(), skills::turned_off(name, project), settings.claude_adds_skills)
}

/// Whether an add by Claude goes ahead without asking: the conversation's permission mode (a Code session's
/// default is the setting's; a chat has none, and asks) is auto or bypassPermissions, as for starting a session.
fn mode_allows(conv: &Conversation, settings: &Settings) -> bool {
    let fallback = if conv.kind == "code" { settings.code_permission_mode.as_str() } else { "default" };
    crate::sessions::permission(conv.options["permission_mode"].as_str().unwrap_or(fallback)) == Perm::Allow
}

/// The library entry a `name` call with `input` would add and must ask the person about first, or None.
pub fn asks(conv: &Conversation, settings: &Settings, name: &str, input: &Value) -> Option<Value> {
    if name != "take_skill" || mode_allows(conv, settings) {
        return None;
    }
    match plan_for(conv, settings, input) {
        Plan::Install(e) => Some(e),
        _ => None,
    }
}

/// Download entry `e` for the permission card: what the trust prompt shows (`path` and `sha256` included).
pub async fn prepare(st: &AppState, e: &Value) -> AppResult<Value> {
    stage(&st.data_dir, e).await
}

/// Adds the person allowed and not made yet: (conversation, entry id, archive, its sha256).
static APPROVED: parking_lot::Mutex<Vec<(String, String, PathBuf, String)>> = parking_lot::Mutex::new(Vec::new());

/// The person's answer to the card for `staged` (prepare's) in conversation `conv_id`: yes keeps the download for the
/// take that follows, no deletes it.
pub fn answered(st: &AppState, conv_id: &str, staged: &Value, yes: bool) {
    let zip = PathBuf::from(staged["path"].as_str().unwrap_or_default());
    if yes {
        let mut a = APPROVED.lock();
        a.push((conv_id.into(), staged["entry"]["id"].as_str().unwrap_or_default().into(), zip, staged["sha256"].as_str().unwrap_or_default().into()));
    } else {
        discard(&st.data_dir, &zip);
    }
}

fn approval(conv_id: &str, id: &str) -> Option<(PathBuf, String)> {
    let mut a = APPROVED.lock();
    let i = a.iter().position(|(c, e, ..)| c == conv_id && e == id)?;
    let (.., zip, sha) = a.remove(i);
    Some((zip, sha))
}

/// One of the two tools, called from conversation `conv`: its text, and whether it failed. A take that adds a skill
/// goes ahead only when the mode allows it or the person allowed it on the card (`answered`).
pub async fn run(st: &AppState, conv: &Conversation, name: &str, input: &Value) -> (String, bool) {
    let settings = st.settings.read().clone();
    if name == "search_skills" {
        let n = input["max_results"].as_u64().unwrap_or(8).clamp(1, 20) as usize;
        return (search(input["query"].as_str().unwrap_or_default(), n, &skills::list(project_of(conv)), &list(), settings.claude_adds_skills), false);
    }
    if name != "take_skill" {
        return (format!("Tool {name} is not available."), true);
    }
    let skill = input["name"].as_str().unwrap_or_default().trim();
    match plan_for(conv, &settings, input) {
        Plan::Refused(text) => (text, true),
        Plan::Ready(s) => match input["file"].as_str().map(str::trim).filter(|f| !f.is_empty()) {
            Some(f) => read_file(&s, f),
            None => (content(&s, false), false),
        },
        Plan::Install(e) => {
            let approved = approval(&conv.id, e["id"].as_str().unwrap_or_default());
            if approved.is_none() && !mode_allows(conv, &settings) {
                return (format!("Adding “{skill}” needs the person's yes first."), true);
            }
            match add_from_library(&st.data_dir, &e, approved).await {
                Ok(s) => (content(&s, true), false),
                Err(err) => (format!("“{skill}” couldn't be added from the skill library: {err}"), true),
            }
        }
    }
}

/// Add entry `e` as a personal skill from the download the person allowed, or a new one.
async fn add_from_library(data_dir: &Path, e: &Value, approved: Option<(PathBuf, String)>) -> AppResult<Skill> {
    let (zip, sha) = match approved {
        Some(x) => x,
        None => {
            let p = stage(data_dir, e).await?;
            (PathBuf::from(p["path"].as_str().unwrap_or_default()), p["sha256"].as_str().unwrap_or_default().to_string())
        }
    };
    let (e, z) = (e.clone(), zip.clone());
    let r = crate::extensions::on_pool(move || add(&e, &z, &sha, PERSONAL)).await;
    discard(data_dir, &zip);
    r
}

fn attr(s: &str) -> String {
    s.replace('&', "&amp;").replace('"', "&quot;").replace('<', "&lt;")
}

/// A search's row: name, description, the installed skill, the library entry.
type Row<'a> = (&'a str, String, Option<&'a Skill>, Option<&'a Value>);

/// What search_skills answers for `query`: the matching skills of `installed` and `library`, best first, at most `n`.
fn search(query: &str, n: usize, installed: &[Skill], library: &[Value], claude_adds: bool) -> String {
    let q = query.to_lowercase();
    let words: Vec<&str> = q.split(|c: char| !c.is_alphanumeric()).filter(|w| w.chars().count() >= 2 && !STOP.contains(w)).collect();
    let entry_of = |name: &str| library.iter().find(|e| e["name"] == name);
    let mut rows: Vec<Row> = installed.iter().map(|s| (s.name.as_str(), s.description.clone(), Some(s), entry_of(&s.name))).collect();
    for e in library.iter().filter(|e| !installed.iter().any(|s| e["name"] == s.name.as_str())) {
        rows.push((e["name"].as_str().unwrap_or_default(), e["about"].as_str().unwrap_or_default().to_string(), None, Some(e)));
    }
    let score = |(name, about, _, e): &Row| -> usize {
        let e = e.cloned().unwrap_or_default();
        let hay = format!("{about} {} {} {}", e["description"]["en"].as_str().unwrap_or_default(), e["description"]["tr"].as_str().unwrap_or_default(), e["category"].as_str().unwrap_or_default()).to_lowercase();
        let name = name.to_lowercase();
        words.iter().map(|w| if name.contains(w) { 3 } else { usize::from(hay.contains(w)) }).sum()
    };
    let mut found: Vec<(usize, &Row)> = rows.iter().map(|r| (score(r), r)).filter(|(s, _)| *s > 0 || words.is_empty()).collect();
    found.sort_by(|a, b| b.0.cmp(&a.0).then(a.1 .0.cmp(b.1 .0)));
    if found.is_empty() {
        return format!("No skill matched “{}”. Try other words, or go on without a skill.", query.trim());
    }
    let mut out = String::new();
    for (_, (name, about, s, e)) in found.iter().take(n) {
        let installed = match s {
            Some(s) => format!("installed=\"yes\" on=\"{}\" source=\"{}\"", if s.enabled { "yes" } else { "no" }, s.plugin.as_ref().map_or(s.source.clone(), |p| format!("plugin {p}"))),
            None => "installed=\"no\"".into(),
        };
        out.push_str(&format!("<skill name=\"{}\" {installed} library=\"{}\">{}</skill>\n", attr(name), if e.is_some() { "yes" } else { "no" }, crate::util::truncate_chars(about.trim(), 500)));
    }
    out.push_str(if !found.iter().take(n).any(|(_, r)| r.2.is_none()) {
        "Take one with take_skill."
    } else if claude_adds {
        "Take one with take_skill; one that is only in the library is added to the person's skills first (they may be asked)."
    } else {
        "Take an installed one with take_skill. The person turned off adding skills by Claude: suggest a library skill to them (Settings → Skills → Library) instead of taking it."
    });
    out
}

/// The files of skill folder `root`, relative and with their sizes (not the library's marker), at most 500.
fn files_of(root: &Path) -> Vec<String> {
    let mut out = vec![];
    let mut dirs = vec![root.to_path_buf()];
    while let Some(d) = dirs.pop() {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            let (p, Ok(m)) = (e.path(), e.metadata()) else { continue };
            if m.is_dir() {
                dirs.push(p);
            } else if e.file_name() != MARKER && out.len() < 500 {
                let rel = p.strip_prefix(root).map(|r| r.to_string_lossy().replace('\\', "/")).unwrap_or_default();
                out.push(format!("{rel} ({})", crate::util::human_size(m.len())));
            }
        }
    }
    out.sort();
    out
}

fn read_text(path: &Path) -> Option<String> {
    use std::io::Read;
    let mut buf = Vec::new();
    std::fs::File::open(path).ok()?.take(MAX_TEXT_BYTES).read_to_end(&mut buf).ok()?;
    String::from_utf8(buf).ok()
}

/// What a take returns: skill `s`'s SKILL.md and its files (`added_now`: Claude just added it from the library).
fn content(s: &Skill, added_now: bool) -> String {
    let root = Path::new(&s.path);
    let md = read_text(&root.join("SKILL.md")).unwrap_or_default();
    format!(
        "<skill name=\"{}\" folder=\"{}\"{}>\n{}\n</skill>\n<skill_files>\n{}\n</skill_files>\nFollow the skill's instructions for this task. Its paths are relative to its folder; read one of its files with take_skill (name and file) or your own file tools.",
        attr(&s.name),
        attr(&s.path),
        if added_now { " added_now=\"true\"" } else { "" },
        md.trim(),
        files_of(root).join("\n")
    )
}

/// The text of file `rel` of skill `s` (only inside its folder).
fn read_file(s: &Skill, rel: &str) -> (String, bool) {
    let root = Path::new(&s.path);
    let missing = || (format!("The skill “{}” has no file “{rel}”.", s.name), true);
    // the model may write either separator, and `\` is none on Linux and macOS: one form, checked and joined
    let rel = rel.replace('\\', "/");
    if rel.starts_with('/') || rel.split('/').any(|p| p == ".." || p.contains(':')) {
        return missing();
    }
    let (Ok(top), Ok(file)) = (root.canonicalize(), root.join(&rel).canonicalize()) else { return missing() };
    if !file.starts_with(&top) || !file.is_file() {
        return missing();
    }
    let len = file.metadata().map(|m| m.len()).unwrap_or_default();
    if len > MAX_TEXT_BYTES {
        return (format!("{rel} is {}: read parts of it with your file tools ({}).", crate::util::human_size(len), file.display()), true);
    }
    match read_text(&file) {
        Some(t) => (format!("<skill_file skill=\"{}\" path=\"{}\">\n{t}\n</skill_file>", attr(&s.name), attr(&rel)), false),
        None => (format!("{rel} isn't text ({}); use it from {} with your tools.", crate::util::human_size(len), file.display()), true),
    }
}

// ------------------------------------------------------------------ commands

/// The library for the Skills page (entries: see `entries`).
#[tauri::command]
pub async fn skill_library() -> AppResult<Vec<Value>> {
    crate::extensions::on_pool(|| Ok(entries(list(), &mine(PERSONAL)))).await
}

/// Download library skill `id` (the person pressed Add or Update): the trust prompt's facts, with `path`.
#[tauri::command]
pub async fn skill_library_download(state: tauri::State<'_, Arc<AppState>>, id: String) -> AppResult<Value> {
    stage(&state.data_dir, &by_id(&id)?).await
}

/// Add the skill `skill_library_download` left at `path` for `id`, as it was shown (`sha256`); the download goes.
#[tauri::command]
pub async fn skill_library_install(state: tauri::State<'_, Arc<AppState>>, id: String, path: String, sha256: String) -> AppResult<Skill> {
    let zip = PathBuf::from(&path);
    if zip.parent().and_then(Path::parent) != Some(downloads(&state.data_dir).as_path()) {
        return Err(AppError::coded("sl_not_downloaded", Value::Null, "Only a skill the library downloaded can be added this way."));
    }
    let e = by_id(&id)?;
    let z = zip.clone();
    let r = crate::extensions::on_pool(move || add(&e, &z, &sha256, PERSONAL)).await;
    discard(&state.data_dir, &zip);
    r
}

/// The person closed the trust prompt without adding: the download goes.
#[tauri::command]
pub async fn skill_library_discard(state: tauri::State<'_, Arc<AppState>>, path: String) -> AppResult<()> {
    discard(&state.data_dir, Path::new(&path));
    Ok(())
}

/// Remove the skill added from library entry `id`.
#[tauri::command]
pub async fn skill_library_remove(id: String) -> AppResult<()> {
    crate::extensions::on_pool(move || remove(&by_id(&id)?, PERSONAL)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    fn temp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("sl-{tag}-{}", crate::util::new_id()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn every_entry_is_complete_licensed_and_pinned_to_a_commit() {
        let list: Vec<Value> = serde_json::from_str(LIST).expect("valid JSON");
        assert!(list.len() >= 10, "{} entries", list.len());
        let mut ids = HashSet::new();
        for e in &list {
            let id = e["id"].as_str().unwrap_or_default();
            assert!(ids.insert(id) && e["name"] == id && safe_path(id) && !id.contains('/'), "{id}: id, unique and the skill's name");
            for k in ["author", "license", "repository", "homepage", "about"] {
                assert!(!e[k].as_str().unwrap_or_default().trim().is_empty(), "{id}: {k}");
            }
            // only skills under a licence that allows it are offered
            assert_eq!(e["license"], "Apache-2.0", "{id}");
            assert!(CATEGORIES.contains(&e["category"].as_str().unwrap_or_default()), "{id}: category");
            for lang in ["en", "tr"] {
                assert!(!e["description"][lang].as_str().unwrap_or_default().trim().is_empty(), "{id}: description.{lang}");
            }
            // a fixed commit of the repository, never a branch
            let rev = e["revision"].as_str().unwrap_or_default();
            assert!(rev.len() == 40 && rev.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()), "{id}: revision");
            let repo = e["repository"].as_str().unwrap().strip_prefix("https://github.com/").expect("a GitHub repository");
            assert!(e["base"].as_str().unwrap().starts_with(&format!("https://raw.githubusercontent.com/{repo}/{rev}/")) && e["base"].as_str().unwrap().ends_with(&format!("/{id}/")), "{id}: base");
            assert!(e["homepage"].as_str().unwrap().starts_with(&format!("https://github.com/{repo}/tree/{rev}/")), "{id}: homepage");
            let files = e["files"].as_array().unwrap();
            let mut paths = HashSet::new();
            for f in files {
                let p = f["path"].as_str().unwrap_or_default();
                assert!(safe_path(p) && paths.insert(p.to_lowercase()), "{id}: {p}");
                let sha = f["sha256"].as_str().unwrap_or_default();
                assert!(sha.len() == 64 && sha.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()), "{id}: {p} sha256");
                // (a package's empty __init__.py is a file too)
                assert!(f["size"].as_u64().is_some(), "{id}: {p} size");
            }
            assert!(paths.contains("skill.md") && paths.contains("license.txt"), "{id}: SKILL.md and its licence");
            // within what skills.rs installs from an archive
            assert!(files.len() < 1000 && files.iter().map(|f| f["size"].as_u64().unwrap()).sum::<u64>() < 100 * 1024 * 1024, "{id}: size");
        }
    }

    #[test]
    fn every_category_has_entries_and_a_label_in_both_languages() {
        let list: Vec<Value> = serde_json::from_str(LIST).unwrap();
        let i18n = include_str!("../../ui/js/i18n.js");
        for c in CATEGORIES {
            assert!(list.iter().any(|e| e["category"] == c), "{c}: no entry");
            assert_eq!(i18n.matches(&format!("sl_cat_{c}:")).count(), 2, "{c}: sl_cat_{c} in English and Turkish");
        }
    }

    #[test]
    fn only_https_and_local_test_servers_are_downloaded() {
        assert!(allowed("https://raw.githubusercontent.com/a/b/c/"));
        assert!(!allowed("http://raw.githubusercontent.com/a/b/c/"));
        assert!(!allowed("file:///C:/x/"));
        assert_eq!(allowed("http://127.0.0.1:9/x/"), cfg!(debug_assertions));
        assert!(safe_path("scripts/fill_form.py") && safe_path("ooxml/schemas/ecma/fouth-edition/x.xsd"));
        for p in ["", "../x", "a//b", "/abs", "a/./b", "C:x", "a\\b", "a b"] {
            assert!(!safe_path(p), "{p}");
        }
    }

    /// A local server for the files of `files` ({path: bytes}); a path not listed is a 404.
    async fn serve(files: Vec<(String, Vec<u8>)>) -> String {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l.local_addr().unwrap();
        tokio::spawn(async move {
            while let Ok((mut s, _)) = l.accept().await {
                let files = files.clone();
                tokio::spawn(async move {
                    use tokio::io::{AsyncReadExt, AsyncWriteExt};
                    let mut buf = vec![0u8; 4096];
                    let n = s.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]).to_string();
                    let path = req.split_whitespace().nth(1).unwrap_or("/").trim_start_matches('/').to_string();
                    let (head, body) = match files.iter().find(|(p, _)| *p == path) {
                        Some((_, b)) => (format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", b.len()), b.clone()),
                        None => ("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_string(), vec![]),
                    };
                    let _ = s.write_all(head.as_bytes()).await;
                    let _ = s.write_all(&body).await;
                });
            }
        });
        format!("http://{addr}/")
    }

    const MD: &[u8] = b"---\nname: demo-skill\ndescription: Fills demo forms\n---\nRun scripts/fill.py with the form.";

    fn entry(base: &str, rev: &str, files: &[(&str, &[u8])]) -> Value {
        json!({"id": "demo-skill", "name": "demo-skill", "category": "documents", "author": "Test", "license": "Apache-2.0",
               "repository": "https://github.com/x/y", "homepage": "https://github.com/x/y", "revision": rev, "base": base,
               "description": {"en": "Demo", "tr": "Deneme"}, "about": "Fills demo forms",
               "files": files.iter().map(|(p, b)| json!({"path": p, "size": b.len(), "sha256": crate::util::sha256_hex(b)})).collect::<Vec<_>>()})
    }

    #[tokio::test]
    async fn a_skill_is_downloaded_checked_added_updated_and_removed() {
        let t = temp("add");
        let project = t.join("proj");
        std::fs::create_dir_all(&project).unwrap();
        let place = ("project", Some(project.to_str().unwrap()));
        let root = t.join("downloads");
        let v1: [(&str, &[u8]); 2] = [("SKILL.md", MD), ("scripts/fill.py", b"print(1)")];
        let base = serve(v1.iter().map(|(p, b)| (p.to_string(), b.to_vec())).collect()).await;
        let e = entry(&base, &"1".repeat(40), &v1);
        let none = CancellationToken::new();

        // downloaded, checked and packed: the trust prompt shows exactly those files
        let zip = download(&e, &root, &none).await.unwrap();
        let p = preview_of(&e, &zip, &mine(place)).unwrap();
        assert_eq!((p["name"].as_str(), p["update"].as_bool()), (Some("demo-skill"), Some(false)));
        assert_eq!(p["files"], json!([{"path": "SKILL.md", "size": MD.len()}, {"path": "scripts/fill.py", "size": 8}]));
        assert_eq!(entries(vec![e.clone()], &mine(place))[0]["state"], "add", "a download adds nothing");
        let s = add(&e, &zip, p["sha256"].as_str().unwrap(), place).unwrap();
        assert_eq!(std::fs::read(Path::new(&s.path).join("scripts/fill.py")).unwrap(), b"print(1)");
        let listed = entries(vec![e.clone()], &mine(place));
        assert_eq!((&listed[0]["state"], &listed[0]["enabled"], &listed[0]["files"], &listed[0]["size"]), (&json!("added"), &json!(true), &json!(2), &json!(MD.len() + 8)));
        assert_eq!(add(&e, &zip, p["sha256"].as_str().unwrap(), place).unwrap_err().kind(), "sl_added");

        // the entry moved on: an update replaces the folder
        let v2: [(&str, &[u8]); 2] = [("SKILL.md", MD), ("scripts/fill.py", b"print(2)")];
        let base2 = serve(v2.iter().map(|(p, b)| (p.to_string(), b.to_vec())).collect()).await;
        let e2 = entry(&base2, &"2".repeat(40), &v2);
        assert_eq!(entries(vec![e2.clone()], &mine(place))[0]["state"], "update");
        let zip2 = download(&e2, &root, &none).await.unwrap();
        let p2 = preview_of(&e2, &zip2, &mine(place)).unwrap();
        assert_eq!(p2["update"], true);
        add(&e2, &zip2, p2["sha256"].as_str().unwrap(), place).unwrap();
        assert_eq!(std::fs::read(project.join(".claude/skills/demo-skill/scripts/fill.py")).unwrap(), b"print(2)");
        assert_eq!(entries(vec![e2.clone()], &mine(place))[0]["state"], "added");
        assert_eq!(std::fs::read_dir(project.join(".claude/skills")).unwrap().count(), 1, "no old folder left");

        // removed; a skill of that name the library didn't add is neither replaced nor removed
        remove(&e2, place).unwrap();
        assert!(!project.join(".claude/skills/demo-skill").exists());
        std::fs::create_dir_all(project.join(".claude/skills/demo-skill")).unwrap();
        std::fs::write(project.join(".claude/skills/demo-skill/SKILL.md"), "---\nname: demo-skill\n---\nmine").unwrap();
        assert_eq!(entries(vec![e2.clone()], &mine(place))[0]["state"], "taken");
        assert_eq!(add(&e2, &zip2, p2["sha256"].as_str().unwrap(), place).unwrap_err().kind(), "sl_taken");
        assert_eq!(remove(&e2, place).unwrap_err().kind(), "sl_not_added");
        assert_eq!(std::fs::read_to_string(project.join(".claude/skills/demo-skill/SKILL.md")).unwrap(), "---\nname: demo-skill\n---\nmine");
        let _ = std::fs::remove_dir_all(t);
    }

    #[tokio::test]
    async fn a_download_that_doesnt_match_the_listed_hash_is_refused_and_leaves_nothing() {
        let t = temp("hash");
        let root = t.join("downloads");
        let none = CancellationToken::new();
        let good: [(&str, &[u8]); 2] = [("SKILL.md", MD), ("scripts/fill.py", b"print(1)")];
        // the server has other bytes for the second file
        let base = serve(vec![("SKILL.md".into(), MD.to_vec()), ("scripts/fill.py".into(), b"print(666)".to_vec())]).await;
        let e = entry(&base, &"1".repeat(40), &good);
        assert_eq!(download(&e, &root, &none).await.unwrap_err().kind(), "download_too_large");
        let base = serve(vec![("SKILL.md".into(), MD.to_vec()), ("scripts/fill.py".into(), b"print(9)".to_vec())]).await;
        let e = entry(&base, &"1".repeat(40), &good);
        let err = download(&e, &root, &none).await.unwrap_err();
        assert_eq!(err.kind(), "sl_checksum", "{err}");
        // a file missing on the server, a shorter one
        let base = serve(vec![("SKILL.md".into(), MD.to_vec())]).await;
        assert!(download(&entry(&base, &"1".repeat(40), &good), &root, &none).await.is_err());
        let base = serve(vec![("SKILL.md".into(), MD.to_vec()), ("scripts/fill.py".into(), b"print".to_vec())]).await;
        assert_eq!(download(&entry(&base, &"1".repeat(40), &good), &root, &none).await.unwrap_err().kind(), "sl_checksum");
        // not https, a path that isn't plain
        assert_eq!(download(&entry("http://example.com/x/", &"1".repeat(40), &good), &root, &none).await.unwrap_err().kind(), "sl_not_https");
        assert_eq!(download(&entry(&base, &"1".repeat(40), &[("../SKILL.md", MD)]), &root, &none).await.unwrap_err().kind(), "sl_checksum");
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 0, "nothing left of the downloads");
        let _ = std::fs::remove_dir_all(t);
    }

    fn skill(name: &str, source: &str, enabled: bool, path: &str) -> Skill {
        Skill { name: name.into(), description: format!("the {name} skill"), source: source.into(), plugin: None, path: path.into(), enabled }
    }

    fn lib() -> Vec<Value> {
        let e = |name: &str, about: &str, cat: &str| json!({"id": name, "name": name, "category": cat, "about": about, "description": {"en": about, "tr": about}});
        vec![e("pdf", "Fill PDF forms, merge and split PDFs", "documents"), e("xlsx", "Spreadsheets: formulas and charts", "documents"), e("canvas-design", "Posters and art as PNG", "design")]
    }

    #[test]
    fn the_search_finds_installed_and_library_skills_by_what_the_task_needs() {
        let installed = [skill("deploy", "personal", true, "/d"), skill("pdf", "personal", false, "/p")];
        let out = search("merge PDF files", 8, &installed, &lib(), true);
        assert!(out.starts_with("<skill name=\"pdf\" installed=\"yes\" on=\"no\" source=\"personal\" library=\"yes\">the pdf skill</skill>"), "{out}");
        assert!(!out.contains("xlsx") && !out.contains("deploy"), "{out}");
        let out = search("spreadsheet charts", 8, &installed, &lib(), true);
        assert!(out.starts_with("<skill name=\"xlsx\" installed=\"no\" library=\"yes\">Spreadsheets") && out.contains("added to the person's skills first"), "{out}");
        // the name counts most; every one for no words; none for others
        assert!(search("design", 8, &installed, &lib(), true).starts_with("<skill name=\"canvas-design\""));
        assert_eq!(search("", 8, &installed, &lib(), true).matches("<skill ").count(), 4);
        assert_eq!(search("", 2, &installed, &lib(), true).matches("<skill ").count(), 2);
        assert!(search("zebra husbandry", 8, &installed, &lib(), true).starts_with("No skill matched"));
        assert!(search("posters", 8, &installed, &lib(), false).contains("turned off adding skills by Claude"));
    }

    #[test]
    fn a_take_uses_an_installed_skill_adds_only_from_the_library_and_never_one_turned_off() {
        let installed = [skill("deploy", "personal", true, "/d"), skill("pdf", "personal", false, "/p"), skill("review", "plugin", true, "/r")];
        assert!(matches!(plan("deploy", &installed, &lib(), false, true), Plan::Ready(s) if s.path == "/d"));
        assert!(matches!(plan("review", &installed, &lib(), false, true), Plan::Ready(_)));
        assert!(matches!(plan("xlsx", &installed, &lib(), false, true), Plan::Install(e) if e["id"] == "xlsx"));
        // turned off: installed, or only in the settings; in the library or not
        assert!(matches!(plan("pdf", &installed, &lib(), false, true), Plan::Refused(t) if t.contains("turned the skill “pdf” off")));
        assert!(matches!(plan("xlsx", &installed, &lib(), true, true), Plan::Refused(t) if t.contains("off")));
        // not in the library, and the setting off
        assert!(matches!(plan("evil", &installed, &lib(), false, true), Plan::Refused(t) if t.contains("nor in the skill library")));
        assert!(matches!(plan("xlsx", &installed, &lib(), false, false), Plan::Refused(t) if t.contains("turned off adding skills by Claude")));
        assert!(matches!(plan("deploy", &installed, &lib(), false, false), Plan::Ready(_)), "an installed one still works");
    }

    #[test]
    fn an_add_by_claude_asks_unless_the_mode_is_auto_or_bypass() {
        let settings = Settings::default();
        let conv = |kind: &str, mode: Option<&str>| Conversation {
            id: "c".into(), kind: kind.into(), title: String::new(), model: String::new(), project_id: None, cwd: None, starred: false,
            current_leaf: None, options: mode.map_or(json!({}), |m| json!({"permission_mode": m})), created_at: 0, updated_at: 0,
            incognito: false, pinned_at: None, archived_at: None, unread: false, section_id: None, parent_id: None,
        };
        for (mode, asks) in [("default", true), ("acceptEdits", true), ("plan", true), ("auto", false), ("bypassPermissions", false)] {
            assert_eq!(!mode_allows(&conv("code", Some(mode)), &settings), asks, "{mode}");
        }
        // a chat has no mode: it asks; a Code session without one follows the setting
        assert!(!mode_allows(&conv("chat", None), &settings));
        let bypass = Settings { code_permission_mode: "bypassPermissions".into(), ..Settings::default() };
        assert!(mode_allows(&conv("code", None), &bypass));
        // only a take asks
        assert!(asks(&conv("code", Some("default")), &settings, "search_skills", &json!({"query": "pdf"})).is_none());
        assert!(asks(&conv("code", Some("auto")), &settings, "take_skill", &json!({"name": "pdf"})).is_none());
        // the account engine's server: the bare names, only the search read-only
        let tools = mcp_tools();
        assert_eq!(tools.iter().map(|t| (t.server.as_str(), t.api_name.as_str(), t.read_only)).collect::<Vec<_>>(), [(SERVER, "search_skills", true), (SERVER, "take_skill", false)]);
    }

    #[test]
    fn a_take_gives_the_instructions_and_files_only_from_inside_the_folder() {
        let t = temp("take");
        let dir = t.join("demo");
        std::fs::create_dir_all(dir.join("scripts")).unwrap();
        std::fs::write(dir.join("SKILL.md"), MD).unwrap();
        std::fs::write(dir.join("scripts/fill.py"), "print(1)").unwrap();
        std::fs::write(dir.join("font.ttf"), [0u8, 159, 146, 150]).unwrap();
        std::fs::write(dir.join(MARKER), "{}").unwrap();
        std::fs::write(t.join("secret.txt"), "no").unwrap();
        let s = skill("demo-skill", "personal", true, dir.to_str().unwrap());
        let c = content(&s, true);
        assert!(c.starts_with(&format!("<skill name=\"demo-skill\" folder=\"{}\" added_now=\"true\">\n---\nname: demo-skill", attr(&s.path))), "{c}");
        assert!(c.contains("scripts/fill.py (8 B)") && c.contains("SKILL.md (") && !c.contains(MARKER), "{c}");
        assert!(!content(&s, false).contains("added_now"));
        assert_eq!(read_file(&s, "scripts/fill.py"), ("<skill_file skill=\"demo-skill\" path=\"scripts/fill.py\">\nprint(1)\n</skill_file>".into(), false));
        // a Windows-style path reads the same file on every system
        assert_eq!(read_file(&s, "scripts\\fill.py"), read_file(&s, "scripts/fill.py"));
        for bad in ["../secret.txt", "..\\secret.txt", t.join("secret.txt").to_str().unwrap(), "nope.md", "scripts"] {
            assert!(read_file(&s, bad).1, "{bad}");
        }
        assert!(read_file(&s, "font.ttf").0.contains("isn't text"));
        let _ = std::fs::remove_dir_all(t);
    }

    #[test]
    fn a_take_refuses_paths_out_of_the_folder_written_with_either_separator() {
        let t = temp("refuse");
        let dir = t.join("demo");
        std::fs::create_dir_all(dir.join("scripts")).unwrap();
        std::fs::write(dir.join("SKILL.md"), MD).unwrap();
        std::fs::write(t.join("secret.txt"), "TOP-SECRET").unwrap();
        let s = skill("demo-skill", "personal", true, dir.to_str().unwrap());
        // most of these reach a real file once `\` is a separator, so only the check keeps them out, on every system
        let abs = t.join("secret.txt").to_string_lossy().into_owned();
        let (abs_fwd, abs_back) = (abs.replace('\\', "/"), abs.replace('/', "\\"));
        let bad = [
            "../secret.txt", "..\\secret.txt", "scripts/../../secret.txt", "scripts\\..\\..\\secret.txt", "..\\..\\x", "../x",
            abs.as_str(), abs_fwd.as_str(), abs_back.as_str(), "/etc/hosts", "\\Windows\\win.ini", "\\\\server\\share\\x",
            "C:\\Windows\\win.ini", "C:/Windows/win.ini", "C:secret.txt",
        ];
        for p in bad {
            let (text, refused) = read_file(&s, p);
            assert!(refused && !text.contains("TOP-SECRET"), "{p}: {text}");
        }
        let _ = std::fs::remove_dir_all(t);
    }
}

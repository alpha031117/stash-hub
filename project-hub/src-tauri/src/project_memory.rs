// Shared, account-independent project knowledge for Claude Code.
//
// The user runs Claude under more than one account (desktop app + CLI) whose
// own memories don't overlap. StashHub keeps each project's knowledge in one
// central Stash folder (default `~/Stash`, see `stash_root`), created as soon as
// the project exists, so it needs no code folder:
//
//   <stash>/<project>/project.json        — link back to the StashHub project
//   <stash>/<project>/brief.md            — the brief (objectives, success, requirement files)
//   <stash>/<project>/requirements/*      — copies of the requirement files
//   <stash>/<project>/plan.md             — the phased plan the user approved (drafted by Claude)
//   <stash>/<project>/plan.draft.md       — the plan while it is being drafted / edited
//   <stash>/<project>/memory.md           — append-only log, one `## ` entry per finished task
//   <stash>/<project>/progress.md         — "where things stand" (Claude) + board snapshot (StashHub)
//
// A code folder (`projects.local_path`) is optional. When set, it only gets a
// link and the hooks that load the Stash folder into Claude sessions there:
//
//   <code>/.stashhub/project.json          — project id + the Stash folder
//   <code>/.stashhub/hooks/memory-hook.mjs — SessionStart / Stop hook
//   <code>/.claude/settings.json           — hooks merged in (existing settings kept)
//
// Older versions kept everything in <code>/.stashhub/; it is moved into the
// Stash folder the first time the project is opened (`migrate_legacy`).
// Same layout and rules as claude-skill/stash/scripts/stash.mjs and memory-hook.mjs.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

const HOOK_SCRIPT: &str = include_str!("../../claude-skill/stash/scripts/memory-hook.mjs");
const HOOK_MARKER: &str = ".stashhub/hooks/memory-hook.mjs";
const LINK_DIR: &str = ".stashhub";

const META: &str = "project.json";
const BRIEF: &str = "brief.md";
const PLAN_FILE: &str = "plan.md";
const DRAFT_FILE: &str = "plan.draft.md";
const MEMORY: &str = "memory.md";
const PROGRESS: &str = "progress.md";
const REQ_DIR: &str = "requirements";

// Same markers as claude-skill/stash/scripts/board.mjs.
const NOW_START: &str = "<!-- stashhub:now:start -->";
const NOW_END: &str = "<!-- stashhub:now:end -->";
const BOARD_START: &str = "<!-- stashhub:board:start -->";
const BOARD_END: &str = "<!-- stashhub:board:end -->";

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PmProject {
    id: String,
    name: String,
    /// The project's code folder on this machine (`projects.local_path`), if any.
    #[serde(default)]
    code_path: Option<String>,
}

impl PmProject {
    fn code(&self) -> Option<PathBuf> {
        self.code_path.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(PathBuf::from)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PmBrief {
    objectives: String,
    success_criteria: String,
    /// Absolute paths picked by the user, or `requirements/…` (older:
    /// `.stashhub/requirements/…`) from an earlier save.
    requirement_files: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PmEntry {
    title: String,
    body: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PmStatus {
    /// The project's folder in the Stash.
    stash_dir: String,
    code_path: Option<String>,
    code_folder_exists: bool,
    /// The code folder has `.stashhub/project.json`.
    code_linked: bool,
    hooks_installed: bool,
    brief: Option<String>,
    /// `requirements/<name>`, relative to `stash_dir`.
    requirement_files: Vec<String>,
    memory_path: String,
    /// Newest first.
    memory: Vec<PmEntry>,
    memory_entry_count: usize,
    plan: Option<String>,
    plan_draft: Option<String>,
    /// Claude's "Where things stand" section of progress.md.
    progress_now: Option<String>,
    /// Files moved from an old `<code>/.stashhub/` on this call.
    migrated: Vec<String>,
}

// ---------------------------------------------------------------- Stash root

/// `$STASHHUB_STASH_ROOT`, else `root` in `~/.stashhub/stash.json`, else `~/Stash`.
/// The stash CLI and the memory hook resolve it the same way.
pub(crate) fn stash_root(home: &Path) -> PathBuf {
    if let Some(v) = std::env::var_os("STASHHUB_STASH_ROOT").filter(|v| !v.is_empty()) {
        return PathBuf::from(v);
    }
    read_json(&stash_config(home))
        .and_then(|v| v.get("root").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(PathBuf::from))
        .unwrap_or_else(|| home.join("Stash"))
}

fn stash_config(home: &Path) -> PathBuf {
    home.join(".stashhub").join("stash.json")
}

fn home_of(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    app.path().home_dir().map_err(|e| format!("cannot resolve home dir: {e}"))
}

/// Where a Claude Code session for this project runs: its code folder when it
/// exists on this machine, else its Stash folder (created if missing). The
/// stash skill recognises both, so either way the session loads the project's memory.
pub(crate) fn session_dir(app: &tauri::AppHandle, p: &PmProject) -> Result<PathBuf, String> {
    if let Some(code) = p.code().filter(|c| c.is_dir()) {
        return Ok(code);
    }
    Ok(ensure_project_dir(&root_of(app)?, p)?.0)
}

fn root_of(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(stash_root(&home_of(app)?))
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_str(&fs::read_to_string(path).ok()?).ok()
}

fn write_json(path: &Path, v: &Value) -> Result<(), String> {
    fs::write(path, format!("{}\n", serde_json::to_string_pretty(v).unwrap())).map_err(|e| format!("write {}: {e}", path.display()))
}

fn meta_id(dir: &Path) -> Option<String> {
    read_json(&dir.join(META))?.get("stashhubProjectId")?.as_str().map(String::from)
}

/// The project's folder in the Stash, found by the id in its project.json (so a
/// renamed project keeps its folder).
fn find_project_dir(root: &Path, id: &str) -> Option<PathBuf> {
    fs::read_dir(root).ok()?.flatten().map(|e| e.path()).filter(|p| p.is_dir()).find(|p| meta_id(p).as_deref() == Some(id))
}

fn slugify(name: &str) -> String {
    let mut out = String::new();
    for c in name.trim().chars() {
        if c.is_alphanumeric() {
            out.extend(c.to_lowercase());
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    let out = out.trim_matches('-').to_string();
    if out.is_empty() { "project".into() } else { out }
}

const MEMORY_HEADER: &str = "# Project memory\n\n\
Shared by every Claude account that works on this project (written by agents, shown in StashHub).\n\
Append-only: add new entries at the end and never edit or delete earlier ones.\n";

/// Same text as `progressTemplate` in board.mjs.
fn progress_template(name: &str) -> String {
    [
        format!("# Progress: {name}"),
        String::new(),
        "> Shared by every Claude account on this project. Claude keeps \"Where things stand\" current when it finishes a task;".into(),
        "> StashHub rewrites the \"Board\" section from the task board, so don't edit that part by hand.".into(),
        String::new(),
        "## Where things stand".into(),
        String::new(),
        NOW_START.into(),
        "_Nothing recorded yet. Claude updates this when it finishes a task._".into(),
        NOW_END.into(),
        String::new(),
        BOARD_START.into(),
        "## Board".into(),
        String::new(),
        "_Not synced yet._".into(),
        BOARD_END.into(),
        String::new(),
    ]
    .join("\n")
}

/// Replace the text between the markers (kept); append the block if missing.
fn set_section(text: &str, start: &str, end: &str, body: &str) -> String {
    let block = format!("{start}\n{}\n{end}", body.trim());
    match text.find(start).and_then(|i| text[i..].find(end).map(|j| (i, i + j))) {
        Some((i, j)) => format!("{}{}{}", &text[..i], block, &text[j + end.len()..]),
        None => format!("{}\n\n{block}\n", text.trim_end()),
    }
}

fn get_section(text: &str, start: &str, end: &str) -> Option<String> {
    let i = text.find(start)?;
    let j = text[i..].find(end)? + i;
    Some(text[i + start.len()..j].trim().to_string())
}

fn has_entries(path: &Path) -> bool {
    fs::read_to_string(path).map(|t| t.starts_with("## ") || t.contains("\n## ")).unwrap_or(false)
}

fn move_file(src: &Path, dst: &Path) -> Result<(), String> {
    if fs::rename(src, dst).is_err() {
        fs::copy(src, dst).map_err(|e| format!("copy {}: {e}", src.display()))?;
        fs::remove_file(src).map_err(|e| format!("remove {}: {e}", src.display()))?;
    }
    Ok(())
}

/// Move what an older StashHub kept in `<code>/.stashhub/` into the Stash
/// folder. Never overwrites: a file already in the Stash wins, except an empty
/// memory log (header only).
fn migrate_legacy(code: &Path, dir: &Path) -> Result<Vec<String>, String> {
    let legacy = code.join(LINK_DIR);
    let mut moved = Vec::new();
    for (from, to) in [("objectives.md", BRIEF), ("project.md", PLAN_FILE), ("project.draft.md", DRAFT_FILE), ("memory.md", MEMORY)] {
        let src = legacy.join(from);
        if !src.is_file() {
            continue;
        }
        let dst = dir.join(to);
        if dst.exists() && !(to == MEMORY && !has_entries(&dst)) {
            continue;
        }
        if dst.exists() {
            fs::remove_file(&dst).map_err(|e| format!("replace {}: {e}", dst.display()))?;
        }
        move_file(&src, &dst)?;
        moved.push(format!("{from} → {to}"));
    }
    if let Ok(rd) = fs::read_dir(legacy.join("requirements")) {
        for e in rd.flatten() {
            let src = e.path();
            let dst = dir.join(REQ_DIR).join(e.file_name());
            if src.is_file() && !dst.exists() {
                move_file(&src, &dst)?;
                moved.push(format!("requirements/{}", e.file_name().to_string_lossy()));
            }
        }
        let _ = fs::remove_dir(legacy.join("requirements")); // only succeeds when empty
    }
    Ok(moved)
}

/// Create (or find) the project's Stash folder with its files. Idempotent:
/// existing files are never rewritten, except project.json when the name or
/// code folder changed. Returns the folder and anything migrated.
fn ensure_project_dir(root: &Path, p: &PmProject) -> Result<(PathBuf, Vec<String>), String> {
    fs::create_dir_all(root).map_err(|e| format!("create {}: {e}", root.display()))?;
    let dir = match find_project_dir(root, &p.id) {
        Some(d) => d,
        None => {
            let base = slugify(&p.name);
            let mut cand = root.join(&base);
            let mut n = 2;
            while cand.exists() {
                cand = root.join(format!("{base}-{n}"));
                n += 1;
            }
            cand
        }
    };
    fs::create_dir_all(dir.join(REQ_DIR)).map_err(|e| format!("create {}: {e}", dir.display()))?;

    let current = read_json(&dir.join(META));
    let code = p.code().map(|c| c.to_string_lossy().into_owned());
    let field = |k: &str| current.as_ref().and_then(|c| c.get(k)).and_then(Value::as_str).map(String::from);
    let code_changed = code.is_some() && field("codeFolder") != code;
    if current.is_none() || field("name").as_deref() != Some(p.name.trim()) || code_changed {
        let mut meta = json!({
            "stashhubProjectId": p.id,
            "name": p.name.trim(),
            "updatedAt": chrono::Utc::now().to_rfc3339(),
        });
        if let Some(c) = code.or_else(|| field("codeFolder")) {
            meta["codeFolder"] = json!(c);
        }
        write_json(&dir.join(META), &meta)?;
    }

    let migrated = match p.code() {
        Some(c) if c.join(LINK_DIR).is_dir() => migrate_legacy(&c, &dir)?,
        _ => Vec::new(),
    };
    if !dir.join(MEMORY).exists() {
        fs::write(dir.join(MEMORY), MEMORY_HEADER).map_err(|e| format!("write {MEMORY}: {e}"))?;
    }
    if !dir.join(PROGRESS).exists() {
        fs::write(dir.join(PROGRESS), progress_template(p.name.trim())).map_err(|e| format!("write {PROGRESS}: {e}"))?;
    }
    Ok((dir, migrated))
}

fn rel(p: &str) -> String {
    p.replace('\\', "/")
}

/// Copy one requirement file into `requirements/`, returning `requirements/<name>`.
/// Files already there (also the older `.stashhub/requirements/…` form) are kept.
fn copy_requirement(dir: &Path, src: &str) -> Result<String, String> {
    let normalized = rel(src);
    let stored = normalized
        .strip_prefix(".stashhub/")
        .unwrap_or(&normalized)
        .strip_prefix("requirements/")
        .map(|n| format!("{REQ_DIR}/{n}"));
    if let Some(stored) = stored {
        return if dir.join(&stored).is_file() { Ok(stored) } else { Err(format!("requirement file missing: {stored}")) };
    }

    let src_path = PathBuf::from(src);
    if !src_path.is_file() {
        return Err(format!("requirement file not found: {src}"));
    }
    let name = src_path.file_name().and_then(|s| s.to_str()).ok_or_else(|| format!("bad file name: {src}"))?.to_string();
    let stem = src_path.file_stem().and_then(|s| s.to_str()).unwrap_or("file").to_string();
    let ext = src_path.extension().and_then(|s| s.to_str()).map(|e| format!(".{e}")).unwrap_or_default();

    let src_bytes = fs::read(&src_path).map_err(|e| format!("read {src}: {e}"))?;
    let mut dest_name = name.clone();
    let mut n = 1;
    loop {
        let dest = dir.join(REQ_DIR).join(&dest_name);
        match fs::read(&dest) {
            // Same file saved before: reuse it.
            Ok(existing) if existing == src_bytes => break,
            // Different file with that name: pick another name.
            Ok(_) => {
                dest_name = format!("{stem}-{n}{ext}");
                n += 1;
            }
            Err(_) => {
                fs::write(&dest, &src_bytes).map_err(|e| format!("copy {src}: {e}"))?;
                break;
            }
        }
    }
    Ok(format!("{REQ_DIR}/{dest_name}"))
}

fn render_brief(name: &str, brief: &PmBrief, files: &[String]) -> String {
    let section = |s: &str| {
        let t = s.trim();
        if t.is_empty() { "_Not set._".to_string() } else { t.to_string() }
    };
    let mut out = format!(
        "# Project brief: {}\n\n> Managed by StashHub. Edit it there; changes made here are overwritten.\n\n## Objectives\n\n{}\n\n## What success looks like\n\n{}\n\n## Requirement files\n\n",
        name.trim(),
        section(&brief.objectives),
        section(&brief.success_criteria),
    );
    if files.is_empty() {
        out.push_str("_None attached._\n");
    } else {
        out.push_str("In this folder. Read the ones relevant to your task, when you need them:\n\n");
        for f in files {
            out.push_str(&format!("- `{f}`\n"));
        }
    }
    out
}

// ---------------------------------------------------------------- code folder link + hooks

fn hook_command(event: &str) -> String {
    format!("node \"$CLAUDE_PROJECT_DIR/{HOOK_MARKER}\" {event}")
}

/// True when some hook under `event` already runs our script.
fn has_our_hook(hooks: &Map<String, Value>, event: &str) -> bool {
    hooks
        .get(event)
        .and_then(Value::as_array)
        .map(|groups| {
            groups.iter().any(|g| {
                g.get("hooks").and_then(Value::as_array).is_some_and(|hs| {
                    hs.iter().any(|h| h.get("command").and_then(Value::as_str).is_some_and(|c| c.contains(HOOK_MARKER)))
                })
            })
        })
        .unwrap_or(false)
}

fn settings_path(root: &Path) -> PathBuf {
    root.join(".claude").join("settings.json")
}

fn read_settings(root: &Path) -> Result<Option<Value>, String> {
    let path = settings_path(root);
    match fs::read_to_string(&path) {
        Ok(raw) if raw.trim().is_empty() => Ok(Some(json!({}))),
        Ok(raw) => serde_json::from_str(&raw)
            .map(Some)
            .map_err(|e| format!("{} is not valid JSON ({e}); fix it, then save the brief again", path.display())),
        Err(_) => Ok(None),
    }
}

fn hooks_installed(root: &Path) -> bool {
    matches!(read_settings(root), Ok(Some(v)) if v.get("hooks").and_then(Value::as_object)
        .is_some_and(|h| has_our_hook(h, "SessionStart") && has_our_hook(h, "Stop")))
}

/// Add our SessionStart + Stop hooks to `.claude/settings.json`, keeping every
/// other setting and hook. Backs the old file up once before the first change.
fn install_hooks(root: &Path) -> Result<(), String> {
    let path = settings_path(root);
    let existing = read_settings(root)?;
    let mut settings = existing.clone().unwrap_or_else(|| json!({}));
    let obj = settings.as_object_mut().ok_or_else(|| format!("{} must contain a JSON object", path.display()))?;
    let hooks = obj
        .entry("hooks")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| format!("\"hooks\" in {} must be an object", path.display()))?;

    let mut changed = false;
    for (event, arg) in [("SessionStart", "session-start"), ("Stop", "stop")] {
        if has_our_hook(hooks, event) {
            continue;
        }
        let groups = hooks.entry(event).or_insert_with(|| json!([]));
        let arr = groups.as_array_mut().ok_or_else(|| format!("\"hooks.{event}\" in {} must be an array", path.display()))?;
        arr.push(json!({ "hooks": [{ "type": "command", "command": hook_command(arg), "timeout": 30 }] }));
        changed = true;
    }
    if !changed {
        return Ok(());
    }

    fs::create_dir_all(path.parent().unwrap()).map_err(|e| format!("create .claude: {e}"))?;
    if existing.is_some() {
        let backup = path.with_extension("json.stashhub-backup");
        if !backup.exists() {
            fs::copy(&path, &backup).map_err(|e| format!("back up settings.json: {e}"))?;
        }
    }
    let text = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    fs::write(&path, format!("{text}\n")).map_err(|e| format!("write {}: {e}", path.display()))
}

/// Keep an already-linked code folder current: its link points at `dir` and its
/// hook script is this version (an old one looks for the old file layout).
fn refresh_link(code: &Path, p: &PmProject, dir: &Path) -> Result<(), String> {
    let store = code.join(LINK_DIR);
    let link = store.join(META);
    let current = read_json(&link);
    let stash = dir.to_string_lossy().into_owned();
    if current.as_ref().and_then(|c| c.get("stashFolder")).and_then(Value::as_str) != Some(stash.as_str())
        || current.as_ref().and_then(|c| c.get("stashhubProjectId")).and_then(Value::as_str) != Some(p.id.as_str())
    {
        write_json(
            &link,
            &json!({
                "stashhubProjectId": p.id,
                "name": p.name.trim(),
                "stashFolder": stash,
                "updatedAt": chrono::Utc::now().to_rfc3339(),
            }),
        )?;
    }
    let hook = store.join("hooks").join("memory-hook.mjs");
    if fs::read_to_string(&hook).ok().as_deref() != Some(HOOK_SCRIPT) {
        fs::create_dir_all(store.join("hooks")).map_err(|e| format!("create {LINK_DIR}/hooks: {e}"))?;
        fs::write(&hook, HOOK_SCRIPT).map_err(|e| format!("write {HOOK_MARKER}: {e}"))?;
    }
    Ok(())
}

fn link_code_folder(code: &Path, p: &PmProject, dir: &Path) -> Result<(), String> {
    if !code.is_dir() {
        return Err(format!("code folder not found: {}", code.display()));
    }
    fs::create_dir_all(code.join(LINK_DIR)).map_err(|e| format!("create {LINK_DIR}: {e}"))?;
    refresh_link(code, p, dir)?;
    install_hooks(code)
}

// ---------------------------------------------------------------- status

fn parse_memory(text: &str) -> Vec<PmEntry> {
    let mut entries: Vec<PmEntry> = Vec::new();
    for line in text.lines() {
        if let Some(title) = line.strip_prefix("## ") {
            entries.push(PmEntry { title: title.trim().to_string(), body: String::new() });
        } else if let Some(cur) = entries.last_mut() {
            cur.body.push_str(line);
            cur.body.push('\n');
        }
    }
    for e in &mut entries {
        e.body = e.body.trim().to_string();
    }
    entries
}

fn list_requirements(dir: &Path) -> Vec<String> {
    let mut out: Vec<String> = fs::read_dir(dir.join(REQ_DIR))
        .map(|rd| {
            rd.flatten()
                .filter(|e| e.path().is_file())
                .filter_map(|e| e.file_name().to_str().map(|n| format!("{REQ_DIR}/{n}")))
                .collect()
        })
        .unwrap_or_default();
    out.sort();
    out
}

fn status_of(dir: &Path, p: &PmProject, migrated: Vec<String>) -> PmStatus {
    let memory_path = dir.join(MEMORY);
    let mut memory = parse_memory(&fs::read_to_string(&memory_path).unwrap_or_default());
    let memory_entry_count = memory.len();
    memory.reverse();
    memory.truncate(50);
    let code = p.code();
    let progress_now = fs::read_to_string(dir.join(PROGRESS))
        .ok()
        .and_then(|t| get_section(&t, NOW_START, NOW_END))
        .filter(|s| !s.is_empty() && !s.starts_with("_Nothing recorded yet"));
    PmStatus {
        stash_dir: dir.to_string_lossy().into_owned(),
        code_path: code.as_ref().map(|c| c.to_string_lossy().into_owned()),
        code_folder_exists: code.as_ref().is_some_and(|c| c.is_dir()),
        code_linked: code.as_ref().is_some_and(|c| c.join(LINK_DIR).join(META).is_file()),
        hooks_installed: code.as_ref().is_some_and(|c| hooks_installed(c)),
        brief: fs::read_to_string(dir.join(BRIEF)).ok(),
        requirement_files: list_requirements(dir),
        memory_path: memory_path.to_string_lossy().into_owned(),
        memory,
        memory_entry_count,
        plan: fs::read_to_string(dir.join(PLAN_FILE)).ok(),
        plan_draft: fs::read_to_string(dir.join(DRAFT_FILE)).ok(),
        progress_now,
        migrated,
    }
}

fn status_in(root: &Path, p: &PmProject) -> Result<PmStatus, String> {
    let (dir, migrated) = ensure_project_dir(root, p)?;
    if let Some(code) = p.code().filter(|c| c.join(LINK_DIR).join(META).is_file()) {
        refresh_link(&code, p, &dir)?;
    }
    Ok(status_of(&dir, p, migrated))
}

fn setup_in(root: &Path, p: &PmProject, brief: &PmBrief) -> Result<PmStatus, String> {
    let (dir, migrated) = ensure_project_dir(root, p)?;
    let mut files = Vec::new();
    for f in &brief.requirement_files {
        let r = copy_requirement(&dir, f)?;
        if !files.contains(&r) {
            files.push(r);
        }
    }
    fs::write(dir.join(BRIEF), render_brief(&p.name, brief, &files)).map_err(|e| format!("write {BRIEF}: {e}"))?;
    if let Some(code) = p.code() {
        link_code_folder(&code, p, &dir)?;
    }
    let mut status = status_of(&dir, p, migrated);
    // Report only what this brief references, in the user's order.
    status.requirement_files = files;
    Ok(status)
}

/// Create the project's Stash folder if needed (moving an old `.stashhub/` in),
/// then report what's in it.
#[tauri::command]
pub fn pm_status(app: tauri::AppHandle, project: PmProject) -> Result<PmStatus, String> {
    status_in(&root_of(&app)?, &project)
}

/// Write the brief and requirement files into the Stash folder and, when the
/// project has a code folder, link it and wire up the Claude Code hooks there.
/// Safe to call repeatedly: memory and progress are never rewritten.
#[tauri::command]
pub fn pm_setup(app: tauri::AppHandle, project: PmProject, brief: PmBrief) -> Result<PmStatus, String> {
    setup_in(&root_of(&app)?, &project, &brief)
}

/// Every memory entry, oldest first (the memory graph needs all of them;
/// `pm_status` returns only the newest 50).
#[tauri::command]
pub fn pm_memory(app: tauri::AppHandle, project: PmProject) -> Result<Vec<PmEntry>, String> {
    let (dir, _) = ensure_project_dir(&root_of(&app)?, &project)?;
    Ok(parse_memory(&fs::read_to_string(dir.join(MEMORY)).unwrap_or_default()))
}

/// Rewrite the board section of progress.md. Ok(true) when the file changed.
#[tauri::command]
pub fn pm_write_board(app: tauri::AppHandle, project: PmProject, board: String) -> Result<bool, String> {
    write_board_in(&root_of(&app)?, &project, &board)
}

fn write_board_in(root: &Path, p: &PmProject, board: &str) -> Result<bool, String> {
    let (dir, _) = ensure_project_dir(root, p)?;
    let path = dir.join(PROGRESS);
    let text = fs::read_to_string(&path).unwrap_or_else(|_| progress_template(p.name.trim()));
    let next = set_section(&text, BOARD_START, BOARD_END, board);
    if next == text {
        return Ok(false);
    }
    fs::write(&path, next).map_err(|e| format!("write {PROGRESS}: {e}"))?;
    Ok(true)
}

// ---------------------------------------------------------------- Stash folder setting

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StashRootInfo {
    path: String,
    is_default: bool,
    project_count: usize,
}

fn root_info(home: &Path) -> StashRootInfo {
    let root = stash_root(home);
    let project_count = fs::read_dir(&root)
        .map(|rd| rd.flatten().filter(|e| e.path().join(META).is_file()).count())
        .unwrap_or(0);
    StashRootInfo { is_default: root == home.join("Stash"), path: root.to_string_lossy().into_owned(), project_count }
}

#[tauri::command]
pub fn stash_root_info(app: tauri::AppHandle) -> Result<StashRootInfo, String> {
    Ok(root_info(&home_of(&app)?))
}

fn copy_dir(src: &Path, dst: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dst)?;
    for e in fs::read_dir(src)?.flatten() {
        let to = dst.join(e.file_name());
        if e.path().is_dir() {
            copy_dir(&e.path(), &to)?;
        } else {
            fs::copy(e.path(), to)?;
        }
    }
    Ok(())
}

/// Move every project folder from `from` into `to`. Refuses before moving
/// anything if a folder of the same name is already there.
fn move_projects(from: &Path, to: &Path) -> Result<usize, String> {
    let dirs: Vec<PathBuf> = fs::read_dir(from)
        .map(|rd| rd.flatten().map(|e| e.path()).filter(|p| p.join(META).is_file()).collect())
        .unwrap_or_default();
    if let Some(clash) = dirs.iter().find(|d| to.join(d.file_name().unwrap()).exists()) {
        return Err(format!(
            "{} already has a folder named \"{}\". Choose another folder, or move it away first.",
            to.display(),
            clash.file_name().unwrap().to_string_lossy()
        ));
    }
    fs::create_dir_all(to).map_err(|e| format!("create {}: {e}", to.display()))?;
    for d in &dirs {
        let dest = to.join(d.file_name().unwrap());
        if fs::rename(d, &dest).is_err() {
            // Another drive: copy, then remove the original.
            copy_dir(d, &dest).map_err(|e| format!("copy {}: {e}", d.display()))?;
            fs::remove_dir_all(d).map_err(|e| format!("remove {}: {e}", d.display()))?;
        }
    }
    let _ = fs::remove_dir(from); // only when nothing else is left in it
    Ok(dirs.len())
}

/// Use another Stash folder (e.g. one synced by OneDrive or git), moving the
/// project folders there. Code folders linked earlier are re-pointed the next
/// time their project is opened in StashHub or by the stash CLI.
#[tauri::command]
pub fn stash_root_set(app: tauri::AppHandle, path: String) -> Result<StashRootInfo, String> {
    let home = home_of(&app)?;
    if std::env::var_os("STASHHUB_STASH_ROOT").is_some_and(|v| !v.is_empty()) {
        return Err("STASHHUB_STASH_ROOT is set in the environment; change it there.".into());
    }
    let to = PathBuf::from(path.trim());
    if path.trim().is_empty() || !to.is_absolute() {
        return Err("Choose a folder.".into());
    }
    let from = stash_root(&home);
    if to != from {
        move_projects(&from, &to)?;
        fs::create_dir_all(home.join(".stashhub")).map_err(|e| e.to_string())?;
        write_json(&stash_config(&home), &json!({ "root": to.to_string_lossy() }))?;
    }
    Ok(root_info(&home))
}

/// Open a folder in the system file manager.
#[tauri::command]
pub fn pm_reveal(path: String) -> Result<(), String> {
    let p = PathBuf::from(path.trim());
    if !p.is_dir() {
        return Err(format!("folder not found: {}", p.display()));
    }
    let opener = if cfg!(windows) { "explorer" } else if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
    std::process::Command::new(opener).arg(&p).spawn().map(|_| ()).map_err(|e| format!("could not open the folder: {e}"))
}

// ---------------------------------------------------------------- project plan
//
// Claude Code drafts the plan headless (`claude -p`), limited to read-only
// tools, so it can open the brief and the requirement files (PDFs included)
// with the user's normal Claude CLI account. It runs in the code folder when
// there is one (with the Stash folder added), else in the Stash folder. The
// user edits the draft in StashHub; approving it writes `plan.md`, which the
// session hook then gives every Claude session.

const DRAFT_TIMEOUT_SECS: u64 = 15 * 60;

fn plan_prompt(name: &str, dir: &Path, has_code: bool, current: Option<&str>, feedback: Option<&str>) -> String {
    let d = dir.to_string_lossy().replace('\\', "/");
    let code = if has_code {
        "The current folder holds the project's code: skim the README and top-level layout so the plan fits what exists.\n\n"
    } else {
        ""
    };
    let mut p = format!(
        "You are drafting the project plan for the StashHub project \"{name}\".\n\n\
Read {d}/{BRIEF} (the project brief) and every file in {d}/{REQ_DIR}/ \
(the Read tool opens PDFs and images too). {code}\
Write the plan in Markdown with exactly these sections:\n\
# Project plan: {name}\n\
## Summary: 2-4 sentences on what is being built and for whom.\n\
## Requirements: a bullet list; after each item cite its source, e.g. (spec.pdf, section 2) or (brief).\n\
## Phases: one `### Phase N: <name>` per phase, in delivery order, each with:\n\
  **Goal:** one sentence\n\
  **Deliverables:** a `- [ ]` checklist of concrete outputs\n\
  **Requirements covered:** which requirements from the list above\n\
  **Done when:** testable acceptance criteria\n\
## Risks and open questions: gaps, contradictions or decisions the user must make.\n\
## Out of scope\n\n\
Rules: base everything on the brief and the files. Do not invent requirements; put anything \
unclear under open questions. Keep phases small enough to finish and review one at a time. \
Do not create or modify any files. Reply with only the Markdown plan, no preamble."
    );
    if let (Some(cur), Some(fb)) = (current, feedback) {
        p.push_str(&format!(
            "\n\nThis is the current draft:\n<draft>\n{cur}\n</draft>\n\n\
Revise it according to this feedback from the user, keeping the same structure:\n<feedback>\n{fb}\n</feedback>"
        ));
    }
    p
}

/// Claude sometimes wraps the whole reply in a ```markdown fence; drop it.
fn strip_fence(text: &str) -> String {
    let t = text.trim();
    if let Some(rest) = t.strip_prefix("```") {
        if let Some(body_start) = rest.find('\n') {
            let body = &rest[body_start + 1..];
            if let Some(body) = body.trim_end().strip_suffix("```") {
                return body.trim().to_string();
            }
        }
    }
    t.to_string()
}

pub(crate) fn claude_command(home: Option<PathBuf>) -> Vec<PathBuf> {
    let mut candidates = vec![PathBuf::from("claude")];
    if let Some(h) = home {
        candidates.push(h.join(".local").join("bin").join(if cfg!(windows) { "claude.exe" } else { "claude" }));
    }
    candidates
}

async fn run_claude(cwd: &Path, add_dirs: &[PathBuf], prompt: String, home: Option<PathBuf>) -> Result<String, String> {
    use tokio::io::AsyncWriteExt;

    let mut last_err = String::from("claude not found");
    for exe in claude_command(home) {
        let mut cmd = tokio::process::Command::new(&exe);
        cmd.args([
            "-p",
            "--output-format", "json",
            "--tools", "Read,Glob,Grep",
            "--allowedTools", "Read", "Glob", "Grep",
            "--permission-mode", "dontAsk",
            "--no-session-persistence",
        ]);
        for d in add_dirs {
            cmd.arg("--add-dir").arg(d);
        }
        cmd.current_dir(cwd)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);
        // If StashHub was itself started from a Claude session, don't let the
        // child think it's nested inside that session.
        for var in ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_CHILD_SESSION"] {
            cmd.env_remove(var);
        }
        #[cfg(windows)]
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: never flash a console

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                last_err = format!("{} not found", exe.display());
                continue;
            }
            Err(e) => return Err(format!("could not start Claude Code: {e}")),
        };
        // The prompt (with a whole draft inside) can exceed Windows' command-line limit: send it on stdin.
        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(prompt.as_bytes()).await.map_err(|e| format!("write prompt: {e}"))?;
        }
        let out = tokio::time::timeout(std::time::Duration::from_secs(DRAFT_TIMEOUT_SECS), child.wait_with_output())
            .await
            .map_err(|_| "Claude took longer than 15 minutes; try again with fewer or smaller requirement files".to_string())?
            .map_err(|e| format!("Claude Code failed: {e}"))?;

        let stdout = String::from_utf8_lossy(&out.stdout);
        let parsed: Option<Value> = serde_json::from_str(stdout.trim()).ok();
        return match parsed {
            Some(v) if v.get("is_error").and_then(Value::as_bool) == Some(false) => v
                .get("result")
                .and_then(Value::as_str)
                .map(strip_fence)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "Claude returned an empty reply".to_string()),
            Some(v) => Err(format!("Claude Code reported an error: {}", v.get("result").and_then(Value::as_str).unwrap_or("unknown"))),
            None => {
                let err = String::from_utf8_lossy(&out.stderr);
                Err(format!(
                    "Claude Code did not return a result (is it installed and signed in?): {}",
                    err.trim().chars().take(400).collect::<String>()
                ))
            }
        };
    }
    Err(format!("Claude Code is not installed or not on PATH ({last_err}). Install it from claude.com/code."))
}

/// Ask Claude Code to draft (or, with `feedback`, revise) the plan. The result is
/// saved as the draft and returned for editing.
#[tauri::command]
pub async fn pm_draft_plan(
    app: tauri::AppHandle,
    project: PmProject,
    current: Option<String>,
    feedback: Option<String>,
) -> Result<String, String> {
    let (dir, _) = ensure_project_dir(&root_of(&app)?, &project)?;
    if !dir.join(BRIEF).is_file() {
        return Err("Save the project brief first (Claude reads it to draft the plan).".into());
    }
    let code = project.code().filter(|c| c.is_dir());
    let feedback = feedback.filter(|f| !f.trim().is_empty());
    let prompt = plan_prompt(&project.name, &dir, code.is_some(), current.as_deref(), feedback.as_deref());
    let cwd = code.clone().unwrap_or_else(|| dir.clone());
    let add: Vec<PathBuf> = code.as_ref().map(|_| vec![dir.clone()]).unwrap_or_default();
    let plan = run_claude(&cwd, &add, prompt, home_of(&app).ok()).await?;
    fs::write(dir.join(DRAFT_FILE), &plan).map_err(|e| format!("save draft: {e}"))?;
    Ok(plan)
}

/// Objectives and success criteria drafted by Claude for the brief form ("Fill up with Stasher").
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BriefDraft {
    objectives: String,
    success_criteria: String,
}

/// A requirement file on disk: an absolute path the user just attached, or
/// `requirements/…` (older: `.stashhub/requirements/…`) inside the Stash folder.
fn requirement_path(stash: Option<&Path>, f: &str) -> Option<PathBuf> {
    let normalized = rel(f);
    let stored = normalized
        .strip_prefix(".stashhub/")
        .unwrap_or(&normalized)
        .strip_prefix("requirements/")
        .map(|n| format!("{REQ_DIR}/{n}"));
    match stored {
        Some(s) => stash.map(|d| d.join(s)),
        None => Some(PathBuf::from(f)),
    }
    .filter(|p| p.is_file())
}

fn brief_prompt(name: &str, files: &[PathBuf], from_code: bool, objectives: &str, success: &str) -> String {
    let source = if from_code {
        "The current folder holds the project's code. Read its README, CLAUDE.md or AGENTS.md, the other \
top-level and docs/ Markdown files, and the package manifests (package.json, Cargo.toml, pyproject.toml \
and the like), and skim the folder layout. Work out what the project is for and what it must do from \
what you find."
            .to_string()
    } else {
        let list: Vec<String> = files.iter().map(|p| format!("- {}", p.to_string_lossy().replace('\\', "/"))).collect();
        format!(
            "Read every one of these requirement files (the Read tool opens PDFs and images too), and base \
everything on them:\n{}",
            list.join("\n")
        )
    };
    let mut p = format!(
        "You are filling in the brief for the StashHub project \"{name}\". Write two fields:\n\
1. Objectives: what is being built, for whom and why. 2-5 short bullet points.\n\
2. What success looks like: concrete, checkable deliverables and acceptance criteria. 3-8 bullet points.\n\n\
{source}\n\n\
Rules: do not invent requirements; leave out anything you can't support from what you read. Write each \
field as plain Markdown bullets (\"- \"), in plain language. Do not create or modify any files."
    );
    if !objectives.trim().is_empty() || !success.trim().is_empty() {
        p.push_str(&format!(
            "\n\nThe user's draft so far (keep what's right, improve and complete the rest):\n\
<objectives>\n{}\n</objectives>\n<success>\n{}\n</success>",
            objectives.trim(),
            success.trim()
        ));
    }
    p.push_str("\n\nReply with only a JSON object, no preamble: {\"objectives\": \"...\", \"successCriteria\": \"...\"}");
    p
}

/// The JSON object in Claude's reply (it may add a fence or a sentence around it).
fn parse_brief(reply: &str) -> Result<BriefDraft, String> {
    let (start, end) = (reply.find('{'), reply.rfind('}'));
    let v: Value = match (start, end) {
        (Some(a), Some(b)) if b > a => serde_json::from_str(&reply[a..=b]).map_err(|e| format!("Claude's reply wasn't valid JSON: {e}"))?,
        _ => return Err("Claude didn't reply with the two fields.".into()),
    };
    let field = |k: &str| v.get(k).and_then(Value::as_str).map(|s| s.trim().to_string()).unwrap_or_default();
    let d = BriefDraft { objectives: field("objectives"), success_criteria: field("successCriteria") };
    if d.objectives.is_empty() && d.success_criteria.is_empty() {
        return Err("Claude returned empty fields.".into());
    }
    Ok(d)
}

/// "Fill up with Stasher": Claude Code (read-only) drafts the brief's objectives and
/// success criteria from the attached requirement files (`source` = "files") or by
/// reading the code folder's Markdown and manifests (`source` = "code"). Works for a
/// project that isn't saved yet: files may be absolute paths, and `project_id` is optional.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn pm_draft_brief(
    app: tauri::AppHandle,
    name: String,
    project_id: Option<String>,
    code_path: Option<String>,
    files: Vec<String>,
    source: String,
    objectives: Option<String>,
    success_criteria: Option<String>,
) -> Result<BriefDraft, String> {
    let stash = project_id.as_deref().and_then(|id| find_project_dir(&root_of(&app).ok()?, id));
    let code = code_path.map(PathBuf::from).filter(|c| c.is_dir());
    let name = if name.trim().is_empty() { "untitled".to_string() } else { name.trim().to_string() };
    let (cwd, add, prompt) = match source.as_str() {
        "code" => {
            let code = code.ok_or("Pick the project's code folder first: Stasher reads it to fill the brief.")?;
            let prompt = brief_prompt(&name, &[], true, objectives.as_deref().unwrap_or(""), success_criteria.as_deref().unwrap_or(""));
            (code, Vec::new(), prompt)
        }
        "files" => {
            let paths: Vec<PathBuf> = files.iter().filter_map(|f| requirement_path(stash.as_deref(), f)).collect();
            if paths.is_empty() {
                return Err("Attach at least one requirement file first: Stasher reads them to fill the brief.".into());
            }
            // Claude may only read inside its folders: run in the first file's folder and add the others.
            let mut dirs: Vec<PathBuf> = Vec::new();
            for p in &paths {
                if let Some(d) = p.parent().map(Path::to_path_buf) {
                    if !dirs.contains(&d) {
                        dirs.push(d);
                    }
                }
            }
            let cwd = dirs.remove(0);
            let prompt = brief_prompt(&name, &paths, false, objectives.as_deref().unwrap_or(""), success_criteria.as_deref().unwrap_or(""));
            (cwd, dirs, prompt)
        }
        other => return Err(format!("Unknown source {other}.")),
    };
    let reply = run_claude(&cwd, &add, prompt, home_of(&app).ok()).await?;
    parse_brief(&reply)
}

fn save_draft_in(root: &Path, p: &PmProject, text: &str) -> Result<(), String> {
    let (dir, _) = ensure_project_dir(root, p)?;
    fs::write(dir.join(DRAFT_FILE), text).map_err(|e| format!("save draft: {e}"))
}

fn approve_in(root: &Path, p: &PmProject, text: &str) -> Result<PmStatus, String> {
    if text.trim().is_empty() {
        return Err("The plan is empty.".into());
    }
    let (dir, _) = ensure_project_dir(root, p)?;
    fs::write(dir.join(PLAN_FILE), format!("{}\n", text.trim_end())).map_err(|e| format!("write {PLAN_FILE}: {e}"))?;
    let _ = fs::remove_file(dir.join(DRAFT_FILE));
    Ok(status_of(&dir, p, Vec::new()))
}

#[tauri::command]
pub fn pm_save_plan_draft(app: tauri::AppHandle, project: PmProject, text: String) -> Result<(), String> {
    save_draft_in(&root_of(&app)?, &project, &text)
}

/// Approve: the edited text becomes `plan.md` and the draft is removed.
#[tauri::command]
pub fn pm_approve_plan(app: tauri::AppHandle, project: PmProject, text: String) -> Result<PmStatus, String> {
    approve_in(&root_of(&app)?, &project, &text)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("stashhub-pm-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn project(code: Option<&Path>) -> PmProject {
        PmProject { id: "p1".into(), name: "Demo App".into(), code_path: code.map(|c| c.to_string_lossy().into_owned()) }
    }

    fn brief(files: Vec<String>) -> PmBrief {
        PmBrief { objectives: "Ship it".into(), success_criteria: "".into(), requirement_files: files }
    }

    #[test]
    fn creates_the_stash_folder_without_a_code_folder() {
        let root = tmp("create");
        let s = status_in(&root, &project(None)).unwrap();
        let dir = root.join("demo-app");
        assert_eq!(PathBuf::from(&s.stash_dir), dir);
        for f in [META, MEMORY, PROGRESS] {
            assert!(dir.join(f).is_file(), "{f} created");
        }
        assert!(dir.join(REQ_DIR).is_dir());
        assert!(!s.code_linked && !s.hooks_installed && s.brief.is_none());
        let progress = fs::read_to_string(dir.join(PROGRESS)).unwrap();
        assert!(progress.contains(NOW_START) && progress.contains(BOARD_END));

        // Found again by id after a rename; a second project with the same name gets its own folder.
        let mut renamed = project(None);
        renamed.name = "Renamed".into();
        assert_eq!(PathBuf::from(status_in(&root, &renamed).unwrap().stash_dir), dir);
        assert_eq!(meta_id(&dir).as_deref(), Some("p1"));
        let other = PmProject { id: "p2".into(), name: "Demo App".into(), code_path: None };
        assert_eq!(PathBuf::from(status_in(&root, &other).unwrap().stash_dir), root.join("demo-app-2"));
    }

    #[test]
    fn setup_links_code_folder_and_merges_settings() {
        let root = tmp("merge-root");
        let code = tmp("merge-code");
        fs::create_dir_all(code.join(".claude")).unwrap();
        fs::write(
            code.join(".claude/settings.json"),
            r#"{"permissions":{"allow":["Bash(ls)"]},"hooks":{"Stop":[{"hooks":[{"type":"command","command":"echo hi"}]}]}}"#,
        )
        .unwrap();
        let p = project(Some(&code));
        setup_in(&root, &p, &brief(vec![])).unwrap();
        let s = setup_in(&root, &p, &brief(vec![])).unwrap();

        let v: Value = serde_json::from_str(&fs::read_to_string(code.join(".claude/settings.json")).unwrap()).unwrap();
        assert_eq!(v["permissions"]["allow"][0], "Bash(ls)");
        assert_eq!(v["hooks"]["Stop"].as_array().unwrap().len(), 2, "kept user hook, added ours once");
        assert_eq!(v["hooks"]["SessionStart"].as_array().unwrap().len(), 1);
        assert!(code.join(".claude/settings.json.stashhub-backup").exists());
        assert!(s.code_linked && s.hooks_installed);
        let link = read_json(&code.join(".stashhub/project.json")).unwrap();
        assert_eq!(link["stashFolder"], s.stash_dir.as_str());
        assert!(!code.join(".stashhub/memory.md").exists(), "knowledge lives in the Stash, not the repo");
        assert!(s.brief.unwrap().contains("Ship it"));
    }

    #[test]
    fn setup_refuses_invalid_settings_json() {
        let root = tmp("invalid-root");
        let code = tmp("invalid-code");
        fs::create_dir_all(code.join(".claude")).unwrap();
        fs::write(code.join(".claude/settings.json"), "{ not json").unwrap();
        let err = setup_in(&root, &project(Some(&code)), &brief(vec![])).err().unwrap();
        assert!(err.contains("not valid JSON"));
        assert_eq!(fs::read_to_string(code.join(".claude/settings.json")).unwrap(), "{ not json");
    }

    #[test]
    fn requirements_are_copied_and_deduplicated() {
        let root = tmp("req");
        let src_dir = tmp("req-src");
        fs::write(src_dir.join("spec.md"), "v1").unwrap();
        let other = tmp("req-src2");
        fs::write(other.join("spec.md"), "v2").unwrap();
        let a = src_dir.join("spec.md").to_string_lossy().into_owned();
        let b = other.join("spec.md").to_string_lossy().into_owned();
        let p = project(None);

        let s = setup_in(&root, &p, &brief(vec![a.clone(), b])).unwrap();
        assert_eq!(s.requirement_files, vec!["requirements/spec.md", "requirements/spec-1.md"]);
        // Re-saving with stored paths (new and old form) and the same source again adds nothing new.
        let s = setup_in(&root, &p, &brief(vec![".stashhub/requirements/spec.md".into(), "requirements/spec-1.md".into(), a])).unwrap();
        assert_eq!(s.requirement_files, vec!["requirements/spec.md", "requirements/spec-1.md"]);
        assert!(s.brief.unwrap().contains("- `requirements/spec.md`"));
    }

    #[test]
    fn migrates_an_old_stashhub_folder() {
        let root = tmp("mig-root");
        let code = tmp("mig-code");
        let old = code.join(".stashhub");
        fs::create_dir_all(old.join("requirements")).unwrap();
        fs::create_dir_all(old.join("hooks")).unwrap();
        fs::write(old.join("objectives.md"), "# Project brief: Demo").unwrap();
        fs::write(old.join("project.md"), "# Project plan: Demo").unwrap();
        fs::write(old.join("memory.md"), "# Project memory\n\n## 2026-12-01 10:00 | first\n- done: a\n").unwrap();
        fs::write(old.join("requirements/spec.md"), "spec").unwrap();
        fs::write(old.join("project.json"), r#"{"stashhubProjectId":"p1","name":"Demo App"}"#).unwrap();
        fs::write(old.join("hooks/memory-hook.mjs"), "// old hook").unwrap();
        let p = project(Some(&code));

        // The Stash folder already existed with an empty memory log: the old log wins.
        status_in(&root, &project(None)).unwrap();
        let s = status_in(&root, &p).unwrap();
        assert_eq!(s.migrated.len(), 4, "{:?}", s.migrated);
        assert_eq!(s.memory_entry_count, 1);
        assert_eq!(s.plan.as_deref(), Some("# Project plan: Demo"));
        assert_eq!(s.requirement_files, vec!["requirements/spec.md"]);
        for gone in ["objectives.md", "project.md", "memory.md", "requirements"] {
            assert!(!old.join(gone).exists(), "{gone} moved out");
        }
        // The repo keeps only its link (now pointing at the Stash) and a current hook.
        assert_eq!(read_json(&old.join("project.json")).unwrap()["stashFolder"], s.stash_dir.as_str());
        assert_eq!(fs::read_to_string(old.join("hooks/memory-hook.mjs")).unwrap(), HOOK_SCRIPT);
        assert!(status_in(&root, &p).unwrap().migrated.is_empty(), "idempotent");
    }

    #[test]
    fn board_and_now_sections() {
        let root = tmp("board");
        let p = project(None);
        assert!(write_board_in(&root, &p, "## Board\n\n- a").unwrap());
        assert!(!write_board_in(&root, &p, "## Board\n\n- a").unwrap(), "unchanged board is not rewritten");
        let dir = root.join("demo-app");
        let text = fs::read_to_string(dir.join(PROGRESS)).unwrap();
        assert_eq!(get_section(&text, BOARD_START, BOARD_END).as_deref(), Some("## Board\n\n- a"));
        assert!(status_in(&root, &p).unwrap().progress_now.is_none(), "placeholder is not reported");

        fs::write(dir.join(PROGRESS), set_section(&text, NOW_START, NOW_END, "Phase 2 in progress")).unwrap();
        assert_eq!(status_in(&root, &p).unwrap().progress_now.as_deref(), Some("Phase 2 in progress"));
        assert_eq!(set_section("# x", "<a>", "</a>", "b"), "# x\n\n<a>\nb\n</a>\n");
    }

    #[test]
    fn plan_draft_then_approve() {
        let root = tmp("plan");
        let p = project(None);
        setup_in(&root, &p, &brief(vec![])).unwrap();
        save_draft_in(&root, &p, "# Project plan: Demo\n\n## Phases\n").unwrap();
        let s = status_in(&root, &p).unwrap();
        assert!(s.plan.is_none());
        assert!(s.plan_draft.unwrap().contains("## Phases"));

        let s = approve_in(&root, &p, "# Project plan: Demo (edited)\n").unwrap();
        assert_eq!(s.plan.as_deref(), Some("# Project plan: Demo (edited)\n"));
        assert!(s.plan_draft.is_none(), "draft removed after approval");
        assert!(approve_in(&root, &p, "   ").is_err());
    }

    #[test]
    fn moves_projects_to_a_new_root() {
        let from = tmp("move-from");
        let to = tmp("move-to").join("Stash");
        status_in(&from, &project(None)).unwrap();
        fs::create_dir_all(from.join("not-a-project")).unwrap();
        assert_eq!(move_projects(&from, &to).unwrap(), 1);
        assert!(to.join("demo-app").join(META).is_file());
        assert!(from.join("not-a-project").is_dir(), "unrelated folders are left alone");

        // A clash is refused before anything moves.
        status_in(&from, &project(None)).unwrap();
        assert!(move_projects(&from, &to).unwrap_err().contains("already has a folder"));
        assert!(from.join("demo-app").is_dir());
    }

    /// Calls the real Claude Code CLI (uses the signed-in account). Run with:
    /// "Fill up with Stasher" against the real CLI, from a requirement file and from a code folder.
    /// cargo test --lib brief_draft_live -- --ignored --nocapture
    #[tokio::test]
    #[ignore]
    async fn brief_draft_live() {
        let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from);
        let src = tmp("brief-live-files");
        fs::write(src.join("spec.md"), "# CSV export\n\n1. Users export the table as CSV.\n2. Export must finish in under 5 seconds for 10k rows.\n3. Admins can schedule a weekly export by email.\n").unwrap();
        let files = vec![src.join("spec.md")];
        let reply = run_claude(&src, &[], brief_prompt("Demo", &files, false, "", ""), home.clone()).await.expect("claude run (files)");
        let d = parse_brief(&reply).expect("brief from files");
        println!("FROM FILES\n{}\n---\n{}\n", d.objectives, d.success_criteria);
        assert!(d.success_criteria.to_lowercase().contains("5 second") || d.success_criteria.contains("10k") || d.success_criteria.contains("10,000"));

        let code = tmp("brief-live-code");
        fs::write(code.join("README.md"), "# tally\n\nA command-line tool that counts words, lines and characters in text files, like wc, but also prints the 10 most common words. Must handle files over 1 GB without loading them into memory.\n").unwrap();
        fs::write(code.join("Cargo.toml"), "[package]\nname = \"tally\"\nversion = \"0.1.0\"\nedition = \"2021\"\n").unwrap();
        let reply = run_claude(&code, &[], brief_prompt("tally", &[], true, "", ""), home).await.expect("claude run (code)");
        let d = parse_brief(&reply).expect("brief from code");
        println!("FROM CODE\n{}\n---\n{}", d.objectives, d.success_criteria);
        assert!(d.objectives.to_lowercase().contains("word"));
    }

    /// cargo test --lib plan_draft_live -- --ignored --nocapture
    #[tokio::test]
    #[ignore]
    async fn plan_draft_live() {
        let root = tmp("live");
        let src = tmp("live-src");
        fs::write(src.join("spec.md"), "# CSV export\n\n1. Users export the table as CSV.\n2. Export must finish in under 5 seconds for 10k rows.\n3. Admins can schedule a weekly export by email.\n").unwrap();
        let p = project(None);
        let mut b = brief(vec![src.join("spec.md").to_string_lossy().into_owned()]);
        b.objectives = "Add data export to the reporting tool".into();
        let s = setup_in(&root, &p, &b).unwrap();
        let dir = PathBuf::from(s.stash_dir);

        let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from);
        let plan = run_claude(&dir, &[], plan_prompt("Demo", &dir, false, None, None), home).await.expect("claude run");
        println!("{plan}");
        assert!(plan.contains("## Phases"), "plan has phases");
        assert!(plan.to_lowercase().contains("spec.md"), "requirements cite the file");
        assert!(!dir.join("src").exists(), "Claude did not write files");
    }

    #[test]
    fn brief_reply_and_paths() {
        let d = parse_brief("Here it is:\n```json\n{\"objectives\": \"- Build X\", \"successCriteria\": \"- X ships\"}\n```").unwrap();
        assert_eq!(d, BriefDraft { objectives: "- Build X".into(), success_criteria: "- X ships".into() });
        assert!(parse_brief("no json here").is_err());
        assert!(parse_brief("{\"objectives\": \"\", \"successCriteria\": \"\"}").is_err());

        let dir = std::env::temp_dir().join(format!("pm-brief-{}", std::process::id()));
        fs::create_dir_all(dir.join("requirements")).unwrap();
        fs::write(dir.join("requirements").join("spec.md"), "x").unwrap();
        assert_eq!(requirement_path(Some(&dir), "requirements/spec.md"), Some(dir.join("requirements").join("spec.md")));
        assert_eq!(requirement_path(Some(&dir), ".stashhub/requirements/spec.md"), Some(dir.join("requirements").join("spec.md")));
        assert_eq!(requirement_path(None, "requirements/spec.md"), None);
        let abs = dir.join("requirements").join("spec.md").to_string_lossy().into_owned();
        assert!(requirement_path(None, &abs).is_some());
        let p = brief_prompt("Demo", &[dir.join("a.pdf")], false, "", "");
        assert!(p.contains("a.pdf") && p.contains("successCriteria") && !p.contains("<objectives>"));
        assert!(brief_prompt("Demo", &[], true, "- keep me", "").contains("- keep me"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn plan_prompt_and_fence() {
        let dir = PathBuf::from("C:\\Users\\me\\Stash\\demo");
        let p = plan_prompt("Demo", &dir, true, Some("old"), Some("merge phase 2 and 3"));
        assert!(p.contains("C:/Users/me/Stash/demo/requirements/") && p.contains("<draft>\nold") && p.contains("merge phase 2"));
        assert!(p.contains("project's code"));
        assert!(!plan_prompt("Demo", &dir, false, None, None).contains("<draft>"));
        assert!(!plan_prompt("Demo", &dir, false, None, None).contains("project's code"));
        assert_eq!(strip_fence("```markdown\n# Plan\n- a\n```"), "# Plan\n- a");
        assert_eq!(strip_fence("# Plan"), "# Plan");
    }

    #[test]
    fn memory_is_parsed_newest_first() {
        let root = tmp("mem");
        let p = project(None);
        let s = status_in(&root, &p).unwrap();
        let mut text = fs::read_to_string(&s.memory_path).unwrap();
        text.push_str("\n## 2026-12-01 10:00 | first\n- done: a\n\n## 2026-12-02 11:00 | second\n- done: b\n");
        fs::write(&s.memory_path, &text).unwrap();
        setup_in(&root, &p, &brief(vec![])).unwrap();
        let s = status_in(&root, &p).unwrap();
        assert_eq!(s.memory_entry_count, 2);
        assert_eq!(s.memory[0].title, "2026-12-02 11:00 | second");
        assert_eq!(s.memory[1].body, "- done: a");
    }

    #[test]
    fn slugs() {
        assert_eq!(slugify("StashHub"), "stashhub");
        assert_eq!(slugify("  Project A / v2 "), "project-a-v2");
        assert_eq!(slugify("!!!"), "project");
    }
}

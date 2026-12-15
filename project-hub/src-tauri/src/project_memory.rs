// Shared, account-independent project memory for Claude Code.
//
// The user runs Claude under more than one account (desktop app + CLI). Their
// own memories don't overlap, so StashHub keeps one memory per project *inside
// the project folder*, where every account can read and write it:
//
//   <project>/.stashhub/project.json          — link back to the StashHub project
//   <project>/.stashhub/objectives.md         — the brief (objectives, success, requirement files)
//   <project>/.stashhub/requirements/*        — copies of the requirement files
//   <project>/.stashhub/memory.md             — append-only log, one `## ` entry per finished task
//   <project>/.stashhub/project.md            — the phased plan the user approved (drafted by Claude)
//   <project>/.stashhub/project.draft.md      — the plan while it is being drafted / edited
//   <project>/.stashhub/hooks/memory-hook.mjs — SessionStart / Stop hook (see resources/)
//   <project>/.claude/settings.json           — hooks merged in (existing settings kept)

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

const HOOK_SCRIPT: &str = include_str!("../../claude-skill/stash/scripts/memory-hook.mjs");
const HOOK_MARKER: &str = ".stashhub/hooks/memory-hook.mjs";
const STORE: &str = ".stashhub";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PmBrief {
    project_id: String,
    project_name: String,
    objectives: String,
    success_criteria: String,
    /// Absolute paths picked by the user, or paths already relative to the
    /// project (`.stashhub/requirements/…`) from an earlier save.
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
    path: String,
    folder_exists: bool,
    linked: bool,
    hooks_installed: bool,
    objectives: Option<String>,
    requirement_files: Vec<String>,
    memory_path: String,
    /// Newest first.
    memory: Vec<PmEntry>,
    memory_entry_count: usize,
    /// Approved plan (`project.md`).
    plan: Option<String>,
    /// Unapproved draft (`project.draft.md`).
    plan_draft: Option<String>,
}

fn store_dir(root: &Path) -> PathBuf {
    root.join(STORE)
}

fn rel(p: &str) -> String {
    p.replace('\\', "/")
}

fn project_dir(path: &str) -> Result<PathBuf, String> {
    let p = PathBuf::from(path.trim());
    if path.trim().is_empty() {
        return Err("no project folder set".into());
    }
    if !p.is_dir() {
        return Err(format!("folder not found: {}", p.display()));
    }
    Ok(p)
}

/// Copy one requirement file into `.stashhub/requirements/`, returning its
/// project-relative path. Files already inside the store are kept as-is.
fn copy_requirement(root: &Path, src: &str) -> Result<String, String> {
    let req_dir = store_dir(root).join("requirements");
    let normalized = rel(src);
    if normalized.starts_with(".stashhub/requirements/") {
        return if root.join(&normalized).is_file() {
            Ok(normalized)
        } else {
            Err(format!("requirement file missing: {normalized}"))
        };
    }

    let src_path = PathBuf::from(src);
    if !src_path.is_file() {
        return Err(format!("requirement file not found: {src}"));
    }
    let name = src_path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| format!("bad file name: {src}"))?
        .to_string();
    let stem = src_path.file_stem().and_then(|s| s.to_str()).unwrap_or("file").to_string();
    let ext = src_path.extension().and_then(|s| s.to_str()).map(|e| format!(".{e}")).unwrap_or_default();

    let src_bytes = fs::read(&src_path).map_err(|e| format!("read {src}: {e}"))?;
    let mut dest_name = name.clone();
    let mut n = 1;
    loop {
        let dest = req_dir.join(&dest_name);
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
    Ok(format!(".stashhub/requirements/{dest_name}"))
}

fn render_brief(brief: &PmBrief, files: &[String]) -> String {
    let section = |s: &str| {
        let t = s.trim();
        if t.is_empty() { "_Not set._".to_string() } else { t.to_string() }
    };
    let mut out = format!(
        "# Project brief: {}\n\n> Managed by StashHub. Edit it there; changes made here are overwritten.\n\n## Objectives\n\n{}\n\n## What success looks like\n\n{}\n\n## Requirement files\n\n",
        brief.project_name.trim(),
        section(&brief.objectives),
        section(&brief.success_criteria),
    );
    if files.is_empty() {
        out.push_str("_None attached._\n");
    } else {
        out.push_str("Read the ones relevant to your task before you start:\n\n");
        for f in files {
            out.push_str(&format!("- `{f}`\n"));
        }
    }
    out
}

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
                    hs.iter().any(|h| {
                        h.get("command").and_then(Value::as_str).is_some_and(|c| c.contains(HOOK_MARKER))
                    })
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
        Ok(raw) => serde_json::from_str(&raw).map(Some).map_err(|e| {
            format!("{} is not valid JSON ({e}); fix it, then save the brief again", path.display())
        }),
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
    let obj = settings
        .as_object_mut()
        .ok_or_else(|| format!("{} must contain a JSON object", path.display()))?;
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
        let arr = groups
            .as_array_mut()
            .ok_or_else(|| format!("\"hooks.{event}\" in {} must be an array", path.display()))?;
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

const MEMORY_HEADER: &str = "# Project memory\n\n\
Shared by every Claude account that works on this project (written by agents, shown in StashHub).\n\
Append-only: add new entries at the end and never edit or delete earlier ones.\n";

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

fn list_requirements(root: &Path) -> Vec<String> {
    let mut out: Vec<String> = fs::read_dir(store_dir(root).join("requirements"))
        .map(|rd| {
            rd.flatten()
                .filter(|e| e.path().is_file())
                .filter_map(|e| e.file_name().to_str().map(|n| format!(".stashhub/requirements/{n}")))
                .collect()
        })
        .unwrap_or_default();
    out.sort();
    out
}

fn status_of(path: &str) -> PmStatus {
    let root = PathBuf::from(path.trim());
    let store = store_dir(&root);
    let memory_path = store.join("memory.md");
    let mut memory = parse_memory(&fs::read_to_string(&memory_path).unwrap_or_default());
    let memory_entry_count = memory.len();
    memory.reverse();
    memory.truncate(50);
    PmStatus {
        path: path.to_string(),
        folder_exists: root.is_dir(),
        linked: store.join("project.json").is_file(),
        hooks_installed: hooks_installed(&root),
        objectives: fs::read_to_string(store.join("objectives.md")).ok(),
        requirement_files: list_requirements(&root),
        memory_path: memory_path.to_string_lossy().into_owned(),
        memory,
        memory_entry_count,
        plan: fs::read_to_string(store.join(PLAN_FILE)).ok(),
        plan_draft: fs::read_to_string(store.join(DRAFT_FILE)).ok(),
    }
}

#[tauri::command]
pub fn pm_status(path: String) -> PmStatus {
    status_of(&path)
}

/// Write the brief into the project folder and wire up the Claude Code hooks.
/// Safe to call repeatedly: memory is never touched once it exists, the hook
/// script is refreshed, and hooks are only added if missing.
#[tauri::command]
pub fn pm_setup(path: String, brief: PmBrief) -> Result<PmStatus, String> {
    let root = project_dir(&path)?;
    let store = store_dir(&root);
    for sub in ["hooks", "requirements"] {
        fs::create_dir_all(store.join(sub)).map_err(|e| format!("create {STORE}/{sub}: {e}"))?;
    }

    let mut files = Vec::new();
    for f in &brief.requirement_files {
        let r = copy_requirement(&root, f)?;
        if !files.contains(&r) {
            files.push(r);
        }
    }

    let write = |name: &str, text: &str| {
        fs::write(store.join(name), text).map_err(|e| format!("write {STORE}/{name}: {e}"))
    };
    write("objectives.md", &render_brief(&brief, &files))?;
    let link = json!({
        "stashhubProjectId": brief.project_id,
        "name": brief.project_name,
        "updatedAt": chrono::Utc::now().to_rfc3339(),
    });
    write("project.json", &format!("{}\n", serde_json::to_string_pretty(&link).unwrap()))?;
    write("hooks/memory-hook.mjs", HOOK_SCRIPT)?;
    if !store.join("memory.md").exists() {
        write("memory.md", MEMORY_HEADER)?;
    }

    install_hooks(&root)?;

    let mut status = status_of(&path);
    // Report only what this brief references, in the user's order.
    status.requirement_files = files;
    Ok(status)
}

// ---------------------------------------------------------------- project plan
//
// Claude Code drafts the plan headless (`claude -p`) inside the project folder,
// limited to read-only tools, so it can open the brief and the requirement files
// (PDFs included) with the user's normal Claude CLI account. The user edits the
// draft in StashHub; approving it writes `project.md`, which the session hook
// then gives every Claude session.

const PLAN_FILE: &str = "project.md";
const DRAFT_FILE: &str = "project.draft.md";
const DRAFT_TIMEOUT_SECS: u64 = 15 * 60;

fn plan_prompt(name: &str, current: Option<&str>, feedback: Option<&str>) -> String {
    let mut p = format!(
        "You are drafting the project plan for the StashHub project \"{name}\".\n\n\
Read .stashhub/objectives.md (the project brief) and every file in .stashhub/requirements/ \
(the Read tool opens PDFs and images too). If the folder already contains code, skim the README \
and top-level layout so the plan fits what exists.\n\n\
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

async fn run_claude(root: &Path, prompt: String, home: Option<PathBuf>) -> Result<String, String> {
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
        ])
        .current_dir(root)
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
                .ok_or_else(|| "Claude returned an empty plan".to_string()),
            Some(v) => Err(format!(
                "Claude Code reported an error: {}",
                v.get("result").and_then(Value::as_str).unwrap_or("unknown")
            )),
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
    path: String,
    project_name: String,
    current: Option<String>,
    feedback: Option<String>,
) -> Result<String, String> {
    use tauri::Manager;
    let root = project_dir(&path)?;
    if !store_dir(&root).join("objectives.md").is_file() {
        return Err("Save the project brief first (it writes .stashhub/objectives.md for Claude to read).".into());
    }
    let feedback = feedback.filter(|f| !f.trim().is_empty());
    let prompt = plan_prompt(&project_name, current.as_deref(), feedback.as_deref());
    let plan = run_claude(&root, prompt, app.path().home_dir().ok()).await?;
    fs::write(store_dir(&root).join(DRAFT_FILE), &plan).map_err(|e| format!("save draft: {e}"))?;
    Ok(plan)
}

#[tauri::command]
pub fn pm_save_plan_draft(path: String, text: String) -> Result<(), String> {
    let root = project_dir(&path)?;
    fs::create_dir_all(store_dir(&root)).map_err(|e| e.to_string())?;
    fs::write(store_dir(&root).join(DRAFT_FILE), text).map_err(|e| format!("save draft: {e}"))
}

/// Approve: the edited text becomes `project.md` and the draft is removed.
#[tauri::command]
pub fn pm_approve_plan(path: String, text: String) -> Result<PmStatus, String> {
    let root = project_dir(&path)?;
    let store = store_dir(&root);
    if text.trim().is_empty() {
        return Err("The plan is empty.".into());
    }
    fs::create_dir_all(&store).map_err(|e| e.to_string())?;
    let body = format!("{}\n", text.trim_end());
    fs::write(store.join(PLAN_FILE), body).map_err(|e| format!("write {STORE}/{PLAN_FILE}: {e}"))?;
    let _ = fs::remove_file(store.join(DRAFT_FILE));
    Ok(status_of(&path))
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

    fn brief(files: Vec<String>) -> PmBrief {
        PmBrief {
            project_id: "p1".into(),
            project_name: "Demo".into(),
            objectives: "Ship it".into(),
            success_criteria: "".into(),
            requirement_files: files,
        }
    }

    #[test]
    fn setup_merges_existing_settings_and_is_idempotent() {
        let root = tmp("merge");
        fs::create_dir_all(root.join(".claude")).unwrap();
        fs::write(
            root.join(".claude/settings.json"),
            r#"{"permissions":{"allow":["Bash(ls)"]},"hooks":{"Stop":[{"hooks":[{"type":"command","command":"echo hi"}]}]}}"#,
        )
        .unwrap();
        let p = root.to_string_lossy().into_owned();

        pm_setup(p.clone(), brief(vec![])).unwrap();
        pm_setup(p.clone(), brief(vec![])).unwrap();

        let v: Value = serde_json::from_str(&fs::read_to_string(root.join(".claude/settings.json")).unwrap()).unwrap();
        assert_eq!(v["permissions"]["allow"][0], "Bash(ls)");
        assert_eq!(v["hooks"]["Stop"].as_array().unwrap().len(), 2, "kept user hook, added ours once");
        assert_eq!(v["hooks"]["SessionStart"].as_array().unwrap().len(), 1);
        assert!(root.join(".claude/settings.json.stashhub-backup").exists());
        assert!(pm_status(p).hooks_installed);
    }

    #[test]
    fn setup_refuses_invalid_settings_json() {
        let root = tmp("invalid");
        fs::create_dir_all(root.join(".claude")).unwrap();
        fs::write(root.join(".claude/settings.json"), "{ not json").unwrap();
        let err = pm_setup(root.to_string_lossy().into_owned(), brief(vec![])).err().unwrap();
        assert!(err.contains("not valid JSON"));
        assert_eq!(fs::read_to_string(root.join(".claude/settings.json")).unwrap(), "{ not json");
    }

    #[test]
    fn requirements_are_copied_and_deduplicated() {
        let root = tmp("req");
        let src_dir = tmp("req-src");
        fs::write(src_dir.join("spec.md"), "v1").unwrap();
        let other = tmp("req-src2");
        fs::write(other.join("spec.md"), "v2").unwrap();
        let p = root.to_string_lossy().into_owned();
        let a = src_dir.join("spec.md").to_string_lossy().into_owned();
        let b = other.join("spec.md").to_string_lossy().into_owned();

        let s = pm_setup(p.clone(), brief(vec![a.clone(), b])).unwrap();
        assert_eq!(s.requirement_files, vec![".stashhub/requirements/spec.md", ".stashhub/requirements/spec-1.md"]);
        // Re-saving with the stored relative path and the same source again adds nothing new.
        let s = pm_setup(p, brief(vec![".stashhub/requirements/spec.md".into(), a])).unwrap();
        assert_eq!(s.requirement_files, vec![".stashhub/requirements/spec.md"]);
        assert!(fs::read_to_string(root.join(".stashhub/objectives.md")).unwrap().contains("Ship it"));
    }

    #[test]
    fn plan_draft_then_approve() {
        let root = tmp("plan");
        let p = root.to_string_lossy().into_owned();
        pm_setup(p.clone(), brief(vec![])).unwrap();
        pm_save_plan_draft(p.clone(), "# Project plan: Demo\n\n## Phases\n".into()).unwrap();
        let s = pm_status(p.clone());
        assert!(s.plan.is_none());
        assert!(s.plan_draft.unwrap().contains("## Phases"));

        let s = pm_approve_plan(p.clone(), "# Project plan: Demo (edited)\n".into()).unwrap();
        assert_eq!(s.plan.as_deref(), Some("# Project plan: Demo (edited)\n"));
        assert!(s.plan_draft.is_none(), "draft removed after approval");
        assert!(pm_approve_plan(p, "   ".into()).is_err());
    }

    /// Calls the real Claude Code CLI (uses the signed-in account). Run with:
    /// cargo test --lib plan_draft_live -- --ignored --nocapture
    #[tokio::test]
    #[ignore]
    async fn plan_draft_live() {
        let root = tmp("live");
        let src = tmp("live-src");
        fs::write(src.join("spec.md"), "# CSV export\n\n1. Users export the table as CSV.\n2. Export must finish in under 5 seconds for 10k rows.\n3. Admins can schedule a weekly export by email.\n").unwrap();
        let p = root.to_string_lossy().into_owned();
        let mut b = brief(vec![src.join("spec.md").to_string_lossy().into_owned()]);
        b.objectives = "Add data export to the reporting tool".into();
        pm_setup(p, b).unwrap();

        let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from);
        let plan = run_claude(&root, plan_prompt("Demo", None, None), home).await.expect("claude run");
        println!("{plan}");
        assert!(plan.contains("## Phases"), "plan has phases");
        assert!(plan.to_lowercase().contains("spec.md"), "requirements cite the file");
        assert!(!root.join("src").exists(), "Claude did not write files");
    }

    #[test]
    fn plan_prompt_and_fence() {
        let p = plan_prompt("Demo", Some("old"), Some("merge phase 2 and 3"));
        assert!(p.contains(".stashhub/requirements/") && p.contains("<draft>\nold") && p.contains("merge phase 2"));
        assert!(!plan_prompt("Demo", None, None).contains("<draft>"));
        assert_eq!(strip_fence("```markdown\n# Plan\n- a\n```"), "# Plan\n- a");
        assert_eq!(strip_fence("# Plan"), "# Plan");
    }

    #[test]
    fn memory_is_kept_and_parsed_newest_first() {
        let root = tmp("mem");
        let p = root.to_string_lossy().into_owned();
        pm_setup(p.clone(), brief(vec![])).unwrap();
        let mem = root.join(".stashhub/memory.md");
        let mut text = fs::read_to_string(&mem).unwrap();
        text.push_str("\n## 2026-12-01 10:00 | first\n- done: a\n\n## 2026-12-02 11:00 | second\n- done: b\n");
        fs::write(&mem, &text).unwrap();
        pm_setup(p.clone(), brief(vec![])).unwrap();
        let s = pm_status(p);
        assert_eq!(s.memory_entry_count, 2);
        assert_eq!(s.memory[0].title, "2026-12-02 11:00 | second");
        assert_eq!(s.memory[1].body, "- done: a");
    }
}

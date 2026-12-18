//! Claude Code sessions run by StashHub, each as one Claude account.
//!
//! - Terminal: the real interactive `claude` in a pseudo-terminal (ConPTY on
//!   Windows), drawn by xterm.js. Signing in (`claude auth login`) and Remote
//!   Control (`--remote-control`) run here too.
//! - Chat: `claude -p` in streaming JSON mode. StashHub answers its permission
//!   prompts (`--permission-prompt-tool stdio`: the CLI sends `can_use_tool`
//!   control requests on stdout and waits for a `control_response` on stdin).
//!
//! Output reaches the webview as one event, `claude-session`, with
//! `{ id, kind, data }`: kind "data" (terminal text), "line" (one stream-json
//! line), "stderr" (chat stderr) or "exit" (data = exit code).

use crate::claude_accounts::{claude_exe, default_config_dir, home_dir, nested_vars, resolve};
use crate::project_memory::{session_dir, PmProject};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

enum Session {
    Term {
        writer: Box<dyn Write + Send>,
        master: Box<dyn MasterPty + Send>,
        killer: Box<dyn ChildKiller + Send + Sync>,
    },
    Chat {
        stdin: std::process::ChildStdin,
        child: Arc<Mutex<std::process::Child>>,
    },
}

#[derive(Default)]
pub struct Sessions(Mutex<HashMap<String, Session>>);

impl Sessions {
    /// Stop every session (on app exit, so no `claude` is left running).
    pub fn stop_all(&self) {
        let mut map = self.0.lock().unwrap();
        for (_, s) in map.drain() {
            stop(s);
        }
    }
}

fn stop(s: Session) {
    match s {
        Session::Term { mut killer, .. } => {
            let _ = killer.kill();
        }
        Session::Chat { child, .. } => {
            let _ = child.lock().unwrap().kill();
        }
    }
}

#[derive(Serialize, Clone)]
struct SessionEvent<'a> {
    id: &'a str,
    kind: &'a str,
    data: String,
}

fn emit(app: &tauri::AppHandle, id: &str, kind: &str, data: String) {
    let _ = app.emit("claude-session", SessionEvent { id, kind, data });
}

static NEXT: AtomicU64 = AtomicU64::new(1);
fn new_id(prefix: &str) -> String {
    let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    format!("{prefix}-{t:x}-{}", NEXT.fetch_add(1, Ordering::Relaxed))
}

/// The session's folder: the project's (code folder, else its Stash folder),
/// else `cwd`, else the home folder.
fn working_dir(app: &tauri::AppHandle, home: &Path, project: Option<&PmProject>, cwd: Option<String>) -> Result<PathBuf, String> {
    if let Some(p) = project {
        return session_dir(app, p);
    }
    let dir = cwd.filter(|c| !c.trim().is_empty()).map(PathBuf::from).unwrap_or_else(|| home.to_path_buf());
    if !dir.is_dir() {
        return Err(format!("Folder not found: {}", dir.display()));
    }
    Ok(dir)
}

/// Splits a byte stream into UTF-8 text without breaking a character across
/// two events.
#[derive(Default)]
struct Utf8Chunks(Vec<u8>);

impl Utf8Chunks {
    fn push(&mut self, bytes: &[u8]) -> String {
        self.0.extend_from_slice(bytes);
        match std::str::from_utf8(&self.0) {
            Ok(s) => {
                let out = s.to_string();
                self.0.clear();
                out
            }
            Err(e) if e.error_len().is_none() => {
                // Incomplete character at the end: keep it for the next read.
                let keep = self.0.split_off(e.valid_up_to());
                let out = String::from_utf8(std::mem::replace(&mut self.0, keep)).unwrap_or_default();
                out
            }
            Err(_) => {
                let out = String::from_utf8_lossy(&self.0).into_owned();
                self.0.clear();
                out
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TermStart {
    account: String,
    #[serde(default)]
    project: Option<PmProject>,
    cwd: Option<String>,
    /// Arguments for `claude` (e.g. ["auth", "login"] or ["--remote-control", "name"]).
    #[serde(default)]
    args: Vec<String>,
    cols: u16,
    rows: u16,
    /// A plain shell (PowerShell on Windows) instead of `claude`: the right panel's terminal.
    #[serde(default)]
    shell: bool,
    /// Give this `claude` the built-in browser's tools (not for sign-in terminals).
    #[serde(default)]
    browser: bool,
}

/// `--mcp-config <file>…` for a session: StashHub's browser tools, when their server
/// is running, and GitHub for an account that has no GitHub server of its own.
/// Last on the command line: the option takes every value after it.
fn session_mcp(app: &tauri::AppHandle, home: &Path, account_dir: Option<&PathBuf>) -> Vec<String> {
    let mut files: Vec<String> = Vec::new();
    if let Some(p) = app.try_state::<crate::browser_mcp::BrowserMcp>().and_then(|s| s.config.clone()) {
        files.push(p.to_string_lossy().into_owned());
    }
    if let Some(p) = github_mcp_file(home, account_dir) {
        files.push(p.to_string_lossy().into_owned());
    }
    if files.is_empty() {
        return vec![];
    }
    let mut args = vec!["--mcp-config".to_string()];
    args.extend(files);
    args
}

/// Claude Code's `.claude.json` for an account: `<dir>/.claude.json` for an extra
/// account, else the default config's (`$CLAUDE_CONFIG_DIR/.claude.json` or `~/.claude.json`).
fn claude_json_path(home: &Path, config_env: Option<&PathBuf>) -> PathBuf {
    match config_env {
        Some(d) => d.join(".claude.json"),
        None => match std::env::var_os("CLAUDE_CONFIG_DIR") {
            Some(d) => PathBuf::from(d).join(".claude.json"),
            None => home.join(".claude.json"),
        },
    }
}

fn read_json(path: &Path) -> Option<serde_json::Value> {
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

/// The GitHub MCP server an extra account should borrow: the default config's
/// user-scope `github` server, unless the account has its own. Settings step 3 and
/// `stash setup-github` register it only in the default config, so without this the
/// extra accounts' sessions have no GitHub tools and can't open PRs.
fn borrowed_github_server(account: Option<&serde_json::Value>, default: Option<&serde_json::Value>) -> Option<serde_json::Value> {
    if account.and_then(|a| a.pointer("/mcpServers/github")).is_some() {
        return None;
    }
    default?.pointer("/mcpServers/github").filter(|s| s.is_object()).cloned()
}

/// Writes `~/.stashhub/github-mcp.json` with the borrowed server and returns it;
/// `None` for the default account, an account with its own server, or no server at all.
/// The file holds the same token as `~/.claude.json`, in the same user-only home folder.
fn github_mcp_file(home: &Path, account_dir: Option<&PathBuf>) -> Option<PathBuf> {
    let account_dir = account_dir?;
    let server = borrowed_github_server(
        read_json(&claude_json_path(home, Some(account_dir))).as_ref(),
        read_json(&claude_json_path(home, None)).as_ref(),
    )?;
    let dir = home.join(".stashhub");
    std::fs::create_dir_all(&dir).ok()?;
    let path = dir.join("github-mcp.json");
    let config = serde_json::json!({ "mcpServers": { "github": server } });
    std::fs::write(&path, serde_json::to_vec_pretty(&config).ok()?)
        .map_err(|e| log::warn!("github MCP config: {e}"))
        .ok()?;
    Some(path)
}

#[tauri::command]
pub fn term_start(app: tauri::AppHandle, opts: TermStart) -> Result<String, String> {
    let home = home_dir(&app)?;
    let account = resolve(&home, &opts.account)?;
    let exe = if opts.shell {
        PathBuf::from(if cfg!(windows) { "powershell.exe".into() } else { std::env::var("SHELL").unwrap_or_else(|_| "bash".into()) })
    } else {
        claude_exe(&home).ok_or("Claude Code is not installed (the `claude` command was not found).")?
    };
    let cwd = working_dir(&app, &home, opts.project.as_ref(), opts.cwd)?;

    let pair = native_pty_system()
        .openpty(PtySize { rows: opts.rows.max(5), cols: opts.cols.max(20), pixel_width: 0, pixel_height: 0 })
        .map_err(|e| format!("open terminal: {e}"))?;
    // A .cmd shim (npm installs) has to go through cmd.exe.
    let is_script = exe.extension().is_some_and(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"));
    let mut cmd = if is_script {
        let mut c = CommandBuilder::new("cmd.exe");
        c.arg("/c");
        c.arg(&exe);
        c
    } else {
        CommandBuilder::new(&exe)
    };
    if opts.shell && cfg!(windows) {
        cmd.arg("-NoLogo");
    }
    cmd.args(&opts.args);
    if opts.browser && !opts.shell {
        cmd.args(session_mcp(&app, &home, account.config_env.as_ref()));
    }
    cmd.cwd(&cwd);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    for v in nested_vars() {
        cmd.env_remove(v);
    }
    // A shell run from here starts `claude` as this account too.
    if let Some(d) = &account.config_env {
        cmd.env("CLAUDE_CONFIG_DIR", d);
    }

    let mut child = pair.slave.spawn_command(cmd).map_err(|e| format!("start claude: {e}"))?;
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let killer = child.clone_killer();

    let id = new_id("term");
    app.state::<Sessions>()
        .0
        .lock()
        .unwrap()
        .insert(id.clone(), Session::Term { writer, master: pair.master, killer });

    {
        let (app, id) = (app.clone(), id.clone());
        std::thread::spawn(move || {
            let mut buf = [0u8; 16 * 1024];
            let mut text = Utf8Chunks::default();
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let s = text.push(&buf[..n]);
                        if !s.is_empty() {
                            emit(&app, &id, "data", s);
                        }
                    }
                }
            }
        });
    }
    {
        let (app, id) = (app.clone(), id.clone());
        std::thread::spawn(move || {
            let code = child.wait().map(|s| s.exit_code() as i64).unwrap_or(-1);
            // Dropping the session closes the pseudo-terminal, which ends the reader.
            app.state::<Sessions>().0.lock().unwrap().remove(&id);
            emit(&app, &id, "exit", code.to_string());
        });
    }
    Ok(id)
}

#[tauri::command]
pub fn term_write(app: tauri::AppHandle, id: String, data: String) -> Result<(), String> {
    let sessions = app.state::<Sessions>();
    let mut map = sessions.0.lock().unwrap();
    match map.get_mut(&id) {
        Some(Session::Term { writer, .. }) => {
            writer.write_all(data.as_bytes()).and_then(|_| writer.flush()).map_err(|e| e.to_string())
        }
        _ => Err("This terminal has ended".into()),
    }
}

#[tauri::command]
pub fn term_resize(app: tauri::AppHandle, id: String, cols: u16, rows: u16) -> Result<(), String> {
    let sessions = app.state::<Sessions>();
    let map = sessions.0.lock().unwrap();
    match map.get(&id) {
        Some(Session::Term { master, .. }) => master
            .resize(PtySize { rows: rows.max(5), cols: cols.max(20), pixel_width: 0, pixel_height: 0 })
            .map_err(|e| e.to_string()),
        _ => Ok(()),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatStart {
    account: String,
    #[serde(default)]
    project: Option<PmProject>,
    cwd: Option<String>,
    model: Option<String>,
    permission_mode: Option<String>,
    #[serde(default)]
    effort: Option<String>,
    /// Continue an earlier session by id.
    resume: Option<String>,
    /// With `resume`: start a copy of that conversation under a new id
    /// (`--fork-session`), leaving the original as it was.
    #[serde(default)]
    fork: bool,
    /// The new session's id (`--session-id`), so a fork is known before Claude replies.
    #[serde(default)]
    session_id: Option<String>,
}

/// The built-in tools a chat gets: exactly Claude Code's default print-mode set (2.1.351)
/// plus the task tools, which print mode leaves out unless `--tools` names them.
/// They give the chat its step checklist, and AskUserQuestion its question cards
/// (both the user's requests; questions arrive as permission prompts). `--tools` takes
/// names only ("default" can't be combined with names), and names the installed
/// CLI doesn't know are ignored, so the list is safe across versions.
const CHAT_TOOLS: &str = "Task,Bash,CronCreate,CronDelete,CronList,Edit,EnterWorktree,ExitWorktree,Glob,Grep,\
ListAgents,LSP,McpTaskCheck,Monitor,NotebookEdit,PowerShell,PublishPlugin,PushNotification,Read,RemoteTrigger,\
ReportFindings,ScheduleWakeup,SendMessage,ShareOnboardingGuide,Skill,TaskStop,ToolSearch,WebSearch,Workflow,Write,\
TaskCreate,TaskGet,TaskList,TaskUpdate,AskUserQuestion";

/// This computer's name. Saved sessions are listed per machine, because Claude
/// Code's transcript, and so `--resume`, only exists where the session ran.
#[tauri::command]
pub fn machine_name() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .filter(|n| !n.trim().is_empty())
        .unwrap_or_else(|| "this-computer".into())
}

pub(crate) fn chat_args(opts: &ChatStart) -> Vec<String> {
    let mut args: Vec<String> = [
        "-p",
        "--input-format", "stream-json",
        "--output-format", "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--permission-prompts", "host",
        "--permission-prompt-tool", "stdio",
        "--tools", CHAT_TOOLS,
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    for (flag, v) in [("--model", &opts.model), ("--permission-mode", &opts.permission_mode), ("--effort", &opts.effort), ("--resume", &opts.resume)] {
        if let Some(v) = v.as_ref().filter(|v| !v.trim().is_empty()) {
            args.push(flag.into());
            args.push(v.clone());
        }
    }
    // Checked against the CLI: --resume A --fork-session --session-id B answers
    // with A's history and saves the conversation as B.
    if opts.fork && args.iter().any(|a| a == "--resume") {
        args.push("--fork-session".into());
        if let Some(id) = opts.session_id.as_ref().filter(|v| is_session_id(v)) {
            args.push("--session-id".into());
            args.push(id.clone());
        }
    }
    args
}

/// A Claude Code session id: a UUID (hex digits and dashes), never a path.
fn is_session_id(id: &str) -> bool {
    !id.is_empty() && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

#[tauri::command]
pub fn chat_start(app: tauri::AppHandle, opts: ChatStart) -> Result<String, String> {
    let home = home_dir(&app)?;
    let account = resolve(&home, &opts.account)?;
    let exe = claude_exe(&home).ok_or("Claude Code is not installed (the `claude` command was not found).")?;
    let cwd = working_dir(&app, &home, opts.project.as_ref(), opts.cwd.clone())?;

    let is_script = exe.extension().is_some_and(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"));
    let mut cmd = if is_script {
        let mut c = std::process::Command::new("cmd.exe");
        c.arg("/c").arg(&exe);
        c
    } else {
        std::process::Command::new(&exe)
    };
    cmd.args(chat_args(&opts))
        .args(session_mcp(&app, &home, account.config_env.as_ref()))
        .current_dir(&cwd)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    crate::claude_accounts::strip_nested_env(&mut cmd);
    if let Some(d) = &account.config_env {
        cmd.env("CLAUDE_CONFIG_DIR", d);
    }
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW

    let mut child = cmd.spawn().map_err(|e| format!("start claude: {e}"))?;
    let mut stdin = child.stdin.take().ok_or("no stdin")?;
    let stdout = child.stdout.take().ok_or("no stdout")?;
    let stderr = child.stderr.take().ok_or("no stderr")?;
    // The SDK handshake: lets the CLI send permission prompts to us.
    writeln!(stdin, r#"{{"type":"control_request","request_id":"stashhub-init","request":{{"subtype":"initialize","hooks":null}}}}"#)
        .map_err(|e| e.to_string())?;

    let child = Arc::new(Mutex::new(child));
    let id = new_id("chat");
    app.state::<Sessions>()
        .0
        .lock()
        .unwrap()
        .insert(id.clone(), Session::Chat { stdin, child: child.clone() });

    {
        let (app, id) = (app.clone(), id.clone());
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                if !line.trim().is_empty() {
                    emit(&app, &id, "stderr", line);
                }
            }
        });
    }
    {
        let (app, id) = (app.clone(), id.clone());
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            let mut buf = Vec::new();
            // read_until + lossy: one bad byte must not end the session.
            while reader.read_until(b'\n', &mut buf).map(|n| n > 0).unwrap_or(false) {
                let line = String::from_utf8_lossy(&buf).trim().to_string();
                buf.clear();
                if !line.is_empty() {
                    emit(&app, &id, "line", line);
                }
            }
            let code = child.lock().unwrap().wait().ok().and_then(|s| s.code()).unwrap_or(-1);
            app.state::<Sessions>().0.lock().unwrap().remove(&id);
            emit(&app, &id, "exit", code.to_string());
        });
    }
    Ok(id)
}

/// Write one stream-json message (a user message or a control response).
#[tauri::command]
pub fn chat_send(app: tauri::AppHandle, id: String, message: serde_json::Value) -> Result<(), String> {
    let sessions = app.state::<Sessions>();
    let mut map = sessions.0.lock().unwrap();
    match map.get_mut(&id) {
        Some(Session::Chat { stdin, .. }) => {
            let line = serde_json::to_string(&message).map_err(|e| e.to_string())?;
            writeln!(stdin, "{line}").and_then(|_| stdin.flush()).map_err(|e| e.to_string())
        }
        _ => Err("This chat has ended".into()),
    }
}

#[tauri::command]
pub fn session_stop(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let s = app.state::<Sessions>().0.lock().unwrap().remove(&id);
    if let Some(s) = s {
        stop(s);
    }
    Ok(())
}

// ------------------------------------------------------------ saved conversations

/// The conversation lines (user and assistant messages) Claude Code saved for
/// `session_id` in this account's config folder, oldest first (the newest
/// 4000 at most), or None when there's no such conversation. Used when a session
/// switches between chat and terminal: both resume the same conversation, and
/// the chat is rebuilt from this record.
pub(crate) fn transcript_in(config_dir: &Path, session_id: &str) -> Result<Option<Vec<String>>, String> {
    if !is_session_id(session_id) {
        return Err("Not a Claude Code session id.".into());
    }
    let Ok(dirs) = std::fs::read_dir(config_dir.join("projects")) else { return Ok(None) };
    for d in dirs.flatten() {
        let file = d.path().join(format!("{session_id}.jsonl"));
        if !file.is_file() {
            continue;
        }
        let text = std::fs::read_to_string(&file).map_err(|e| e.to_string())?;
        let lines: Vec<String> = text
            .lines()
            .filter(|l| ["\"type\":\"user\"", "\"type\":\"assistant\"", "\"type\":\"permission-mode\""].iter().any(|t| l.contains(t)))
            .map(str::to_owned)
            .collect();
        let skip = lines.len().saturating_sub(4000);
        return Ok(Some(lines.into_iter().skip(skip).collect()));
    }
    Ok(None)
}

#[tauri::command]
pub fn session_transcript(app: tauri::AppHandle, account: String, session_id: String) -> Result<Option<Vec<String>>, String> {
    let home = home_dir(&app)?;
    let dir = resolve(&home, &account)?.config_env.unwrap_or_else(|| default_config_dir(&home));
    transcript_in(&dir, &session_id)
}

// ------------------------------------------------------------ plan usage

/// Screen text out of terminal output: cursor moves become newlines or spaces,
/// other escape sequences are dropped. Rough, but enough to read `/usage`.
pub(crate) fn screen_text(s: &str) -> String {
    let mut out = String::new();
    let mut it = s.chars().peekable();
    while let Some(c) = it.next() {
        if c != '\x1b' {
            if c != '\r' {
                out.push(c);
            }
            continue;
        }
        match it.next() {
            Some('[') => {
                let mut params = String::new();
                for p in it.by_ref() {
                    if ('@'..='~').contains(&p) {
                        match p {
                            'H' | 'f' | 'A' | 'B' | 'E' => out.push('\n'),
                            'C' => out.push_str(&" ".repeat(params.parse::<usize>().unwrap_or(1).min(200))),
                            _ => {}
                        }
                        break;
                    }
                    params.push(p);
                }
            }
            Some(']') => {
                while let Some(p) = it.next() {
                    if p == '\x07' {
                        break;
                    }
                    if p == '\x1b' {
                        it.next();
                        break;
                    }
                }
            }
            _ => {}
        }
    }
    out
}

/// Folders this account has already trusted (Claude Code's own record, in
/// its `.claude.json`; only the folder list is read).
fn trusted_folders(home: &Path, config_env: Option<&PathBuf>) -> Vec<PathBuf> {
    let Some(json) = read_json(&claude_json_path(home, config_env)) else { return vec![] };
    let Some(projects) = json.get("projects").and_then(|p| p.as_object()) else { return vec![] };
    projects
        .iter()
        .filter(|(_, v)| v.get("hasTrustDialogAccepted").and_then(|t| t.as_bool()) == Some(true))
        .map(|(k, _)| PathBuf::from(k))
        .filter(|p| p.is_dir())
        .collect()
}

fn same_dir(a: &Path, b: &Path) -> bool {
    let n = |p: &Path| p.to_string_lossy().replace('\\', "/").trim_end_matches('/').to_lowercase();
    n(a) == n(b)
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UsageScreen {
    /// The `/usage` screen as text, when it could be read.
    text: Option<String>,
    /// Why not: `no-trusted-folder`, `untrusted` or `timeout`.
    reason: Option<String>,
    folder: Option<String>,
}

/// Opens Claude Code's `/usage` screen in a hidden pseudo-terminal and returns
/// its text. It reads the plan's limits the way `/usage` does: no message is
/// sent to Claude, so it costs nothing, and StashHub never touches the
/// account's token. Interactive Claude Code asks before working in a folder it
/// hasn't trusted (for a folder in a git repo, the trust covers the whole
/// repo), so this only runs in a folder the account already trusts, preferring
/// `prefer`, and never answers that question.
pub(crate) fn usage_screen(home: &Path, account: &str, prefer: Option<&Path>) -> Result<UsageScreen, String> {
    use std::time::{Duration, Instant};
    let resolved = resolve(home, account)?;
    let exe = claude_exe(home).ok_or("Claude Code is not installed (the `claude` command was not found).")?;
    let trusted = trusted_folders(home, resolved.config_env.as_ref());
    let cwd = prefer
        .and_then(|p| trusted.iter().find(|t| same_dir(t, p) || p.starts_with(t)).map(|_| p.to_path_buf()))
        .or_else(|| trusted.first().cloned());
    let Some(cwd) = cwd else {
        return Ok(UsageScreen { reason: Some("no-trusted-folder".into()), ..Default::default() });
    };

    let pair = native_pty_system()
        .openpty(PtySize { rows: 50, cols: 120, pixel_width: 0, pixel_height: 0 })
        .map_err(|e| format!("open terminal: {e}"))?;
    let is_script = exe.extension().is_some_and(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"));
    let mut cmd = if is_script {
        let mut c = CommandBuilder::new("cmd.exe");
        c.arg("/c");
        c.arg(&exe);
        c
    } else {
        CommandBuilder::new(&exe)
    };
    cmd.cwd(&cwd);
    cmd.env("TERM", "xterm-256color");
    for v in nested_vars() {
        cmd.env_remove(v);
    }
    if let Some(d) = &resolved.config_env {
        cmd.env("CLAUDE_CONFIG_DIR", d);
    }
    let child = pair.slave.spawn_command(cmd).map_err(|e| format!("start claude: {e}"))?;
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = Arc::new(Mutex::new(pair.master.take_writer().map_err(|e| e.to_string())?));
    let out = Arc::new(Mutex::new(Vec::<u8>::new()));
    let last = Arc::new(Mutex::new(Instant::now()));
    {
        let (writer, out, last) = (writer.clone(), out.clone(), last.clone());
        std::thread::spawn(move || {
            let mut buf = [0u8; 16 * 1024];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 {
                    break;
                }
                // ConPTY waits for the answer to its cursor-position query.
                if buf[..n].windows(4).any(|w| w == b"\x1b[6n") {
                    let _ = writer.lock().unwrap().write_all(b"\x1b[1;1R");
                }
                out.lock().unwrap().extend_from_slice(&buf[..n]);
                *last.lock().unwrap() = Instant::now();
            }
        });
    }
    let text_from = |from: usize| screen_text(&String::from_utf8_lossy(&out.lock().unwrap()[from..]));
    let send = |b: &[u8]| writer.lock().unwrap().write_all(b).map_err(|e| e.to_string());
    let finish = |mut child: Box<dyn portable_pty::Child + Send + Sync>, r: UsageScreen| {
        let _ = child.kill();
        Ok(r)
    };
    let folder = Some(cwd.to_string_lossy().into_owned());

    // 1. Wait for the prompt: the output goes quiet once Claude Code is ready.
    let start = Instant::now();
    loop {
        std::thread::sleep(Duration::from_millis(250));
        let t = text_from(0);
        if t.contains("Quick safety check") || t.contains("trust this folder") {
            return finish(child, UsageScreen { reason: Some("untrusted".into()), folder, ..Default::default() });
        }
        let quiet = last.lock().unwrap().elapsed() > Duration::from_millis(1200);
        if (start.elapsed() > Duration::from_millis(2500) && quiet && t.contains('❯'))
            || start.elapsed() > Duration::from_secs(20)
        {
            break;
        }
    }
    // 2. Open /usage and wait for both limits (or give up).
    let mark = out.lock().unwrap().len();
    send(b"/usage")?;
    std::thread::sleep(Duration::from_millis(700));
    send(b"\r")?;
    let start = Instant::now();
    let mut text = String::new();
    while start.elapsed() < Duration::from_secs(25) {
        std::thread::sleep(Duration::from_millis(300));
        text = text_from(mark);
        if text.contains("Current week") && text.matches("% used").count() >= 2 && text.contains("Resets") {
            std::thread::sleep(Duration::from_millis(400));
            text = text_from(mark);
            break;
        }
    }
    let _ = send(b"\x1b");
    let ok = text.contains("% used");
    finish(
        child,
        UsageScreen {
            text: ok.then_some(text),
            reason: (!ok).then(|| "timeout".into()),
            folder,
        },
    )
}

#[tauri::command]
pub async fn ca_usage(app: tauri::AppHandle, account: String, prefer: Option<String>) -> Result<UsageScreen, String> {
    let home = home_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || usage_screen(&home, &account, prefer.as_deref().map(Path::new)))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extra_accounts_borrow_the_default_github_server() {
        let gh = serde_json::json!({ "type": "http", "url": "https://api.githubcopilot.com/mcp/" });
        let default = serde_json::json!({ "mcpServers": { "github": gh.clone(), "other": {} } });
        let bare = serde_json::json!({ "projects": {} });
        let own = serde_json::json!({ "mcpServers": { "github": { "type": "http", "url": "x" } } });
        // No server of its own: borrow the default one.
        assert_eq!(borrowed_github_server(Some(&bare), Some(&default)), Some(gh.clone()));
        assert_eq!(borrowed_github_server(None, Some(&default)), Some(gh));
        // Its own server wins; nothing to borrow without a default one.
        assert_eq!(borrowed_github_server(Some(&own), Some(&default)), None);
        assert_eq!(borrowed_github_server(Some(&bare), Some(&bare)), None);
        assert_eq!(borrowed_github_server(Some(&bare), None), None);
    }

    #[test]
    fn utf8_chunks_keep_characters_whole() {
        let mut c = Utf8Chunks::default();
        let bytes = "héllo ✓".as_bytes();
        let cut = bytes.len() - 1; // inside the 3-byte check mark
        let a = c.push(&bytes[..cut]);
        let b = c.push(&bytes[cut..]);
        assert_eq!(a, "héllo ");
        assert_eq!(format!("{a}{b}"), "héllo ✓");
        assert_eq!(c.push(&[0xff, b'a']), "\u{fffd}a");
    }

    /// Runs the real `claude --version` in a pseudo-terminal.
    /// `cargo test --lib pty_runs_claude_live -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn pty_runs_claude_live() {
        let home = PathBuf::from(std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")).unwrap());
        let exe = claude_exe(&home).expect("claude installed");
        let pair = native_pty_system().openpty(PtySize { rows: 24, cols: 80, pixel_width: 0, pixel_height: 0 }).unwrap();
        let mut cmd = CommandBuilder::new(&exe);
        cmd.arg("--version");
        let mut child = pair.slave.spawn_command(cmd).unwrap();
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().unwrap();
        let mut writer = pair.master.take_writer().unwrap();
        let out = std::thread::spawn(move || {
            let mut all = Vec::new();
            let mut buf = [0u8; 4096];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 {
                    break;
                }
                // ConPTY asks for the cursor position first and waits (xterm.js answers in the app).
                if buf[..n].windows(4).any(|w| w == b"\x1b[6n") {
                    let _ = writer.write_all(b"\x1b[1;1R");
                }
                all.extend_from_slice(&buf[..n]);
                if String::from_utf8_lossy(&all).contains("Claude Code") {
                    break;
                }
            }
            String::from_utf8_lossy(&all).into_owned()
        });
        let status = child.wait().unwrap();
        let text = out.join().unwrap();
        drop(pair.master);
        println!("exit {:?}, output: {:?}", status.exit_code(), text);
        assert!(text.contains("Claude Code"));
    }

    /// Runs the real `/usage` screen for the main account and prints what it parses from.
    #[test]
    #[ignore]
    fn usage_screen_live() {
        let home = PathBuf::from(std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")).unwrap());
        let account = std::env::var("PROBE_ACCOUNT").unwrap_or_else(|_| "main".into());
        let r = usage_screen(&home, &account, None).unwrap();
        println!("folder: {:?}\nreason: {:?}\n{}", r.folder, r.reason, r.text.clone().unwrap_or_default());
        assert!(r.text.is_some_and(|t| t.contains("% used")) || r.reason.is_some());
    }

    #[test]
    fn transcript_finds_the_session_and_keeps_messages() {
        let dir = std::env::temp_dir().join(format!("stashhub-tr-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("projects/C--x")).unwrap();
        std::fs::write(
            dir.join("projects/C--x/abc-123.jsonl"),
            "{\"type\":\"session-owner\"}\n{\"type\":\"user\",\"message\":{}}\n{\"type\":\"assistant\",\"message\":{}}\n",
        )
        .unwrap();
        assert_eq!(transcript_in(&dir, "abc-123").unwrap().unwrap().len(), 2);
        assert_eq!(transcript_in(&dir, "def-456").unwrap(), None);
        assert!(transcript_in(&dir, "../x").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn screen_text_drops_escapes() {
        let t = screen_text("\x1b[2J\x1b[1;1HCurrent session\x1b[2;1H\x1b[32m██\x1b[0m\x1b[3C18% used\x1b]0;title\x07");
        assert_eq!(t, "\nCurrent session\n██   18% used");
    }

    #[test]
    fn chat_args_use_the_permission_handshake() {
        let opts = ChatStart {
            account: "main".into(),
            project: None,
            cwd: None,
            model: Some("sonnet".into()),
            permission_mode: Some(" ".into()),
            effort: Some("high".into()),
            resume: Some("abc".into()),
            fork: false,
            session_id: None,
        };
        let a = chat_args(&opts).join(" ");
        assert!(a.contains("--input-format stream-json --output-format stream-json"));
        assert!(a.contains("--permission-prompt-tool stdio"));
        let tools = &chat_args(&opts)[chat_args(&opts).iter().position(|x| x == "--tools").unwrap() + 1];
        for t in ["Bash", "Read", "Edit", "Write", "TaskCreate", "TaskUpdate", "AskUserQuestion"] {
            assert!(tools.split(',').any(|x| x == t), "{t} missing from --tools");
        }
        assert!(a.contains("--model sonnet") && a.contains("--effort high") && a.contains("--resume abc"));
        assert!(!a.contains("--permission-mode"), "blank values are skipped: {a}");
        assert!(!a.contains("--fork-session"));
        let id = "731d95a9-ffcf-4611-b557-f1ccba639f00";
        let fork = ChatStart { fork: true, session_id: Some(id.into()), ..opts };
        assert!(chat_args(&fork).join(" ").ends_with(&format!("--resume abc --fork-session --session-id {id}")));
        let odd = ChatStart { session_id: Some("../x".into()), ..fork };
        assert!(!chat_args(&odd).join(" ").contains("--session-id"), "only real ids are passed");
    }
}

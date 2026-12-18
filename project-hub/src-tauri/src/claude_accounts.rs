//! Claude accounts: several Claude Code sign-ins on one machine.
//!
//! Claude Code keeps its sign-in, settings, skills and history in one config
//! folder (`~/.claude`, or `$CLAUDE_CONFIG_DIR`). One folder per account is the
//! only way to be signed in to several accounts at once, so StashHub keeps:
//!   - the main account: the normal `~/.claude` (what `claude` uses anywhere)
//!   - extra accounts: `~/.stashhub/claude-accounts/<id>/`, run with
//!     `CLAUDE_CONFIG_DIR` pointing there
//! listed in `~/.stashhub/claude-accounts.json`.
//!
//! Signing in runs `claude auth login` in a StashHub terminal; this module only
//! reads the result (`claude auth status --json`). Credentials never pass
//! through StashHub.
//!
//! Project memory is shared by design: the `stash` skill and its hooks read and
//! write the Stash folder, which doesn't depend on the account. Each extra
//! account gets a copy of the main account's `stash` skill and the hooks
//! (refreshed before every session), so every account loads the same memory.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::Manager;

pub const MAIN: &str = "main";
const NESTED_VARS: [&str; 4] = ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_CHILD_SESSION"];
const HOOK_MARKER: &str = "skills/stash/scripts/stash.mjs\" hook";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AccountEntry {
    pub id: String,
    pub label: String,
    /// None: the main account (Claude Code's default config folder).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub config_dir: Option<String>,
}

#[derive(Serialize, Deserialize, Default)]
struct AccountsFile {
    #[serde(default)]
    accounts: Vec<AccountEntry>,
    /// The account the user chose as their main one: new sessions use it.
    #[serde(default, rename = "mainAccount", skip_serializing_if = "Option::is_none")]
    main_account: Option<String>,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct AuthStatus {
    pub logged_in: bool,
    pub email: Option<String>,
    pub org_name: Option<String>,
    pub subscription_type: Option<String>,
    pub auth_method: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AccountInfo {
    pub id: String,
    pub label: String,
    pub config_dir: String,
    /// The user's main account (new sessions use it).
    pub is_main: bool,
    /// Uses Claude Code's own config folder (~/.claude): the account plain
    /// `claude` uses outside StashHub.
    pub uses_default_config: bool,
    pub status: Option<AuthStatus>,
    pub error: Option<String>,
    /// The `stash` skill is present in this account's config folder.
    pub skill_installed: bool,
}

pub fn home_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path().home_dir().map_err(|e| format!("home directory: {e}"))
}

fn accounts_path(home: &Path) -> PathBuf {
    home.join(".stashhub").join("claude-accounts.json")
}

/// Claude Code's default config folder: $CLAUDE_CONFIG_DIR or ~/.claude.
pub fn default_config_dir(home: &Path) -> PathBuf {
    std::env::var_os("CLAUDE_CONFIG_DIR").map(PathBuf::from).unwrap_or_else(|| home.join(".claude"))
}

/// The saved accounts, main first (always present).
fn read_file(home: &Path) -> AccountsFile {
    fs::read_to_string(accounts_path(home)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

/// The user's main account: their choice if it still exists, else the default-config one.
pub fn main_account(home: &Path) -> String {
    let file = read_file(home);
    file.main_account
        .filter(|id| load(home).iter().any(|a| &a.id == id))
        .unwrap_or_else(|| MAIN.into())
}

pub fn load(home: &Path) -> Vec<AccountEntry> {
    let file = read_file(home);
    let mut out: Vec<AccountEntry> = Vec::new();
    let main = file
        .accounts
        .iter()
        .find(|a| a.id == MAIN)
        .cloned()
        .unwrap_or(AccountEntry { id: MAIN.into(), label: "Main".into(), config_dir: None });
    out.push(AccountEntry { config_dir: None, ..main });
    for a in file.accounts {
        if a.id != MAIN && a.config_dir.is_some() && !out.iter().any(|b| b.id == a.id) {
            out.push(a);
        }
    }
    out
}

fn save(home: &Path, accounts: &[AccountEntry]) -> Result<(), String> {
    let main_account = read_file(home).main_account;
    write_file(home, &AccountsFile { accounts: accounts.to_vec(), main_account })
}

fn write_file(home: &Path, file: &AccountsFile) -> Result<(), String> {
    let path = accounts_path(home);
    fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    let body = serde_json::to_string_pretty(file).map_err(|e| e.to_string())?;
    fs::write(&path, format!("{body}\n")).map_err(|e| format!("write {}: {e}", path.display()))
}

pub fn config_dir_of(home: &Path, a: &AccountEntry) -> PathBuf {
    a.config_dir.as_ref().map(PathBuf::from).unwrap_or_else(|| default_config_dir(home))
}

/// What a child process needs to run as this account: Some(dir) means set
/// CLAUDE_CONFIG_DIR to it; None means leave Claude Code's default alone.
pub struct Resolved {
    pub config_env: Option<PathBuf>,
}

pub fn resolve(home: &Path, id: &str) -> Result<Resolved, String> {
    let a = load(home).into_iter().find(|a| a.id == id).ok_or_else(|| format!("unknown Claude account '{id}'"))?;
    let dir = config_dir_of(home, &a);
    if a.config_dir.is_some() {
        fs::create_dir_all(&dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
        // Keep the shared-memory skill and hooks current (best effort).
        let _ = prepare_account_dir(&default_config_dir(home), &dir);
    }
    Ok(Resolved { config_env: a.config_dir.map(PathBuf::from) })
}

/// The `claude` executable: on PATH (claude.exe / claude.cmd on Windows), else
/// the native installer's ~/.local/bin.
pub fn claude_exe(home: &Path) -> Option<PathBuf> {
    let names: &[&str] = if cfg!(windows) { &["claude.exe", "claude.cmd", "claude.bat"] } else { &["claude"] };
    if let Some(path) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path) {
            for n in names {
                let p = dir.join(n);
                if p.is_file() {
                    return Some(p);
                }
            }
        }
    }
    let p = home.join(".local").join("bin").join(names[0]);
    p.is_file().then_some(p)
}

pub fn strip_nested_env(cmd: &mut std::process::Command) {
    for v in NESTED_VARS {
        cmd.env_remove(v);
    }
}

pub fn nested_vars() -> &'static [&'static str] {
    &NESTED_VARS
}

/// Copy the main account's `stash` skill into `dir` and merge its two user
/// hooks into `dir/settings.json` (other settings kept; invalid JSON left alone).
/// Returns false when the main account has no `stash` skill to copy.
pub fn prepare_account_dir(main_config: &Path, dir: &Path) -> Result<bool, String> {
    let src = main_config.join("skills").join("stash");
    if !src.join("scripts").join("stash.mjs").is_file() || main_config == dir {
        return Ok(false);
    }
    let dest = dir.join("skills").join("stash");
    copy_tree(&src, &dest)?;

    let settings_path = dir.join("settings.json");
    let mut settings: Value = match fs::read_to_string(&settings_path) {
        Ok(raw) if raw.trim().is_empty() => json!({}),
        Ok(raw) => match serde_json::from_str(&raw) {
            Ok(v @ Value::Object(_)) => v,
            _ => return Ok(true), // not ours to fix
        },
        Err(_) => json!({}),
    };
    let before = settings.clone();
    let cli = dest.join("scripts").join("stash.mjs").to_string_lossy().replace('\\', "/");
    let hooks = settings
        .as_object_mut()
        .unwrap()
        .entry("hooks")
        .or_insert_with(|| json!({}));
    if !hooks.is_object() {
        *hooks = json!({});
    }
    for (event, arg, timeout) in [("SessionStart", "session-start", 15), ("Stop", "stop", 30)] {
        let mut groups: Vec<Value> = hooks
            .get(event)
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter(|g| {
                !g.get("hooks")
                    .and_then(Value::as_array)
                    .map(|hs| hs.iter().any(|h| h.get("command").and_then(Value::as_str).unwrap_or("").contains(HOOK_MARKER)))
                    .unwrap_or(false)
            })
            .collect();
        groups.push(json!({ "hooks": [{ "type": "command", "command": format!("node \"{cli}\" hook {arg}"), "timeout": timeout }] }));
        hooks[event] = Value::Array(groups);
    }
    if settings != before {
        let body = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
        fs::write(&settings_path, format!("{body}\n")).map_err(|e| format!("write {}: {e}", settings_path.display()))?;
    }
    Ok(true)
}

fn copy_tree(src: &Path, dest: &Path) -> Result<(), String> {
    fs::create_dir_all(dest).map_err(|e| format!("create {}: {e}", dest.display()))?;
    for entry in fs::read_dir(src).map_err(|e| format!("read {}: {e}", src.display()))? {
        let entry = entry.map_err(|e| e.to_string())?;
        let to = dest.join(entry.file_name());
        if entry.file_type().map_err(|e| e.to_string())?.is_dir() {
            copy_tree(&entry.path(), &to)?;
        } else {
            fs::copy(entry.path(), &to).map_err(|e| format!("copy to {}: {e}", to.display()))?;
        }
    }
    Ok(())
}

fn parse_status(stdout: &str) -> Option<AuthStatus> {
    let v: Value = serde_json::from_str(stdout.trim()).ok()?;
    let s = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
    Some(AuthStatus {
        logged_in: v.get("loggedIn").and_then(Value::as_bool).unwrap_or(false),
        email: s("email"),
        org_name: s("orgName"),
        subscription_type: s("subscriptionType"),
        auth_method: s("authMethod"),
    })
}

/// Run `claude <args>` as an account, without a console window.
async fn run_as(home: &Path, config_env: Option<&Path>, args: &[&str]) -> Result<(bool, String, String), String> {
    let exe = claude_exe(home).ok_or("Claude Code is not installed (the `claude` command was not found).")?;
    let mut cmd = tokio::process::Command::new(exe);
    cmd.args(args).stdin(std::process::Stdio::null()).kill_on_drop(true);
    for v in NESTED_VARS {
        cmd.env_remove(v);
    }
    if let Some(d) = config_env {
        cmd.env("CLAUDE_CONFIG_DIR", d);
    }
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let out = tokio::time::timeout(std::time::Duration::from_secs(30), cmd.output())
        .await
        .map_err(|_| "claude did not respond within 30 seconds".to_string())?
        .map_err(|e| format!("could not run claude: {e}"))?;
    Ok((out.status.success(), String::from_utf8_lossy(&out.stdout).into_owned(), String::from_utf8_lossy(&out.stderr).into_owned()))
}

async fn info(home: PathBuf, a: AccountEntry, main: String) -> AccountInfo {
    let dir = config_dir_of(&home, &a);
    let config_env = a.config_dir.as_ref().map(PathBuf::from);
    let (status, error) = if config_env.as_ref().is_some_and(|d| !d.exists()) {
        (Some(AuthStatus::default()), None)
    } else {
        match run_as(&home, config_env.as_deref(), &["auth", "status", "--json"]).await {
            // `auth status` exits non-zero when signed out but still prints JSON.
            Ok((_, out, err)) => match parse_status(&out) {
                Some(s) => (Some(s), None),
                None => (None, Some(format!("unexpected output from claude auth status: {}", if err.trim().is_empty() { out } else { err }).trim().to_string())),
            },
            Err(e) => (None, Some(e)),
        }
    };
    AccountInfo {
        skill_installed: dir.join("skills").join("stash").join("scripts").join("stash.mjs").is_file(),
        id: a.id.clone(),
        is_main: a.id == main,
        uses_default_config: a.id == MAIN,
        label: a.label,
        config_dir: dir.to_string_lossy().into_owned(),
        status,
        error,
    }
}

/// Just the account ids (no `claude` processes), for the background usage check.
#[tauri::command]
pub fn ca_ids(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    Ok(load(&home_dir(&app)?).into_iter().map(|a| a.id).collect())
}

#[tauri::command]
pub async fn ca_list(app: tauri::AppHandle) -> Result<Vec<AccountInfo>, String> {
    let home = home_dir(&app)?;
    let main = main_account(&home);
    let handles: Vec<_> = load(&home).into_iter().map(|a| tokio::spawn(info(home.clone(), a, main.clone()))).collect();
    let mut out = Vec::new();
    for h in handles {
        out.push(h.await.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

fn new_id(label: &str, taken: &[AccountEntry]) -> String {
    let mut base: String = label
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect::<String>()
        .split('-')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    if base.is_empty() || base == MAIN {
        base = "account".into();
    }
    base.truncate(32);
    let mut id = base.clone();
    let mut n = 2;
    while taken.iter().any(|a| a.id == id) {
        id = format!("{base}-{n}");
        n += 1;
    }
    id
}

/// Add an account: a new config folder (with the stash skill and hooks). Sign
/// in afterwards with `claude auth login` in a terminal.
pub fn add_in(home: &Path, label: &str) -> Result<AccountEntry, String> {
    let label = label.trim();
    if label.is_empty() {
        return Err("Give the account a name".into());
    }
    let mut accounts = load(home);
    let id = new_id(label, &accounts);
    let dir = home.join(".stashhub").join("claude-accounts").join(&id);
    fs::create_dir_all(&dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
    prepare_account_dir(&default_config_dir(home), &dir)?;
    let entry = AccountEntry { id, label: label.into(), config_dir: Some(dir.to_string_lossy().into_owned()) };
    accounts.push(entry.clone());
    save(home, &accounts)?;
    Ok(entry)
}

#[tauri::command]
pub fn ca_add(app: tauri::AppHandle, label: String) -> Result<AccountEntry, String> {
    add_in(&home_dir(&app)?, &label)
}

#[tauri::command]
pub fn ca_set_main(app: tauri::AppHandle, id: String) -> Result<(), String> {
    set_main_in(&home_dir(&app)?, &id)
}

pub fn set_main_in(home: &Path, id: &str) -> Result<(), String> {
    let accounts = load(home);
    if !accounts.iter().any(|a| a.id == id) {
        return Err("unknown account".into());
    }
    write_file(home, &AccountsFile { accounts, main_account: Some(id.into()) })
}

#[tauri::command]
pub fn ca_rename(app: tauri::AppHandle, id: String, label: String) -> Result<(), String> {
    let home = home_dir(&app)?;
    let label = label.trim();
    if label.is_empty() {
        return Err("Give the account a name".into());
    }
    let mut accounts = load(&home);
    let a = accounts.iter_mut().find(|a| a.id == id).ok_or("unknown account")?;
    a.label = label.into();
    save(&home, &accounts)
}

/// Stop listing an account. Its config folder (sign-in, history) is kept on
/// disk; the path is returned so the UI can say where.
#[tauri::command]
pub fn ca_remove(app: tauri::AppHandle, id: String) -> Result<String, String> {
    let home = home_dir(&app)?;
    if id == MAIN {
        return Err("The main account can't be removed".into());
    }
    let mut accounts = load(&home);
    let a = accounts.iter().find(|a| a.id == id).cloned().ok_or("unknown account")?;
    accounts.retain(|x| x.id != id);
    save(&home, &accounts)?;
    Ok(config_dir_of(&home, &a).to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn ca_logout(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let home = home_dir(&app)?;
    let a = load(&home).into_iter().find(|a| a.id == id).ok_or("unknown account")?;
    let (ok, out, err) = run_as(&home, a.config_dir.as_deref().map(Path::new), &["auth", "logout"]).await?;
    if ok {
        Ok(())
    } else {
        Err(format!("claude auth logout failed: {}", if err.trim().is_empty() { out } else { err }).trim().to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("stashhub-ca-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn main_account_is_always_first() {
        let home = tmp("main");
        let list = load(&home);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, MAIN);
        assert!(list[0].config_dir.is_none());
    }

    #[test]
    fn add_rename_ids_and_skill_copy() {
        let home = tmp("add");
        let main = home.join(".claude");
        fs::create_dir_all(main.join("skills/stash/scripts")).unwrap();
        fs::write(main.join("skills/stash/scripts/stash.mjs"), "// cli").unwrap();
        fs::write(main.join("skills/stash/SKILL.md"), "skill").unwrap();

        let a = add_in(&home, "Work account").unwrap();
        let b = add_in(&home, "Work account").unwrap();
        assert_eq!(a.id, "work-account");
        assert_eq!(b.id, "work-account-2");
        let dir = PathBuf::from(a.config_dir.clone().unwrap());
        assert!(dir.join("skills/stash/SKILL.md").is_file());
        let settings: Value = serde_json::from_str(&fs::read_to_string(dir.join("settings.json")).unwrap()).unwrap();
        let cmd = settings["hooks"]["SessionStart"][0]["hooks"][0]["command"].as_str().unwrap();
        assert!(cmd.contains(HOOK_MARKER) && cmd.ends_with("hook session-start"), "{cmd}");

        // Re-preparing keeps other settings and doesn't duplicate the hooks.
        fs::write(
            dir.join("settings.json"),
            serde_json::to_string(&json!({ "theme": "dark", "hooks": settings["hooks"].clone() })).unwrap(),
        )
        .unwrap();
        prepare_account_dir(&main, &dir).unwrap();
        let again: Value = serde_json::from_str(&fs::read_to_string(dir.join("settings.json")).unwrap()).unwrap();
        assert_eq!(again["theme"], "dark");
        assert_eq!(again["hooks"]["Stop"].as_array().unwrap().len(), 1);

        let list = load(&home);
        assert_eq!(list.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), [MAIN, "work-account", "work-account-2"]);
        assert!(resolve(&home, "work-account").unwrap().config_env.is_some());
        assert!(resolve(&home, MAIN).unwrap().config_env.is_none());
        assert!(resolve(&home, "nope").is_err());

        // The main account: the default-config one until chosen; kept across saves.
        assert_eq!(main_account(&home), MAIN);
        set_main_in(&home, "work-account-2").unwrap();
        assert_eq!(main_account(&home), "work-account-2");
        add_in(&home, "Third").unwrap();
        assert_eq!(main_account(&home), "work-account-2");
        assert!(set_main_in(&home, "nope").is_err());
    }

    #[test]
    fn parses_auth_status() {
        let s = parse_status(r#"{"loggedIn":true,"email":"a@b.c","orgName":"Org","subscriptionType":"team","authMethod":"claude.ai"}"#).unwrap();
        assert!(s.logged_in);
        assert_eq!(s.subscription_type.as_deref(), Some("team"));
        assert!(!parse_status(r#"{"loggedIn":false}"#).unwrap().logged_in);
        assert!(parse_status("not json").is_none());
    }
}

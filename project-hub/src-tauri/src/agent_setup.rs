// Settings → "Claude agent setup": lets the user set up the `stash` Claude Code
// skill's dependencies from the app instead of a terminal.
//
//   agent_setup_status    what's in place: claude CLI, skill + hooks, CLI sign-in, GitHub MCP
//   agent_cli_save_session writes the stash CLI's config + its *own* Supabase session
//                         (signed in separately by the frontend, so the app and the
//                         CLI never share, and rotate, one refresh token)
//   agent_github_mcp_setup checks a GitHub token, then registers GitHub's remote MCP
//                         server with Claude Code at user scope
//
// Same files and formats as claude-skill/stash/scripts/stash.mjs and install.mjs.

use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::Manager;

use crate::project_memory::claude_command;

const GITHUB_MCP_URL: &str = "https://api.githubcopilot.com/mcp/";
const DEFAULT_TOOLSETS: &str = "context,repos,pull_requests,issues";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSetupStatus {
    claude_installed: bool,
    skill_installed: bool,
    hooks_installed: bool,
    cli_signed_in: bool,
    cli_email: Option<String>,
    github_mcp: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CliSession {
    url: String,
    anon_key: String,
    access_token: String,
    refresh_token: String,
    expires_at: i64,
    user_id: String,
    email: String,
}

fn home(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path().home_dir().map_err(|e| format!("cannot resolve home dir: {e}"))
}

/// Claude Code's config dir: $CLAUDE_CONFIG_DIR or ~/.claude.
fn claude_config_dir(home: &PathBuf) -> PathBuf {
    std::env::var_os("CLAUDE_CONFIG_DIR").map(PathBuf::from).unwrap_or_else(|| home.join(".claude"))
}

/// Run `claude <args>` without a console window. Ok((success, stdout, stderr)),
/// or Err when Claude Code isn't installed.
async fn claude(home: &PathBuf, args: &[&str]) -> Result<(bool, String, String), String> {
    for exe in claude_command(Some(home.clone())) {
        let mut cmd = tokio::process::Command::new(&exe);
        cmd.args(args).stdin(std::process::Stdio::null()).kill_on_drop(true);
        for var in ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_CHILD_SESSION"] {
            cmd.env_remove(var);
        }
        #[cfg(windows)]
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        match tokio::time::timeout(std::time::Duration::from_secs(60), cmd.output()).await {
            Err(_) => return Err("claude did not respond within 60 seconds".into()),
            Ok(Err(e)) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Ok(Err(e)) => return Err(format!("could not run claude: {e}")),
            Ok(Ok(out)) => {
                return Ok((
                    out.status.success(),
                    String::from_utf8_lossy(&out.stdout).into_owned(),
                    String::from_utf8_lossy(&out.stderr).into_owned(),
                ))
            }
        }
    }
    Err("Claude Code is not installed (the `claude` command was not found).".into())
}

#[tauri::command]
pub async fn agent_setup_status(app: tauri::AppHandle) -> Result<AgentSetupStatus, String> {
    let home = home(&app)?;
    let config = claude_config_dir(&home);

    let skill_installed = config.join("skills").join("stash").join("scripts").join("stash.mjs").is_file();
    let hooks_installed = fs::read_to_string(config.join("settings.json"))
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|v| v.pointer("/hooks/SessionStart").cloned())
        .and_then(|v| v.as_array().cloned())
        .is_some_and(|groups| {
            groups.iter().any(|g| {
                g.get("hooks").and_then(Value::as_array).is_some_and(|hs| {
                    hs.iter().any(|h| {
                        h.get("command").and_then(Value::as_str).is_some_and(|c| c.contains("stash.mjs") && c.contains("hook session-start"))
                    })
                })
            })
        });

    let session: Option<Value> = fs::read_to_string(home.join(".stashhub").join("cli-session.json"))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok());
    let cli_signed_in = session.as_ref().and_then(|s| s.get("refresh_token")).and_then(Value::as_str).is_some_and(|t| !t.is_empty());
    let cli_email = session.as_ref().and_then(|s| s.pointer("/user/email")).and_then(Value::as_str).map(String::from);

    let (claude_installed, github_mcp) = match claude(&home, &["mcp", "get", "github"]).await {
        Ok((ok, _, _)) => (true, ok),
        Err(_) => (false, false),
    };

    Ok(AgentSetupStatus { claude_installed, skill_installed, hooks_installed, cli_signed_in, cli_email, github_mcp })
}

fn write_private(path: &PathBuf, value: &Value) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
    }
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, format!("{}\n", serde_json::to_string_pretty(value).unwrap())).map_err(|e| format!("write {}: {e}", path.display()))?;
    fs::rename(&tmp, path).map_err(|e| format!("write {}: {e}", path.display()))
}

/// Save the stash CLI's config and session (same format stash.mjs writes on `login`).
#[tauri::command]
pub fn agent_cli_save_session(app: tauri::AppHandle, session: CliSession) -> Result<(), String> {
    let dir = home(&app)?.join(".stashhub");
    write_private(&dir.join("cli.json"), &json!({ "url": session.url.trim_end_matches('/'), "anonKey": session.anon_key }))?;
    write_private(
        &dir.join("cli-session.json"),
        &json!({
            "access_token": session.access_token,
            "refresh_token": session.refresh_token,
            "expires_at": session.expires_at,
            "user": { "id": session.user_id, "email": session.email },
        }),
    )?;
    // The CLI caches the project list per Supabase URL; start fresh for this account.
    let _ = fs::remove_file(dir.join("projects-cache.json"));
    Ok(())
}

/// Check the token with GitHub, then (re)register the GitHub MCP server at user
/// scope. Returns the GitHub login the token belongs to.
#[tauri::command]
pub async fn agent_github_mcp_setup(
    app: tauri::AppHandle,
    token: String,
    read_only: bool,
    toolsets: Option<String>,
) -> Result<String, String> {
    let token = token.trim().to_string();
    if token.is_empty() {
        return Err("Paste a GitHub token first.".into());
    }
    let res = reqwest::Client::new()
        .get("https://api.github.com/user")
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", "StashHub")
        .bearer_auth(&token)
        .timeout(std::time::Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| format!("could not reach GitHub: {e}"))?;
    if !res.status().is_success() {
        return Err(format!("GitHub rejected the token ({}). Nothing changed.", res.status().as_u16()));
    }
    let login = res
        .json::<Value>()
        .await
        .ok()
        .and_then(|v| v.get("login").and_then(Value::as_str).map(String::from))
        .unwrap_or_else(|| "your account".into());

    register_github_mcp(&home(&app)?, &token, read_only, toolsets).await?;
    Ok(login)
}

/** Replace the user-scope "github" MCP server with GitHub's remote server. */
async fn register_github_mcp(home: &PathBuf, token: &str, read_only: bool, toolsets: Option<String>) -> Result<(), String> {
    let toolsets = toolsets.filter(|t| !t.trim().is_empty()).unwrap_or_else(|| DEFAULT_TOOLSETS.into());
    let mut headers = json!({ "Authorization": format!("Bearer {token}"), "X-MCP-Toolsets": toolsets });
    if read_only {
        headers["X-MCP-Readonly"] = json!("true");
    }
    let config = json!({ "type": "http", "url": GITHUB_MCP_URL, "headers": headers }).to_string();
    let redact = |s: &str| s.replace(token, "***");

    // Replace any earlier user-scope "github" server (ignore "not found").
    let _ = claude(home, &["mcp", "remove", "github", "--scope", "user"]).await;
    let (ok, _, err) = claude(home, &["mcp", "add-json", "github", &config, "--scope", "user"]).await?;
    if !ok {
        // Some Windows builds reject add-json for HTTP servers; GitHub's docs give this fallback.
        let auth = format!("Authorization: Bearer {token}");
        let sets = format!("X-MCP-Toolsets: {toolsets}");
        let mut args = vec!["mcp", "add", "--transport", "http", "--scope", "user", "github", GITHUB_MCP_URL, "-H", &auth, "-H", &sets];
        if read_only {
            args.extend(["-H", "X-MCP-Readonly: true"]);
        }
        let (ok2, _, err2) = claude(home, &args).await?;
        if !ok2 {
            return Err(format!("Claude Code refused the server: {}", redact(if err2.trim().is_empty() { &err } else { &err2 }).trim()));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Runs the real `claude` CLI against an isolated CLAUDE_CONFIG_DIR, so the
    /// user's own config is never touched. Run with:
    /// cargo test --lib github_mcp_register_live -- --ignored
    #[tokio::test]
    #[ignore]
    async fn github_mcp_register_live() {
        let cfg = std::env::temp_dir().join(format!("stashhub-mcp-{}", std::process::id()));
        let _ = fs::remove_dir_all(&cfg);
        fs::create_dir_all(&cfg).unwrap();
        std::env::set_var("CLAUDE_CONFIG_DIR", &cfg);
        let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from).unwrap();

        let (ok, _, _) = claude(&home, &["mcp", "get", "github"]).await.expect("claude installed");
        assert!(!ok, "no github server in a fresh config");

        register_github_mcp(&home, "dummy_token_for_test", true, None).await.expect("register");
        // Registering twice replaces it rather than failing on a duplicate.
        register_github_mcp(&home, "dummy_token_for_test", false, None).await.expect("re-register");

        let (ok, out, _) = claude(&home, &["mcp", "get", "github"]).await.unwrap();
        assert!(ok, "github server registered");
        assert!(out.contains("api.githubcopilot.com/mcp"));
        assert!(out.contains("X-MCP-Toolsets: context,repos,pull_requests,issues"));
        assert!(!out.contains("X-MCP-Readonly"), "second registration (read/write) replaced the read-only one");
        assert!(!out.contains("dummy_token_for_test"), "claude redacts the token in output");
        let _ = fs::remove_dir_all(&cfg);
    }
}

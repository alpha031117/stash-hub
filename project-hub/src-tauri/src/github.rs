// GitHub access for the StashHub app itself (Phase 5: close tasks when their
// PR merges, without a Claude session).
//
// The token lives in the OS credential store (Windows Credential Manager,
// macOS Keychain, Linux keyutils) and is only ever read here, in Rust. The
// webview never sees it: it asks for PR states and gets states back.

use serde::{Deserialize, Serialize};
use serde_json::Value;

const SERVICE: &str = "StashHub";
const ACCOUNT: &str = "github-token";

#[derive(Serialize, Deserialize)]
struct StoredToken {
    token: String,
    login: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GhTokenStatus {
    set: bool,
    login: Option<String>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PrState {
    url: String,
    number: u64,
    /// "open" | "closed" (GitHub's state; merged PRs are "closed" with merged = true)
    state: String,
    merged: bool,
    merged_at: Option<String>,
    draft: bool,
    /// Set when this PR couldn't be read (deleted, no access…); the others still are.
    error: Option<String>,
}

fn entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, ACCOUNT).map_err(|e| format!("credential store unavailable: {e}"))
}

fn load() -> Option<StoredToken> {
    let raw = entry().ok()?.get_password().ok()?;
    serde_json::from_str(&raw).ok()
}

/// `https://github.com/<owner>/<repo>/pull/<n>` → (owner, repo, n).
fn parse_pr_url(url: &str) -> Option<(String, String, u64)> {
    let rest = url.split("github.com/").nth(1)?;
    let mut parts = rest.split(['/', '?', '#']);
    let owner = parts.next()?.to_string();
    let repo = parts.next()?.to_string();
    if parts.next()? != "pull" {
        return None;
    }
    let number = parts.next()?.parse().ok()?;
    (!owner.is_empty() && !repo.is_empty()).then_some((owner, repo, number))
}

fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent("StashHub")
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .expect("http client")
}

async fn github_login(token: &str) -> Result<String, String> {
    let res = client()
        .get("https://api.github.com/user")
        .header("Accept", "application/vnd.github+json")
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| format!("could not reach GitHub: {e}"))?;
    if !res.status().is_success() {
        return Err(format!("GitHub rejected the token ({}).", res.status().as_u16()));
    }
    let v: Value = res.json().await.map_err(|e| e.to_string())?;
    Ok(v.get("login").and_then(Value::as_str).unwrap_or("unknown").to_string())
}

#[tauri::command]
pub fn gh_token_status() -> GhTokenStatus {
    match load() {
        Some(t) => GhTokenStatus { set: true, login: Some(t.login) },
        None => GhTokenStatus { set: false, login: None },
    }
}

/// Check the token with GitHub, then keep it in the OS credential store.
#[tauri::command]
pub async fn gh_token_set(token: String) -> Result<String, String> {
    let token = token.trim().to_string();
    if token.is_empty() {
        return Err("Paste a GitHub token first.".into());
    }
    let login = github_login(&token).await?;
    let blob = serde_json::to_string(&StoredToken { token, login: login.clone() }).unwrap();
    entry()?.set_password(&blob).map_err(|e| format!("could not save the token: {e}"))?;
    Ok(login)
}

/// Bearer token of the user-scope "github" MCP server in Claude Code's config
/// (`$CLAUDE_CONFIG_DIR/.claude.json`, else `~/.claude.json`), as Settings step 3 saved it.
fn claude_mcp_token(home: &std::path::Path) -> Option<String> {
    let path = std::env::var_os("CLAUDE_CONFIG_DIR")
        .map(|d| std::path::PathBuf::from(d).join(".claude.json"))
        .unwrap_or_else(|| home.join(".claude.json"));
    let v: Value = serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()?;
    let auth = v.pointer("/mcpServers/github/headers/Authorization")?.as_str()?;
    let token = auth.trim().strip_prefix("Bearer ").unwrap_or(auth).trim();
    (!token.is_empty()).then(|| token.to_string())
}

/// Use the token Claude Code already has for GitHub MCP, so the user pastes it once.
#[tauri::command]
pub async fn gh_token_from_claude(app: tauri::AppHandle) -> Result<String, String> {
    use tauri::Manager;
    let home = app.path().home_dir().map_err(|e| format!("cannot resolve home dir: {e}"))?;
    let token = claude_mcp_token(&home).ok_or("Claude Code has no GitHub token yet. Connect GitHub first.")?;
    gh_token_set(token).await
}

#[tauri::command]
pub fn gh_token_clear() -> Result<(), String> {
    match entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("could not remove the token: {e}")),
    }
}

/// Current GitHub state of each PR. Errors per PR are reported in the result,
/// so one deleted or inaccessible PR doesn't stop the others.
#[tauri::command]
pub async fn gh_pr_states(urls: Vec<String>) -> Result<Vec<PrState>, String> {
    let stored = load().ok_or("No GitHub token saved in StashHub (Settings → Claude agent setup).")?;
    let http = client();
    let mut out = Vec::new();
    for url in urls {
        let Some((owner, repo, number)) = parse_pr_url(&url) else {
            out.push(PrState { url, number: 0, state: String::new(), merged: false, merged_at: None, draft: false, error: Some("not a GitHub PR link".into()) });
            continue;
        };
        let res = http
            .get(format!("https://api.github.com/repos/{owner}/{repo}/pulls/{number}"))
            .header("Accept", "application/vnd.github+json")
            .bearer_auth(&stored.token)
            .send()
            .await;
        let pr = match res {
            Ok(r) if r.status().is_success() => r.json::<Value>().await.map_err(|e| e.to_string()),
            Ok(r) if r.status().as_u16() == 401 => {
                return Err("GitHub rejected the saved token (expired or revoked). Save a new one in Settings.".into())
            }
            Ok(r) => Err(format!("GitHub returned {}", r.status().as_u16())),
            Err(e) => Err(format!("could not reach GitHub: {e}")),
        };
        out.push(match pr {
            Ok(v) => PrState {
                url,
                number,
                state: v.get("state").and_then(Value::as_str).unwrap_or("").to_string(),
                merged: v.get("merged").and_then(Value::as_bool).unwrap_or(false),
                merged_at: v.get("merged_at").and_then(Value::as_str).map(String::from),
                draft: v.get("draft").and_then(Value::as_bool).unwrap_or(false),
                error: None,
            },
            Err(e) => PrState { url, number, state: String::new(), merged: false, merged_at: None, draft: false, error: Some(e) },
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_claude_mcp_token() {
        let dir = std::env::temp_dir().join(format!("stashhub-mcp-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join(".claude.json"),
            r#"{"mcpServers":{"github":{"type":"http","headers":{"Authorization":"Bearer github_pat_x"}}}}"#,
        )
        .unwrap();
        std::env::remove_var("CLAUDE_CONFIG_DIR");
        assert_eq!(claude_mcp_token(&dir).as_deref(), Some("github_pat_x"));
        std::fs::write(dir.join(".claude.json"), r#"{"mcpServers":{}}"#).unwrap();
        assert_eq!(claude_mcp_token(&dir), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn parses_pr_urls() {
        assert_eq!(
            parse_pr_url("https://github.com/alpha031117/stash-hub/pull/3"),
            Some(("alpha031117".into(), "stash-hub".into(), 3))
        );
        assert_eq!(parse_pr_url("https://github.com/o/r/pull/12/files#diff"), Some(("o".into(), "r".into(), 12)));
        assert_eq!(parse_pr_url("https://github.com/o/r/issues/12"), None);
        assert_eq!(parse_pr_url("https://example.com/o/r/pull/1"), None);
        assert_eq!(parse_pr_url("https://github.com/o/r/pull/x"), None);
    }

    /// Writes to the real OS credential store under a test account, then removes it.
    /// cargo test --lib keyring_roundtrip_live -- --ignored
    #[test]
    #[ignore]
    fn keyring_roundtrip_live() {
        let e = keyring::Entry::new(SERVICE, "github-token-test").unwrap();
        e.set_password("{\"token\":\"t\",\"login\":\"l\"}").unwrap();
        let back: StoredToken = serde_json::from_str(&e.get_password().unwrap()).unwrap();
        assert_eq!(back.login, "l");
        e.delete_credential().unwrap();
        assert!(matches!(e.get_password(), Err(keyring::Error::NoEntry)));
    }
}

// The right panel's Changes view over git (the user's reference: a scope menu
// with All changes vs the base branch, Uncommitted changes, Compare against a
// branch and Commits). Read only: it runs `git diff`, `git log`, `git show`
// and `git ls-files` in the session's project folder and returns raw text; the
// frontend parses the unified diff (lib/gitDiff.ts). Paths are relative to the
// project folder (`--relative`), so a project inside a bigger repository only
// shows its own files.

use crate::project_memory::{session_dir, PmProject};
use serde::Serialize;
use std::path::{Path, PathBuf};

const MAX_DIFF: usize = 6 * 1024 * 1024;
const MAX_UNTRACKED: usize = 200;
const MAX_UNTRACKED_BYTES: u64 = 512 * 1024;
const MAX_FILE: usize = 3 * 1024 * 1024;
const COMMITS: &str = "40";

fn git(root: &Path, args: &[&str]) -> Option<std::process::Output> {
    let mut cmd = std::process::Command::new("git");
    cmd.arg("-C").arg(root).args(args).stdin(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd.output().ok()
}

fn git_text(root: &Path, args: &[&str]) -> Option<String> {
    let out = git(root, args)?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// A branch name or commit id from the frontend: never an option, nothing odd.
fn valid_rev(rev: &str) -> bool {
    !rev.is_empty()
        && !rev.starts_with('-')
        && rev.len() <= 200
        && rev.chars().all(|c| c.is_ascii_alphanumeric() || "._/-~^@{}".contains(c))
        && !rev.contains("..")
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    sha: String,
    short: String,
    subject: String,
    date: String,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GitInfo {
    /// The checked-out branch (None when detached).
    branch: Option<String>,
    /// What "All changes" compares against: the remote's default branch, else main, master or dev.
    base: Option<String>,
    branches: Vec<String>,
    commits: Vec<Commit>,
}

fn is_repo(root: &Path) -> bool {
    git_text(root, &["rev-parse", "--is-inside-work-tree"]).as_deref() == Some("true")
}

pub(crate) fn info_in(root: &Path) -> Option<GitInfo> {
    if !is_repo(root) {
        return None;
    }
    let branch = git_text(root, &["symbolic-ref", "--short", "-q", "HEAD"]).filter(|b| !b.is_empty());
    let branches: Vec<String> = git_text(root, &["for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes"])
        .unwrap_or_default()
        .lines()
        .map(str::trim)
        .filter(|b| !b.is_empty() && !b.ends_with("/HEAD") && *b != "origin")
        .map(String::from)
        .collect();
    let remote_default = git_text(root, &["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"])
        .and_then(|r| r.strip_prefix("origin/").map(String::from));
    let base = remote_default
        .into_iter()
        .chain(["main", "master", "dev", "develop"].map(String::from))
        .find(|b| branches.iter().any(|x| x == b || x == &format!("origin/{b}")) && Some(b) != branch.as_ref())
        .or_else(|| branches.iter().find(|b| Some(*b) != branch.as_ref()).cloned());
    let commits = git_text(root, &["log", "-n", COMMITS, "--format=%H%x1f%h%x1f%s%x1f%cI"])
        .unwrap_or_default()
        .lines()
        .filter_map(|l| {
            let mut p = l.split('\u{1f}');
            Some(Commit {
                sha: p.next()?.into(),
                short: p.next()?.into(),
                subject: p.next()?.into(),
                date: p.next().unwrap_or_default().into(),
            })
        })
        .collect();
    Some(GitInfo { branch, base, branches, commits })
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GitDiff {
    /// Unified diff text (`git diff` output, plus untracked files written the same way).
    diff: String,
    /// Cut at MAX_DIFF bytes.
    truncated: bool,
    /// What the new side of each file is: None = the working tree, else a commit.
    new_rev: Option<String>,
    /// What the old side is (for loading unchanged lines).
    old_rev: Option<String>,
}

const DIFF: [&str; 9] =
    ["-c", "core.quotepath=off", "diff", "--no-color", "--no-ext-diff", "--relative", "-U3", "--find-renames", "--no-prefix"];

/// Untracked files as "new file" patches, so they show among the changes.
fn untracked_patches(root: &Path) -> String {
    let listed = git(root, &["-c", "core.quotepath=off", "ls-files", "--others", "--exclude-standard", "-z"]);
    let Some(listed) = listed else { return String::new() };
    let mut out = String::new();
    for p in listed.stdout.split(|b| *b == 0).filter(|p| !p.is_empty()).take(MAX_UNTRACKED) {
        let path = String::from_utf8_lossy(p).into_owned();
        let full = root.join(&path);
        let Ok(meta) = std::fs::metadata(&full) else { continue };
        if !meta.is_file() || meta.len() > MAX_UNTRACKED_BYTES {
            continue;
        }
        let Ok(bytes) = std::fs::read(&full) else { continue };
        if bytes.contains(&0) {
            out.push_str(&format!("diff --git {path} {path}\nnew file mode 100644\nBinary files /dev/null and {path} differ\n"));
            continue;
        }
        let text = String::from_utf8_lossy(&bytes);
        let lines: Vec<&str> = text.lines().collect();
        out.push_str(&format!("diff --git {path} {path}\nnew file mode 100644\n--- /dev/null\n+++ {path}\n"));
        if !lines.is_empty() {
            out.push_str(&format!("@@ -0,0 +1,{} @@\n", lines.len()));
            for l in lines {
                out.push('+');
                out.push_str(l);
                out.push('\n');
            }
        }
    }
    out
}

/// `scope`: "uncommitted" (working tree vs HEAD), "base" (working tree vs where
/// it left `rev`, i.e. their merge base) or "commit" (`rev` vs its first parent).
pub(crate) fn diff_in(root: &Path, scope: &str, rev: Option<&str>) -> Result<Option<GitDiff>, String> {
    if !is_repo(root) {
        return Ok(None);
    }
    if let Some(r) = rev {
        if !valid_rev(r) {
            return Err(format!("not a branch or commit: {r}"));
        }
    }
    let (args, old_rev, new_rev, untracked): (Vec<String>, Option<String>, Option<String>, bool) = match scope {
        "uncommitted" => {
            let has_head = git_text(root, &["rev-parse", "--verify", "-q", "HEAD"]).is_some();
            let mut a: Vec<String> = DIFF.iter().map(|s| s.to_string()).collect();
            if has_head {
                a.push("HEAD".into());
            }
            (a, has_head.then(|| "HEAD".into()), None, true)
        }
        "base" => {
            let r = rev.ok_or("pick a branch to compare against")?;
            let mb = git_text(root, &["merge-base", r, "HEAD"]).ok_or_else(|| format!("{r} has no history in common with this branch"))?;
            let mut a: Vec<String> = DIFF.iter().map(|s| s.to_string()).collect();
            a.push(mb.clone());
            (a, Some(mb), None, true)
        }
        "commit" => {
            let r = rev.ok_or("pick a commit")?;
            let sha = git_text(root, &["rev-parse", "--verify", "-q", &format!("{r}^{{commit}}")]).ok_or_else(|| format!("no commit {r}"))?;
            let parent = git_text(root, &["rev-parse", "--verify", "-q", &format!("{sha}^1")]);
            let mut a: Vec<String> = DIFF.iter().map(|s| s.to_string()).collect();
            // The first commit has no parent: compare with the empty tree.
            a.push(parent.clone().unwrap_or_else(|| "4b825dc642cb6eb9a060e54bf8d69288fbee4904".into()));
            a.push(sha.clone());
            (a, parent, Some(sha), false)
        }
        other => return Err(format!("unknown scope {other}")),
    };
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let out = git(root, &[&refs[..], &["--", "."]].concat()).ok_or("git is not installed")?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().chars().take(300).collect());
    }
    let mut diff = String::from_utf8_lossy(&out.stdout).into_owned();
    if untracked {
        diff.push_str(&untracked_patches(root));
    }
    let truncated = diff.len() > MAX_DIFF;
    if truncated {
        let mut cut = MAX_DIFF;
        while !diff.is_char_boundary(cut) {
            cut -= 1;
        }
        diff.truncate(cut);
    }
    Ok(Some(GitDiff { diff, truncated, new_rev, old_rev }))
}

/// One file's text at `rev` (a commit) or, with no rev, as it is on disk now;
/// for showing the unchanged lines between hunks. None if it doesn't exist there.
pub(crate) fn file_in(root: &Path, rev: Option<&str>, rel: &str) -> Result<Option<String>, String> {
    let rel = rel.replace('\\', "/");
    if rel.is_empty() || rel.starts_with('/') || rel.split('/').any(|p| p == "..") {
        return Err("bad path".into());
    }
    let bytes = match rev {
        None => {
            let full: PathBuf = root.join(&rel);
            let (Ok(r), Ok(f)) = (root.canonicalize(), full.canonicalize()) else { return Ok(None) };
            if !f.starts_with(&r) {
                return Err("outside the project folder".into());
            }
            match std::fs::read(&f) {
                Ok(b) => b,
                Err(_) => return Ok(None),
            }
        }
        Some(r) => {
            if !valid_rev(r) {
                return Err(format!("not a commit: {r}"));
            }
            let out = git(root, &["show", &format!("{r}:./{rel}")]).ok_or("git is not installed")?;
            if !out.status.success() {
                return Ok(None);
            }
            out.stdout
        }
    };
    if bytes.len() > MAX_FILE || bytes.contains(&0) {
        return Ok(None);
    }
    Ok(Some(String::from_utf8_lossy(&bytes).into_owned()))
}

#[tauri::command]
pub async fn gv_info(app: tauri::AppHandle, project: PmProject) -> Result<Option<GitInfo>, String> {
    let root = session_dir(&app, &project)?;
    tauri::async_runtime::spawn_blocking(move || info_in(&root)).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn gv_diff(app: tauri::AppHandle, project: PmProject, scope: String, rev: Option<String>) -> Result<Option<GitDiff>, String> {
    let root = session_dir(&app, &project)?;
    tauri::async_runtime::spawn_blocking(move || diff_in(&root, &scope, rev.as_deref())).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn gv_file(app: tauri::AppHandle, project: PmProject, rev: Option<String>, path: String) -> Result<Option<String>, String> {
    let root = session_dir(&app, &project)?;
    tauri::async_runtime::spawn_blocking(move || file_in(&root, rev.as_deref(), &path)).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scopes_info_and_files() {
        let root = std::env::temp_dir().join(format!("stashhub-gitview-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("src")).unwrap();
        // (No "not a repository" check: the temp folder can sit inside a repo, e.g. a home folder under git.)

        let run = |args: &[&str]| assert!(git(&root, args).unwrap().status.success(), "git {args:?}");
        let commit = |m: &str| run(&["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", m]);
        run(&["init", "-q", "-b", "main"]);
        std::fs::write(root.join("src/a.txt"), "one\ntwo\nthree\n").unwrap();
        run(&["add", "."]);
        commit("first");
        run(&["checkout", "-q", "-b", "feature"]);
        std::fs::write(root.join("src/a.txt"), "one\nTWO\nthree\n").unwrap();
        commit("second");
        std::fs::write(root.join("src/a.txt"), "one\nTWO\nthree\nfour\n").unwrap();
        std::fs::write(root.join("new.txt"), "hi\nthere\n").unwrap();

        let i = info_in(&root).unwrap();
        assert_eq!(i.branch.as_deref(), Some("feature"));
        assert_eq!(i.base.as_deref(), Some("main"));
        assert_eq!(i.commits.iter().map(|c| c.subject.as_str()).collect::<Vec<_>>(), ["second", "first"]);

        let u = diff_in(&root, "uncommitted", None).unwrap().unwrap().diff;
        assert!(u.contains("+four") && !u.contains("+TWO"), "only uncommitted: {u}");
        assert!(u.contains("+++ new.txt\n@@ -0,0 +1,2 @@\n+hi\n+there\n"), "untracked as new: {u}");

        let b = diff_in(&root, "base", Some("main")).unwrap().unwrap().diff;
        assert!(b.contains("+TWO") && b.contains("+four") && b.contains("new.txt"), "all vs main: {b}");

        let c = diff_in(&root, "commit", Some(&i.commits[0].short)).unwrap().unwrap();
        assert!(c.diff.contains("-two\n+TWO") && !c.diff.contains("four") && c.new_rev.is_some());
        let first = diff_in(&root, "commit", Some(&i.commits[1].sha)).unwrap().unwrap().diff;
        assert!(first.contains("+one"), "root commit vs empty tree: {first}");

        assert!(diff_in(&root, "base", Some("--output=x")).is_err(), "options are refused");
        assert_eq!(file_in(&root, None, "src/a.txt").unwrap().as_deref(), Some("one\nTWO\nthree\nfour\n"));
        assert_eq!(file_in(&root, Some("main"), "src/a.txt").unwrap().as_deref(), Some("one\ntwo\nthree\n"));
        assert_eq!(file_in(&root, Some("main"), "new.txt").unwrap(), None);
        assert!(file_in(&root, None, "../x").is_err());
        let _ = std::fs::remove_dir_all(&root);
    }
}

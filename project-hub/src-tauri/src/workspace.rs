// Workspace files for the Claude page's right panel: list and read (never
// write) the files of a session's project folder (its code folder, else its
// Stash folder). Every path is checked to stay inside that folder.

use crate::project_memory::{session_dir, PmProject};
use serde::Serialize;
use std::path::{Path, PathBuf};

const MAX_ENTRIES: usize = 2000;
const MAX_READ: u64 = 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    name: String,
    /// Relative to the project folder, with forward slashes.
    path: String,
    dir: bool,
    size: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileView {
    size: u64,
    text: Option<String>,
    binary: bool,
    too_large: bool,
}

/// `rel` inside `root`, or an error if it would leave it.
fn inside(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let root = root.canonicalize().map_err(|e| format!("{}: {e}", root.display()))?;
    let p = root.join(rel.trim_start_matches(['/', '\\']));
    let p = p.canonicalize().map_err(|e| format!("{rel}: {e}"))?;
    if !p.starts_with(&root) {
        return Err("That path is outside the project folder.".into());
    }
    Ok(p)
}

fn rel_of(root: &Path, p: &Path) -> String {
    let root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    p.strip_prefix(&root).unwrap_or(p).to_string_lossy().replace('\\', "/")
}

#[tauri::command]
pub fn ws_root(app: tauri::AppHandle, project: PmProject) -> Result<String, String> {
    Ok(session_dir(&app, &project)?.to_string_lossy().into_owned())
}

pub(crate) fn list_in(root: &Path, rel: &str) -> Result<Vec<Entry>, String> {
    let dir = inside(root, rel)?;
    let mut out: Vec<Entry> = Vec::new();
    for e in std::fs::read_dir(&dir).map_err(|e| e.to_string())?.flatten().take(MAX_ENTRIES) {
        let name = e.file_name().to_string_lossy().into_owned();
        if name == ".git" {
            continue;
        }
        let meta = match e.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        out.push(Entry { path: rel_of(root, &e.path()), name, dir: meta.is_dir(), size: if meta.is_dir() { 0 } else { meta.len() } });
    }
    out.sort_by(|a, b| b.dir.cmp(&a.dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(out)
}

#[tauri::command]
pub fn ws_list(app: tauri::AppHandle, project: PmProject, rel: String) -> Result<Vec<Entry>, String> {
    list_in(&session_dir(&app, &project)?, &rel)
}

pub(crate) fn read_in(root: &Path, rel: &str) -> Result<FileView, String> {
    let p = inside(root, rel)?;
    let size = std::fs::metadata(&p).map_err(|e| e.to_string())?.len();
    if size > MAX_READ {
        return Ok(FileView { size, text: None, binary: false, too_large: true });
    }
    let bytes = std::fs::read(&p).map_err(|e| e.to_string())?;
    if bytes.iter().take(8192).any(|b| *b == 0) {
        return Ok(FileView { size, text: None, binary: true, too_large: false });
    }
    Ok(FileView { size, text: Some(String::from_utf8_lossy(&bytes).into_owned()), binary: false, too_large: false })
}

#[tauri::command]
pub fn ws_read(app: tauri::AppHandle, project: PmProject, rel: String) -> Result<FileView, String> {
    read_in(&session_dir(&app, &project)?, &rel)
}

/// Opens a file (or folder) with the system's default app.
#[tauri::command]
pub fn ws_open(app: tauri::AppHandle, project: PmProject, rel: String) -> Result<(), String> {
    let p = inside(&session_dir(&app, &project)?, &rel)?;
    #[cfg(windows)]
    let mut cmd = std::process::Command::new("explorer.exe");
    #[cfg(target_os = "macos")]
    let mut cmd = std::process::Command::new("open");
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = std::process::Command::new("xdg-open");
    cmd.arg(&p).spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_reads_and_stays_inside() {
        let root = std::env::temp_dir().join(format!("stashhub-ws-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::create_dir_all(root.join(".git")).unwrap();
        std::fs::write(root.join("src/main.rs"), "fn main() {}\n").unwrap();
        std::fs::write(root.join("README.md"), "hi").unwrap();
        std::fs::write(root.join("blob.bin"), [0u8, 1, 2]).unwrap();

        let top = list_in(&root, "").unwrap();
        let names: Vec<_> = top.iter().map(|e| (e.name.as_str(), e.dir)).collect();
        assert_eq!(names, vec![("src", true), ("blob.bin", false), ("README.md", false)], ".git hidden, folders first");
        assert_eq!(list_in(&root, "src").unwrap()[0].path, "src/main.rs");
        assert_eq!(read_in(&root, "src/main.rs").unwrap().text.as_deref(), Some("fn main() {}\n"));
        assert!(read_in(&root, "blob.bin").unwrap().binary);
        assert!(read_in(&root, "../").is_err() || list_in(&root, "..").is_err());
        assert!(list_in(&root, "..").is_err(), "can't leave the folder");
        let _ = std::fs::remove_dir_all(&root);
    }
}

// Desktop notifications for Claude chats ("<chat> replied"). Windows toasts are
// shown with tauri-winrt-notification (what tauri-plugin-notification uses on
// Windows) because the plugin can't report a click on desktop, and a click here
// should bring StashHub forward on that chat: the toast's Activated handler focuses
// the main window and emits `notification-open` with the session id.

use serde::Serialize;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct OpenSession {
    session_id: String,
}

/// Shows a toast; clicking it focuses the window and emits `notification-open`.
#[tauri::command]
pub fn notify_reply(app: tauri::AppHandle, title: String, body: String, session_id: String) -> Result<(), String> {
    show(&app, &title, &body, session_id)
}

#[cfg(windows)]
fn show(app: &tauri::AppHandle, title: &str, body: &str, session_id: String) -> Result<(), String> {
    use tauri::{Emitter, Manager};
    use tauri_winrt_notification::{Duration, Sound, Toast};

    let app_id = app_id(app);
    let handle = app.clone();
    Toast::new(&app_id)
        .title(title)
        .text1(body)
        .sound(Some(Sound::Default))
        .duration(Duration::Short)
        .on_activated(move |_| {
            if let Some(w) = handle.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
            let _ = handle.emit("notification-open", OpenSession { session_id: session_id.clone() });
            Ok(())
        })
        .show()
        .map_err(|e| format!("notification: {e}"))
}

/// Windows shows a toast only for a registered app id. The installer registers the
/// bundle identifier on the Start menu shortcut; a build run from `target\` has no
/// shortcut, so it borrows PowerShell's id (as tauri-plugin-notification does).
#[cfg(windows)]
fn app_id(app: &tauri::AppHandle) -> String {
    let from_build_dir = std::env::current_exe()
        .map(|p| p.components().any(|c| c.as_os_str().eq_ignore_ascii_case("target")))
        .unwrap_or(true);
    if from_build_dir {
        tauri_winrt_notification::Toast::POWERSHELL_APP_ID.to_string()
    } else {
        app.config().identifier.clone()
    }
}

#[cfg(not(windows))]
fn show(_app: &tauri::AppHandle, _title: &str, _body: &str, _session_id: String) -> Result<(), String> {
    Err("Desktop notifications are only built for Windows so far.".into())
}

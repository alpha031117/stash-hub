// Built-in browser for the Claude page's right panel: a real child webview
// (Tauri `unstable`: Window::add_child) laid over a placeholder element that
// the page keeps it aligned with. An <iframe> can't do this job: most sites
// refuse to be framed. On Windows it is WebView2, i.e. Edge, and it shares the
// app's profile, so sign-ins and cookies persist like a normal browser. Pages
// loaded here get no StashHub IPC (capabilities only cover the app's own origin).
//
// The commands are async on purpose: add_child runs on the main thread and
// waits for it, and a sync command already runs on the main thread, so a
// sync browser_open would deadlock (it did: the panel stayed blank).

use serde::Serialize;
use tauri::webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{Emitter, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl};

pub(crate) const LABEL: &str = "stashhub-browser";

#[derive(Serialize, Clone)]
struct NavEvent {
    url: String,
    loading: bool,
}

fn parse(url: &str) -> Result<Url, String> {
    let u = Url::parse(url).map_err(|e| format!("Not a valid address: {e}"))?;
    match u.scheme() {
        "http" | "https" => Ok(u),
        s => Err(format!("Only http and https pages can be opened here, not {s}:")),
    }
}

#[derive(serde::Deserialize, Clone, Copy)]
pub struct Bounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// Opens `url` in the panel (creating the webview the first time) at `bounds` (CSS pixels).
/// Schemes pages may navigate to inside the panel (others, e.g. mailto:, are ignored).
fn allowed(u: &Url) -> bool {
    matches!(u.scheme(), "http" | "https" | "about" | "data" | "blob")
}

#[tauri::command]
pub async fn browser_open(app: tauri::AppHandle, url: String, bounds: Bounds) -> Result<(), String> {
    let url = parse(&url)?;
    if let Some(wv) = app.get_webview(LABEL) {
        wv.navigate(url).map_err(|e| e.to_string())?;
        place(&wv, bounds)?;
        return wv.show().map_err(|e| e.to_string());
    }
    let window = app.get_window("main").ok_or("The main window isn't open.")?;
    let events = app.clone();
    let tabs = app.clone();
    let builder = WebviewBuilder::new(LABEL, WebviewUrl::External(url))
        .on_navigation(allowed)
        // One tab: links that would open a new window (target=_blank, window.open) open here.
        .on_new_window(move |u, _features| {
            if matches!(u.scheme(), "http" | "https") {
                let app = tabs.clone();
                std::thread::spawn(move || {
                    if let Some(wv) = app.get_webview(LABEL) {
                        let _ = wv.navigate(u);
                    }
                });
            }
            NewWindowResponse::Deny
        })
        .on_page_load(move |_wv, payload| {
            let _ = events.emit(
                "browser-nav",
                NavEvent { url: payload.url().to_string(), loading: matches!(payload.event(), PageLoadEvent::Started) },
            );
        });
    window
        .add_child(
            builder,
            LogicalPosition::new(bounds.x, bounds.y),
            LogicalSize::new(bounds.width.max(1.0), bounds.height.max(1.0)),
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn place(wv: &tauri::Webview, b: Bounds) -> Result<(), String> {
    wv.set_position(LogicalPosition::new(b.x, b.y)).map_err(|e| e.to_string())?;
    wv.set_size(LogicalSize::new(b.width.max(1.0), b.height.max(1.0))).map_err(|e| e.to_string())
}

/// Keeps the webview over its placeholder (called on resize and layout changes).
#[tauri::command]
pub async fn browser_bounds(app: tauri::AppHandle, bounds: Bounds) -> Result<(), String> {
    match app.get_webview(LABEL) {
        Some(wv) => place(&wv, bounds),
        None => Ok(()),
    }
}

/// Shows or hides it (hidden while the panel is closed or a dialog is open,
/// because a native webview is drawn above the page).
#[tauri::command]
pub async fn browser_visible(app: tauri::AppHandle, visible: bool) -> Result<(), String> {
    let Some(wv) = app.get_webview(LABEL) else { return Ok(()) };
    if visible { wv.show() } else { wv.hide() }.map_err(|e| e.to_string())
}

/// back | forward | reload
#[tauri::command]
pub async fn browser_go(app: tauri::AppHandle, action: String) -> Result<(), String> {
    let Some(wv) = app.get_webview(LABEL) else { return Ok(()) };
    let js = match action.as_str() {
        "back" => "history.back()",
        "forward" => "history.forward()",
        "reload" => "location.reload()",
        _ => return Err(format!("Unknown action {action}")),
    };
    wv.eval(js).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn browser_close(app: tauri::AppHandle) -> Result<(), String> {
    match app.get_webview(LABEL) {
        Some(wv) => wv.close().map_err(|e| e.to_string()),
        None => Ok(()),
    }
}

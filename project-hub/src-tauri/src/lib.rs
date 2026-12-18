mod agent_setup;
mod claude_accounts;
mod claude_sessions;
mod browser;
mod browser_mcp;
mod workspace;
mod git_view;
mod claude_code;
mod github;
mod google;
mod project_memory;
mod notify;

use agent_setup::{agent_cli_save_session, agent_github_mcp_setup, agent_setup_status};
use claude_accounts::{ca_add, ca_ids, ca_list, ca_logout, ca_remove, ca_rename, ca_set_main};
use claude_sessions::{ca_usage, chat_send, machine_name, session_transcript, chat_start, session_stop, term_resize, term_start, term_write, Sessions};
use claude_code::{cc_list_projects, cc_mavis_brain, cc_project_detail, cc_status};
use github::{gh_pr_states, gh_token_clear, gh_token_from_claude, gh_token_set, gh_token_status};
use tauri::Manager;
use google::{google_disconnect, google_exchange_code, google_fetch_meetings, google_is_connected};
use project_memory::{
    pm_approve_plan, pm_draft_brief, pm_draft_plan, pm_memory, pm_reveal, pm_save_plan_draft, pm_setup, pm_status, pm_write_board, stash_root_info,
    stash_root_set,
};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_oauth::init())
        .manage(Sessions::default())
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            // Claude sessions get the built-in browser as MCP tools (see browser_mcp.rs).
            let config = browser_mcp::start(app.handle());
            app.manage(browser_mcp::BrowserMcp { config });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            google_is_connected,
            google_exchange_code,
            google_fetch_meetings,
            google_disconnect,
            cc_list_projects,
            cc_project_detail,
            cc_mavis_brain,
            cc_status,
            pm_status,
            pm_setup,
            pm_draft_plan,
            pm_draft_brief,
            pm_save_plan_draft,
            pm_approve_plan,
            pm_write_board,
            pm_memory,
            pm_reveal,
            stash_root_info,
            stash_root_set,
            agent_setup_status,
            agent_cli_save_session,
            agent_github_mcp_setup,
            gh_token_status,
            gh_token_set,
            gh_token_clear,
            gh_token_from_claude,
            gh_pr_states,
            ca_list,
            ca_add,
            ca_rename,
            ca_set_main,
            ca_remove,
            ca_logout,
            term_start,
            term_write,
            term_resize,
            chat_start,
            ca_usage,
            session_transcript,
            machine_name,
            notify::notify_reply,
            git_view::gv_info,
            git_view::gv_diff,
            git_view::gv_file,
            browser::browser_open,
            browser::browser_bounds,
            browser::browser_visible,
            browser::browser_go,
            browser::browser_close,
            workspace::ws_root,
            workspace::ws_list,
            workspace::ws_read,
            workspace::ws_open,
            ca_ids,
            chat_send,
            session_stop,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // Don't leave Claude Code sessions running after StashHub quits.
            if let tauri::RunEvent::Exit = event {
                app.state::<Sessions>().stop_all();
            }
        });
}

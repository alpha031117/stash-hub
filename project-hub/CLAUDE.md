# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

All commands run from `project-hub/` (the app lives in this subdirectory of the repo root, not at the root).

```bash
# Frontend dev server (port 5173)
npm run dev

# Full Tauri desktop app (runs dev server + Rust backend)
npm run tauri dev

# Type-check + build frontend to dist/
npm run build

# Build desktop app for distribution
npm run tauri build

# Lint
npm run lint
```

No test suite exists yet.

## Git

- Commit messages and pushes must **not** include a `Co-Authored-By:` trailer (or any other AI attribution line).

## Architecture

**StashHub** is a Tauri 2 desktop app: a React 19 SPA frontend talking directly to Supabase, with a Rust backend that handles native OS features (Google OAuth, file storage).

### Data flow

- **Supabase** is the database and auth provider. The frontend calls it directly via the JS client — there is no intermediate API server. Row-level security is assumed.
- **Active company** (`uiStore.activeCompanyId`) gates almost every query. All hooks that fetch projects, tasks, and calendar data read this from Zustand and use it as a React Query cache key segment. Switching company invalidates nothing automatically — keys just change, so old data stays cached separately.
- **React Query** is the async state layer. Default: `staleTime: 30s`, `refetchOnWindowFocus: false`, `retry: 1`. Individual hooks override these where needed.

### Frontend structure

```
src/
  App.tsx          # Router — public: /login /signup; protected: /dashboard /projects
                   #   /projects/:projectId /standup /notes /claude-code /settings. Calls useAppUpdater() at mount.
  lib/
    supabase.ts    # Single Supabase client instance (throws if env vars missing)
    queryClient.ts # Single QueryClient with defaults
    utils.ts       # cn() helper
    standup.ts     # Pure functions: lookback windows, task filtering, template rendering
  stores/
    uiStore.ts       # activeCompanyId + sidebarOpen, persisted to localStorage as 'stashhub-ui'
    filterStore.ts   # Kanban search/priority/tag filters (not persisted)
    standupStore.ts  # Per-scope standup config, persisted as 'stashhub-standup' (versioned w/ migrate)
    notesStore.ts    # Per-scope note HTML, persisted as 'stashhub-notes'
  hooks/           # One file per domain — all data fetching lives here
  pages/           # Thin: import hooks + components, assemble layout
  components/
    ui/            # shadcn/ui primitives (base-ui-backed — no asChild, onSelect→onClick)
    layout/        # AppLayout, Sidebar, CompanySwitcher
    kanban/        # Board (dnd-kit), Column, TaskCard, TaskDialog, FilterBar
    dashboard/     # KpiCards, ThroughputChart, WipChart, MeetingsWidget, TodoTasks
```

### Rust backend (`src-tauri/src/`)

Four feature modules beyond the Tauri boilerplate: `google.rs`, `claude_code.rs`, `project_memory.rs` and `agent_setup.rs`. Commands:

| Command | Description |
|---|---|
| `google_is_connected` | Checks if token file exists for company |
| `google_exchange_code` | Completes OAuth PKCE flow, saves tokens to disk |
| `google_fetch_meetings` | Fetches next 30 days from Google Calendar API |
| `google_disconnect` | Deletes token file |
| `cc_list_projects` | Lists Claude Code projects under `~/.claude/projects` |
| `cc_project_detail` | Sessions + reconstructed task lists + memory + recent prompts for one project |
| `cc_mavis_brain` | Parses the user's installed "Mavis" long-term-memory brain |
| `pm_status` | Creates the project's Stash folder if missing (moving an old `<code>/.stashhub/` in), then returns brief, plan, progress, memory and code-folder/hook status |
| `pm_setup` | Writes the brief + requirement files into the Stash folder; with a code folder, links it and merges the Claude Code hooks |
| `pm_write_board` | Rewrites the board section of the project's `progress.md` |
| `stash_root_info` / `stash_root_set` | The Stash root (default `~/Stash`); setting it moves the project folders and writes `~/.stashhub/stash.json` |
| `pm_reveal` | Opens a folder in the system file manager |
| `agent_setup_status` | Settings → Claude agent setup: is `claude` installed, are the stash skill and hooks present, is the CLI signed in, is the GitHub MCP server registered |
| `agent_cli_save_session` | Writes `~/.stashhub/cli.json` and `cli-session.json` (the same format as `stash.mjs login`) |
| `agent_github_mcp_setup` | Checks a GitHub token against `/user`, then replaces the user-scope `github` MCP server via `claude mcp add-json` (or `mcp add -H` as a fallback) |

Google tokens are stored as JSON at `{app_data_dir}/google_tokens_{company_id}.json` (i.e. `%APPDATA%\StashHub\`). Adding new Tauri commands requires registering them in `lib.rs`'s `invoke_handler`.

### Key patterns

**Task positioning**: Tasks use integer `position` values spaced by 1000 (Lexorank-style). `useTasks.ts` calculates midpoints for insertion and rebalances the column when gaps shrink below a threshold.

**Google OAuth**: PKCE flow runs entirely client-side. `useGoogleConnect` starts a local HTTP listener (via `tauri-plugin-oauth`), opens the Google auth URL in the system browser, waits for the redirect callback (5-min timeout), then calls `google_exchange_code` to exchange the code and persist tokens. Connected state is set optimistically via `setQueryData` — no immediate re-verification.

**Multi-company Google tokens**: One token file per `companyId`. `useGoogleConnected` / `useGoogleMeetings` scope their React Query keys to `companyId` so per-company state is cached independently.

**Local-only features (Standup & Notes)**: Unlike projects/tasks, Standup config and Notes content live entirely in `localStorage` via Zustand `persist` — not in Supabase. Both are keyed by a **scope** string = `activeCompanyId` or `'__global__'` when no company is active (see `useStandupScope`, `NOTES_GLOBAL_SCOPE`). `standupStore` is versioned (`version: 2`) with a `migrate` that lifts pre-scope flat config into the `__global__` scope — bump the version and extend `migrate` when changing its shape.

**Standup rendering**: `lib/standup.ts` is pure (no React/IO) and unit-testable. The Standup page reads completed tasks within a lookback window (`lookbackWindow` accounts for weekends in `last-workday` mode) and renders a `{{token}}` template; add a token in both `renderStandup`'s replace chain and the `PLACEHOLDERS` list.

**Notes**: TipTap rich-text editor (`@tiptap/react` + starter-kit, link, image). Content is stored as HTML strings per scope.

**Auto-updater**: `useAppUpdater` (called once in `App.tsx`) checks the GitHub Releases `latest.json` endpoint on startup, prompts via `window.confirm`, then `downloadAndInstall()` + `relaunch()`. Requires the `updater` + `process` Tauri plugins (registered in `lib.rs`) and the `pubkey`/`endpoints` config in `tauri.conf.json`. Releases must be signed with the matching private key for the update to be accepted.

**Claude Code integration** (`/claude-code` page, `claude_code.rs`, `useClaudeCode.ts`): read-only view of the user's *own* Claude Code activity from `~/.claude`. There is no Claude Code API — everything is parsed from local files in Rust:
- **Task progress is reconstructed, not stored.** Session transcripts (`projects/<slug>/<sessionId>.jsonl`) contain `TaskCreate`/`TaskUpdate` tool calls; `parse_session` replays them. `TaskCreate`'s result text is `"Task #N created successfully: …"` — the `#N` is the id that later `TaskUpdate`s reference.
- **Project path comes from the *first* `cwd` in a transcript**, not the last. The shell can `cd` mid-session, but `history.jsonl`'s `project` field (used to match Recent Activity) equals the launch dir = first `cwd`. Matching on the last cwd silently yields zero activity rows.
- The folder slug (e.g. `C--Users-alpha-Documents-Stash`) is lossy (`-` is ambiguous with path separators) — never decode it for matching; derive the real path from `cwd`.
- `CcCounts` uses `#[serde(rename_all = "camelCase")]`, so `in_progress` crosses the boundary as `inProgress`. `tsc` won't catch a snake/camel mismatch since the JSON is untyped at `invoke`.

**Mavis brain** (`cc_mavis_brain`, Memory tab): "Mavis" is a separate long-term-memory system the user may have installed. The brain root is **discovered from `~/.claude/commands/mavis.md`** (parse the backticked `…\CLAUDE.md` path, take its parent) — never hardcode it. The brain is a markdown repo (`identity/`, `daily-memories/<date>.md`, `projects/<name>/{index,progress,notes}.md`, `topic_index.md`). The integration's hook: each Mavis project's `index.md` frontmatter has a `path:` field that equals a real working dir, so the Memory tab **links a Claude Code project to its Mavis project by comparing that `path` to the project's `cwd`** (normalize separators + case for Windows). If `mavis.md` or the brain dir is absent, `cc_mavis_brain` returns `{ installed: false }` and the UI falls back to the `.claude` auto-memory.

**Shared project knowledge: the Stash folder** (Phase 2: `project_memory.rs`, `useProjectMemory.ts`, `useBoardSync.ts`, `ProjectDialog`, `ProjectMemorySheet`, `StashFolderCard`): the user runs Claude under separate accounts (desktop app + CLI) whose own memories don't overlap, so every project gets one account-independent folder under the **Stash root** (default `~/Stash`; `$STASHHUB_STASH_ROOT` or `root` in `~/.stashhub/stash.json` override it, and Settings → Stash folder moves it, e.g. into a synced folder). The user chose this layout: one folder per project with `memory.md`, `progress.md` and the other files.
- `<stash>/<slug>/` holds `project.json` (`stashhubProjectId`, name, `codeFolder`), `brief.md`, `plan.md`, `plan.draft.md`, `memory.md`, `progress.md` and `requirements/`. It's found by the id in `project.json`, so renaming a project keeps its folder. **It is created when the project is created** (and for older projects on first open), so the installed app needs no code folder.
- A **code folder** (`projects.local_path`) is optional. It only gets `.stashhub/project.json` (id + `stashFolder`), `.stashhub/hooks/memory-hook.mjs` and the hooks merged into `.claude/settings.json` (other settings kept, one backup `settings.json.stashhub-backup`, invalid JSON refused).
- **Migration:** older versions kept `objectives.md`, `project.md`, `project.draft.md`, `memory.md` and `requirements/` in `<code>/.stashhub/`. `pm_status`/`pm_setup` and the CLI (`ensureStashDir`) move them in as `brief.md`, `plan.md`, `plan.draft.md`, `memory.md`, `requirements/`, never overwriting (except a header-only memory log), and refresh the repo's link and hook script. `requirement_files` values may still read `.stashhub/requirements/x`; both forms resolve to `requirements/x`.
- **`progress.md`** has two marked sections (`board.mjs`): `<!-- stashhub:now:… -->` "Where things stand", which Claude replaces with `stash.mjs progress --now`, and `<!-- stashhub:board:… -->`, which StashHub (`useBoardSync` on the project page) and the CLI (after task changes, `context` and session start) rewrite with `renderBoard`. `claude-skill/stash/scripts/board.mjs` (+ `board.d.mts`) is shared: the app imports it directly, so both write the same text. The user chose this split (board by StashHub, narrative by Claude).
- **Session context must stay small:** Claude Code saves hook output over ~10,000 characters to a file and shows only a preview, which silently drops the plan and memory. `memory-hook.mjs` caps it at 9,000: the brief, a plan outline (summary + each phase's goal), "Where things stand" + the top of the board, and the newest memory entries that fit, plus the paths of the full files.
- The hook resolves the Stash folder from `STASHHUB_STASH_DIR`, else from the link's id; with neither it falls back to the old in-repo layout. `stop` blocks once (`stop_hook_active` guard) if project files were edited after the last memory write or, when the `stash` skill is installed, after the last `stash.mjs task-update|task-create|pr-done`. Edits inside the Stash folder don't count as work.
- `memory.md` is append-only, with one `## YYYY-MM-DD HH:MM | title` entry per finished task. `pm_status` parses it newest-first for the sheet.
- Objectives are required when creating a project. ProjectDetail's banner walks through **brief → plan**; creating a project goes straight to the plan dialog (`navigate(…, { state: { openPlan } })`).
- **Project plan** (`PlanDialog`, `pm_draft_plan` / `pm_save_plan_draft` / `pm_approve_plan`): Claude Code runs headless (`claude -p --output-format json --tools Read,Glob,Grep --permission-mode dontAsk --no-session-persistence`) in the code folder with `--add-dir <stash folder>`, or in the Stash folder when there is no code folder. It is read-only, the prompt goes on stdin (a draft can exceed Windows' command-line limit), it uses `CREATE_NO_WINDOW` so no console flashes, nested-session `CLAUDE*` variables are stripped, and it times out after 15 minutes. It drafts a phased plan from `brief.md` + `requirements/` (absolute paths in the prompt). The draft lives in `plan.draft.md`; approving writes `plan.md` and deletes the draft. The memory hook and `stash context` show the approved plan, and agents must not edit it. `cargo test --lib plan_draft_live -- --ignored` exercises the real CLI.
- `PlanEditor` takes its initial text at mount. Don't key it on query `dataUpdatedAt`: a focus refetch would remount it and wipe unsaved edits.

**Memory graph** (`lib/memoryGraph.ts`, `MemoryGraphDialog`, `pm_memory`; project page → Memory graph): a network of `memory.md` entries, tasks, PRs and branches. Links come from existing data only: an entry mentioning a task's 8-char id, `PR #N`/`/pull/N` or a branch name, plus each task's `pr_number` and `branch`. `lib/memoryGraph.ts` is pure: `buildGraph`, `filterGraph`, `exploreVisible` and a seeded force layout that runs to rest up front (no animation) and can pin nodes already on screen, so expanding grows outwards without moving them. The user asked for this style: round nodes with a two-letter code (Me/Tk/PR/Br) and a tinted label pill, dotted curved edges on a dotted grid, a vertical toolbar on the left, and an explore view that starts at the newest entry with +/− on nodes to show or hide their links (a "Show everything" toggle draws it all). Plain SVG, no graph library.

**`stash` Claude Code skill** (`claude-skill/stash/`, install with `npm run skill:install` into `~/.claude/skills/stash/`): the agent-side SOP for the shared memory. `SKILL.md` covers loading context, tying work to a task, saving memory and handling merged PRs; `workflows/*.md` hold the detailed steps. Everything runs through `scripts/stash.mjs`, a dependency-free Node CLI that calls Supabase REST **as the user** (so RLS applies):
- **Config and session:** `~/.stashhub/cli.json` holds the URL and anon key (from `.env.local`). `~/.stashhub/cli-session.json` holds the refresh token, written by `stash.mjs login`, which the user runs in their own terminal; the agent never handles passwords.
- **Same rules as the board:** task creates and status changes follow `useTasks`/`Board` (bottom position = column max + 1000; `completed_at` is set or cleared when a task moves to or from done).
- **`pr-done`:** marks a task done only for a merged PR. The agent should verify the merge with the GitHub MCP (`pull_request_read` with `method: "get"`) and pass `--merged-at <merged_at> --title`. Without that, the script checks by itself (`gh`, else the GitHub API with `GH_TOKEN`), and `--merged-confirmed` is reserved for the user's explicit word. It is idempotent via the `PR #N merged` note.
- **GitHub MCP** (`stash.mjs setup-github`, which the user runs in their own terminal): adds GitHub's remote MCP server (`https://api.githubcopilot.com/mcp/`) at **user** scope with a fine-grained PAT. It validates the token against `/user` first and limits tools with `X-MCP-Toolsets` (default `context,repos,pull_requests,issues`), plus optional `X-MCP-Readonly`. It falls back to `claude mcp add --transport http -H …` if `add-json` fails on Windows. The Docker/OAuth variant is deliberately not used: it pins one callback port, so two concurrent sessions (the user's two accounts) would collide. `stash.mjs doctor` reports sign-in, hooks and GitHub MCP status.
- **Auto-detection** (`detectProject`): a project is resolved from the folder without asking, in this order: `.stashhub/project.json` walking up, then `projects.local_path`, then `repo_url` vs `git remote origin` (compared as `owner/repo` only, because the user's remotes use SSH host aliases like `github-alphv:owner/repo`), then exactly one project whose name matches the folder name, then the repo name (both ignoring case and punctuation). Matches 2-5 link the folder on the spot (they write `.stashhub/project.json` and set `local_path` if it was empty). The project list is cached for 5 minutes in `~/.stashhub/projects-cache.json`.
- **User-level hooks:** `install.mjs` merges `stash.mjs hook session-start` and `hook stop` into `~/.claude/settings.json` (backup `settings.json.stashhub-backup`; `--no-hooks` skips this). They stay silent outside StashHub projects and when signed out. Where StashHub's project-level hooks exist, they only add the project identity and open tasks, so brief and memory aren't injected twice. API calls in hooks time out after 4 seconds.
- **One hook script:** `memory-hook.mjs` lives in `claude-skill/stash/scripts/`, is embedded by `project_memory.rs`, and accepts `STASHHUB_PROJECT_ROOT`.
- **`memory-add`:** appends to the same `memory.md` as the hook. The hook's Stop check treats `stash.mjs memory-add` as a memory write.
- **Branch and PR on tasks** (Phase 3, migration `0007_task_github_links.sql`): `branch`, `pr_url`, `pr_number`, `pr_state` (open, draft, merged, closed) and `pr_merged_at`. Moving a task to `in_progress` (or creating it there) records the current git branch unless it's the default branch (`origin/HEAD`). `--pr` links a PR, and a bare number is resolved against `origin`. `pr-done` closes **every** task linked to the PR (`pr_url` match, the legacy description match, or `--task a,b`), which is how several tasks share one PR. `writeTask` retries without these columns when PostgREST answers `PGRST204` (migration not applied) and keeps the PR link in the description.
- **Branch and PR in the UI** (Phase 4: `lib/github.ts`, `kanban/GitLinks.tsx`, `ProjectGithubSummary`): task cards and the task dialog show a `BranchChip` (display only, card-coloured background) and a `PrChip` (state colour; it opens the PR in the browser and stops pointer events so it doesn't drag or open the card). The board filters by branch (`filterStore.branch`, ignored when the project has no such branch). The project page strip shows only the PR count; `prStats` counts each PR once even when several tasks share it. Counts come from CLI-recorded links, so there's no GitHub token in the app. The user's choices: no "Active branches" list on the project page, no Clear button in the filter bar, and branch chips are not clickable.
- **Auto-close on merge** (Phase 5: `github.rs`, `lib/mergeWatch.ts`, `useMergeWatcher`, mounted once in `App.tsx`): the app keeps its own GitHub token in the OS credential store (`keyring` crate, service `StashHub`), from the same token as GitHub MCP: Settings → Claude agent setup → step 3 ("GitHub access") saves one token to both, and `gh_token_from_claude` copies an already-connected MCP token out of Claude Code's `.claude.json` (automatically at launch when the app has none; the user chose one step over two). Only Rust reads it: `gh_pr_states(urls)` returns states, never the token. On launch, every 5 minutes and on window focus (at most once a minute), it loads tasks with a `pr_url` whose `pr_state` is null, open or draft, and applies `planPrUpdates` (pure, same rules as `pr-done`, idempotent). Merged: status done, `completed_at` and `pr_merged_at` set to the merge time, bottom of Done. Closed without merging: status kept, `pr_state` closed, blocker "PR #N was closed without merging". Draft and open are kept in sync.
- **Stop-hook recognition:** a board or memory update counts when a shell command mentions `stash.mjs` plus a subcommand (aliases like `$S task-update` work), or when a shell result shows the CLI's output ("Updated task <id>", "Task <id> is already …", "Saved memory entry …"). Keep those output strings stable, or update `CLI_TASK_OUTPUT` in `memory-hook.mjs` with them.
- **Settings → Claude agent setup** (`ClaudeAgentSetupCard`, `agent_setup.rs`): the in-app way to do the CLI steps. `useSignInCli` signs in with a **separate, non-persisted** supabase-js client and saves *that* session for the CLI. Never hand the app's own session to the CLI: Supabase rotates refresh tokens, so two holders of one token sign each other out. `claude` runs with `CREATE_NO_WINDOW` and the nested-session variables stripped. `cargo test --lib github_mcp_register_live -- --ignored` exercises registration against an isolated `CLAUDE_CONFIG_DIR`.
- **Gotcha:** don't call `process.exit()` after a `fetch` in the CLI. On Windows it aborts Node with a libuv `UV_HANDLE_CLOSING` assertion; set `process.exitCode` instead.

## Environment variables

Required in `.env.local`:

```
VITE_SUPABASE_URL=
VITE_SUPABASE_ANON_KEY=
VITE_GOOGLE_CLIENT_ID=      # OAuth client from Google Cloud Console
VITE_GOOGLE_CLIENT_SECRET=  # Must have Calendar API enabled on the GCP project
```

The Google OAuth redirect URI is `http://localhost:{port}` (dynamic port assigned by `tauri-plugin-oauth`). Add `http://localhost` as an authorised redirect URI in the GCP console (with no port — Google allows any port on localhost for desktop apps).

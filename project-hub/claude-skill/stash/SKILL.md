---
name: stash
description: StashHub project SOP. Use when the user says "stash" or "/stash", asks to load the project context or project memory, wants a StashHub task created, moved or updated, or reports that a fix's PR was merged. Loads the project's Stash folder (brief, plan, progress, memory) shared between the user's Claude accounts, keeps the StashHub kanban board in sync with the work, and records merged PRs as done tasks.
---

# Stash: StashHub project SOP

StashHub is the user's project hub (projects, kanban tasks, briefs). The user works with **more than one Claude account** (desktop app and CLI) that share nothing except:

- **the project's Stash folder** (default `~/Stash/<project>/`; `stash stash-dir` prints it). StashHub creates it with the project:
  - `brief.md`: objectives, success criteria and the list of requirement files (managed in StashHub)
  - `plan.md`: the phased plan the user approved (never edit it)
  - `progress.md`: "Where things stand" (you keep it current) and a board snapshot (StashHub and the CLI rewrite it)
  - `memory.md`: the append-only log, one entry per finished task
  - `requirements/`: specs, PRDs and designs the user attached
- the StashHub task board, reached through the CLI below

A code folder only holds a link, `.stashhub/project.json` (project id and the Stash folder), plus the session hooks. Older projects kept everything in `.stashhub/`; the CLI and StashHub move it into the Stash folder the first time they see it.

Everything goes through one CLI. Run it with the Bash tool:

```bash
node ~/.claude/skills/stash/scripts/stash.mjs <command> [...]
```

Below, `stash` stands for that command. `stash help` lists every command and flag.

## GitHub access

Use the **GitHub MCP server** (tools named `mcp__github__…`) for anything on GitHub. The tools you'll need most:

| Need | Tool |
|---|---|
| A PR's state, merge time, title | `pull_request_read` with `method: "get"` (`owner`, `repo`, `pullNumber`) |
| A PR's checks or reviews | `pull_request_read` with `method: "get_status"` / `"get_reviews"` |
| The PR for the current branch | `list_pull_requests` with `head: "<owner>:<branch>"`, `state: "all"` |
| Find PRs by text | `search_pull_requests` |
| Open a PR (only when the user asks) | `create_pull_request` (not available if set up read-only) |

`owner`/`repo` come from `git remote get-url origin`. Remotes can use SSH host aliases such as `github-alphv:owner/repo.git`; take the `owner/repo` part.

**No `mcp__github__` tools in this session:** GitHub MCP isn't set up. Tell the user once:

> GitHub MCP isn't set up. Connect GitHub in **StashHub → Settings → Claude agent setup** (step 3), or run `node ~/.claude/skills/stash/scripts/stash.mjs setup-github` in your own terminal. Then restart Claude.

Never ask for, or handle, their GitHub token yourself. Until it's set up, `pr-done` falls back to `gh` or the public GitHub API, which only works for public repos. `stash doctor` shows what's configured.

## SOP

### 1. Load the project (always first)

**The project is detected automatically. Never ask the user to pick it.** A start-of-session hook usually tells you the project already ("# StashHub project: …" in your context, with its open tasks and memory). If it did, use that and go to step 2. Otherwise run:

```bash
stash context
```

Detection works from the current folder, in this order:
1. `.stashhub/project.json` in this folder or a parent
2. the folder saved on the StashHub project
3. the project's repo URL matching `git remote origin` (compared as `owner/repo`, so SSH host aliases work)
4. exactly one project named like the folder (`Project A` matches `project-a`)
5. exactly one project named like the repo (`StashHub` matches `owner/stash-hub`)

A match on 2-5 links the folder (it writes `.stashhub/project.json`), so later sessions find it instantly. The output shows the Stash folder, the brief, the plan, where things stand, the latest memory entries, and the open and recently done tasks.

The session context is kept short on purpose (Claude Code cuts long hook output): it gives the brief, a plan outline (each phase and its goal), "Where things stand", the top of the board and the latest memory entries, with the paths of the full files. Read `plan.md` for a phase's deliverables and "done when" before you work on it, and older `memory.md` entries when you need history. Don't rescan the repo to rebuild context the Stash folder already has.

- **Not signed in or not configured:** stop and ask the user to sign Claude in from **StashHub → Settings → Claude agent setup** (step 2), or to run the printed `login` command **in their own terminal**. Never ask for, type or handle their password yourself.
- **Several projects could match** (same repo or same name): that is the only case where you ask. Offer just those names, then pass `--project "<name>"` to every command.
- **No match:** ask which project it is, pass `--project "<name>"`, and suggest setting the project's repo URL or folder in StashHub so it's detected from then on.
- **The brief lists requirement files:** read the ones relevant to the task, when the task needs them. Paths are relative to the Stash folder.
- **Memory has entries:** treat them as what other sessions (possibly the other account) already did. Don't redo finished work, and pick up their `next:` items when they match the request.

Then give the user a short summary (3-5 lines): the objective, where the work stands, and which open task (if any) matches what they asked for.

### The approved plan

`plan.md` (in the Stash folder) is the phased plan the user approved in StashHub. Claude drafted it from the brief and requirement files; the user edited and approved it. The session context and `stash context` both show it.

- **Work in its phases and scope.** If a request falls outside it or contradicts it, say so before starting.
- **Never edit `plan.md`.** Changes go through StashHub (project page → Plan), so the user stays in control of it.
- **Tasks for a phase:** when asked, create one task per deliverable in that phase, titled `Phase N: <deliverable>`, in `todo` (or `backlog` for later phases). Report the list.

### 2. Tie the work to a task

Before editing code, find the board task for this work. See [workflows/update-task.md](workflows/update-task.md).

- A matching task exists: move it to `in_progress`.
- None exists and the work is more than a quick question: create one in `in_progress`.
- Unsure which task it is: ask, listing the 2-3 likeliest candidates with their short ids.

**Branch:** moving a task to `in_progress` (or creating it there) records the git branch you're on, unless it's the repo's default branch. So switch to or create the work branch *first*, then start the task. If the work happens on another branch, pass `--branch <name>`.

Note the task id and use it in the steps below.

### 3. Do the work

Follow the brief's objectives and success criteria. If the request conflicts with the brief, point it out before going ahead.

### 4. When a task is finished

The Stop hook checks both of these whenever project files changed. If either is missing, it sends you back once to do it.

1. Save memory and update "Where things stand", see [workflows/save-memory.md](workflows/save-memory.md).
2. Update the task:
   - **PR opened:** move it to `review` and link the PR (`task-update <id> --status review --pr <url>`). This stores the PR on the task as data. If one PR delivers several tasks, link each of them.
   - **No PR (direct commit, or a non-code task):** move it to `done`.
   - **Blocked:** set `--blockers "<why>"` and leave the status as it is.

### 5. When the PR is merged

See [workflows/pr-merged.md](workflows/pr-merged.md). `stash pr-done --pr <url>` checks on GitHub that the PR really is merged, then marks **every task linked to that PR** done (or creates a done task when the fix had none).

The StashHub desktop app also does this by itself: while it's open (and with GitHub connected in Settings → Claude agent setup), it checks linked PRs every few minutes and closes tasks whose PR merged. A PR closed without merging gets its task flagged with a blocker. So a task may already be done when you look; `pr-done` is still safe to run, since it changes nothing a second time.

## Rules

- **Report outcomes:** tell the user every board change you make (task id, title, new status) in one line each.
- **Don't delete:** never delete tasks and never rewrite earlier memory entries. The CLI has no delete on purpose.
- **Don't guess merges:** a PR counts as merged only when GitHub says so. Pass `--merged-at` only with the `merged_at` value from a `pull_request_read` result where `merged` is true. Use `--merged-confirmed` only after the user explicitly says it is merged, and only when GitHub can't be checked.
- **Stick to this project:** only touch tasks of the resolved project, and use `--project` only with a name or id the user gave.
- **Missing database columns:** if a command fails because the project brief fields are missing, migration `0006_project_brief.sql` hasn't been applied. Tell the user and carry on with what works.

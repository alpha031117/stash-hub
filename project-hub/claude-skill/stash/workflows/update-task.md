# Workflow: create and update tasks

`stash` = `node ~/.claude/skills/stash/scripts/stash.mjs`. Task ids can be shortened to the first 8 characters shown in listings.

## Find the task

```bash
stash tasks                        # open tasks (everything except done)
stash tasks --status todo,backlog  # filter by status
stash tasks --all                  # include done
stash task 3f9c2a1b                # full details of one task
```

Match on the meaning of the title and description, not exact words. If two or more tasks could fit, ask the user instead of guessing.

## Start work on a task

```bash
stash task-update 3f9c2a1b --status in_progress
```

Moving a task puts it at the bottom of its new column and keeps `completed_at` in step, as the StashHub board does.

## Branch and PR

Each task records the branch it's worked on and the PR that delivers it, as fields (not description text):

- **Branch:** set automatically when a task moves to `in_progress` (or is created there) on any branch except the repo's default branch. Create or switch to the work branch *before* starting the task. Override with `--branch <name>`; `--branch` alone uses the current branch; `--branch ""` clears it; `--no-branch` skips the automatic one.
- **PR:** link it when the PR opens: `task-update <id> --status review --pr <url or number>`. A number is resolved against `origin`. State starts as `open`; use `--pr-state draft` for a draft PR. `pr-done` sets `merged` and the merge time.
- **One PR, several tasks:** link the same PR to each task. `pr-done` closes all of them.
- `stash tasks --branch` lists the tasks on the current branch; `stash task <id>` shows both fields.

If the database doesn't have these fields yet (migration `0007_task_github_links.sql` not applied), the CLI says so once, keeps the PR link in the description, and carries on.

## Create a task

Create one when the user asks for work that has no task yet, or when you find follow-up work worth tracking (a bug you noticed, a TODO you are leaving):

```bash
stash task-create --title "Fix token refresh race on wake" \
  --description "Two refreshes in parallel revoke the session. Repro: …" \
  --status in_progress --priority high
```

- `--status`: `backlog` (idea), `todo` (agreed, not started), `in_progress` (you are on it now), `review`, `done`. Default `todo`.
- `--priority`: `low`, `medium` (default), `high`, `urgent`. Use `urgent` only when the user says so.
- `--due YYYY-MM-DD` only when the user gives a date.
- Titles: imperative and specific, under ~70 characters. Put detail in the description.

For follow-ups you discovered (not asked for), create them in `backlog` and mention them to the user.

## Update a task

```bash
stash task-update 3f9c2a1b --status review --pr https://github.com/o/r/pull/42
stash task-update 3f9c2a1b --blockers "Waiting on API key from client"
stash task-update 3f9c2a1b --blockers ""     # clear blockers
stash task-update 3f9c2a1b --priority high --due 2026-12-20
```

- Prefer `--append` (adds a paragraph) to `--description` (replaces the whole description, which may hold the user's own notes).
- Blockers show up in the user's daily stand-up under "Issues Faced", so phrase them as a short sentence.

## Status rules

| Situation | Status |
|---|---|
| Started work | `in_progress` |
| PR opened, waiting for review or merge | `review`, with `--pr <url>` |
| PR merged | `done`, via `pr-done` ([pr-merged.md](pr-merged.md)) |
| Finished without a PR (direct commit, research, config) | `done` |
| Abandoned or deferred by the user | back to `todo` or `backlog`, with a note appended |

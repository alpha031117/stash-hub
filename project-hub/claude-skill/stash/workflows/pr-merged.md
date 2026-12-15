# Workflow: a fix's PR was merged

Use when the user says a PR is merged, or when you see it was merged (for example while checking PR status).

`stash` = `node ~/.claude/skills/stash/scripts/stash.mjs`

## Steps

1. **Find the PR.** Use the URL the user gave, or the one in the task description (`PR: …`). Otherwise find the branch's PR with the GitHub MCP: `list_pull_requests` with `head: "<owner>:<branch>"` and `state: "all"`. Get `owner/repo` from `git remote get-url origin`; with an SSH alias like `github-alphv:owner/repo.git`, take the `owner/repo` part.

2. **Find the tasks.** `pr-done` closes every task linked to the PR (its `--pr` field, or the PR URL in its description for older tasks), so usually you don't need `--task`. Add `--task <id>[,<id>…]` for tasks that weren't linked. If the fix never had a task, a done task is created from the PR title (with the PR's branch).

3. **Check the merge with the GitHub MCP** (preferred: works for private repos). Call `pull_request_read` with `method: "get"`, `owner`, `repo` and `pullNumber`. Look at `merged` and `merged_at`:
   - `merged: true`: record it with the values GitHub returned.

     ```bash
     stash pr-done --pr https://github.com/owner/repo/pull/42 --task 3f9c2a1b \
       --merged-at "<merged_at>" --title "<PR title>" \
       --summary "Refresh is now serialized behind a mutex; added regression test."
     ```

   - `merged: false`: stop. Leave the task in `review` and tell the user it isn't merged yet (and whether it's still open or closed without merging).

4. **No GitHub MCP tools in this session:** let `pr-done` check by itself. It uses `gh` if installed, otherwise the GitHub API (public repos, or `GH_TOKEN`):

   ```bash
   stash pr-done --pr https://github.com/owner/repo/pull/42 --task 3f9c2a1b --summary "…"
   ```

   If that can't reach the PR either (private repo), tell the user to connect GitHub in StashHub → Settings → Claude agent setup (or run `stash setup-github` in their own terminal) and restart Claude. Only if they say the PR is merged and want it recorded now:

   ```bash
   stash pr-done --pr <url> --task <id> --merged-confirmed --title "<PR title>"
   ```

5. **What `pr-done` does:**
   - **For each linked task:** sets it to `done`, sets `completed_at` and the PR's merge time, marks the PR `merged`, and appends `PR #42 merged <date>: <url>` plus the summary.
   - **Without one:** creates a `done` task titled after the PR, with the same note.

   Running it twice changes nothing the second time.

6. **Save memory** if this session hasn't recorded the work yet ([save-memory.md](save-memory.md)). Mention the PR number in `--done`.

7. **Report** one line to the user: `Task 3f9c2a1b "…" → done (PR #42)`.

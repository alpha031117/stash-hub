# Workflow: save project memory and progress

The project's Stash folder is how the user's other Claude account learns what you did. When you finish a task (a feature, a fix, an investigation with a conclusion, or a decision), do both steps below. Skip them for questions, small talk and throwaway experiments.

1. Append an entry to the memory log (`memory.md`): the history.
2. Replace "Where things stand" in `progress.md`: the current state.

`stash` = `node ~/.claude/skills/stash/scripts/stash.mjs`

```bash
stash memory-add \
  --title "Fix token refresh race" \
  --done "Serialized refresh behind a mutex so parallel calls reuse one refresh; PR #42 (in review)." \
  --files "src/lib/auth.ts, src/lib/auth.test.ts" \
  --decisions "Kept the 60s early-refresh window; the race was the parallelism, not the timing." \
  --next "Watch Sentry for 401 spikes after release."
```

- The CLI appends at the end of the Stash folder's `memory.md` with a timestamp and your account (`by: claude-cli`, `claude-desktop`, …), so every account and every worktree shares one file. It works offline in a linked folder.
- **Write for a reader with no context**, such as the other account tomorrow. Name concrete files, commands and decisions, not "fixed the bug".
- `--decisions` is for things a future session must not undo or redo: constraints, rejected approaches and why.
- `--next` is for real open follow-ups only. Use `none` when there are none.
- **One entry per finished task.** If you did several separate tasks, write several entries.
- **Never edit or delete earlier entries.** To correct one, add a new entry that says what changed.

## Where things stand

```bash
stash progress --now "Phase 2 (central Stash folder): done and in review (PR #5). Next: Phase 1 gap report from the second account, then branch lanes (43b58782)."
```

- This **replaces** the "Where things stand" section of `progress.md` (unlike memory, which appends). Write the whole current picture in 1-4 lines: the current phase, what was just finished, what's in review or blocked, and what comes next.
- The next session reads it first, so make it enough to continue without asking the user.
- Don't edit the "Board" section of `progress.md`: StashHub and the CLI rewrite it from the task board after every change.
- `stash progress` with no flags prints the file.

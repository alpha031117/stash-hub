# Workflow: save project memory

The memory log (`.stashhub/memory.md`) is how the user's other Claude account learns what you did. Write an entry when you finish a task: a feature, a fix, an investigation with a conclusion, or a decision. Skip it for questions, small talk and throwaway experiments.

`stash` = `node ~/.claude/skills/stash/scripts/stash.mjs`

```bash
stash memory-add \
  --title "Fix token refresh race" \
  --done "Serialized refresh behind a mutex so parallel calls reuse one refresh; PR #42 (in review)." \
  --files "src/lib/auth.ts, src/lib/auth.test.ts" \
  --decisions "Kept the 60s early-refresh window; the race was the parallelism, not the timing." \
  --next "Watch Sentry for 401 spikes after release."
```

- The CLI appends at the end of the file with a timestamp and your account (`by: claude-cli`, `claude-desktop`, …). In a git worktree it writes to the main checkout's log, so both accounts always share one file.
- **Write for a reader with no context**, such as the other account tomorrow. Name concrete files, commands and decisions, not "fixed the bug".
- `--decisions` is for things a future session must not undo or redo: constraints, rejected approaches and why.
- `--next` is for real open follow-ups only. Use `none` when there are none.
- **One entry per finished task.** If you did several separate tasks, write several entries.
- **Never edit or delete earlier entries.** To correct one, add a new entry that says what changed.

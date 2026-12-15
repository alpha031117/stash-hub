#!/usr/bin/env node
// StashHub project-memory hook for Claude Code.
//
// Installed by StashHub into <project>/.stashhub/hooks/memory-hook.mjs and wired
// into <project>/.claude/settings.json. Project-level settings apply to every
// Claude account that opens the folder (desktop app, CLI, IDE), so this is the
// shared channel between accounts that otherwise have separate memories.
//
//   session-start  → prints the project brief + recent memory as session context
//   stop           → if files were edited this session but no memory entry was
//                    written afterwards (or, with the stash skill installed, no
//                    StashHub task was updated), asks Claude (once) to do it
//
// Do not edit this copy: StashHub overwrites it on every "Save brief".
// Source: project-hub/claude-skill/stash/scripts/memory-hook.mjs. The `stash`
// skill also runs it for folders without project hooks, passing the folder in
// STASHHUB_PROJECT_ROOT.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const MAX_ENTRIES = 15
const MAX_MEMORY_CHARS = 16_000
const MAX_BRIEF_CHARS = 12_000
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const SHELL_TOOLS = new Set(['Bash', 'PowerShell'])

const here = path.dirname(fileURLToPath(import.meta.url))

/** The folder that holds the canonical `.stashhub/`. In a git worktree (the
 * desktop app can run sessions in one) this is the main checkout, so every
 * session reads and writes the same memory file. */
function storeRoot() {
  const local = process.env.STASHHUB_PROJECT_ROOT
    ? path.resolve(process.env.STASHHUB_PROJECT_ROOT)
    : path.resolve(here, '..', '..')
  try {
    const common = execFileSync(
      'git',
      ['rev-parse', '--path-format=absolute', '--git-common-dir'],
      { cwd: local, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim()
    if (path.basename(common) === '.git') {
      const main = path.dirname(common)
      if (fs.existsSync(path.join(main, '.stashhub', 'memory.md'))) return main
    }
  } catch {
    // not a git repo, or git missing: use the folder the script lives in
  }
  return local
}

const root = storeRoot()
const store = path.join(root, '.stashhub')
const memoryPath = path.join(store, 'memory.md')

function read(p) {
  try {
    return fs.readFileSync(p, 'utf8')
  } catch {
    return ''
  }
}

function readStdin() {
  try {
    const raw = fs.readFileSync(0, 'utf8')
    return raw.trim() ? JSON.parse(raw) : {}
  } catch {
    return {}
  }
}

function clip(text, max) {
  return text.length <= max ? text : `${text.slice(0, max)}\n\n…(truncated, read the file for the rest)`
}

/** `## ` headings start memory entries; anything before the first is the file header. */
function memoryEntries(text) {
  const parts = text.split(/^(?=## )/m)
  return parts.filter((p) => p.startsWith('## ')).map((p) => p.trim())
}

function author() {
  const ep = process.env.CLAUDE_CODE_ENTRYPOINT
  return ep ? `claude-${ep.replace(/^claude-/, '')}` : 'claude'
}

function sessionStart() {
  const brief = read(path.join(store, 'objectives.md')).trim()
  const plan = read(path.join(store, 'project.md')).trim()
  const entries = memoryEntries(read(memoryPath))

  // Keep the newest entries that fit, shown oldest → newest.
  const recent = []
  let size = 0
  for (let i = entries.length - 1; i >= 0 && recent.length < MAX_ENTRIES; i--) {
    size += entries[i].length
    if (size > MAX_MEMORY_CHARS && recent.length > 0) break
    recent.unshift(entries[i])
  }

  const rel = (p) => path.relative(root, p).split(path.sep).join('/')
  const memRel = rel(memoryPath)
  const now = new Date()
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`

  const out = [
    '# StashHub project memory',
    'This project is tracked in StashHub. More than one Claude account (desktop app and CLI) works on it, and they share nothing except these files. Read this before you start, and keep it up to date.',
    '',
    '## Project brief',
    brief ? clip(brief, MAX_BRIEF_CHARS) : '_No brief yet. If the goal of the work is unclear, ask the user, and suggest they fill in the project brief in StashHub._',
    '',
    '## Approved project plan (.stashhub/project.md)',
    plan
      ? `The user approved this plan in StashHub. Work phase by phase and keep to its scope; do not edit project.md (changes go through StashHub's Plan dialog). If a request conflicts with it, say so before starting.\n\n${clip(plan, MAX_BRIEF_CHARS)}`
      : '_No approved plan yet. The user can draft one in StashHub (project page → Plan)._',
    '',
    `## Recent memory (${recent.length} of ${entries.length} entries, oldest first; full log: ${memRel})`,
    recent.length ? recent.join('\n\n') : '_No entries yet. You are the first session on this project._',
    '',
    '## Saving memory (required)',
    `When you finish a task (a feature, fix, investigation or decision), append ONE entry to the END of \`${memoryPath}\` before you stop. Use your edit tool to add text after the last line; never use a full-file write, and never change or delete earlier entries, because another account may have written them a moment ago. Format:`,
    '',
    '```markdown',
    `## ${stamp} HH:MM | <short title of the task>`,
    `- by: ${author()}`,
    '- done: <what changed and why, 1-3 lines>',
    '- files: <main files touched>',
    '- decisions: <choices made, constraints found; omit if none>',
    '- next: <open follow-ups, or "none">',
    '```',
    '',
    'Small talk, questions and scratch experiments need no entry.',
  ]

  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: out.join('\n') },
    }),
  )
}

function norm(p) {
  return String(p ?? '').replace(/\\/g, '/').toLowerCase()
}

// What stash.mjs prints after a board change or a memory write.
const CLI_TASK_OUTPUT = /^(?:Updated task|Created task|Created done task|Marked task) [0-9a-f]{8}\b|is already done and linked to PR #\d+|^Task [0-9a-f]{8} is already /m
const CLI_MEMORY_OUTPUT = /^Saved memory entry to .*memory\.md/m

function resultText(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map((c) => (typeof c?.text === 'string' ? c.text : '')).join('\n')
  return ''
}

/** The `stash` skill's CLI, if installed for this user. */
function stashCli() {
  const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
  const p = path.join(configDir, 'skills', 'stash', 'scripts', 'stash.mjs')
  return fs.existsSync(p) ? p : null
}

function stop(input) {
  // Second stop in a row: we already asked once, let Claude finish.
  if (input.stop_hook_active) return
  const transcript = input.transcript_path ? read(input.transcript_path) : ''
  if (!transcript) return

  let n = 0
  let lastWork = -1
  let lastMemory = -1
  let lastTask = -1
  const shellCalls = new Map() // tool_use id → position n, for shell commands only
  for (const line of transcript.split('\n')) {
    if (!line.trim()) continue
    let rec
    try {
      rec = JSON.parse(line)
    } catch {
      continue
    }
    const content = rec?.message?.content
    if (!Array.isArray(content)) continue

    // Tool results: recognise the stash CLI by what it prints, so an update
    // run through an alias or a script still counts. Only shell results count,
    // so reading or editing stash.mjs itself can't match.
    if (rec.type === 'user') {
      for (const item of content) {
        if (item?.type !== 'tool_result' || !shellCalls.has(item.tool_use_id)) continue
        const at = shellCalls.get(item.tool_use_id)
        const text = resultText(item.content)
        if (CLI_TASK_OUTPUT.test(text)) lastTask = Math.max(lastTask, at)
        if (CLI_MEMORY_OUTPUT.test(text)) lastMemory = Math.max(lastMemory, at)
      }
      continue
    }

    if (rec.type !== 'assistant') continue
    for (const item of content) {
      if (item?.type !== 'tool_use') continue
      n += 1
      const inp = item.input ?? {}
      if (EDIT_TOOLS.has(item.name)) {
        const target = norm(inp.file_path ?? inp.notebook_path)
        if (target.endsWith('.stashhub/memory.md')) lastMemory = n
        else if (!target.includes('/.stashhub/')) lastWork = n
      } else if (SHELL_TOOLS.has(item.name)) {
        shellCalls.set(item.id, n)
        const cmd = norm(inp.command)
        // The command names the stash CLI anywhere (also via an alias such as
        // `S="node …/stash.mjs"; $S task-update …`) plus a subcommand.
        const usesCli = cmd.includes('stash.mjs')
        // A shell append to memory.md, or `stash.mjs memory-add`.
        if (/memory\.md/.test(cmd) || (usesCli && /\bmemory-add\b/.test(cmd))) lastMemory = n
        if (usesCli && /\b(task-update|task-create|pr-done)\b/.test(cmd)) lastTask = n
      }
    }
  }

  if (lastWork < 0) return
  const missing = []
  if (lastMemory < lastWork) missing.push(`save a memory entry at the end of ${memoryPath} (format in the session context)`)
  if (stashCli() && lastTask < lastWork) {
    missing.push(
      'update the StashHub board with the stash skill: move the task you worked on (`task-update <id> --status review|done`), ' +
        'or create one for this work (`task-create`) if none exists',
    )
  }
  if (!missing.length) return
  process.stdout.write(
    JSON.stringify({
      decision: 'block',
      reason:
        `StashHub: you edited project files this session. If a task is finished, before stopping: ${missing.map((m, i) => `(${i + 1}) ${m}`).join('; ')}. ` +
        'If the work is unfinished or was only a scratch experiment, say so in one line and stop.',
    }),
  )
}

const mode = process.argv[2]
try {
  if (mode === 'session-start') sessionStart()
  else if (mode === 'stop') stop(readStdin())
} catch (err) {
  // Never break the session over memory: report on stderr and exit cleanly.
  process.stderr.write(`stashhub memory hook: ${err?.message ?? err}\n`)
}

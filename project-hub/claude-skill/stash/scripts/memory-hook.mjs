#!/usr/bin/env node
// StashHub project-memory hook for Claude Code.
//
// Installed by StashHub into <code>/.stashhub/hooks/memory-hook.mjs and wired
// into <code>/.claude/settings.json. Project-level settings apply to every
// Claude account that opens the folder (desktop app, CLI, IDE), so this is the
// shared channel between accounts that otherwise have separate memories.
//
// The knowledge itself lives in the project's Stash folder (default
// ~/Stash/<project>/: brief.md, plan.md, progress.md, memory.md, requirements/),
// found from the id in <code>/.stashhub/project.json. Older installs kept it in
// <code>/.stashhub/ (objectives.md, project.md, memory.md); that still works
// until StashHub or the stash CLI moves it.
//
//   session-start  → prints the brief, plan, progress and recent memory as session context
//   stop           → if files were edited this session but no memory entry was
//                    written afterwards (or, with the stash skill installed, no
//                    StashHub task was updated), asks Claude (once) to do it
//
// Do not edit this copy: StashHub overwrites it on every "Save brief".
// Source: project-hub/claude-skill/stash/scripts/memory-hook.mjs. The `stash`
// skill also runs it for folders without project hooks, passing the code folder
// in STASHHUB_PROJECT_ROOT and the Stash folder in STASHHUB_STASH_DIR.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Claude Code keeps hook context under ~10,000 characters inline; past that it
// saves it to a file and shows only a short preview. Stay under that, and point
// to the full files for the rest.
const MAX_TOTAL_CHARS = 9_000
const MAX_ENTRIES = 8
const MAX_MEMORY_CHARS = 3_500
const MAX_BRIEF_CHARS = 2_500
const MAX_OUTLINE_CHARS = 2_000
const MAX_NOW_CHARS = 1_200
const MAX_BOARD_CHARS = 1_000
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const SHELL_TOOLS = new Set(['Bash', 'PowerShell'])

const here = path.dirname(fileURLToPath(import.meta.url))

/** The code folder that holds the canonical `.stashhub/` link. In a git
 * worktree (the desktop app can run sessions in one) this is the main checkout,
 * so every session uses the same project. */
function linkRoot() {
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
      if (fs.existsSync(path.join(main, '.stashhub', 'project.json'))) return main
    }
  } catch {
    // not a git repo, or git missing: use the folder the script lives in
  }
  return local
}

function readJson(p) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'))
  } catch {
    return null
  }
}

/** Same rule as stash.mjs and StashHub: $STASHHUB_STASH_ROOT, ~/.stashhub/stash.json, ~/Stash. */
function stashRootDir() {
  if (process.env.STASHHUB_STASH_ROOT) return path.resolve(process.env.STASHHUB_STASH_ROOT)
  const root = readJson(path.join(os.homedir(), '.stashhub', 'stash.json'))?.root
  return typeof root === 'string' && root.trim() ? root.trim() : path.join(os.homedir(), 'Stash')
}

function findStashDir(id) {
  if (!id) return null
  const root = stashRootDir()
  let names = []
  try {
    names = fs.readdirSync(root)
  } catch {
    return null
  }
  for (const n of names) {
    const dir = path.join(root, n)
    if (readJson(path.join(dir, 'project.json'))?.stashhubProjectId === id) return dir
  }
  return null
}

/** Where this project's knowledge is, and its file names (Stash layout, or the old in-repo one). */
function resolveStore(codeRoot) {
  const names = { brief: 'brief.md', plan: 'plan.md', memory: 'memory.md', progress: 'progress.md', requirements: 'requirements' }
  if (process.env.STASHHUB_STASH_DIR) return { dir: path.resolve(process.env.STASHHUB_STASH_DIR), names }
  const link = readJson(path.join(codeRoot, '.stashhub', 'project.json'))
  const dir = findStashDir(link?.stashhubProjectId)
  if (dir) return { dir, names }
  return {
    dir: path.join(codeRoot, '.stashhub'),
    names: { brief: 'objectives.md', plan: 'project.md', memory: 'memory.md', progress: null, requirements: 'requirements' },
    legacy: true,
  }
}

const root = linkRoot()
const { dir: store, names: FILES, legacy } = resolveStore(root)
const memoryPath = path.join(store, FILES.memory)
const planPath = path.join(store, FILES.plan)
const progressPath = FILES.progress ? path.join(store, FILES.progress) : null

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

function section(text, name) {
  const i = text.indexOf(`<!-- stashhub:${name}:start -->`)
  const j = i < 0 ? -1 : text.indexOf(`<!-- stashhub:${name}:end -->`, i)
  return i < 0 || j < 0 ? '' : text.slice(i + `<!-- stashhub:${name}:start -->`.length, j).trim()
}

/** "Where things stand" + the top of the board (phases, in progress, in review). */
function progressText() {
  if (!progressPath) return ''
  const text = read(progressPath)
  const now = section(text, 'now')
  const board = section(text, 'board').replace(/^## Board\s*/, '').split(/\n(?=### To do|### Backlog|### Recently done)/)[0].trim()
  return [
    now && !now.startsWith('_Nothing recorded yet') ? clip(now, MAX_NOW_CHARS) : '_Nothing recorded yet._',
    board ? `\n**Board:**\n${clip(board, MAX_BOARD_CHARS)}` : '',
  ].join('\n').trim()
}

/** The plan's title, summary and each phase with its goal: enough to know where the work is. */
function planOutline(plan) {
  const lines = plan.split(/\r?\n/)
  const out = []
  let inSummary = false
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    if (/^## /.test(l)) inSummary = /^## Summary/i.test(l)
    else if (inSummary && l.trim()) out.push(l.trim())
    if (/^### /.test(l)) {
      out.push('', l)
      const goal = lines.slice(i + 1, i + 6).find((x) => /^\*\*Goal:?\*\*/i.test(x.trim()))
      if (goal) out.push(goal.trim())
    }
  }
  return clip(out.join('\n').trim() || plan, MAX_OUTLINE_CHARS)
}

function sessionStart() {
  const brief = read(path.join(store, FILES.brief)).trim()
  const plan = read(planPath).trim()
  const progress = progressText()
  const entries = memoryEntries(read(memoryPath))

  // Keep the newest entries that fit, shown oldest → newest.
  const recent = []
  let size = 0
  for (let i = entries.length - 1; i >= 0 && recent.length < MAX_ENTRIES; i--) {
    size += entries[i].length
    if (size > MAX_MEMORY_CHARS && recent.length > 0) break
    recent.unshift(entries[i])
  }

  const shown = (p) => p.split(path.sep).join('/')
  const cli = stashCli()
  const now = new Date()
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`

  const out = [
    '# StashHub project memory',
    'This project is tracked in StashHub. More than one Claude account (desktop app and CLI) works on it, and they share nothing except this project\'s Stash folder. Read this before you start, and keep it up to date.',
    `Stash folder: ${shown(store)}${legacy ? ' (older layout inside the repo; StashHub moves it to ~/Stash the next time the project is opened)' : ''}`,
    '',
    '## Project brief',
    brief
      ? `${clip(brief, MAX_BRIEF_CHARS)}${/requirements\//.test(brief) ? `\n\nRequirement file paths are relative to the Stash folder. Read them only when the task needs them.` : ''}`
      : '_No brief yet. If the goal of the work is unclear, ask the user, and suggest they fill in the project brief in StashHub._',
    '',
    `## Approved project plan (outline; full plan: ${shown(planPath)})`,
    plan
      ? `The user approved this plan in StashHub. Work phase by phase and keep to its scope; read the full plan for a phase's deliverables and "done when" before working on it. Do not edit the plan file (changes go through StashHub's Plan dialog). If a request conflicts with it, say so before starting.\n\n${planOutline(plan)}`
      : '_No approved plan yet. The user can draft one in StashHub (project page → Plan)._',
    '',
    ...(progressPath ? [`## Progress (full: ${shown(progressPath)})`, progress || '_Nothing recorded yet._', ''] : []),
    `## Recent memory (${recent.length} of ${entries.length} entries, oldest first; full log: ${shown(memoryPath)})`,
    recent.length ? recent.join('\n\n') : '_No entries yet. You are the first session on this project._',
    '',
    '## When you finish a task (required)',
    ...(cli
      ? [
          'Run both with the stash CLI (they write to the Stash folder for you):',
          `1. \`node "${shown(cli)}" memory-add --title "<task>" --done "<what changed and why>" [--files "<main files>"] [--decisions "<choices>"] [--next "<follow-ups>"]\``,
          ...(progressPath ? [`2. \`node "${shown(cli)}" progress --now "<where things stand: current phase, what was just finished, what's next>"\` (replaces the \"Where things stand\" section)`] : []),
        ]
      : [
          `Append ONE entry to the END of \`${shown(memoryPath)}\`. Use your edit tool to add text after the last line; never use a full-file write, and never change or delete earlier entries, because another account may have written them a moment ago. Format:`,
          '',
          '```markdown',
          `## ${stamp} HH:MM | <short title of the task>`,
          `- by: ${author()}`,
          '- done: <what changed and why, 1-3 lines>',
          '- files: <main files touched>',
          '- decisions: <choices made, constraints found; omit if none>',
          '- next: <open follow-ups, or "none">',
          '```',
          ...(progressPath
            ? ['', `Then update the text between the \`stashhub:now\` markers in \`${shown(progressPath)}\` ("Where things stand"). Leave the board section alone.`]
            : []),
        ]),
    '',
    'Small talk, questions and scratch experiments need no entry.',
  ]

  let context = out.join('\n')
  // Still too long (a very long brief or entries): drop the oldest memory entries shown.
  while (context.length > MAX_TOTAL_CHARS && recent.length > 1) {
    context = context.replace(`${recent.shift()}\n\n`, '')
  }
  if (context.length > MAX_TOTAL_CHARS) context = clip(context, MAX_TOTAL_CHARS)

  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: context },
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
        if (target === norm(memoryPath) || target.endsWith('.stashhub/memory.md')) lastMemory = n
        else if (!target.includes('/.stashhub/') && !target.startsWith(`${norm(store)}/`)) lastWork = n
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
  if (lastMemory < lastWork) {
    missing.push(
      stashCli()
        ? 'save a memory entry with `stash.mjs memory-add` and update "Where things stand" with `stash.mjs progress --now`'
        : `save a memory entry at the end of ${memoryPath} (format in the session context)`,
    )
  }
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

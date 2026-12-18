#!/usr/bin/env node
// stash: StashHub CLI for Claude agents (used by the `stash` skill).
//
// Talks to the same Supabase project as the StashHub desktop app, signed in as
// the user (row-level security applies), and reads/writes the project's
// knowledge in its Stash folder (~/Stash/<project>/: brief.md, plan.md,
// progress.md, memory.md, requirements/). Run `node stash.mjs help` for commands.
//
// Config:  ~/.stashhub/cli.json          { url, anonKey }  (written by install / login)
// Session: ~/.stashhub/cli-session.json  Supabase refresh token (written by login)
// Stash:   ~/.stashhub/stash.json        { root } when not ~/Stash (set in StashHub → Settings)

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import { BOARD_END, BOARD_START, NOW_END, NOW_START, getSection, progressTemplate, renderBoard, setSection } from './board.mjs'

const HOME_DIR = path.join(os.homedir(), '.stashhub')
const CONFIG_PATH = path.join(HOME_DIR, 'cli.json')
const SESSION_PATH = path.join(HOME_DIR, 'cli-session.json')
const STATUSES = ['backlog', 'todo', 'in_progress', 'review', 'done']
const PRIORITIES = ['low', 'medium', 'high', 'urgent']
let apiTimeoutMs = 15_000

const STASH_HINT = '~/Stash/<project>/ unless moved in StashHub → Settings'
const HELP = `stash: StashHub CLI for Claude agents

Setup (the user runs these in their own terminal):
  login [--env-file <path to StashHub .env.local>]   sign in (prompts for email + password)
  logout                                            forget the saved session
  whoami                                            show the signed-in user
  setup-github [--toolsets <a,b>] [--read-only]     add the GitHub MCP server to Claude Code
                                                    (user scope; prompts for a GitHub token)
  doctor                                            check sign-in, hooks and GitHub access

Project (detected from the current folder: .stashhub/project.json, the project's saved
folder, its repo URL vs git origin, or a unique project named like the folder or repo):
  context [--project <name|id>]                     brief, plan, progress, memory + tasks: run this first
  memory-add --title <t> --done <what changed>      append an entry to the shared memory log
             [--files <f>] [--decisions <d>] [--next <n>]
  progress [--now <text>]                           show progress.md, or replace its
                                                    "Where things stand" section
  stash-dir                                         print this project's Stash folder

Each project's knowledge lives in its Stash folder (${STASH_HINT}), shared by every
Claude account: brief.md, plan.md, progress.md, memory.md, requirements/. A code folder
only holds the link (.stashhub/project.json).

Tasks:
  tasks [--status todo,in_progress] [--all]         list tasks (default: not done)
        [--branch [name]]                           only tasks on a branch (bare: the current one)
  task <id>                                         show one task (id or its first 8 chars)
  task-create --title <t> [--description <d>] [--status <s>] [--priority <p>]
              [--due YYYY-MM-DD] [--blockers <b>] [--branch [name]] [--pr <url|n>]
  task-update <id> [--status <s>] [--title <t>] [--description <d>] [--append <text>]
              [--priority <p>] [--due YYYY-MM-DD] [--blockers <b>]
              [--branch [name]] [--pr <url|n>] [--pr-state <state>]
              Starting work (status in_progress) records the current git branch unless
              it's the default branch; --no-branch skips that. --branch "" clears it.
  pr-done --pr <url|number> [--task <id>[,<id>…]] [--summary <text>] [--priority <p>]
          [--merged-at <ISO time> --title <t>]      verify the PR is merged, then mark the
          [--merged-confirmed --title <t>]          task done (or create a done task).
                                                    --merged-at: merge verified with the GitHub
                                                    MCP; --merged-confirmed: the user said so.
                                                    Closes every task linked to the PR.

Statuses: ${STATUSES.join(', ')}   Priorities: ${PRIORITIES.join(', ')}   PR states: open, draft, merged, closed
Add --project <name|id> to any project command to override folder detection.

Claude Code hooks (installed in ~/.claude/settings.json by npm run skill:install):
  hook session-start | hook stop                    read the hook JSON on stdin`

// ---------------------------------------------------------------- utilities

class UserError extends Error {}

function parseArgs(argv) {
  const positional = []
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const key = a.slice(2)
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) flags[key] = true
      else {
        flags[key] = next
        i++
      }
    } else positional.push(a)
  }
  return { positional, flags }
}

function readJson(p) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'))
  } catch {
    return null
  }
}

function writeJson(p, value) {
  fs.mkdirSync(path.dirname(p), { recursive: true })
  const tmp = `${p}.${process.pid}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  fs.renameSync(tmp, p)
}

function readEnvFile(p) {
  const out = {}
  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
    if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2')
  }
  return out
}

function oneOf(value, allowed, what) {
  if (value === undefined) return undefined
  if (!allowed.includes(value)) throw new UserError(`${what} must be one of: ${allowed.join(', ')}`)
  return value
}

function dateArg(value, what) {
  if (value === undefined) return undefined
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new UserError(`${what} must be YYYY-MM-DD`)
  return new Date(`${value}T00:00:00`).toISOString()
}

const short = (id) => id.slice(0, 8)
const day = (iso) => (iso ? iso.slice(0, 10) : '')
const norm = (p) => path.resolve(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()

function nowStamp() {
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

async function ask(question, { hidden = false } = {}) {
  if (!process.stdin.isTTY) {
    throw new UserError('This needs an interactive terminal: run it in your own terminal window, not through Claude.')
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true })
  if (hidden) {
    // Echo only the question, never the typed characters.
    rl._writeToOutput = (s) => {
      if (s.startsWith(question)) process.stdout.write(question)
    }
  }
  const answer = await new Promise((resolve) => rl.question(question, resolve))
  rl.close()
  if (hidden) process.stdout.write('\n')
  return answer.trim()
}

// ---------------------------------------------------------------- auth

function config() {
  const cfg = readJson(CONFIG_PATH)
  if (!cfg?.url || !cfg?.anonKey) {
    throw new UserError(
      `StashHub CLI is not configured. In your own terminal run:\n  node "${process.argv[1]}" login --env-file <StashHub project-hub/.env.local>`,
    )
  }
  return cfg
}

async function authRequest(cfg, grant, body) {
  const res = await fetch(`${cfg.url}/auth/v1/token?grant_type=${grant}`, {
    method: 'POST',
    headers: { apikey: cfg.anonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(apiTimeoutMs),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new UserError(`Sign-in failed: ${data.error_description ?? data.msg ?? res.status}`)
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: data.expires_at ?? Math.floor(Date.now() / 1000) + (data.expires_in ?? 3600),
    user: { id: data.user?.id, email: data.user?.email },
  }
}

async function session() {
  const cfg = config()
  let s = readJson(SESSION_PATH)
  if (!s?.refresh_token) {
    throw new UserError(`Not signed in to StashHub. Sign Claude in from StashHub → Settings → Claude agent setup, or in your own terminal run:\n  node "${process.argv[1]}" login`)
  }
  if (!s.expires_at || s.expires_at - 60 < Date.now() / 1000) {
    try {
      s = await authRequest(cfg, 'refresh_token', { refresh_token: s.refresh_token })
    } catch {
      // Another session (e.g. the other account's hook) may have just rotated it.
      const latest = readJson(SESSION_PATH)
      if (latest?.refresh_token !== s.refresh_token && latest?.expires_at - 60 > Date.now() / 1000) return { cfg, s: latest }
      throw new UserError(`StashHub session expired. Sign Claude in again from StashHub → Settings → Claude agent setup, or in your own terminal run:\n  node "${process.argv[1]}" login`)
    }
    writeJson(SESSION_PATH, s)
  }
  return { cfg, s }
}

async function api(method, query, body) {
  const { cfg, s } = await session()
  const res = await fetch(`${cfg.url}/rest/v1/${query}`, {
    method,
    headers: {
      apikey: cfg.anonKey,
      Authorization: `Bearer ${s.access_token}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(apiTimeoutMs),
  })
  const text = await res.text()
  if (!res.ok) {
    const err = new Error(`StashHub ${method} ${query.split('?')[0]} failed (${res.status}): ${text}`)
    err.status = res.status
    throw err
  }
  return text ? JSON.parse(text) : null
}

async function cmdLogin(flags) {
  let cfg = readJson(CONFIG_PATH) ?? {}
  if (flags['env-file']) {
    const env = readEnvFile(flags['env-file'])
    cfg = { url: env.VITE_SUPABASE_URL, anonKey: env.VITE_SUPABASE_ANON_KEY }
  }
  if (flags.url) cfg.url = flags.url
  if (flags['anon-key']) cfg.anonKey = flags['anon-key']
  if (!cfg.url || !cfg.anonKey) {
    throw new UserError('Pass --env-file <StashHub project-hub/.env.local> (or --url and --anon-key) the first time.')
  }
  cfg.url = cfg.url.replace(/\/+$/, '')
  writeJson(CONFIG_PATH, cfg)

  console.log(`Sign in to StashHub (${new URL(cfg.url).host})`)
  const email = await ask('Email: ')
  const password = await ask('Password: ', { hidden: true })
  const s = await authRequest(cfg, 'password', { email, password })
  writeJson(SESSION_PATH, s)
  console.log(`Signed in as ${s.user.email}. Claude can now use the stash skill.`)
}

function cmdLogout() {
  fs.rmSync(SESSION_PATH, { force: true })
  console.log('Signed out.')
}

async function cmdWhoami() {
  const { cfg, s } = await session()
  console.log(`${s.user.email} @ ${new URL(cfg.url).host}`)
}

// ---------------------------------------------------------------- project

const PROJECT_COLS = 'id,name,description,status,company_id,repo_url,objectives,success_criteria,local_path,requirement_files'
const PROJECT_COLS_BASIC = 'id,name,description,status,company_id,repo_url'
const CACHE_PATH = path.join(HOME_DIR, 'projects-cache.json')
const CACHE_TTL_MS = 5 * 60 * 1000

function git(cwd, args) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return null
  }
}

/** Walk up from `start` to the folder holding `.stashhub/project.json`. */
function findLinkedFolder(start) {
  let dir = path.resolve(start)
  for (;;) {
    if (fs.existsSync(path.join(dir, '.stashhub', 'project.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

/** The folder a project gets linked at: the main checkout of a git repo, else cwd. */
function projectFolder(cwd) {
  const common = git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  if (common && path.basename(common) === '.git') return path.dirname(common)
  return git(cwd, ['rev-parse', '--show-toplevel']) ?? path.resolve(cwd)
}

// ---------------------------------------------------------------- Stash folder
//
// Same layout and rules as StashHub (src-tauri/src/project_memory.rs): one folder
// per project under the Stash root, found by the id in its project.json.

const MEMORY_HEADER =
  '# Project memory\n\nShared by every Claude account that works on this project (written by agents, shown in StashHub).\nAppend-only: add new entries at the end and never edit or delete earlier ones.\n'

/** $STASHHUB_STASH_ROOT, else `root` in ~/.stashhub/stash.json, else ~/Stash. */
function stashRoot() {
  if (process.env.STASHHUB_STASH_ROOT) return path.resolve(process.env.STASHHUB_STASH_ROOT)
  const root = readJson(path.join(HOME_DIR, 'stash.json'))?.root
  return typeof root === 'string' && root.trim() ? root.trim() : path.join(os.homedir(), 'Stash')
}

function findStashDir(id) {
  if (!id) return null
  const root = stashRoot()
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

function slugify(name) {
  const s = String(name ?? '').trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')
  return s || 'project'
}

function moveFile(src, dst) {
  try {
    fs.renameSync(src, dst)
  } catch {
    fs.copyFileSync(src, dst)
    fs.rmSync(src)
  }
}

const hasEntries = (p) => {
  try {
    return /(^|\n)## /.test(fs.readFileSync(p, 'utf8'))
  } catch {
    return false
  }
}

/** Move an older in-repo `.stashhub/` (objectives.md, project.md, memory.md…) into the Stash folder. Never overwrites. */
function migrateLegacy(code, dir) {
  const legacy = path.join(code, '.stashhub')
  const moved = []
  for (const [from, to] of [['objectives.md', 'brief.md'], ['project.md', 'plan.md'], ['project.draft.md', 'plan.draft.md'], ['memory.md', 'memory.md']]) {
    const src = path.join(legacy, from)
    const dst = path.join(dir, to)
    if (!fs.existsSync(src)) continue
    if (fs.existsSync(dst) && !(to === 'memory.md' && !hasEntries(dst))) continue
    fs.rmSync(dst, { force: true })
    moveFile(src, dst)
    moved.push(`${from} → ${to}`)
  }
  const reqs = path.join(legacy, 'requirements')
  if (fs.existsSync(reqs)) {
    for (const n of fs.readdirSync(reqs)) {
      const src = path.join(reqs, n)
      const dst = path.join(dir, 'requirements', n)
      if (fs.statSync(src).isFile() && !fs.existsSync(dst)) {
        moveFile(src, dst)
        moved.push(`requirements/${n}`)
      }
    }
    try {
      fs.rmdirSync(reqs) // only when empty
    } catch {
      // other files left in it
    }
  }
  return moved
}

/** Point a linked code folder at `dir` and keep its hook script current (an old one reads the old layout). */
function refreshLink(code, project, dir) {
  const store = path.join(code, '.stashhub')
  const linkPath = path.join(store, 'project.json')
  const cur = readJson(linkPath)
  if (cur?.stashFolder !== dir || cur?.stashhubProjectId !== project.id) {
    writeJson(linkPath, { ...(cur ?? {}), stashhubProjectId: project.id, name: cur?.name ?? project.name, stashFolder: dir, updatedAt: new Date().toISOString() })
  }
  const hook = path.join(store, 'hooks', 'memory-hook.mjs')
  if (fs.existsSync(hook)) {
    const want = fs.readFileSync(MEMORY_HOOK, 'utf8')
    if (fs.readFileSync(hook, 'utf8') !== want) fs.writeFileSync(hook, want)
  }
}

/**
 * The project's Stash folder, created with its files if missing. With a linked
 * code folder, an older in-repo `.stashhub/` is moved in and the link updated.
 */
function ensureStashDir(project, codeFolder) {
  const root = stashRoot()
  fs.mkdirSync(root, { recursive: true })
  let dir = findStashDir(project.id)
  if (!dir) {
    const base = slugify(project.name)
    dir = path.join(root, base)
    for (let n = 2; fs.existsSync(dir); n++) dir = path.join(root, `${base}-${n}`)
  }
  fs.mkdirSync(path.join(dir, 'requirements'), { recursive: true })
  const metaPath = path.join(dir, 'project.json')
  const meta = readJson(metaPath)
  if (!meta || (codeFolder && meta.codeFolder !== codeFolder) || (project.name && project.name !== '?' && meta.name !== project.name && project.status !== '?')) {
    writeJson(metaPath, {
      stashhubProjectId: project.id,
      name: project.status === '?' ? (meta?.name ?? project.name) : project.name,
      ...((codeFolder ?? meta?.codeFolder) ? { codeFolder: codeFolder ?? meta.codeFolder } : {}),
      updatedAt: new Date().toISOString(),
    })
  }
  if (codeFolder && fs.existsSync(path.join(codeFolder, '.stashhub'))) {
    const moved = migrateLegacy(codeFolder, dir)
    if (moved.length) console.error(`StashHub moved ${moved.length} file(s) from ${path.join(codeFolder, '.stashhub')} to ${dir}`)
    if (fs.existsSync(path.join(codeFolder, '.stashhub', 'project.json'))) refreshLink(codeFolder, project, dir)
  }
  const memory = path.join(dir, 'memory.md')
  if (!fs.existsSync(memory)) fs.writeFileSync(memory, MEMORY_HEADER)
  const progress = path.join(dir, 'progress.md')
  if (!fs.existsSync(progress)) fs.writeFileSync(progress, progressTemplate(project.name))
  const brief = path.join(dir, 'brief.md')
  if (!fs.existsSync(brief) && project.objectives) fs.writeFileSync(brief, renderBrief(project))
  return dir
}

/** Rewrite progress.md's board section from `tasks`. Best effort: never fails a command. */
function writeBoard(dir, tasks) {
  try {
    const p = path.join(dir, 'progress.md')
    const text = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : progressTemplate(path.basename(dir))
    const next = setSection(text, BOARD_START, BOARD_END, renderBoard(tasks))
    if (next !== text) fs.writeFileSync(p, next)
  } catch {
    // the board is a convenience copy; StashHub rewrites it too
  }
}

async function syncBoard(project) {
  try {
    writeBoard(ensureStashDir(project, null), await projectTasks(project.id))
  } catch {
    // not fatal
  }
}

/**
 * The current project's Stash folder without a network call when this folder
 * is linked (so memory-add and progress work offline); else full detection.
 */
async function currentStashDir(flags) {
  if (typeof flags.project !== 'string') {
    const linked = findLinkedFolder(process.cwd())
    const link = linked ? readJson(path.join(linked, '.stashhub', 'project.json')) : null
    if (link?.stashhubProjectId) {
      return ensureStashDir({ id: link.stashhubProjectId, name: link.name ?? path.basename(linked), status: '?' }, linked)
    }
  }
  const found = await resolveProject(flags)
  return ensureStashDir(found.project, found.folder)
}

/** `owner/repo` from any GitHub-style remote: https, ssh, or an ssh host alias. */
function repoSlug(url) {
  if (!url) return null
  const m = String(url).trim().match(/[:/]([^/:]+)\/([^/]+?)(?:\.git)?\/?$/)
  return m ? `${m[1]}/${m[2]}`.toLowerCase() : null
}

const nameKey = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')

async function fetchProjects(filter = '') {
  try {
    return await api('GET', `projects?select=${PROJECT_COLS}${filter}`)
  } catch (err) {
    // Migration 0006 (brief columns) not applied yet: fall back to the basics.
    if (err.status === 400) return api('GET', `projects?select=${PROJECT_COLS_BASIC}${filter}`)
    throw err
  }
}

/** All projects the user can see, cached briefly so session-start stays fast. */
async function allProjects({ fresh = false } = {}) {
  const url = config().url
  const cache = readJson(CACHE_PATH)
  if (!fresh && cache?.url === url && Date.now() - cache.at < CACHE_TTL_MS) return cache.rows
  const rows = await fetchProjects('&order=created_at')
  writeJson(CACHE_PATH, { url, at: Date.now(), rows })
  return rows
}

/**
 * Work out which StashHub project `cwd` belongs to, without asking the user:
 *   1. a `.stashhub/project.json` in this folder or a parent (linked by StashHub)
 *   2. a project whose saved folder (`local_path`) contains this folder
 *   3. a project whose repo URL is this repo's `origin` (compared as owner/repo)
 *   4. exactly one project whose name matches the folder name ("Project A" ~ project-a)
 *   5. exactly one project whose name matches the repo name (StashHub ~ owner/stash-hub)
 * Matches 2-4 are linked on the spot (`.stashhub/project.json`), so the next
 * session takes path 1 without touching the network.
 * Returns { project, folder, via, linkedNow, ambiguous } or null.
 */
/** A project's own Stash folder (<root>/<slug>/project.json), when cwd is inside one. */
function findOwnStashFolder(cwd) {
  const root = path.resolve(stashRoot())
  const rel = path.relative(root, path.resolve(cwd))
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null
  const dir = path.join(root, rel.split(path.sep)[0])
  const meta = readJson(path.join(dir, 'project.json'))
  return meta?.stashhubProjectId ? { dir, meta } : null
}

async function detectProject(cwd) {
  // Sessions StashHub starts for a project without a code folder run in its
  // Stash folder: that is the project (no code folder, nothing to link).
  const own = findOwnStashFolder(cwd)
  if (own) {
    let project = { id: own.meta.stashhubProjectId, name: own.meta.name ?? path.basename(own.dir), status: '?' }
    try {
      const rows = await fetchProjects(`&id=eq.${project.id}`)
      if (rows[0]) project = rows[0]
      else project.missing = true
    } catch {
      project.offline = true
    }
    return { project, folder: null, stashDir: own.dir, via: 'its Stash folder' }
  }

  const linked = findLinkedFolder(cwd)
  if (linked) {
    const link = readJson(path.join(linked, '.stashhub', 'project.json')) ?? {}
    let project = { id: link.stashhubProjectId, name: link.name ?? path.basename(linked), status: '?' }
    try {
      const rows = await fetchProjects(`&id=eq.${link.stashhubProjectId}`)
      if (rows[0]) project = rows[0]
      else project.missing = true
    } catch {
      project.offline = true // signed out or offline: the link on disk is enough
    }
    return { project, folder: linked, via: '.stashhub/project.json' }
  }

  const projects = await allProjects()
  const here = norm(cwd)
  const byPath = projects
    .filter((p) => p.local_path && (here === norm(p.local_path) || here.startsWith(`${norm(p.local_path)}/`)))
    .sort((a, b) => b.local_path.length - a.local_path.length)
  if (byPath[0]) return link(byPath[0], byPath[0].local_path, 'its saved project folder')

  const folder = projectFolder(cwd)
  const slug = repoSlug(git(folder, ['remote', 'get-url', 'origin']))
  if (slug) {
    const byRepo = projects.filter((p) => repoSlug(p.repo_url) === slug)
    if (byRepo.length === 1) return link(byRepo[0], folder, `repo ${slug}`)
    if (byRepo.length > 1) return { ambiguous: byRepo, folder }
  }

  const key = nameKey(path.basename(folder))
  const byName = key ? projects.filter((p) => nameKey(p.name) === key) : []
  if (byName.length === 1) return link(byName[0], folder, `folder name "${path.basename(folder)}"`)
  if (byName.length > 1) return { ambiguous: byName, folder }

  // The clone's folder is often named differently from the repo (Stash vs stash-hub).
  const repoName = slug?.split('/')[1]
  const repoKey = nameKey(repoName)
  const byRepoName = repoKey && repoKey !== key ? projects.filter((p) => nameKey(p.name) === repoKey) : []
  if (byRepoName.length === 1) return link(byRepoName[0], folder, `repo name "${repoName}"`)
  if (byRepoName.length > 1) return { ambiguous: byRepoName, folder }
  return null
}

function renderBrief(p) {
  const section = (s) => (s && s.trim() ? s.trim() : '_Not set._')
  const files = (p.requirement_files ?? []).map((f) => String(f).replace(/\\/g, '/').replace(/^\.stashhub\//, ''))
  const list = files.length
    ? `In this folder. Read the ones relevant to your task, when you need them:\n\n${files.map((f) => `- \`${f}\``).join('\n')}\n`
    : '_None attached._\n'
  return `# Project brief: ${p.name}\n\n> Managed by StashHub. Edit it there; changes made here are overwritten.\n\n## Objectives\n\n${section(p.objectives)}\n\n## What success looks like\n\n${section(p.success_criteria)}\n\n## Requirement files\n\n${list}`
}

/** Link code `folder` to `project` (and save it on the project when it has no folder yet). */
async function link(project, folder, via) {
  const store = path.join(folder, '.stashhub')
  fs.mkdirSync(store, { recursive: true })
  writeJson(path.join(store, 'project.json'), {
    stashhubProjectId: project.id,
    name: project.name,
    updatedAt: new Date().toISOString(),
    linkedBy: 'stash-cli',
  })
  ensureStashDir(project, folder) // creates the Stash folder and records it in the link

  // Save the folder on the project so the desktop app shows it as linked.
  if ('local_path' in project && !project.local_path) {
    try {
      await api('PATCH', `projects?id=eq.${project.id}`, { local_path: folder })
      fs.rmSync(CACHE_PATH, { force: true })
    } catch {
      // not fatal: the on-disk link is what sessions use
    }
  }
  return { project, folder, via, linkedNow: true }
}

async function resolveProject(flags) {
  if (typeof flags.project === 'string') {
    const q = flags.project
    const byId = /^[0-9a-f-]{36}$/i.test(q) ? await fetchProjects(`&id=eq.${q}`) : []
    const rows = byId.length ? byId : await fetchProjects(`&name=ilike.*${encodeURIComponent(q)}*`)
    if (rows.length !== 1) {
      throw new UserError(
        rows.length ? `"${q}" matches several projects: ${rows.map((r) => r.name).join(', ')}` : `No StashHub project matches "${q}".`,
      )
    }
    return { project: rows[0], folder: rows[0].local_path && fs.existsSync(rows[0].local_path) ? rows[0].local_path : null }
  }

  const found = await detectProject(process.cwd())
  if (found?.project?.missing) {
    throw new UserError(
      `${found.folder ?? found.stashDir} is linked to StashHub project ${found.project.id}, but you can't see it (deleted, or another account or company?).`,
    )
  }
  if (found?.project) return found
  if (found?.ambiguous) {
    throw new UserError(
      `This folder could be any of: ${found.ambiguous.map((p) => `"${p.name}"`).join(', ')}. Ask the user which one, then pass --project "<name>".`,
    )
  }
  throw new UserError(
    'No StashHub project matches this folder (by saved folder, git origin, or folder name). Ask the user which project it is and pass --project "<name>", ' +
      "or set the project's folder or repo URL in StashHub so it's detected automatically.",
  )
}

// ---------------------------------------------------------------- session hooks
//
// Installed in the user's ~/.claude/settings.json by `npm run skill:install`, so
// they run in every folder for every account sharing that config. They are
// silent unless the folder is a StashHub project. When the folder already has
// StashHub's project-level hooks, those inject brief + memory; these hooks then
// only add the project identity and open tasks.

const MEMORY_HOOK = path.join(path.dirname(fileURLToPath(import.meta.url)), 'memory-hook.mjs')

function projectHooksActive(...dirs) {
  return dirs.some((d) => {
    try {
      return fs.readFileSync(path.join(d, '.claude', 'settings.json'), 'utf8').includes('.stashhub/hooks/memory-hook.mjs')
    } catch {
      return false
    }
  })
}

function runMemoryHook(event, folder, stashDir, stdin = '') {
  return execFileSync(process.execPath, [MEMORY_HOOK, event], {
    env: { ...process.env, STASHHUB_PROJECT_ROOT: folder, ...(stashDir ? { STASHHUB_STASH_DIR: stashDir } : {}) },
    input: stdin,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'ignore'],
  })
}

function readStdinJson() {
  try {
    const raw = fs.readFileSync(0, 'utf8')
    return { raw, json: raw.trim() ? JSON.parse(raw) : {} }
  } catch {
    return { raw: '', json: {} }
  }
}

async function hookSessionStart(input) {
  const cwd = input.cwd || process.cwd()
  let found
  try {
    found = await detectProject(cwd)
  } catch {
    return // not signed in, or offline with no link on disk: stay silent
  }
  if (!found) return

  const cli = `node ~/.claude/skills/stash/scripts/stash.mjs`
  const out = []
  if (found.ambiguous) {
    out.push(
      `# StashHub`,
      `This folder could be one of several StashHub projects: ${found.ambiguous.map((p) => `"${p.name}"`).join(', ')}. ` +
        `If the user asks for board or memory work, ask which one and pass --project to the stash CLI.`,
    )
  } else {
    const { project, folder, via, linkedNow } = found
    out.push(
      `# StashHub project: ${project.name}`,
      `This folder is StashHub project "${project.name}" (id ${project.id}, matched by ${via}). It is already identified: do not ask the user which project this is. ` +
        `Follow the \`stash\` skill for board tasks, memory and merged PRs (CLI: \`${cli} <command>\`).`,
    )
    if (linkedNow) out.push(`StashHub linked ${folder} to this project just now (.stashhub/project.json).`)
    if (project.missing) out.push(`Warning: this project is not visible to the signed-in StashHub user (deleted, or another company?).`)

    let stashDir = null
    if (!project.missing) {
      try {
        stashDir = ensureStashDir(project, folder)
      } catch {
        // unreadable Stash folder: the project hooks / file paths still help
      }
    }

    if (!project.offline && !project.missing) {
      try {
        const all = await projectTasks(project.id)
        if (stashDir) writeBoard(stashDir, all)
        const tasks = all.filter((t) => ['in_progress', 'review', 'todo'].includes(t.status))
        const order = { in_progress: 0, review: 1, todo: 2 }
        tasks.sort((a, b) => order[a.status] - order[b.status] || a.position - b.position)
        out.push('', `## Open tasks (${tasks.length})`, ...(tasks.length ? tasks.slice(0, 12).map(taskLine) : ['  none']))
        if (tasks.length > 12) out.push(`  … ${tasks.length - 12} more: \`${cli} tasks\``)
      } catch {
        // tasks are a bonus; identity + memory still help
      }
    }

    if (!projectHooksActive(...[cwd, folder].filter(Boolean))) {
      try {
        const ctx = JSON.parse(runMemoryHook('session-start', folder ?? stashDir, stashDir))?.hookSpecificOutput?.additionalContext
        if (ctx) out.push('', ctx.replace(/^# StashHub project memory\n/, '## Project memory\n'))
      } catch {
        if (stashDir) out.push('', `Read brief.md, plan.md, progress.md and memory.md in ${stashDir} before starting.`)
      }
    }
  }

  process.stdout.write(
    JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: out.join('\n') } }),
  )
}

function hookStop(raw, input) {
  const cwd = input.cwd || process.cwd()
  const folder = findLinkedFolder(cwd)
  // Unlinked folders have no memory to save; project hooks do their own check.
  if (!folder || projectHooksActive(cwd, folder)) return
  try {
    const id = readJson(path.join(folder, '.stashhub', 'project.json'))?.stashhubProjectId
    process.stdout.write(runMemoryHook('stop', folder, findStashDir(id), raw))
  } catch {
    // never block a session over memory
  }
}

async function cmdHook(positional) {
  apiTimeoutMs = 4000
  const { raw, json } = readStdinJson()
  if (positional[0] === 'session-start') await hookSessionStart(json)
  else if (positional[0] === 'stop') hookStop(raw, json)
}

function memoryEntries(text) {
  return text
    .split(/^(?=## )/m)
    .filter((p) => p.startsWith('## '))
    .map((p) => p.trim())
}

// ---------------------------------------------------------------- tasks

const PR_STATES = ['open', 'draft', 'merged', 'closed']
// Added by migration 0007_task_github_links.sql.
const GITHUB_COLS = ['branch', 'pr_url', 'pr_number', 'pr_state', 'pr_merged_at']

async function projectTasks(projectId) {
  return api('GET', `tasks?project_id=eq.${projectId}&select=*&order=position`)
}

async function findTask(projectId, idOrPrefix) {
  if (!idOrPrefix || idOrPrefix === true) throw new UserError('Give a task id (or its first 8 characters).')
  const tasks = await projectTasks(projectId)
  const hits = tasks.filter((t) => t.id.startsWith(String(idOrPrefix).toLowerCase()))
  if (hits.length === 1) return hits[0]
  throw new UserError(hits.length ? `Task id "${idOrPrefix}" is ambiguous.` : `No task "${idOrPrefix}" in this project.`)
}

async function bottomPosition(projectId, status) {
  const rows = await api(
    'GET',
    `tasks?project_id=eq.${projectId}&status=eq.${status}&select=position&order=position.desc&limit=1`,
  )
  return Number(rows[0]?.position ?? 0) + 1000
}

/** The checked-out branch, or null when detached. */
function currentBranch() {
  const b = git(process.cwd(), ['rev-parse', '--abbrev-ref', 'HEAD'])
  return b && b !== 'HEAD' ? b : null
}

/** The repo's default branch (origin/HEAD), e.g. "main". */
function defaultBranch() {
  const ref = git(process.cwd(), ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])
  return ref ? ref.replace(/^origin\//, '') : null
}

/** Branch to record when work starts: the current one, unless it's the default branch. */
function workBranch() {
  const b = currentBranch()
  return b && b !== defaultBranch() ? b : null
}

/** --branch <name> → name; bare --branch → current branch; --branch "" → clear. */
function branchArg(flags) {
  if (flags.branch === undefined) return undefined
  if (flags.branch === true) {
    const b = currentBranch()
    if (!b) throw new UserError('Not on a branch (detached HEAD): pass --branch <name>.')
    return b
  }
  return flags.branch.trim() || null
}

/** A PR from a GitHub URL or a number in a repo whose origin is on GitHub. */
function prRef(arg) {
  const m = String(arg).match(/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/)
  if (m) return { owner: m[1], repo: m[2], number: Number(m[3]), url: `https://github.com/${m[1]}/${m[2]}/pull/${m[3]}` }
  if (/^#?\d+$/.test(String(arg))) {
    const o = originRepo()
    const number = Number(String(arg).replace('#', ''))
    if (o) return { ...o, number, url: `https://github.com/${o.owner}/${o.repo}/pull/${number}` }
  }
  throw new UserError('--pr must be a GitHub PR URL, or a PR number inside a repo whose origin is on GitHub.')
}

let warnedNoGithubCols = false

/**
 * Insert or update a task. If migration 0007 isn't applied yet, the GitHub
 * columns are dropped (the PR link then goes into the description, as before)
 * and a one-time note says what to apply.
 */
async function writeTask(method, query, row) {
  try {
    return await api(method, query, row)
  } catch (err) {
    const missingCol = err.status === 400 && /PGRST204|could not find the .* column/i.test(err.message)
    if (!missingCol || !GITHUB_COLS.some((c) => c in row)) throw err
    const fallback = { ...row }
    for (const c of GITHUB_COLS) delete fallback[c]
    if (row.pr_url && !(fallback.description ?? '').includes(row.pr_url)) {
      fallback.description = `${fallback.description ? `${fallback.description.trimEnd()}\n\n` : ''}PR: ${row.pr_url}`
    }
    if (!warnedNoGithubCols) {
      console.error('Note: branch/PR fields not saved: apply supabase/migrations/0007_task_github_links.sql (PR link kept in the description).')
      warnedNoGithubCols = true
    }
    return api(method, query, fallback)
  }
}

function taskLine(t) {
  const extra = [
    t.priority !== 'medium' ? t.priority : null,
    t.due_date ? `due ${day(t.due_date)}` : null,
    t.branch ? `branch ${t.branch}` : null,
    t.pr_number ? `PR #${t.pr_number}${t.pr_state ? ` ${t.pr_state}` : ''}` : null,
  ]
    .filter(Boolean)
    .join(', ')
  return `  ${short(t.id)}  [${t.status}] ${t.title}${extra ? `  (${extra})` : ''}`
}

function printTask(t) {
  const pr = t.pr_url ? `#${t.pr_number ?? '?'} ${t.pr_state ?? ''}${t.pr_merged_at ? ` (merged ${day(t.pr_merged_at)})` : ''}  ${t.pr_url}` : '-'
  console.log(`${t.title}
  id:        ${t.id}
  status:    ${t.status}    priority: ${t.priority}
  due:       ${day(t.due_date) || '-'}    completed: ${day(t.completed_at) || '-'}
  branch:    ${t.branch || '-'}
  PR:        ${pr}
  blockers:  ${t.blockers || '-'}
  updated:   ${t.updated_at}
${t.description ? `\n${t.description}` : ''}`)
}

/** Status change side effects, matching the StashHub board. */
async function statusPatch(task, to, completedAt) {
  if (!to || to === task?.status) return {}
  const patch = { status: to, position: await bottomPosition(task?.project_id, to) }
  if (to === 'done') patch.completed_at = completedAt ?? new Date().toISOString()
  else if (task?.status === 'done') patch.completed_at = null
  return patch
}

/** Fields for --pr / --pr-state. */
function prFields(flags, existing) {
  const out = {}
  if (flags.pr !== undefined) {
    if (flags.pr === true) throw new UserError('--pr needs a PR URL or number.')
    const ref = prRef(flags.pr)
    out.pr_url = ref.url
    out.pr_number = ref.number
    if (!existing?.pr_state || existing.pr_url !== ref.url) out.pr_state = 'open'
  }
  if (flags['pr-state'] !== undefined) out.pr_state = oneOf(flags['pr-state'], PR_STATES, '--pr-state')
  return out
}

async function cmdTasks(flags) {
  const { project } = await resolveProject(flags)
  let tasks = await projectTasks(project.id)
  if (typeof flags.status === 'string') {
    const want = flags.status.split(',').map((s) => oneOf(s.trim(), STATUSES, 'status'))
    tasks = tasks.filter((t) => want.includes(t.status))
  } else if (!flags.all) tasks = tasks.filter((t) => t.status !== 'done')
  const branch = branchArg(flags)
  if (branch !== undefined) tasks = tasks.filter((t) => (t.branch ?? null) === branch)
  console.log(`${project.name}: ${tasks.length} task(s)${branch ? ` on branch ${branch}` : ''}`)
  for (const s of STATUSES) for (const t of tasks.filter((x) => x.status === s)) console.log(taskLine(t))
}

async function cmdTask(positional, flags) {
  const { project } = await resolveProject(flags)
  printTask(await findTask(project.id, positional[0]))
}

async function cmdTaskCreate(flags) {
  if (typeof flags.title !== 'string') throw new UserError('--title is required.')
  const { project } = await resolveProject(flags)
  const status = oneOf(flags.status, STATUSES, 'status') ?? 'todo'
  const row = {
    project_id: project.id,
    title: flags.title,
    description: typeof flags.description === 'string' ? flags.description : null,
    status,
    priority: oneOf(flags.priority, PRIORITIES, 'priority') ?? 'medium',
    due_date: dateArg(flags.due, '--due') ?? null,
    blockers: typeof flags.blockers === 'string' ? flags.blockers : null,
    position: await bottomPosition(project.id, status),
    completed_at: status === 'done' ? new Date().toISOString() : null,
    ...prFields(flags),
  }
  // Work that starts now is on the current branch (planned tasks get none).
  const branch = branchArg(flags) ?? (['in_progress', 'review'].includes(status) && !flags['no-branch'] ? workBranch() : null)
  if (branch) row.branch = branch
  const [t] = await writeTask('POST', 'tasks', row)
  console.log(`Created task ${short(t.id)} in ${project.name}:`)
  console.log(taskLine(t))
  await syncBoard(project)
}

async function cmdTaskUpdate(positional, flags) {
  const { project } = await resolveProject(flags)
  const task = await findTask(project.id, positional[0])
  const to = oneOf(flags.status, STATUSES, 'status')
  const patch = await statusPatch(task, to)
  if (typeof flags.title === 'string') patch.title = flags.title
  if (typeof flags.description === 'string') patch.description = flags.description
  if (typeof flags.append === 'string') {
    const base = patch.description ?? task.description ?? ''
    patch.description = base ? `${base.trimEnd()}\n\n${flags.append}` : flags.append
  }
  if (flags.priority !== undefined) patch.priority = oneOf(flags.priority, PRIORITIES, 'priority')
  if (flags.due !== undefined) patch.due_date = dateArg(flags.due, '--due')
  if (typeof flags.blockers === 'string') patch.blockers = flags.blockers || null
  Object.assign(patch, prFields(flags, task))

  const branch = branchArg(flags)
  if (branch !== undefined) patch.branch = branch
  else if (to === 'in_progress' && !task.branch && !flags['no-branch']) {
    // Starting work: remember which branch it happens on.
    const b = workBranch()
    if (b) patch.branch = b
  }

  if (!Object.keys(patch).length) {
    if (to) {
      // Re-confirming the current status is fine (agents do it); say so and succeed.
      console.log(`Task ${short(task.id)} is already ${to}:`)
      console.log(taskLine(task))
      return
    }
    throw new UserError('Nothing to update: pass --status, --title, --description, --append, --priority, --due, --blockers, --branch, --pr or --pr-state.')
  }
  const [t] = await writeTask('PATCH', `tasks?id=eq.${task.id}`, patch)
  console.log(`Updated task ${short(t.id)}:`)
  console.log(taskLine(t))
  await syncBoard(project)
}

// ---------------------------------------------------------------- PRs

function hasGh() {
  try {
    execFileSync('gh', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

function originRepo() {
  try {
    const url = execFileSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    // https://github.com/o/r(.git), git@github.com:o/r.git, or an SSH alias like github-alphv:o/r.git
    const m = url.match(/[:/]([^/:]+)\/([^/]+?)(?:\.git)?\/?$/)
    return m ? { owner: m[1], repo: m[2] } : null
  } catch {
    return null
  }
}

/** Returns { number, url, title, merged, mergedAt, branch } or throws when it can't tell. */
async function lookupPr(prArg) {
  const ref = prRef(prArg)

  if (hasGh()) {
    const out = execFileSync(
      'gh',
      ['pr', 'view', String(ref.number), '--repo', `${ref.owner}/${ref.repo}`, '--json', 'number,url,title,state,mergedAt,headRefName'],
      { encoding: 'utf8' },
    )
    const pr = JSON.parse(out)
    return { number: pr.number, url: pr.url, title: pr.title, merged: pr.state === 'MERGED', mergedAt: pr.mergedAt, branch: pr.headRefName }
  }

  const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN
  const res = await fetch(`https://api.github.com/repos/${ref.owner}/${ref.repo}/pulls/${ref.number}`, {
    headers: { Accept: 'application/vnd.github+json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  })
  if (!res.ok) {
    throw new UserError(
      `Could not check PR #${ref.number} on GitHub (${res.status}${res.status === 404 ? ', private repo?' : ''}). ` +
        'Check it with the GitHub MCP tool pull_request_read (method "get") and rerun with --merged-at <merged_at> --title "<PR title>". ' +
        `No GitHub MCP in this session? Ask the user to connect GitHub in StashHub → Settings → Claude agent setup (or run \`node "${process.argv[1]}" setup-github\` in their own terminal) and restart Claude, ` +
        'or, if they confirm the PR is merged, rerun with --merged-confirmed --title "<PR title>".',
    )
  }
  const pr = await res.json()
  return { number: pr.number, url: pr.html_url, title: pr.title, merged: !!pr.merged, mergedAt: pr.merged_at, branch: pr.head?.ref }
}

async function cmdPrDone(flags) {
  if (!flags.pr || flags.pr === true) throw new UserError('--pr <url|number> is required.')
  const { project } = await resolveProject(flags)

  let pr
  const verifiedAt = flags['merged-at']
  if (verifiedAt !== undefined || flags['merged-confirmed']) {
    // The merge was checked outside this script: with the GitHub MCP
    // (--merged-at <its merged_at>) or by the user (--merged-confirmed).
    const how = verifiedAt !== undefined ? '--merged-at' : '--merged-confirmed'
    if (typeof flags.title !== 'string') throw new UserError(`${how} needs --title "<PR title>".`)
    if (verifiedAt !== undefined && (typeof verifiedAt !== 'string' || Number.isNaN(Date.parse(verifiedAt)))) {
      throw new UserError('--merged-at must be the PR\'s merged_at time (ISO 8601), e.g. 2026-12-15T09:30:00Z.')
    }
    const ref = prRef(flags.pr)
    pr = { number: ref.number, url: ref.url, title: flags.title, merged: true, mergedAt: new Date(verifiedAt ?? Date.now()).toISOString(), branch: branchArg(flags) ?? null }
  } else {
    pr = await lookupPr(flags.pr)
    if (!pr.merged) {
      throw new UserError(`PR #${pr.number} "${pr.title}" is not merged yet. Leave the task in review and run pr-done after it merges.`)
    }
  }

  const note = `PR #${pr.number} merged ${day(pr.mergedAt)}: ${pr.url}${typeof flags.summary === 'string' ? `\n${flags.summary}` : ''}`
  const linkFields = { pr_url: pr.url, pr_number: pr.number, pr_state: 'merged', pr_merged_at: pr.mergedAt }

  // Every task delivered by this PR: those named with --task (comma-separated),
  // those linked to it (pr_url), and older ones that only mention it in text.
  const tasks = await projectTasks(project.id)
  const targets = new Map()
  if (typeof flags.task === 'string') {
    for (const id of flags.task.split(',').map((s) => s.trim()).filter(Boolean)) {
      const t = await findTask(project.id, id)
      targets.set(t.id, t)
    }
  }
  for (const t of tasks) {
    if (t.pr_url === pr.url || (t.description ?? '').includes(pr.url)) targets.set(t.id, t)
  }

  if (!targets.size) {
    const row = {
      project_id: project.id,
      title: pr.title,
      description: note,
      status: 'done',
      priority: oneOf(flags.priority, PRIORITIES, 'priority') ?? 'medium',
      position: await bottomPosition(project.id, 'done'),
      completed_at: pr.mergedAt ?? new Date().toISOString(),
      ...linkFields,
    }
    if (pr.branch) row.branch = pr.branch
    const [t] = await writeTask('POST', 'tasks', row)
    console.log(`Created done task ${short(t.id)} for PR #${pr.number}:`)
    console.log(taskLine(t))
  } else {
    for (const target of targets.values()) {
      const linked = target.pr_url === pr.url && target.pr_state === 'merged'
      const noted = (target.description ?? '').includes(`PR #${pr.number} merged`)
      const patch = await statusPatch(target, 'done', pr.mergedAt)
      if (!linked) Object.assign(patch, linkFields)
      if (!target.branch && pr.branch) patch.branch = pr.branch
      if (!noted) patch.description = target.description ? `${target.description.trimEnd()}\n\n${note}` : note
      if (!Object.keys(patch).length) {
        console.log(`Task ${short(target.id)} is already done and linked to PR #${pr.number}. Nothing to change.`)
        continue
      }
      const [t] = await writeTask('PATCH', `tasks?id=eq.${target.id}`, patch)
      console.log(`Marked task ${short(t.id)} done (PR #${pr.number}):`)
      console.log(taskLine(t))
    }
  }
  console.log('Remember: save a memory entry (memory-add) if you have not already.')
}

// ---------------------------------------------------------------- context & memory

async function cmdContext(flags) {
  const found = await resolveProject(flags)
  const { project, folder } = found
  const store = ensureStashDir(project, folder)
  const read = (p) => {
    try {
      return fs.readFileSync(p, 'utf8')
    } catch {
      return ''
    }
  }

  console.log(`# ${project.name}  (StashHub project ${short(project.id)}, ${project.status})`)
  if (project.description) console.log(project.description)
  console.log(`Stash folder: ${store}`)
  console.log(`Code folder: ${folder ?? "(not linked on this machine)"}${found.via ? `  (matched by ${found.via}${found.linkedNow ? ", linked just now" : ""})` : ""}`)

  console.log('\n## Brief')
  const brief = read(path.join(store, 'brief.md')).trim()
  if (brief) console.log(brief.length > 8000 ? `${brief.slice(0, 8000)}\n…(truncated: read ${path.join(store, 'brief.md')})` : brief)
  else if (project.objectives) console.log(`Objectives:\n${project.objectives}\n\nSuccess:\n${project.success_criteria ?? '-'}`)
  else console.log('No brief yet. Ask the user for the objectives, and suggest writing them in StashHub.')

  const plan = read(path.join(store, 'plan.md')).trim()
  console.log(`\n## Approved plan (${path.join(store, 'plan.md')})`)
  if (plan) console.log(plan.length > 12000 ? `${plan.slice(0, 12000)}\n…(truncated: read ${path.join(store, 'plan.md')})` : plan)
  else console.log(read(path.join(store, 'plan.draft.md')) ? 'A draft exists but is not approved yet: ask the user to approve it in StashHub (project page → Plan).' : 'None yet: the user can draft one in StashHub (project page → Plan).')

  const tasks = await projectTasks(project.id)
  writeBoard(store, tasks)
  const now = getSection(read(path.join(store, 'progress.md')), NOW_START, NOW_END)
  console.log(`\n## Where things stand (${path.join(store, 'progress.md')})`)
  console.log(now || 'Nothing recorded yet.')

  const entries = memoryEntries(read(path.join(store, 'memory.md')))
  const recent = entries.slice(-10)
  console.log(`\n## Memory (latest ${recent.length} of ${entries.length}, oldest first; file: ${path.join(store, 'memory.md')})`)
  console.log(recent.length ? recent.join('\n\n') : 'No entries yet.')

  const open = tasks.filter((t) => t.status !== 'done')
  const done = tasks
    .filter((t) => t.status === 'done')
    .sort((a, b) => (b.completed_at ?? '').localeCompare(a.completed_at ?? ''))
    .slice(0, 5)
  console.log(`\n## Open tasks (${open.length})`)
  for (const s of STATUSES) for (const t of open.filter((x) => x.status === s)) console.log(taskLine(t))
  if (!open.length) console.log('  none')
  console.log(`\n## Recently done`)
  for (const t of done) console.log(`${taskLine(t)}  ${day(t.completed_at)}`)
  if (!done.length) console.log('  none')
}

async function cmdMemoryAdd(flags) {
  if (typeof flags.title !== 'string' || typeof flags.done !== 'string') {
    throw new UserError('memory-add needs --title and --done.')
  }
  const file = path.join(await currentStashDir(flags), 'memory.md')
  const ep = process.env.CLAUDE_CODE_ENTRYPOINT
  const lines = [
    `## ${nowStamp()} | ${flags.title}`,
    `- by: ${typeof flags.by === 'string' ? flags.by : ep ? `claude-${ep.replace(/^claude-/, '')}` : 'claude'}`,
    `- done: ${flags.done}`,
  ]
  if (typeof flags.files === 'string') lines.push(`- files: ${flags.files}`)
  if (typeof flags.decisions === 'string') lines.push(`- decisions: ${flags.decisions}`)
  lines.push(`- next: ${typeof flags.next === 'string' ? flags.next : 'none'}`)

  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  const sep = existing === '' || existing.endsWith('\n\n') ? '' : existing.endsWith('\n') ? '\n' : '\n\n'
  fs.appendFileSync(file, `${sep}${lines.join('\n')}\n`)
  console.log(`Saved memory entry to ${file}`)
}

async function cmdProgress(flags) {
  const dir = await currentStashDir(flags)
  const file = path.join(dir, 'progress.md')
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : progressTemplate(path.basename(dir))
  if (typeof flags.now === 'string') {
    if (!flags.now.trim()) throw new UserError('--now needs text: current phase, what was just finished, what is next.')
    fs.writeFileSync(file, setSection(text, NOW_START, NOW_END, flags.now))
    console.log(`Updated "Where things stand" in ${file}`)
    return
  }
  console.log(text.trim())
}

async function cmdStashDir(flags) {
  console.log(await currentStashDir(flags))
}

// ---------------------------------------------------------------- GitHub MCP setup
//
// Adds GitHub's official MCP server (https://github.com/github/github-mcp-server)
// to Claude Code at user scope, so every session and account sharing this
// config can read repos and PRs. Uses the remote server with a personal access
// token: the Docker/OAuth variant pins one callback port, which breaks when two
// Claude sessions run at once.

const GITHUB_MCP_URL = 'https://api.githubcopilot.com/mcp/'
const DEFAULT_TOOLSETS = 'context,repos,pull_requests,issues'

function claude(args) {
  return execFileSync('claude', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

/** 'configured' | 'missing' | 'no-claude' */
function githubMcpState() {
  try {
    claude(['mcp', 'get', 'github'])
    return 'configured'
  } catch (err) {
    if (err.code === 'ENOENT') return 'no-claude'
    return 'missing'
  }
}

async function cmdSetupGithub(flags) {
  if (!process.stdin.isTTY) {
    throw new UserError('setup-github asks for a GitHub token: run it in your own terminal window, not through Claude.')
  }
  const state = githubMcpState()
  if (state === 'no-claude') throw new UserError('The `claude` command is not on PATH. Install Claude Code first.')
  if (state === 'configured') {
    const again = await ask('A "github" MCP server is already configured. Replace it? [y/N] ')
    if (!/^y/i.test(again)) return console.log('Kept the existing GitHub MCP server.')
  }

  console.log(`
GitHub MCP setup: Claude will use this token to read repos and pull requests.

Create a fine-grained token at https://github.com/settings/personal-access-tokens/new
  Repository access: the repos you work on in StashHub
  Permissions:       Pull requests: Read (or Read and write, so Claude can open PRs)
                     Contents: Read      Issues: Read (optional)
                     Metadata: Read      (added automatically)
The token is stored in Claude Code's user config (~/.claude.json), like any MCP server's.
`)
  const token = await ask('GitHub token: ', { hidden: true })
  if (!token) throw new UserError('No token entered. Nothing changed.')

  const res = await fetch('https://api.github.com/user', {
    headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new UserError(`GitHub rejected the token (${res.status}). Nothing changed.`)
  const login = (await res.json()).login

  const readOnly = flags['read-only'] === true || /^y/i.test(await ask('Read-only (Claude can check PRs but not open or comment on them)? [y/N] '))
  const toolsets = typeof flags.toolsets === 'string' ? flags.toolsets : DEFAULT_TOOLSETS
  const headers = { Authorization: `Bearer ${token}`, 'X-MCP-Toolsets': toolsets }
  if (readOnly) headers['X-MCP-Readonly'] = 'true'

  const redact = (s) => String(s ?? '').split(token).join('***')
  try {
    if (state === 'configured') {
      for (const scope of ['user', 'local', 'project']) {
        try {
          claude(['mcp', 'remove', 'github', '--scope', scope])
        } catch {
          // not in that scope
        }
      }
    }
    try {
      claude(['mcp', 'add-json', 'github', JSON.stringify({ type: 'http', url: GITHUB_MCP_URL, headers }), '--scope', 'user'])
    } catch {
      // Some Windows builds reject add-json for HTTP servers; GitHub's docs give this fallback.
      const h = Object.entries(headers).flatMap(([k, v]) => ['-H', `${k}: ${v}`])
      claude(['mcp', 'add', '--transport', 'http', '--scope', 'user', 'github', GITHUB_MCP_URL, ...h])
    }
  } catch (err) {
    throw new UserError(`Adding the MCP server failed: ${redact(err.stderr || err.message)}`)
  }

  console.log(`
Added the GitHub MCP server for ${login} (${readOnly ? 'read-only' : 'read and write'}; toolsets: ${toolsets}).
Restart Claude Code, then check with:  claude mcp get github`)
}

async function cmdDoctor() {
  const row = (ok, label, fix) => console.log(`${ok ? '[ok]  ' : '[todo]'} ${label}${!ok && fix ? `\n         → ${fix}` : ''}`)
  const self = `node "${process.argv[1]}"`

  const cfg = readJson(CONFIG_PATH)
  row(!!cfg?.url, `StashHub CLI configured${cfg?.url ? ` (${new URL(cfg.url).host})` : ''}`, 'npm run skill:install (in project-hub)')
  let who = null
  if (cfg?.url) {
    try {
      who = (await session()).s.user.email
    } catch {
      // reported below
    }
  }
  row(!!who, `Signed in to StashHub${who ? ` as ${who}` : ''}`, `StashHub → Settings → Claude agent setup, or ${self} login   (in your own terminal)`)

  const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
  let hooks = false
  try {
    const groups = JSON.parse(fs.readFileSync(path.join(configDir, 'settings.json'), 'utf8'))?.hooks?.SessionStart ?? []
    hooks = groups.some((g) => (g.hooks ?? []).some((h) => /stash\.mjs"? hook session-start/.test(h.command ?? '')))
  } catch {
    // no settings
  }
  row(hooks, 'Session hooks installed (project auto-detection)', 'npm run skill:install (in project-hub)')

  const gh = githubMcpState()
  row(gh === 'configured', 'GitHub MCP server configured', gh === 'no-claude' ? 'install Claude Code' : `StashHub → Settings → Claude agent setup, or ${self} setup-github   (in your own terminal)`)
  const ghToken = !!(process.env.GH_TOKEN || process.env.GITHUB_TOKEN)
  console.log(`[info] Fallbacks for scripted PR checks: gh CLI ${hasGh() ? 'installed' : 'not installed'}, GH_TOKEN ${ghToken ? 'set' : 'not set'}`)

  const here = findLinkedFolder(process.cwd())
  console.log(`[info] Stash folder: ${stashRoot()}`)
  console.log(`[info] This folder: ${here ? `linked (${here})` : 'not linked; detected at session start if it matches a project'}`)
}

// ---------------------------------------------------------------- main

const { positional, flags } = parseArgs(process.argv.slice(2))
const [cmd, ...rest] = positional
const commands = {
  login: () => cmdLogin(flags),
  logout: () => cmdLogout(),
  whoami: () => cmdWhoami(),
  context: () => cmdContext(flags),
  tasks: () => cmdTasks(flags),
  task: () => cmdTask(rest, flags),
  'task-create': () => cmdTaskCreate(flags),
  'task-update': () => cmdTaskUpdate(rest, flags),
  'pr-done': () => cmdPrDone(flags),
  'memory-add': () => cmdMemoryAdd(flags),
  progress: () => cmdProgress(flags),
  'stash-dir': () => cmdStashDir(flags),
  hook: () => cmdHook(rest),
  'setup-github': () => cmdSetupGithub(flags),
  doctor: () => cmdDoctor(),
}

// Set exitCode rather than calling process.exit(): exiting while fetch's sockets
// are closing aborts Node on Windows (libuv UV_HANDLE_CLOSING assertion).
if (!cmd || cmd === 'help' || flags.help || !commands[cmd]) {
  console.log(HELP)
  process.exitCode = cmd && cmd !== 'help' && !flags.help ? 1 : 0
} else {
  try {
    await commands[cmd]()
  } catch (err) {
    console.error(err instanceof UserError ? err.message : `Error: ${err.message}`)
    process.exitCode = 1
  }
}

#!/usr/bin/env node
// Installs the `stash` Claude Code skill for this user:
//   claude-skill/stash/  →  ~/.claude/skills/stash/   (or $CLAUDE_CONFIG_DIR/skills/stash/)
// and, the first time, points the stash CLI at the StashHub Supabase project
// from project-hub/.env.local (URL + anon key only: no user credentials).
//
//   npm run skill:install                 install / update the skill
//   npm run skill:install -- --env-file .env.development.local   use another Supabase

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const src = path.join(here, 'stash')
const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
const dest = path.join(configDir, 'skills', 'stash')

const argv = process.argv.slice(2)
const envIdx = argv.indexOf('--env-file')
const envFile = path.resolve(here, '..', envIdx >= 0 ? argv[envIdx + 1] : '.env.local')

fs.rmSync(dest, { recursive: true, force: true })
fs.cpSync(src, dest, { recursive: true })
console.log(`Installed skill: ${dest}`)

const cliConfig = path.join(os.homedir(), '.stashhub', 'cli.json')
if (!fs.existsSync(cliConfig) || envIdx >= 0) {
  const env = {}
  try {
    for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
      if (m) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2')
    }
  } catch {
    console.log(`No ${envFile}; configure later with: node "${path.join(dest, 'scripts', 'stash.mjs')}" login --env-file <path>`)
  }
  if (env.VITE_SUPABASE_URL && env.VITE_SUPABASE_ANON_KEY) {
    fs.mkdirSync(path.dirname(cliConfig), { recursive: true })
    fs.writeFileSync(
      cliConfig,
      `${JSON.stringify({ url: env.VITE_SUPABASE_URL.replace(/\/+$/, ''), anonKey: env.VITE_SUPABASE_ANON_KEY }, null, 2)}\n`,
      { mode: 0o600 },
    )
    console.log(`Configured CLI for ${new URL(env.VITE_SUPABASE_URL).host} (${cliConfig})`)
  }
}

// User-level hooks: every Claude session (any folder, any account sharing this
// config) detects its StashHub project at start and checks memory at stop.
// Merged into settings.json: other settings and hooks are kept, our entries are
// replaced (so the path stays current), and the original is backed up once.
if (!argv.includes('--no-hooks')) {
  const settingsPath = path.join(configDir, 'settings.json')
  const cli = path.join(dest, 'scripts', 'stash.mjs').replace(/\\/g, '/')
  const marker = 'skills/stash/scripts/stash.mjs" hook'
  let settings = {}
  let ok = true
  if (fs.existsSync(settingsPath)) {
    try {
      const raw = fs.readFileSync(settingsPath, 'utf8')
      settings = raw.trim() ? JSON.parse(raw) : {}
    } catch (err) {
      ok = false
      console.log(`Skipped hooks: ${settingsPath} is not valid JSON (${err.message}). Fix it and rerun.`)
    }
  }
  if (ok) {
    const before = JSON.stringify(settings)
    settings.hooks ??= {}
    for (const [event, arg, timeout] of [
      ['SessionStart', 'session-start', 15],
      ['Stop', 'stop', 30],
    ]) {
      const groups = (settings.hooks[event] ?? []).filter(
        (g) => !(g.hooks ?? []).some((h) => String(h.command ?? '').includes(marker)),
      )
      groups.push({ hooks: [{ type: 'command', command: `node "${cli}" hook ${arg}`, timeout }] })
      settings.hooks[event] = groups
    }
    if (JSON.stringify(settings) !== before) {
      const backup = `${settingsPath}.stashhub-backup`
      if (fs.existsSync(settingsPath) && !fs.existsSync(backup)) fs.copyFileSync(settingsPath, backup)
      fs.writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`)
      console.log(`Added SessionStart + Stop hooks to ${settingsPath}${fs.existsSync(backup) ? ` (backup: ${backup})` : ''}`)
    } else {
      console.log(`Hooks already present in ${settingsPath}`)
    }
  }
}

const cliPath = path.join(dest, 'scripts', 'stash.mjs')
console.log(`\nNext: open StashHub → Settings → Claude agent setup to sign Claude in and connect GitHub.\nOr, in your own terminal:\n  1. Sign in to StashHub:        node "${cliPath}" login\n  2. Give Claude GitHub access:  node "${cliPath}" setup-github\n  3. Check everything:           node "${cliPath}" doctor`)

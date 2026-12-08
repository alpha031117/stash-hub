import 'server-only'

// Server entry point for the Claude Code / Mavis integration. The logic lives in
// ./claude-code-core (no `server-only` there, so it can be tested from plain Node).
// It reads ~/.claude and the Mavis brain on the machine running Next.js — which
// is why this web app is meant to run locally on the user's PC.
export {
  listProjects,
  getStatus,
  getProjectDetail,
  getMavisBrain,
} from '@/server/claude-code-core'

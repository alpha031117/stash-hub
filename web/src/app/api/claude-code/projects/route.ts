import { authedRoute } from '@/server/http'
import { listProjects } from '@/server/claude-code'

/** GET /api/claude-code/projects — Claude Code projects under ~/.claude/projects. */
export const GET = authedRoute(() => listProjects())

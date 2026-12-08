import { authedRoute } from '@/server/http'
import { getStatus } from '@/server/claude-code'

/** GET /api/claude-code/status — Settings probe: is ~/.claude present, project count, Mavis. */
export const GET = authedRoute(() => getStatus())

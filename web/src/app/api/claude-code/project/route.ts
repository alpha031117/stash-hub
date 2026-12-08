import { authedRoute, requiredParam } from '@/server/http'
import { getProjectDetail } from '@/server/claude-code'

/** GET /api/claude-code/project?slug=<folder> — sessions, reconstructed tasks, memory. */
export const GET = authedRoute((_ctx, req) => getProjectDetail(requiredParam(req, 'slug')))

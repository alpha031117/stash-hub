import { authedRoute } from '@/server/http'
import { getMavisBrain } from '@/server/claude-code'

/** GET /api/claude-code/mavis — the user's Mavis brain projects, or { installed: false }. */
export const GET = authedRoute(() => getMavisBrain())

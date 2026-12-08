import { authedRoute } from '@/server/http'
import { googleClientConfig } from '@/server/google'

/** Whether GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are set (never returns them). */
export const GET = authedRoute(async () => ({ configured: googleClientConfig() !== null }))

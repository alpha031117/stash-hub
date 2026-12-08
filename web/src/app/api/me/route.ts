import { authedRoute } from '@/server/http'

/** The signed-in user's id and email. */
export const GET = authedRoute(async ({ user }) => ({ id: user.id, email: user.email ?? null }))

import { authedRoute } from '@/server/http'
import { listAllTasks } from '@/server/queries'

/** Every task the user can see — dashboard, standup and notes filter client-side. */
export const GET = authedRoute(({ supabase }) => listAllTasks(supabase))

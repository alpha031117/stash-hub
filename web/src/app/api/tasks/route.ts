import { authedRoute, requiredParam } from '@/server/http'
import { listTasks } from '@/server/queries'

export const GET = authedRoute(({ supabase }, req) =>
  listTasks(supabase, requiredParam(req, 'projectId')),
)

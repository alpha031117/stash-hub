import { authedRoute } from '@/server/http'
import { listAllProjectRows } from '@/server/queries'

/** id, name, company_id for every project the user can see. */
export const GET = authedRoute(({ supabase }) => listAllProjectRows(supabase))

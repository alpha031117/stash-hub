import { authedRoute } from '@/server/http'
import { listCompanies } from '@/server/queries'

export const GET = authedRoute(({ supabase }) => listCompanies(supabase))

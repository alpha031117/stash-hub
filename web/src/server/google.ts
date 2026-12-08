import 'server-only'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Meeting } from '@/lib/types'

// Port of project-hub/src-tauri/src/google.rs.
// Tokens live in the same folder the desktop app used, so existing
// per-company connections carry over:  %APPDATA%\com.alphachong.stashhub\

const TOKEN_DIR = path.join(
  process.env.APPDATA ?? path.join(homedir(), '.config'),
  'com.alphachong.stashhub',
)

/** Holds the PKCE verifier + state between /api/google/connect and /callback. */
export const OAUTH_COOKIE = 'stashhub_google_oauth'

type StoredTokens = {
  client_id: string
  client_secret: string
  access_token: string
  refresh_token: string
  expires_at: number // unix seconds
}

export function googleClientConfig() {
  const clientId = process.env.GOOGLE_CLIENT_ID
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET
  if (!clientId || !clientSecret) return null
  return { clientId, clientSecret }
}

function tokensPath(companyId: string) {
  // Company ids are UUIDs; refuse anything that could escape the folder.
  if (!/^[0-9a-f-]{36}$/i.test(companyId)) throw new Error('Invalid company id')
  return path.join(TOKEN_DIR, `google_tokens_${companyId}.json`)
}

/** Throws unless the signed-in user can see this company (RLS decides). */
export async function assertCompanyAccess(db: SupabaseClient, companyId: string) {
  const { data, error } = await db.from('companies').select('id').eq('id', companyId).maybeSingle()
  if (error) throw error
  if (!data) throw new Error('Company not found')
}

async function loadTokens(companyId: string): Promise<StoredTokens | null> {
  try {
    return JSON.parse(await readFile(tokensPath(companyId), 'utf8')) as StoredTokens
  } catch {
    return null
  }
}

async function saveTokens(companyId: string, tokens: StoredTokens) {
  await mkdir(TOKEN_DIR, { recursive: true })
  await writeFile(tokensPath(companyId), JSON.stringify(tokens))
}

export async function isConnected(companyId: string) {
  return (await loadTokens(companyId)) !== null
}

export async function disconnect(companyId: string) {
  await rm(tokensPath(companyId), { force: true })
}

export async function exchangeCode(
  companyId: string,
  code: string,
  codeVerifier: string,
  redirectUri: string,
) {
  const cfg = googleClientConfig()
  if (!cfg) throw new Error('GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are not set')

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      code,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code_verifier: codeVerifier,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }),
  })
  const data = await res.json()
  if (data.error) {
    throw new Error(`Token exchange failed: ${data.error} — ${data.error_description ?? ''}`)
  }
  if (!data.refresh_token) {
    throw new Error('No refresh_token — ensure access_type=offline&prompt=consent was set')
  }
  await saveTokens(companyId, {
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: Math.floor(Date.now() / 1000) + (data.expires_in ?? 3600),
  })
}

async function validAccessToken(companyId: string, tokens: StoredTokens) {
  const now = Math.floor(Date.now() / 1000)
  if (tokens.expires_at - now > 60) return tokens.access_token

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      client_id: tokens.client_id,
      client_secret: tokens.client_secret,
      refresh_token: tokens.refresh_token,
      grant_type: 'refresh_token',
    }),
  })
  const data = await res.json()
  if (data.error) throw new Error(`Token refresh failed: ${data.error}`)
  if (!data.access_token) throw new Error('No access_token in refresh response')

  await saveTokens(companyId, {
    ...tokens,
    access_token: data.access_token,
    expires_at: now + (data.expires_in ?? 3600),
  }).catch(() => {})
  return data.access_token as string
}

type GoogleEvent = {
  id?: string
  summary?: string
  start?: { dateTime?: string; date?: string }
  end?: { dateTime?: string; date?: string }
  hangoutLink?: string
  conferenceData?: { entryPoints?: { uri?: string }[] }
}

/** Primary-calendar events for the next 30 days. */
export async function fetchMeetings(companyId: string): Promise<Meeting[]> {
  const tokens = await loadTokens(companyId)
  if (!tokens) throw new Error('Not connected')
  const accessToken = await validAccessToken(companyId, tokens)

  const now = new Date()
  const params = new URLSearchParams({
    timeMin: now.toISOString(),
    timeMax: new Date(now.getTime() + 30 * 24 * 3600 * 1000).toISOString(),
    singleEvents: 'true',
    orderBy: 'startTime',
    maxResults: '50',
  })
  const res = await fetch(
    `https://www.googleapis.com/calendar/v3/calendars/primary/events?${params}`,
    { headers: { Authorization: `Bearer ${accessToken}` }, cache: 'no-store' },
  )
  if (!res.ok) throw new Error(`Calendar API ${res.status}: ${await res.text()}`)

  const items: GoogleEvent[] = (await res.json()).items ?? []
  const meetings: Meeting[] = []
  for (const item of items) {
    if (!item.id) continue
    const start = item.start?.dateTime ?? (item.start?.date ? `${item.start.date}T00:00:00Z` : null)
    const end = item.end?.dateTime ?? (item.end?.date ? `${item.end.date}T00:00:00Z` : null)
    if (!start || !end) continue
    meetings.push({
      id: item.id,
      title: item.summary ?? '(No title)',
      starts_at: start,
      ends_at: end,
      url: item.hangoutLink ?? item.conferenceData?.entryPoints?.[0]?.uri ?? null,
      is_all_day: !item.start?.dateTime,
    })
  }
  return meetings
}

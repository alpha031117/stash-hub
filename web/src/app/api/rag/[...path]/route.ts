import type { NextRequest } from 'next/server'
import { requireUser, UnauthorizedError } from '@/server/supabase'

// Pass-through to the stash-rag FastAPI service (Stash/stash-rag, default
// http://127.0.0.1:8782). Keeps the browser on one origin and behind the app's
// sign-in. Response bodies are streamed, so SSE (/events) and the streaming
// /chat endpoint work unchanged.

const RAG_URL = process.env.RAG_URL ?? 'http://127.0.0.1:8782'

// Only the endpoints the UI uses (see stash-rag/stash-rag/server.py).
const ALLOWED = new Set([
  'GET /healthz',
  'GET /status',
  'GET /projects',
  'GET /events',
  'POST /reindex',
  'POST /sync',
  'POST /update',
  'POST /register',
  'POST /chat',
])

async function forward(req: NextRequest, ctx: RouteContext<'/api/rag/[...path]'>) {
  try {
    await requireUser()
  } catch (e) {
    const status = e instanceof UnauthorizedError ? 401 : 500
    return Response.json({ error: 'Not signed in' }, { status })
  }

  const { path } = await ctx.params
  const target = `/${path.join('/')}`
  if (!ALLOWED.has(`${req.method} ${target}`)) {
    return Response.json({ error: `Not proxied: ${req.method} ${target}` }, { status: 404 })
  }

  let upstream: Response
  try {
    upstream = await fetch(`${RAG_URL}${target}${req.nextUrl.search}`, {
      method: req.method,
      headers: {
        'Content-Type': req.headers.get('content-type') ?? 'application/json',
        Accept: req.headers.get('accept') ?? '*/*',
      },
      body: req.method === 'POST' ? await req.text() : undefined,
      signal: req.signal, // client disconnect closes the upstream stream too
      cache: 'no-store',
    })
  } catch {
    return Response.json(
      { error: `stash-rag is not reachable at ${RAG_URL} — is it running?` },
      { status: 502 },
    )
  }

  const headers = new Headers({
    'Content-Type': upstream.headers.get('content-type') ?? 'application/json',
    'Cache-Control': 'no-cache, no-transform',
  })
  if (upstream.headers.get('content-type')?.includes('text/event-stream')) {
    headers.set('X-Accel-Buffering', 'no')
  }
  return new Response(upstream.body, { status: upstream.status, headers })
}

export const GET = forward
export const POST = forward

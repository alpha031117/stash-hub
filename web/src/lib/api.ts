// Client-side helpers for talking to this app's own Next.js server.
// Reads go through GET route handlers under /api (they can run in parallel);
// writes go through Server Actions (dispatched one at a time by Next.js).

export type ActionResult<T> = { ok: true; data: T } | { ok: false; error: string }

export async function unwrap<T>(result: Promise<ActionResult<T>>): Promise<T> {
  const r = await result
  if (!r.ok) throw new Error(r.error)
  return r.data
}

export async function apiGet<T>(
  path: string,
  params?: Record<string, string | null | undefined>,
): Promise<T> {
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(params ?? {})) {
    if (v != null) qs.set(k, v)
  }
  const url = qs.size ? `${path}?${qs}` : path
  const res = await fetch(url, { cache: 'no-store' })
  const body = await res.json().catch(() => null)
  if (!res.ok) {
    if (res.status === 401 && typeof window !== 'undefined') {
      window.location.href = '/login'
    }
    throw new Error(body?.error ?? `${res.status} ${res.statusText}`)
  }
  return body as T
}

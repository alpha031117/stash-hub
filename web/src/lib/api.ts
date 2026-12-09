// Client-side helpers for the StashHub API (FastAPI, ../api).
// The browser calls same-origin /api/* paths; next.config.ts rewrites them to
// the FastAPI server, so the session cookie is sent automatically.
// Every error response is JSON: { error: string }.

async function request<T>(url: string, init: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: 'no-store', ...init })
  const body = res.status === 204 ? null : await res.json().catch(() => null)
  if (!res.ok) {
    if (res.status === 401 && typeof window !== 'undefined' && !url.startsWith('/api/auth/')) {
      window.location.href = '/login'
    }
    throw new Error(body?.error ?? `${res.status} ${res.statusText}`)
  }
  return body as T
}

export function apiGet<T>(path: string, params?: Record<string, string | null | undefined>) {
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(params ?? {})) {
    if (v != null) qs.set(k, v)
  }
  return request<T>(qs.size ? `${path}?${qs}` : path, { method: 'GET' })
}

export function apiSend<T = unknown>(
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
) {
  return request<T>(path, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

/** Multipart upload (the browser sets the Content-Type boundary itself). */
export function apiUpload<T>(path: string, form: FormData) {
  return request<T>(path, { method: 'POST', body: form })
}

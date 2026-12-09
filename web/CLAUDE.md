@AGENTS.md

# StashHub web (Next.js frontend)

Frontend for StashHub. Next.js 16 App Router, client-rendered pages; **all data
and auth go through the FastAPI backend in `../api`** (PostgreSQL). Runs locally
on this PC (the backend reads `~/.claude`, the Mavis brain and Google tokens
from disk), so it is not meant for hosted deployment.

## Commands

```bash
npm run dev     # http://localhost:3100  (3000 is taken by a Docker container)
npm run build   # also type-checks; fails on cacheComponents prerender issues
npm run lint
```

Backend: `cd ../api && uv run python -m app` (port 8100). See `../api/README.md`.

## Environment (`.env.local`, see `.env.example`)

`API_URL` — FastAPI base URL, default `http://127.0.0.1:8100`. Nothing else:
secrets (Google OAuth, database) live in `../api/.env`.

## Architecture

```
browser ──/api/*──▶ Next.js (rewrite in next.config.ts) ──▶ FastAPI :8100 ──▶ PostgreSQL
```

```
src/
  proxy.ts       Optimistic page guard: no stashhub_session cookie → /login.
                 /api/* is excluded; FastAPI validates the session on every call.
  app/
    (auth)/      login, signup, forgot-password, reset-password (?token=)
    (app)/       signed-in pages; layout = sidebar + <Suspense> + AddToMavisDialog
  lib/api.ts     apiGet / apiSend / apiUpload — errors are { error } JSON; 401 → /login
  lib/auth.ts    signIn / signUp / signOut / requestPasswordReset / resetPassword
  hooks/         React Query hooks over lib/api (reads = queries, writes = mutations)
  views/         page components (NOT src/pages, which Next treats as the Pages Router)
  components/, stores/, lib/types.ts
```

### Rules of the road

- No server code in this app: no route handlers, no Server Actions, no DB
  client. New endpoints go in `../api`, then a hook here.
- Call the API only through same-origin `/api/...` paths (lib/api), never the
  FastAPI port directly — the cookie and the rewrite depend on it.
- `cacheComponents` is on: client hooks that read request data
  (`useSearchParams`, `usePathname` on dynamic routes) must be under Suspense.
- Recently visited routes stay mounted (React `<Activity>`), so component
  state survives navigation.
- Notes and Standup content stay in localStorage (zustand persist), as before.

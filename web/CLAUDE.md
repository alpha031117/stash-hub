@AGENTS.md

# StashHub web (Next.js)

Web version of StashHub — the migration target for the Tauri desktop app in
`../project-hub`. Next.js 16 App Router, full-stack: the browser never talks to
Supabase directly. Runs **locally on this PC** (it reads `~/.claude`, the Mavis
brain and Google tokens from disk), so it is not meant for hosted deployment.

## Commands

```bash
npm run dev     # http://localhost:3100  (3000 is taken by a Docker container)
npm run build   # also type-checks; fails on cacheComponents prerender issues
npm run lint
```

Database: run `npm run db:start` in `../project-hub` (Docker). Migrations live in
`../project-hub/supabase/migrations` and are shared by both apps.

## Environment (`.env.local`, server-only — see `.env.example`)

`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
`RAG_URL`. No `NEXT_PUBLIC_*` variables: nothing is exposed to the browser.
Google OAuth redirect URI: `http://localhost:3100/api/google/callback`.

## Architecture

```
src/
  proxy.ts            Refreshes the Supabase session cookie; redirects signed-out users to /login
  app/
    (auth)/           login, signup, forgot-password, reset-password
    (app)/            signed-in pages; layout = sidebar + <Suspense> + AddToMavisDialog
    auth/callback/    exchanges Supabase email-link ?code= for a session cookie
    api/              GET route handlers (reads) — all wrapped in authedRoute()
      rag/[...path]/  streaming pass-through to the stash-rag FastAPI service (SSE ok)
  server/             server-only code
    supabase.ts       cookie-bound client, requireUser()
    http.ts           authedRoute() / requiredParam()
    action.ts         runAction() → ActionResult (Next redacts thrown errors in prod)
    queries.ts        read queries used by the /api routes
    actions/          'use server' mutations (data.ts, auth.ts, google.ts)
    google.ts         port of google.rs — tokens in %APPDATA%\com.alphachong.stashhub\
    claude-code*.ts   port of claude_code.rs — reads ~/.claude + Mavis brain
  hooks/              React Query hooks: reads via apiGet('/api/…'), writes via unwrap(action())
  views/              page components (ported from project-hub/src/pages; NOT src/pages,
                      which Next would treat as the Pages Router)
  components/, stores/, lib/   as in project-hub
```

### Rules of the road

- **Reads → route handlers, writes → Server Actions.** Next dispatches Server
  Actions one at a time per client, so never use them for parallel reads.
- Every server call runs as the signed-in user via the cookie session, so the
  RLS policies remain the real access control. Don't introduce a service-role key.
- Server Actions return `ActionResult`; clients call `unwrap(action(...))`.
- `cacheComponents` is on: signed-in pages are a static shell (sidebar) with
  content streamed inside `<Suspense>`. Client hooks that read request data
  (`useSearchParams`, `usePathname` on dynamic routes) must be under Suspense.
- Recently visited routes stay mounted (React `<Activity>`), so component
  state survives navigation.
- Notes and Standup content stay in localStorage (zustand persist), as before.

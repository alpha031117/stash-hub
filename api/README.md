# StashHub API (FastAPI + PostgreSQL)

Backend for the Next.js frontend in `../web`. The browser never calls this
server directly: Next.js rewrites `/api/*` to `http://127.0.0.1:8100`, so both
share one origin and the session cookie.

## First-time setup

1. Create the database role and database (once), as the `postgres` superuser:
   ```powershell
   & "C:\Program Files\PostgreSQL\18\bin\psql.exe" -U postgres -h localhost -f .local\create_db.sql
   ```
   (`.local/create_db.sql` holds the generated password that matches `.env`;
   `scripts/create_db.example.sql` is the template.)
2. `cp .env.example .env` and fill it in (already done on this PC).
3. `uv sync`

## Run

```bash
uv run python -m app            # http://127.0.0.1:8100, docs at /api/docs
uv run python -m app --reload   # auto-reload while editing
```

Migrations in `migrations/*.sql` are applied automatically at startup (or run
`uv run python -m app.migrate`). Add a new numbered file for every schema change;
never edit an applied one.

## Test

Tests need a **throwaway** database (it is truncated):

```bash
docker run -d --name stashhub-testdb -e POSTGRES_USER=stashhub -e POSTGRES_PASSWORD=testonly \
  -e POSTGRES_DB=stashhub -p 127.0.0.1:5434:5432 postgres:16-alpine
TEST_DATABASE_URL=postgresql://stashhub:testonly@127.0.0.1:5434/stashhub uv run pytest
```

## Layout

```
app/
  main.py          FastAPI app: lifespan (migrate, open pool), routers, error handlers
  config.py        settings from env / .env
  db.py            psycopg async connection pool + fetch helpers
  loop.py          SelectorEventLoop (psycopg async can't use Windows' Proactor loop)
  auth.py          users, bcrypt, cookie sessions, /api/auth/*, /api/me, CurrentUser dependency
  errors.py        every error → {"error": "..."} (what the frontend reads)
  migrate.py       applies migrations/*.sql once each
  claude_code.py   reader for ~/.claude + the Mavis brain (sync file I/O)
  routers/
    data.py        companies, projects, tasks, tags — access scoped in SQL
    google.py      Google Calendar OAuth (PKCE) + meetings
    claude_code.py Claude Code endpoints (plain `def` → threadpool)
    notes.py       note image upload/serve (local disk)
    rag.py         streaming pass-through to stash-rag (:8782)
migrations/        plain SQL, applied in order
tests/             pytest against a real Postgres
```

## Design notes

- **Access control lives in the SQL.** Every query is scoped to the user's
  company memberships (`... in (select company_id from company_members where
  user_id = %(uid)s)`), replacing Supabase RLS. Rows you can't see return 404,
  never 403, so ids can't be probed. `tests/test_data.py` checks each endpoint
  against a second user.
- **Sessions, not JWTs.** A random token in an httpOnly SameSite=Lax cookie; the
  DB stores its SHA-256. Revocable (sign-out, password reset signs out everywhere).
- **Blocking work off the event loop:** bcrypt runs in the threadpool; the
  Claude Code reader uses plain `def` endpoints.
- **Password reset** has no mail server locally: the link is logged by the API.

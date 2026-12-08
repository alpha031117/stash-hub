# StashHub — web

Next.js version of StashHub (projects, kanban, stand-ups, notes, Google Calendar,
Claude Code memory and the Stasher RAG chat). Runs locally on this PC.

## Run it

1. Start Docker Desktop, then the local database: `cd ../project-hub && npm run db:start`
2. `cp .env.example .env.local` and fill in the keys (`npx supabase status` in `../project-hub` prints the anon key)
3. `npm install && npm run dev` → http://localhost:3100
4. Optional, for the Stasher chat: start the stash-rag FastAPI service (`../stash-rag`) on port 8782

See [CLAUDE.md](CLAUDE.md) for the architecture.

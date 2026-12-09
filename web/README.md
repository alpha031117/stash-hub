# StashHub — web

Next.js frontend for StashHub (projects, kanban, stand-ups, notes, Google
Calendar, Claude Code memory and the Stasher RAG chat). The backend is the
FastAPI service in `../api`, backed by PostgreSQL. Runs locally on this PC.

## Run it

1. Backend: `cd ../api && uv run python -m app` (first time: see `../api/README.md`)
2. `cp .env.example .env.local` (defaults are fine)
3. `npm install && npm run dev` → http://localhost:3100
4. Optional, for the Stasher chat: start the stash-rag service (`../stash-rag`) on port 8782

See [CLAUDE.md](CLAUDE.md) for the architecture.

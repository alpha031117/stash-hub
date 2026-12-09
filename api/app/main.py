"""StashHub API — FastAPI backend for the Next.js frontend in ../web.

Run:  uv run uvicorn app.main:app --port 8100 --reload
The browser never calls this server directly: Next.js rewrites /api/* here, so
both share one origin (localhost:3100) and the session cookie just works.
"""

import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from starlette.concurrency import run_in_threadpool

from app import auth, errors
from app.db import pool
from app.migrate import migrate
from app.routers import claude_code, data, google, notes, rag

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
log = logging.getLogger("stashhub")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    applied = await run_in_threadpool(migrate)
    if applied:
        log.info("Applied migrations: %s", ", ".join(applied))
    await pool.open(wait=True)
    yield
    await pool.close()
    await rag.client.aclose()
    await google._http.aclose()


app = FastAPI(
    title="StashHub API",
    lifespan=lifespan,
    docs_url="/api/docs",
    openapi_url="/api/openapi.json",
    redoc_url=None,
)
errors.install(app)

for router in (auth.router, data.router, google.router, claude_code.router, notes.router, rag.router):
    app.include_router(router)


@app.get("/api/health")
async def health():
    return {"ok": True}

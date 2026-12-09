"""PostgreSQL access: one async connection pool for the whole app.

Each request borrows a connection with `async with connection() as conn:`.
Leaving the block commits; an exception rolls back. All SQL is parameterised
(%s placeholders), never built from user input with string formatting.
"""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from psycopg import AsyncConnection
from psycopg.rows import dict_row
from psycopg_pool import AsyncConnectionPool

from app.config import settings

pool = AsyncConnectionPool(
    settings.database_url,
    min_size=1,
    max_size=10,
    open=False,  # opened in the FastAPI lifespan
    kwargs={"row_factory": dict_row},
)


@asynccontextmanager
async def connection() -> AsyncIterator[AsyncConnection[dict[str, Any]]]:
    async with pool.connection() as conn:
        yield conn


async def fetch_all(sql: Any, params: Any = None) -> list[dict[str, Any]]:
    async with connection() as conn:
        cur = await conn.execute(sql, params)
        return await cur.fetchall()


async def fetch_one(sql: Any, params: Any = None) -> dict[str, Any] | None:
    async with connection() as conn:
        cur = await conn.execute(sql, params)
        return await cur.fetchone()

"""Tests run against a real PostgreSQL database named by TEST_DATABASE_URL.

    TEST_DATABASE_URL=postgresql://... uv run pytest

The database is wiped (tables truncated) before the session — never point this
at a database whose data you want to keep.
"""

import os
import tempfile

import pytest

TEST_DB = os.environ.get("TEST_DATABASE_URL")
if not TEST_DB:
    pytest.exit("Set TEST_DATABASE_URL to a throwaway database to run the tests", returncode=1)
os.environ["DATABASE_URL"] = TEST_DB
os.environ["UPLOAD_DIR"] = tempfile.mkdtemp(prefix="stashhub-test-uploads-")

import httpx  # noqa: E402
import psycopg  # noqa: E402

from app.db import pool  # noqa: E402
from app.main import app  # noqa: E402
from app.loop import selector_loop  # noqa: E402
from app.migrate import migrate  # noqa: E402


def pytest_asyncio_loop_factories(config, item):
    # psycopg async needs a selector loop on Windows (see app/loop.py).
    return {"selector": selector_loop}


@pytest.fixture(scope="session", autouse=True)
async def database():
    migrate(TEST_DB)
    with psycopg.connect(TEST_DB, autocommit=True) as conn:
        conn.execute("truncate users, companies, password_resets, sessions cascade")
    await pool.open(wait=True)
    yield
    await pool.close()


def _app_client() -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


async def _signed_up(client: httpx.AsyncClient, name: str) -> httpx.AsyncClient:
    email = f"{name}-{os.urandom(4).hex()}@example.test"
    res = await client.post("/api/auth/signup", json={"email": email, "password": "password123"})
    assert res.status_code == 200, res.text
    return client


@pytest.fixture
async def alice():
    async with _app_client() as c:
        yield await _signed_up(c, "alice")


@pytest.fixture
async def bob():
    async with _app_client() as c:
        yield await _signed_up(c, "bob")


@pytest.fixture
def anon():
    return _app_client()

"""Apply api/migrations/*.sql in filename order, once each.

    uv run python -m app.migrate

Applied versions are recorded in schema_migrations. Each file runs in its own
transaction; an advisory lock stops two processes migrating at once.
"""

import sys

import psycopg

from app.config import API_ROOT, settings

MIGRATIONS_DIR = API_ROOT / "migrations"
LOCK_ID = 7_412_093  # arbitrary, app-wide


def migrate(database_url: str = settings.database_url) -> list[str]:
    applied: list[str] = []
    with psycopg.connect(database_url, autocommit=True) as conn:
        conn.execute("select pg_advisory_lock(%s)", (LOCK_ID,))
        try:
            conn.execute(
                "create table if not exists schema_migrations ("
                " version text primary key,"
                " applied_at timestamptz not null default now())"
            )
            done = {r[0] for r in conn.execute("select version from schema_migrations")}
            for path in sorted(MIGRATIONS_DIR.glob("*.sql")):
                if path.stem in done:
                    continue
                with conn.transaction():
                    conn.execute(path.read_text(encoding="utf-8"))
                    conn.execute(
                        "insert into schema_migrations (version) values (%s)", (path.stem,)
                    )
                applied.append(path.stem)
        finally:
            conn.execute("select pg_advisory_unlock(%s)", (LOCK_ID,))
    return applied


if __name__ == "__main__":
    names = migrate()
    print(f"applied: {', '.join(names)}" if names else "already up to date")
    sys.exit(0)

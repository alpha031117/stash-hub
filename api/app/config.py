"""Settings, read once from the environment (api/.env is loaded in development)."""

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

API_ROOT = Path(__file__).resolve().parent.parent
load_dotenv(API_ROOT / ".env")


@dataclass(frozen=True)
class Settings:
    database_url: str
    # Where the browser reaches the app (the Next.js frontend). Used for OAuth
    # redirect URIs and password-reset links, because requests arrive here via
    # the Next.js rewrite and the Host header is not the public one.
    public_url: str
    google_client_id: str | None
    google_client_secret: str | None
    rag_url: str
    upload_dir: Path
    # Secure cookies need HTTPS; off for http://localhost.
    cookie_secure: bool


def _settings() -> Settings:
    database_url = os.environ.get("DATABASE_URL")
    if not database_url:
        raise RuntimeError("DATABASE_URL is not set (see api/.env.example)")
    return Settings(
        database_url=database_url,
        public_url=os.environ.get("PUBLIC_URL", "http://localhost:3100").rstrip("/"),
        google_client_id=os.environ.get("GOOGLE_CLIENT_ID") or None,
        google_client_secret=os.environ.get("GOOGLE_CLIENT_SECRET") or None,
        rag_url=os.environ.get("RAG_URL", "http://127.0.0.1:8782").rstrip("/"),
        upload_dir=Path(os.environ.get("UPLOAD_DIR") or API_ROOT / "data" / "uploads"),
        cookie_secure=os.environ.get("COOKIE_SECURE", "false").lower() == "true",
    )


settings = _settings()

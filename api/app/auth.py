"""Email + password auth with server-side sessions.

* Passwords: bcrypt (compatible with Supabase's auth.users hashes, so users can
  be imported with their existing passwords).
* Sessions: a random token in an httpOnly, SameSite=Lax cookie. The database
  stores only its SHA-256, so sessions can be listed and revoked (sign out,
  password reset) — unlike a stateless JWT.
* bcrypt is deliberately slow CPU work, so it runs in the threadpool and never
  blocks the event loop.
"""

import hashlib
import logging
import secrets
from dataclasses import dataclass
from datetime import timedelta
from typing import Annotated
from uuid import UUID

import bcrypt
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool

from app.config import settings
from app.db import connection, fetch_one

log = logging.getLogger("stashhub")

SESSION_COOKIE = "stashhub_session"
SESSION_TTL = timedelta(days=30)
RESET_TTL = timedelta(hours=1)
MIN_PASSWORD = 6  # same default as Supabase

# Compared against when the email is unknown, so a failed sign-in takes the same
# time whether or not the account exists (no user enumeration by timing).
_DUMMY_HASH = bcrypt.hashpw(b"not-a-real-password", bcrypt.gensalt()).decode()


@dataclass(frozen=True)
class User:
    id: UUID
    email: str


# ── Helpers ──────────────────────────────────────────────────────────────────


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _normalise_email(email: str) -> str:
    email = email.strip().lower()
    if "@" not in email or len(email) > 254:
        raise HTTPException(400, "Enter a valid email address")
    return email


def _check_password(password: str) -> bytes:
    raw = password.encode()
    if len(password) < MIN_PASSWORD:
        raise HTTPException(400, f"Password must be at least {MIN_PASSWORD} characters")
    if len(raw) > 72:  # bcrypt only uses the first 72 bytes
        raise HTTPException(400, "Password must be at most 72 bytes")
    return raw


async def hash_password(password: str) -> str:
    raw = _check_password(password)
    hashed = await run_in_threadpool(bcrypt.hashpw, raw, bcrypt.gensalt())
    return hashed.decode()


async def verify_password(password: str, password_hash: str) -> bool:
    return await run_in_threadpool(bcrypt.checkpw, password.encode()[:72], password_hash.encode())


async def _start_session(conn, user_id: UUID, response: Response) -> None:
    token = secrets.token_urlsafe(32)
    await conn.execute(
        "insert into sessions (token_hash, user_id, expires_at) values (%s, %s, now() + %s)",
        (_token_hash(token), user_id, SESSION_TTL),
    )
    response.set_cookie(
        SESSION_COOKIE,
        token,
        max_age=int(SESSION_TTL.total_seconds()),
        httponly=True,
        samesite="lax",
        secure=settings.cookie_secure,
        path="/",
    )


# ── Dependency ───────────────────────────────────────────────────────────────


async def current_user(request: Request) -> User:
    token = request.cookies.get(SESSION_COOKIE)
    if not token:
        raise HTTPException(401, "Not signed in")
    row = await fetch_one(
        "select u.id, u.email from sessions s join users u on u.id = s.user_id"
        " where s.token_hash = %s and s.expires_at > now()",
        (_token_hash(token),),
    )
    if not row:
        raise HTTPException(401, "Session expired, sign in again")
    return User(id=row["id"], email=row["email"])


CurrentUser = Annotated[User, Depends(current_user)]


# ── Routes ───────────────────────────────────────────────────────────────────

router = APIRouter(prefix="/api")


class Credentials(BaseModel):
    email: str
    password: str


class EmailBody(BaseModel):
    email: str


class ResetBody(BaseModel):
    token: str
    password: str


class PasswordBody(BaseModel):
    password: str


@router.get("/me")
async def me(user: CurrentUser):
    return {"id": user.id, "email": user.email}


@router.post("/auth/signin")
async def sign_in(body: Credentials, response: Response):
    email = _normalise_email(body.email)
    row = await fetch_one("select id, password_hash from users where lower(email) = %s", (email,))
    ok = await verify_password(body.password, row["password_hash"] if row else _DUMMY_HASH)
    if not row or not ok:
        raise HTTPException(400, "Invalid login credentials")
    async with connection() as conn:
        await _start_session(conn, row["id"], response)
    return {"ok": True}


@router.post("/auth/signup")
async def sign_up(body: Credentials, response: Response):
    email = _normalise_email(body.email)
    password_hash = await hash_password(body.password)
    async with connection() as conn:
        cur = await conn.execute(
            "insert into users (email, password_hash) values (%s, %s)"
            " on conflict do nothing returning id",
            (email, password_hash),
        )
        row = await cur.fetchone()
        if not row:
            raise HTTPException(400, "An account with this email already exists")
        await _start_session(conn, row["id"], response)
    # No email confirmation step on a local install.
    return {"needsConfirmation": False}


@router.post("/auth/signout")
async def sign_out(request: Request, response: Response):
    token = request.cookies.get(SESSION_COOKIE)
    if token:
        async with connection() as conn:
            await conn.execute("delete from sessions where token_hash = %s", (_token_hash(token),))
    response.delete_cookie(SESSION_COOKIE, path="/")
    return {"ok": True}


@router.post("/auth/forgot-password")
async def forgot_password(body: EmailBody):
    """Always answers ok, so the endpoint can't be used to probe for accounts.

    There is no mail server on a local install: the reset link is written to the
    API's log instead.
    """
    email = _normalise_email(body.email)
    row = await fetch_one("select id from users where lower(email) = %s", (email,))
    if row:
        token = secrets.token_urlsafe(32)
        async with connection() as conn:
            await conn.execute(
                "insert into password_resets (token_hash, user_id, expires_at)"
                " values (%s, %s, now() + %s)",
                (_token_hash(token), row["id"], RESET_TTL),
            )
        log.warning("Password reset link (valid 1h): %s/reset-password?token=%s", settings.public_url, token)
    return {"ok": True}


@router.post("/auth/reset-password")
async def reset_password(body: ResetBody, response: Response):
    password_hash = await hash_password(body.password)
    async with connection() as conn:
        cur = await conn.execute(
            "update password_resets set used_at = now()"
            " where token_hash = %s and used_at is null and expires_at > now()"
            " returning user_id",
            (_token_hash(body.token),),
        )
        row = await cur.fetchone()
        if not row:
            raise HTTPException(400, "This reset link is invalid or has expired")
        user_id = row["user_id"]
        await conn.execute("update users set password_hash = %s where id = %s", (password_hash, user_id))
        # Sign out everywhere, then sign in here with the new password.
        await conn.execute("delete from sessions where user_id = %s", (user_id,))
        await _start_session(conn, user_id, response)
    return {"ok": True}


@router.post("/auth/password")
async def change_password(body: PasswordBody, user: CurrentUser, request: Request):
    """Change the password while signed in; other sessions are signed out."""
    password_hash = await hash_password(body.password)
    current = _token_hash(request.cookies.get(SESSION_COOKIE, ""))
    async with connection() as conn:
        await conn.execute("update users set password_hash = %s where id = %s", (password_hash, user.id))
        await conn.execute(
            "delete from sessions where user_id = %s and token_hash <> %s", (user.id, current)
        )
    return {"ok": True}

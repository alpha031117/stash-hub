"""Google Calendar (read-only) per company — port of the Next.js server/google.ts.

Tokens live in the same folder the desktop app used, so existing per-company
connections carry over:  %APPDATA%\\com.alphachong.stashhub\\google_tokens_<company>.json
"""

import base64
import hashlib
import json
import os
import re
import secrets
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from urllib.parse import urlencode
from uuid import UUID

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import RedirectResponse

from app.auth import CurrentUser, current_user
from app.config import settings
from app.db import fetch_one

router = APIRouter(prefix="/api/google")

TOKEN_DIR = Path(os.environ.get("APPDATA") or Path.home() / ".config") / "com.alphachong.stashhub"
OAUTH_COOKIE = "stashhub_google_oauth"
REDIRECT_URI = f"{settings.public_url}/api/google/callback"
SETTINGS_URL = f"{settings.public_url}/settings"
TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token"

_http = httpx.AsyncClient(timeout=20)


# ── Token storage ────────────────────────────────────────────────────────────


def _tokens_path(company_id: str) -> Path:
    # Company ids are UUIDs; refuse anything that could escape the folder.
    if not re.fullmatch(r"[0-9a-fA-F-]{36}", company_id):
        raise HTTPException(400, "Invalid company id")
    return TOKEN_DIR / f"google_tokens_{company_id}.json"


def _load_tokens(company_id: str) -> dict | None:
    try:
        return json.loads(_tokens_path(company_id).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _save_tokens(company_id: str, tokens: dict) -> None:
    TOKEN_DIR.mkdir(parents=True, exist_ok=True)
    _tokens_path(company_id).write_text(json.dumps(tokens), encoding="utf-8")


def _client_config() -> tuple[str, str]:
    if not settings.google_client_id or not settings.google_client_secret:
        raise HTTPException(400, "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set in api/.env")
    return settings.google_client_id, settings.google_client_secret


async def _assert_company_access(user_id: UUID, company_id: UUID) -> None:
    row = await fetch_one(
        "select 1 from company_members where company_id = %s and user_id = %s",
        (company_id, user_id),
    )
    if not row:
        raise HTTPException(404, "Company not found")


async def _valid_access_token(company_id: str, tokens: dict) -> str:
    now = int(time.time())
    if tokens["expires_at"] - now > 60:
        return tokens["access_token"]
    res = await _http.post(
        TOKEN_ENDPOINT,
        data={
            "client_id": tokens["client_id"],
            "client_secret": tokens["client_secret"],
            "refresh_token": tokens["refresh_token"],
            "grant_type": "refresh_token",
        },
    )
    data = res.json()
    if data.get("error"):
        raise HTTPException(502, f"Token refresh failed: {data['error']}")
    if not data.get("access_token"):
        raise HTTPException(502, "No access_token in refresh response")
    try:
        _save_tokens(
            company_id,
            {**tokens, "access_token": data["access_token"], "expires_at": now + data.get("expires_in", 3600)},
        )
    except OSError:
        pass
    return data["access_token"]


# ── Routes ───────────────────────────────────────────────────────────────────


@router.get("/config")
async def config(_user: CurrentUser):
    """Whether GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are configured."""
    return {"configured": bool(settings.google_client_id and settings.google_client_secret)}


@router.get("/status")
async def status(companyId: UUID, user: CurrentUser):
    await _assert_company_access(user.id, companyId)
    return _load_tokens(str(companyId)) is not None


@router.delete("/connection")
async def disconnect(companyId: UUID, user: CurrentUser):
    await _assert_company_access(user.id, companyId)
    _tokens_path(str(companyId)).unlink(missing_ok=True)
    return {"ok": True}


@router.get("/meetings")
async def meetings(companyId: UUID, user: CurrentUser):
    """Primary-calendar events for the next 30 days."""
    await _assert_company_access(user.id, companyId)
    company_id = str(companyId)
    tokens = _load_tokens(company_id)
    if not tokens:
        raise HTTPException(400, "Not connected")
    access_token = await _valid_access_token(company_id, tokens)

    now = datetime.now(UTC)
    res = await _http.get(
        "https://www.googleapis.com/calendar/v3/calendars/primary/events",
        params={
            "timeMin": now.isoformat().replace("+00:00", "Z"),
            "timeMax": (now + timedelta(days=30)).isoformat().replace("+00:00", "Z"),
            "singleEvents": "true",
            "orderBy": "startTime",
            "maxResults": "50",
        },
        headers={"Authorization": f"Bearer {access_token}"},
    )
    if res.status_code != 200:
        raise HTTPException(502, f"Calendar API {res.status_code}: {res.text}")

    result = []
    for item in res.json().get("items", []):
        if not item.get("id"):
            continue
        start_obj, end_obj = item.get("start") or {}, item.get("end") or {}
        start = start_obj.get("dateTime") or (f"{start_obj['date']}T00:00:00Z" if start_obj.get("date") else None)
        end = end_obj.get("dateTime") or (f"{end_obj['date']}T00:00:00Z" if end_obj.get("date") else None)
        if not start or not end:
            continue
        entry_points = (item.get("conferenceData") or {}).get("entryPoints") or [{}]
        result.append(
            {
                "id": item["id"],
                "title": item.get("summary") or "(No title)",
                "starts_at": start,
                "ends_at": end,
                "url": item.get("hangoutLink") or entry_points[0].get("uri"),
                "is_all_day": not start_obj.get("dateTime"),
            }
        )
    return result


def _settings_redirect(**params: str) -> RedirectResponse:
    return RedirectResponse(f"{SETTINGS_URL}?{urlencode(params)}", status_code=302)


@router.get("/connect")
async def connect(request: Request, companyId: UUID | None = None):
    """Start the OAuth (PKCE) flow for one company.

    A browser navigation, not a fetch: errors come back as ?google_error= on /settings.
    """
    try:
        user = await current_user(request)
        if companyId is None:
            raise HTTPException(400, "Select a company first")
        await _assert_company_access(user.id, companyId)
        client_id, _ = _client_config()
    except HTTPException as e:
        return _settings_redirect(google_error=str(e.detail))

    verifier = secrets.token_urlsafe(32)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    state = secrets.token_urlsafe(16)
    query = urlencode(
        {
            "client_id": client_id,
            "redirect_uri": REDIRECT_URI,
            "response_type": "code",
            "scope": "https://www.googleapis.com/auth/calendar.readonly",
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "access_type": "offline",
            "prompt": "consent",
            "state": state,
        }
    )
    response = RedirectResponse(f"https://accounts.google.com/o/oauth2/v2/auth?{query}", status_code=302)
    response.set_cookie(
        OAUTH_COOKIE,
        json.dumps({"state": state, "verifier": verifier, "companyId": str(companyId)}),
        max_age=600,
        httponly=True,
        samesite="lax",
        secure=settings.cookie_secure,
        path="/api/google",
    )
    return response


@router.get("/callback")
async def callback(request: Request):
    """Google redirects here after consent: exchange the code and save tokens."""
    params = request.query_params
    try:
        user = await current_user(request)
        if params.get("error"):
            raise HTTPException(400, f"Google denied access: {params['error']}")
        raw = request.cookies.get(OAUTH_COOKIE)
        if not raw:
            raise HTTPException(400, "OAuth session expired — try connecting again")
        pending = json.loads(raw)
        if not secrets.compare_digest(params.get("state", ""), pending["state"]):
            raise HTTPException(400, "OAuth state mismatch — try again")
        code = params.get("code")
        if not code:
            raise HTTPException(400, "No authorization code received")

        company_id = pending["companyId"]
        await _assert_company_access(user.id, UUID(company_id))
        client_id, client_secret = _client_config()
        res = await _http.post(
            TOKEN_ENDPOINT,
            data={
                "code": code,
                "client_id": client_id,
                "client_secret": client_secret,
                "code_verifier": pending["verifier"],
                "redirect_uri": REDIRECT_URI,
                "grant_type": "authorization_code",
            },
        )
        data = res.json()
        if data.get("error"):
            raise HTTPException(400, f"Token exchange failed: {data['error']} — {data.get('error_description', '')}")
        if not data.get("refresh_token"):
            raise HTTPException(400, "No refresh_token — ensure access_type=offline&prompt=consent was set")
        _save_tokens(
            company_id,
            {
                "client_id": client_id,
                "client_secret": client_secret,
                "access_token": data["access_token"],
                "refresh_token": data["refresh_token"],
                "expires_at": int(time.time()) + data.get("expires_in", 3600),
            },
        )
        response = _settings_redirect(google="connected")
    except HTTPException as e:
        response = _settings_redirect(google_error=str(e.detail))
    except (ValueError, KeyError):
        response = _settings_redirect(google_error="OAuth session invalid — try connecting again")
    response.delete_cookie(OAUTH_COOKIE, path="/api/google")
    return response

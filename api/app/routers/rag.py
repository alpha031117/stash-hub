"""Streaming pass-through to the stash-rag FastAPI service (default :8782).

Keeps the browser on one origin and behind the app's sign-in. Bodies are
streamed chunk by chunk, so SSE (/events) and the streaming /chat endpoint work
unchanged; when the browser disconnects, the upstream request is closed too.
"""

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse

from app.auth import CurrentUser
from app.config import settings

router = APIRouter(prefix="/api/rag")

# Only the endpoints the UI uses (see stash-rag/stash-rag/server.py).
ALLOWED = {
    "GET /healthz",
    "GET /status",
    "GET /projects",
    "GET /events",
    "POST /reindex",
    "POST /sync",
    "POST /update",
    "POST /register",
    "POST /chat",
}

# No read timeout: chat answers and the event stream stay open for minutes.
client = httpx.AsyncClient(timeout=httpx.Timeout(10.0, read=None))


async def forward(path: str, request: Request, _user: CurrentUser):
    target = f"/{path}"
    if f"{request.method} {target}" not in ALLOWED:
        raise HTTPException(404, f"Not proxied: {request.method} {target}")

    upstream_request = client.build_request(
        request.method,
        f"{settings.rag_url}{target}",
        params=request.query_params,
        content=await request.body() if request.method == "POST" else None,
        headers={
            "Content-Type": request.headers.get("content-type", "application/json"),
            "Accept": request.headers.get("accept", "*/*"),
        },
    )
    try:
        upstream = await client.send(upstream_request, stream=True)
    except httpx.TransportError:
        raise HTTPException(502, f"stash-rag is not reachable at {settings.rag_url} — is it running?")

    async def relay():
        try:
            async for chunk in upstream.aiter_raw():
                yield chunk
        finally:
            await upstream.aclose()

    content_type = upstream.headers.get("content-type", "application/json")
    headers = {"Cache-Control": "no-cache, no-transform"}
    if "text/event-stream" in content_type:
        headers["X-Accel-Buffering"] = "no"
    return StreamingResponse(
        relay(), status_code=upstream.status_code, media_type=content_type, headers=headers
    )


router.add_api_route("/{path:path}", forward, methods=["GET"], operation_id="rag_get")
router.add_api_route("/{path:path}", forward, methods=["POST"], operation_id="rag_post")

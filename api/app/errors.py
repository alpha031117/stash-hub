"""Uniform JSON errors: every failure is {"error": "<message>"}.

The frontend's apiGet/apiSend read `error` from the body, as they did with the
Next.js route handlers.
"""

import logging

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from psycopg import errors as pg

from app.auth import SESSION_COOKIE

log = logging.getLogger("stashhub")


def _json(status: int, message: str) -> JSONResponse:
    return JSONResponse({"error": message}, status_code=status)


def install(app: FastAPI) -> None:
    @app.exception_handler(HTTPException)
    async def http_error(req: Request, exc: HTTPException):
        res = _json(exc.status_code, str(exc.detail))
        # A 401 means the session cookie is missing or dead. Drop a dead one, or
        # proxy.ts (which only checks that the cookie exists) keeps bouncing
        # /login back to /dashboard, which 401s again: a reload loop.
        if exc.status_code == 401 and SESSION_COOKIE in req.cookies:
            res.delete_cookie(SESSION_COOKIE, path="/")
        return res

    @app.exception_handler(RequestValidationError)
    async def validation_error(_req: Request, exc: RequestValidationError):
        first = exc.errors()[0] if exc.errors() else {}
        where = ".".join(str(p) for p in first.get("loc", ()) if p not in ("body", "query"))
        msg = first.get("msg", "Invalid request")
        return _json(400, f"{where}: {msg}" if where else msg)

    @app.exception_handler(pg.UniqueViolation)
    async def unique_violation(_req: Request, _exc: pg.UniqueViolation):
        return _json(409, "That already exists")

    @app.exception_handler(pg.IntegrityError)
    async def integrity_error(_req: Request, exc: pg.IntegrityError):
        return _json(400, f"Invalid data: {exc.diag.message_primary or 'constraint failed'}")

    @app.exception_handler(pg.DataError)
    async def data_error(_req: Request, exc: pg.DataError):
        return _json(400, f"Invalid value: {exc.diag.message_primary or 'bad input'}")

    @app.exception_handler(Exception)
    async def unexpected(_req: Request, exc: Exception):
        log.exception("Unhandled error", exc_info=exc)
        return _json(500, "Internal server error")

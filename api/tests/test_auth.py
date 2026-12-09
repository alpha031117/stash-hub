import logging
import re


async def test_signup_signin_signout(anon):
    async with anon as c:
        assert (await c.get("/api/me")).status_code == 401

        r = await c.post("/api/auth/signup", json={"email": "Carol@Example.test", "password": "password123"})
        assert r.json() == {"needsConfirmation": False}
        cookie = r.headers["set-cookie"].lower()
        assert "httponly" in cookie and "samesite=lax" in cookie
        assert (await c.get("/api/me")).json()["email"] == "carol@example.test"

        await c.post("/api/auth/signout")
        assert (await c.get("/api/me")).status_code == 401

        bad = await c.post("/api/auth/signin", json={"email": "carol@example.test", "password": "nope-nope"})
        assert bad.status_code == 400
        ok = await c.post("/api/auth/signin", json={"email": "CAROL@example.test", "password": "password123"})
        assert ok.status_code == 200
        assert (await c.get("/api/me")).status_code == 200


async def test_duplicate_email_and_weak_password(anon):
    async with anon as c:
        await c.post("/api/auth/signup", json={"email": "dave@example.test", "password": "password123"})
        dup = await c.post("/api/auth/signup", json={"email": "DAVE@example.test", "password": "password123"})
        assert dup.status_code == 400
        weak = await c.post("/api/auth/signup", json={"email": "erin@example.test", "password": "123"})
        assert weak.status_code == 400 and "at least" in weak.json()["error"]


async def test_unknown_email_is_rejected_like_a_wrong_password(anon):
    async with anon as c:
        r = await c.post("/api/auth/signin", json={"email": "nobody@example.test", "password": "password123"})
        assert r.status_code == 400 and r.json()["error"] == "Invalid login credentials"


async def test_password_reset_flow(anon, caplog):
    async with anon as c:
        await c.post("/api/auth/signup", json={"email": "frank@example.test", "password": "password123"})
        old_cookie = c.cookies.get("stashhub_session")

        with caplog.at_level(logging.WARNING, logger="stashhub"):
            assert (await c.post("/api/auth/forgot-password", json={"email": "frank@example.test"})).status_code == 200
        token = re.search(r"token=(\S+)", caplog.text).group(1)

        # Unknown emails get the same answer.
        assert (await c.post("/api/auth/forgot-password", json={"email": "ghost@example.test"})).status_code == 200

        r = await c.post("/api/auth/reset-password", json={"token": token, "password": "newpass456"})
        assert r.status_code == 200
        # The token is single-use, and the old session was revoked.
        again = await c.post("/api/auth/reset-password", json={"token": token, "password": "other789"})
        assert again.status_code == 400
        c.cookies.set("stashhub_session", old_cookie)
        assert (await c.get("/api/me")).status_code == 401

        ok = await c.post("/api/auth/signin", json={"email": "frank@example.test", "password": "newpass456"})
        assert ok.status_code == 200

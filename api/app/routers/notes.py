"""Notepad image uploads, stored on local disk (replaces the Supabase bucket).

Files live in <UPLOAD_DIR>/note-images/<user_id>/<uuid>.<ext> and are served
publicly by URL (like the old public bucket) so <img src> works without auth.
Only raster formats are accepted — an uploaded SVG could carry script and run
on this origin — and responses are sent with nosniff + a sandbox CSP.
"""

import re
import uuid
from pathlib import Path

from fastapi import APIRouter, HTTPException, UploadFile
from fastapi.responses import FileResponse

from app.auth import CurrentUser
from app.config import settings

router = APIRouter(prefix="/api")

IMAGE_DIR = settings.upload_dir / "note-images"
MAX_BYTES = 10 * 1024 * 1024
TYPES = {"image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp"}
MEDIA = {ext: mime for mime, ext in TYPES.items()}
NAME_RE = re.compile(r"[0-9a-f-]{36}\.(png|jpg|gif|webp)")


@router.post("/notes/images", status_code=201)
async def upload_image(file: UploadFile, user: CurrentUser):
    ext = TYPES.get(file.content_type or "")
    if not ext:
        raise HTTPException(400, "Only PNG, JPEG, GIF or WebP images can be uploaded")
    data = await file.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise HTTPException(413, "Image is larger than 10 MB")

    folder = IMAGE_DIR / str(user.id)
    folder.mkdir(parents=True, exist_ok=True)
    name = f"{uuid.uuid4()}.{ext}"
    (folder / name).write_bytes(data)
    return {"url": f"/api/note-images/{user.id}/{name}"}


@router.get("/note-images/{user_id}/{name}")
async def get_image(user_id: uuid.UUID, name: str):
    if not NAME_RE.fullmatch(name):
        raise HTTPException(404, "Not found")
    path: Path = IMAGE_DIR / str(user_id) / name
    if not path.is_file():
        raise HTTPException(404, "Not found")
    return FileResponse(
        path,
        media_type=MEDIA[name.rsplit(".", 1)[1]],
        headers={
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "sandbox",
            "Cache-Control": "public, max-age=31536000, immutable",
        },
    )

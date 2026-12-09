"""Claude Code + Mavis brain (read-only views of ~/.claude and the brain folder).

Plain `def` endpoints on purpose: the reader does blocking file I/O (whole
transcripts, several MB), and FastAPI runs `def` endpoints in its threadpool
instead of on the event loop.
"""

from fastapi import APIRouter, HTTPException, Query

from app import claude_code
from app.auth import CurrentUser

router = APIRouter(prefix="/api/claude-code")


@router.get("/status")
def status(_user: CurrentUser):
    return claude_code.get_status()


@router.get("/projects")
def projects(_user: CurrentUser):
    return claude_code.list_projects()


@router.get("/project")
def project(_user: CurrentUser, slug: str = Query(min_length=1)):
    try:
        return claude_code.get_project_detail(slug)
    except ValueError as e:
        # Also covers traversal attempts, which look exactly like a missing project.
        raise HTTPException(404, str(e))


@router.get("/mavis")
def mavis(_user: CurrentUser):
    return claude_code.get_mavis_brain()

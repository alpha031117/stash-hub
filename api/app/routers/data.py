"""Companies, projects, tasks and tags.

Access control (this replaces the Supabase RLS policies): every query is scoped
to the companies the signed-in user is a member of, inside the SQL itself:

    ... where company_id in (select company_id from company_members where user_id = %s)

so a row the user can't see behaves exactly like a row that doesn't exist (404),
and there's no check-then-act gap between "may I?" and the write.
"""

from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException
from psycopg import sql
from pydantic import BaseModel, Field

from app.auth import CurrentUser
from app.db import connection, fetch_all, fetch_one

router = APIRouter(prefix="/api")

# Companies the user belongs to / projects in those companies.
MY_COMPANIES = "select company_id from company_members where user_id = %(uid)s"
MY_PROJECTS = f"select id from projects where company_id in ({MY_COMPANIES})"

TASK_COLUMNS = (
    "id, project_id, title, description, status, priority, position::float8 as position,"
    " due_date, assignee_id, github_issue_id, github_issue_url, created_at, updated_at,"
    " completed_at, blockers"
)

ProjectStatus = Literal["active", "on_hold", "completed", "archived"]
TaskStatus = Literal["backlog", "todo", "in_progress", "review", "done"]
TaskPriority = Literal["low", "medium", "high", "urgent"]


def _found(row: dict[str, Any] | None, what: str) -> dict[str, Any]:
    if row is None:
        raise HTTPException(404, f"{what} not found")
    return row


def _set_clause(values: dict[str, Any]) -> sql.Composed:
    """`col1 = %(col1)s, col2 = %(col2)s` for whitelisted model fields only."""
    return sql.SQL(", ").join(
        sql.SQL("{} = {}").format(sql.Identifier(k), sql.Placeholder(k)) for k in values
    )


# ── Companies ────────────────────────────────────────────────────────────────


class CompanyBody(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    color: str = Field(default="#6366f1", max_length=32)


@router.get("/companies")
async def list_companies(user: CurrentUser):
    return await fetch_all(
        f"select * from companies where id in ({MY_COMPANIES}) order by created_at",
        {"uid": user.id},
    )


@router.post("/companies", status_code=201)
async def create_company(body: CompanyBody, user: CurrentUser):
    # A trigger adds the creator to company_members as owner.
    return await fetch_one(
        "insert into companies (name, color, owner_id) values (%s, %s, %s) returning *",
        (body.name, body.color, user.id),
    )


# Only the owner may rename or delete a company (as the old RLS policy did).
@router.patch("/companies/{company_id}")
async def update_company(company_id: UUID, body: CompanyBody, user: CurrentUser):
    return _found(
        await fetch_one(
            "update companies set name = %s, color = %s where id = %s and owner_id = %s returning *",
            (body.name, body.color, company_id, user.id),
        ),
        "Company",
    )


@router.delete("/companies/{company_id}", status_code=204)
async def delete_company(company_id: UUID, user: CurrentUser):
    _found(
        await fetch_one(
            "delete from companies where id = %s and owner_id = %s returning id",
            (company_id, user.id),
        ),
        "Company",
    )


# ── Projects ─────────────────────────────────────────────────────────────────


class ProjectBody(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    description: str | None = None
    status: ProjectStatus = "active"
    color: str | None = None


class ProjectCreate(ProjectBody):
    company_id: UUID


@router.get("/projects")
async def list_projects(companyId: UUID, user: CurrentUser):
    return await fetch_all(
        f"select * from projects where company_id = %(cid)s and company_id in ({MY_COMPANIES})"
        " order by created_at",
        {"cid": companyId, "uid": user.id},
    )


@router.get("/projects/all")
async def list_all_projects(user: CurrentUser):
    return await fetch_all(
        f"select id, name, company_id from projects where company_id in ({MY_COMPANIES})",
        {"uid": user.id},
    )


@router.post("/projects", status_code=201)
async def create_project(body: ProjectCreate, user: CurrentUser):
    return _found(
        await fetch_one(
            "insert into projects (company_id, name, description, status, color)"
            " select %(cid)s, %(name)s, %(description)s, %(status)s, %(color)s"
            f" where %(cid)s in ({MY_COMPANIES}) returning *",
            {**body.model_dump(exclude={"company_id"}), "cid": body.company_id, "uid": user.id},
        ),
        "Company",
    )


@router.patch("/projects/{project_id}")
async def update_project(project_id: UUID, body: ProjectBody, user: CurrentUser):
    values = body.model_dump(exclude_unset=True)
    if not values:
        raise HTTPException(400, "Nothing to update")
    query = sql.SQL(
        "update projects set {} where id = %(id)s and company_id in (" + MY_COMPANIES + ") returning *"
    ).format(_set_clause(values))
    return _found(await fetch_one(query, {**values, "id": project_id, "uid": user.id}), "Project")


@router.delete("/projects/{project_id}", status_code=204)
async def delete_project(project_id: UUID, user: CurrentUser):
    _found(
        await fetch_one(
            f"delete from projects where id = %(id)s and company_id in ({MY_COMPANIES}) returning id",
            {"id": project_id, "uid": user.id},
        ),
        "Project",
    )


# ── Tasks ────────────────────────────────────────────────────────────────────


class TaskFields(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=500)
    description: str | None = None
    status: TaskStatus | None = None
    priority: TaskPriority | None = None
    due_date: str | None = None
    blockers: str | None = None
    completed_at: str | None = None


class TaskCreate(TaskFields):
    project_id: UUID
    title: str = Field(min_length=1, max_length=500)


class TaskUpdate(TaskFields):
    position: float | None = None
    # Moving a task to another project (the "Move to project" action).
    project_id: UUID | None = None


@router.get("/tasks")
async def list_tasks(projectId: UUID, user: CurrentUser):
    return await fetch_all(
        f"select {TASK_COLUMNS} from tasks"
        f" where project_id = %(pid)s and project_id in ({MY_PROJECTS}) order by position",
        {"pid": projectId, "uid": user.id},
    )


@router.get("/tasks/all")
async def list_all_tasks(user: CurrentUser):
    return await fetch_all(
        f"select {TASK_COLUMNS} from tasks where project_id in ({MY_PROJECTS})",
        {"uid": user.id},
    )


@router.post("/tasks", status_code=201)
async def create_task(body: TaskCreate, user: CurrentUser):
    values = body.model_dump(exclude_unset=True, exclude={"project_id"})
    values.setdefault("status", "backlog")
    params = {**values, "pid": body.project_id, "uid": user.id}
    cols = sql.SQL(", ").join(sql.Identifier(k) for k in values)
    placeholders = sql.SQL(", ").join(sql.Placeholder(k) for k in values)
    # New task goes to the bottom of its column: max position + 1000.
    # (VALUES, not INSERT … SELECT, so Postgres types each parameter from its
    # target column — e.g. due_date strings become timestamptz.)
    query = sql.SQL(
        "insert into tasks (project_id, position, {cols}) values (%(pid)s,"
        " coalesce((select max(position) from tasks where project_id = %(pid)s and status = %(status)s), 0) + 1000,"
        " {placeholders}) returning " + TASK_COLUMNS
    ).format(cols=cols, placeholders=placeholders)
    async with connection() as conn:
        cur = await conn.execute(f"select 1 where %(pid)s in ({MY_PROJECTS})", params)
        _found(await cur.fetchone(), "Project")
        cur = await conn.execute(query, params)
        return await cur.fetchone()


@router.patch("/tasks/{task_id}")
async def update_task(task_id: UUID, body: TaskUpdate, user: CurrentUser):
    values = body.model_dump(exclude_unset=True)
    if not values:
        raise HTTPException(400, "Nothing to update")
    # The task must be in one of my projects — and so must its new project, if it moves.
    target_check = (
        " and %(project_id)s in (" + MY_PROJECTS + ")" if values.get("project_id") else ""
    )
    query = sql.SQL(
        "update tasks set {} where id = %(id)s and project_id in (" + MY_PROJECTS + ")"
        + target_check + " returning " + TASK_COLUMNS
    ).format(_set_clause(values))
    return _found(await fetch_one(query, {**values, "id": task_id, "uid": user.id}), "Task")


@router.delete("/tasks/{task_id}", status_code=204)
async def delete_task(task_id: UUID, user: CurrentUser):
    _found(
        await fetch_one(
            f"delete from tasks where id = %(id)s and project_id in ({MY_PROJECTS}) returning id",
            {"id": task_id, "uid": user.id},
        ),
        "Task",
    )


class RebalanceBody(BaseModel):
    project_id: UUID
    ordered_ids: list[UUID] = Field(max_length=5000)


@router.post("/tasks/rebalance")
async def rebalance_column(body: RebalanceBody, user: CurrentUser):
    """Rewrite a column's positions to 1000, 2000, 3000… in the given order.

    One UPDATE joined against the ordered id list, so the column is renumbered
    atomically; ids outside the project (or not mine) are simply not touched.
    """
    async with connection() as conn:
        cur = await conn.execute(
            "update tasks t set position = o.ord * 1000"
            " from unnest(%(ids)s::uuid[]) with ordinality as o(id, ord)"
            " where t.id = o.id and t.project_id = %(pid)s"
            f" and t.project_id in ({MY_PROJECTS})",
            {"ids": body.ordered_ids, "pid": body.project_id, "uid": user.id},
        )
        return {"updated": cur.rowcount}


# ── Tags ─────────────────────────────────────────────────────────────────────


class TagCreate(BaseModel):
    company_id: UUID
    name: str = Field(min_length=1, max_length=100)
    color: str | None = None


class TaskTagsBody(BaseModel):
    tag_ids: list[UUID] = Field(max_length=200)


@router.get("/tags")
async def list_tags(companyId: UUID, user: CurrentUser):
    return await fetch_all(
        f"select * from tags where company_id = %(cid)s and company_id in ({MY_COMPANIES})"
        " order by name",
        {"cid": companyId, "uid": user.id},
    )


@router.post("/tags", status_code=201)
async def create_tag(body: TagCreate, user: CurrentUser):
    return _found(
        await fetch_one(
            "insert into tags (company_id, name, color) select %(cid)s, %(name)s, %(color)s"
            f" where %(cid)s in ({MY_COMPANIES}) returning *",
            {"cid": body.company_id, "name": body.name, "color": body.color, "uid": user.id},
        ),
        "Company",
    )


@router.delete("/tags/{tag_id}", status_code=204)
async def delete_tag(tag_id: UUID, user: CurrentUser):
    _found(
        await fetch_one(
            f"delete from tags where id = %(id)s and company_id in ({MY_COMPANIES}) returning id",
            {"id": tag_id, "uid": user.id},
        ),
        "Tag",
    )


@router.get("/task-tags")
async def list_task_tag_ids(taskId: UUID, user: CurrentUser):
    rows = await fetch_all(
        f"select tag_id from task_tags where task_id = %(tid)s"
        f" and task_id in (select id from tasks where project_id in ({MY_PROJECTS}))",
        {"tid": taskId, "uid": user.id},
    )
    return [r["tag_id"] for r in rows]


@router.put("/tasks/{task_id}/tags")
async def set_task_tags(task_id: UUID, body: TaskTagsBody, user: CurrentUser):
    """Replace a task's tags in one transaction. Tags must belong to the task's company."""
    params = {"tid": task_id, "uid": user.id, "tags": body.tag_ids}
    async with connection() as conn:
        cur = await conn.execute(
            "select p.company_id from tasks t join projects p on p.id = t.project_id"
            f" where t.id = %(tid)s and p.id in ({MY_PROJECTS})",
            params,
        )
        row = _found(await cur.fetchone(), "Task")
        await conn.execute("delete from task_tags where task_id = %(tid)s", params)
        await conn.execute(
            "insert into task_tags (task_id, tag_id)"
            " select %(tid)s, id from tags where id = any(%(tags)s::uuid[]) and company_id = %(cid)s",
            {**params, "cid": row["company_id"]},
        )
    return {"ok": True}

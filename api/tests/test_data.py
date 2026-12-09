"""CRUD behaviour, and — most importantly — that one user can never read or
change another user's data (this replaced the Supabase RLS policies)."""

import pytest


async def _seed(c):
    company = (await c.post("/api/companies", json={"name": "Acme", "color": "#123456"})).json()
    project = (await c.post("/api/projects", json={"company_id": company["id"], "name": "Site"})).json()
    task = (await c.post("/api/tasks", json={"project_id": project["id"], "title": "First"})).json()
    tag = (await c.post("/api/tags", json={"company_id": company["id"], "name": "bug"})).json()
    return company, project, task, tag


async def test_crud_happy_path(alice):
    company, project, task, tag = await _seed(alice)

    assert [c["id"] for c in (await alice.get("/api/companies")).json()] == [company["id"]]
    assert task["position"] == 1000 and task["status"] == "backlog"

    second = (await alice.post("/api/tasks", json={"project_id": project["id"], "title": "Second"})).json()
    assert second["position"] == 2000

    r = await alice.patch(
        f"/api/tasks/{task['id']}",
        json={"status": "done", "position": 1500.5, "completed_at": "2026-12-09T10:00:00Z", "due_date": "2026-12-31"},
    )
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "done" and r.json()["position"] == 1500.5

    await alice.put(f"/api/tasks/{task['id']}/tags", json={"tag_ids": [tag["id"]]})
    assert (await alice.get("/api/task-tags", params={"taskId": task["id"]})).json() == [tag["id"]]

    tasks = (await alice.get("/api/tasks", params={"projectId": project["id"]})).json()
    assert [t["title"] for t in tasks] == ["First", "Second"]

    assert (await alice.delete(f"/api/tasks/{task['id']}")).status_code == 204
    assert (await alice.delete(f"/api/companies/{company['id']}")).status_code == 204
    assert (await alice.get("/api/companies")).json() == []


async def test_rebalance_renumbers_in_order(alice):
    _, project, first, _ = await _seed(alice)
    ids = [first["id"]]
    for title in ("b", "c"):
        ids.append((await alice.post("/api/tasks", json={"project_id": project["id"], "title": title})).json()["id"])
    order = [ids[2], ids[0], ids[1]]
    r = await alice.post("/api/tasks/rebalance", json={"project_id": project["id"], "ordered_ids": order})
    assert r.json() == {"updated": 3}
    tasks = (await alice.get("/api/tasks", params={"projectId": project["id"]})).json()
    assert [(t["id"], t["position"]) for t in tasks] == [(order[0], 1000), (order[1], 2000), (order[2], 3000)]


async def test_validation_errors_are_400(alice):
    company, project, task, _ = await _seed(alice)
    r = await alice.patch(f"/api/tasks/{task['id']}", json={"status": "not-a-status"})
    assert r.status_code == 400 and "error" in r.json()
    assert (await alice.get("/api/tasks", params={"projectId": "not-a-uuid"})).status_code == 400
    dup = await alice.post("/api/tags", json={"company_id": company["id"], "name": "bug"})
    assert dup.status_code == 409


async def test_signed_out_requests_are_401(anon):
    async with anon as c:
        for path in ("/api/companies", "/api/projects/all", "/api/tasks/all", "/api/claude-code/status", "/api/rag/status"):
            assert (await c.get(path)).status_code == 401, path


async def test_users_cannot_see_each_others_data(alice, bob):
    company, project, task, tag = await _seed(alice)

    assert (await bob.get("/api/companies")).json() == []
    assert (await bob.get("/api/projects/all")).json() == []
    assert (await bob.get("/api/tasks/all")).json() == []
    assert (await bob.get("/api/projects", params={"companyId": company["id"]})).json() == []
    assert (await bob.get("/api/tasks", params={"projectId": project["id"]})).json() == []
    assert (await bob.get("/api/tags", params={"companyId": company["id"]})).json() == []
    assert (await bob.get("/api/task-tags", params={"taskId": task["id"]})).json() == []


@pytest.mark.parametrize(
    "method,path,body",
    [
        ("patch", "/api/companies/{company}", {"name": "Hacked"}),
        ("delete", "/api/companies/{company}", None),
        ("post", "/api/projects", {"company_id": "{company}", "name": "Intruder"}),
        ("patch", "/api/projects/{project}", {"name": "Hacked"}),
        ("delete", "/api/projects/{project}", None),
        ("post", "/api/tasks", {"project_id": "{project}", "title": "Intruder"}),
        ("patch", "/api/tasks/{task}", {"title": "Hacked"}),
        ("delete", "/api/tasks/{task}", None),
        ("put", "/api/tasks/{task}/tags", {"tag_ids": []}),
        ("post", "/api/tags", {"company_id": "{company}", "name": "intruder"}),
        ("delete", "/api/tags/{tag}", None),
        ("get", "/api/google/status?companyId={company}", None),
        ("delete", "/api/google/connection?companyId={company}", None),
    ],
)
async def test_users_cannot_change_each_others_data(alice, bob, method, path, body):
    company, project, task, tag = await _seed(alice)
    ids = {"company": company["id"], "project": project["id"], "task": task["id"], "tag": tag["id"]}

    def fill(v):
        if isinstance(v, str):
            return v.format(**ids)
        if isinstance(v, dict):
            return {k: fill(x) for k, x in v.items()}
        return v

    if method == "patch" and "companies" in path:
        body = {"name": "Hacked", "color": "#000000"}
    kwargs = {"json": fill(body)} if body is not None else {}
    r = await getattr(bob, method)(fill(path), **kwargs)
    assert r.status_code == 404, (r.status_code, r.text)

    # Nothing changed on Alice's side.
    assert (await alice.get("/api/companies")).json()[0]["name"] == "Acme"
    tasks = (await alice.get("/api/tasks", params={"projectId": project["id"]})).json()
    assert [t["title"] for t in tasks] == ["First"]
    assert len((await alice.get("/api/tags", params={"companyId": company["id"]})).json()) == 1


async def test_cannot_move_task_into_someone_elses_project(alice, bob):
    _, alice_project, _, _ = await _seed(alice)
    _, _, bob_task, _ = await _seed(bob)
    r = await bob.patch(f"/api/tasks/{bob_task['id']}", json={"project_id": alice_project["id"]})
    assert r.status_code == 404
    assert (await alice.get("/api/tasks", params={"projectId": alice_project["id"]})).json()[0]["title"] == "First"


async def test_rebalance_ignores_foreign_task_ids(alice, bob):
    _, alice_project, alice_task, _ = await _seed(alice)
    _, bob_project, bob_task, _ = await _seed(bob)
    r = await bob.post(
        "/api/tasks/rebalance", json={"project_id": bob_project["id"], "ordered_ids": [alice_task["id"], bob_task["id"]]}
    )
    assert r.json() == {"updated": 1}
    r = await bob.post("/api/tasks/rebalance", json={"project_id": alice_project["id"], "ordered_ids": [alice_task["id"]]})
    assert r.json() == {"updated": 0}


async def test_task_tags_must_belong_to_the_tasks_company(alice, bob):
    _, _, alice_task, alice_tag = await _seed(alice)
    _, _, _, bob_tag = await _seed(bob)
    await alice.put(f"/api/tasks/{alice_task['id']}/tags", json={"tag_ids": [alice_tag["id"], bob_tag["id"]]})
    assert (await alice.get("/api/task-tags", params={"taskId": alice_task["id"]})).json() == [alice_tag["id"]]


PNG = bytes.fromhex("89504e470d0a1a0a0000000d4948445200000001000000010806000000")


async def test_note_images(alice, anon):
    r = await alice.post("/api/notes/images", files={"file": ("pic.png", PNG, "image/png")})
    assert r.status_code == 201, r.text
    url = r.json()["url"]
    async with anon as c:
        img = await c.get(url)
        assert img.status_code == 200 and img.content == PNG
        assert img.headers["x-content-type-options"] == "nosniff"
    svg = await alice.post("/api/notes/images", files={"file": ("x.svg", b"<svg/>", "image/svg+xml")})
    assert svg.status_code == 400
    assert (await alice.get("/api/note-images/" + url.split("/")[-2] + "/..%2F..%2Fsecret.png")).status_code == 404

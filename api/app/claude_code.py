"""Reads Claude Code's local data under ~/.claude, plus the Mavis brain.

Port of web/src/server/claude-code-core.ts (itself a port of the Tauri
backend's claude_code.rs). Output shapes match the camelCase JSON the React
frontend expects, so the dicts returned here keep camelCase keys.

Layout we rely on:
  ~/.claude/projects/<slug>/<sessionId>.jsonl   per-session transcripts
  ~/.claude/projects/<slug>/memory/MEMORY.md     memory index
  ~/.claude/projects/<slug>/memory/*.md          individual memory facts

Task progress is not stored as a list; it is reconstructed by replaying
`TaskCreate` / `TaskUpdate` tool calls found inside a session transcript.

All functions are synchronous (plain file I/O): call them from plain `def`
FastAPI endpoints, which FastAPI runs in its threadpool.
"""

from __future__ import annotations

import json
import os
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

# JavaScript's String.prototype.trim() whitespace set (includes the BOM, which
# Python's str.strip() does not treat as whitespace).
_JS_WS = (
    "\t\n\v\f\r          "
    "        　﻿"
)


def _trim(s: str) -> str:
    return s.strip(_JS_WS)


def _trim_start(s: str) -> str:
    return s.lstrip(_JS_WS)


def _claude_dir() -> Path:
    return Path.home() / ".claude"


def _lines(s: str) -> list[str]:
    """Rust `str::lines()`: split on \\n, strip a trailing \\r, no trailing empty line."""
    if s == "":
        return []
    out = [l[:-1] if l.endswith("\r") else l for l in s.split("\n")]
    if out and out[-1] == "" and s.endswith("\n"):
        out.pop()
    return out


def _opt_key(v: str | None) -> tuple[int, str]:
    """Sort key for Rust `Option<String>` ordering: None < Some."""
    return (0, "") if v is None else (1, v)


def _get_str(v: Any, key: str) -> str | None:
    if isinstance(v, dict):
        x = v.get(key)
        if isinstance(x, str):
            return x
    return None


def _reject_constant(_: str) -> Any:
    raise ValueError("non-standard JSON constant")


_MISSING = object()


def _parse_json(line: str) -> Any:
    """JSON.parse equivalent; returns _MISSING on failure (null is a valid value)."""
    try:
        return json.loads(line, parse_constant=_reject_constant)
    except (ValueError, RecursionError):
        return _MISSING


def _is_dir(p: Path) -> bool:
    try:
        return p.is_dir()
    except OSError:
        return False


def _read_text(p: Path) -> str | None:
    # Bytes + decode keeps \r\n intact (no newline translation), like Node's readFile.
    try:
        return p.read_bytes().decode("utf-8", errors="replace")
    except OSError:
        return None


def _mtime_ms(p: Path) -> int | None:
    """mtime rounded to whole milliseconds, like Node's `stats.mtime` (Math.round)."""
    try:
        return (os.stat(p).st_mtime_ns + 500_000) // 1_000_000
    except OSError:
        return None


def _rfc3339(ms: int) -> str:
    """chrono's `to_rfc3339()` (AutoSi): fraction only when non-zero, `+00:00` offset."""
    d = datetime(1970, 1, 1, tzinfo=timezone.utc) + timedelta(milliseconds=ms)
    base = d.strftime("%Y-%m-%dT%H:%M:%S")
    frac = ms % 1000
    return f"{base}+00:00" if frac == 0 else f"{base}.{frac:03d}+00:00"


def _extname(name: str) -> str:
    """Node's path.extname for a bare file name."""
    idx = name.rfind(".")
    return "" if idx <= 0 else name[idx:]


def _session_files(project_dir: Path) -> list[Path]:
    """Session transcripts: the `*.jsonl` files directly inside a project folder
    (subdirectories like `memory/` or `<id>/subagents` are ignored)."""
    try:
        with os.scandir(project_dir) as it:
            entries = list(it)
    except OSError:
        return []
    return [
        project_dir / e.name
        for e in entries
        if e.is_file(follow_symlinks=False) and _extname(e.name) == ".jsonl"
    ]


def _first_cwd(file: Path) -> str | None:
    """First `cwd` field in a transcript. Claude Code stamps the working directory
    on most lines, and it is the reliable real path (the folder slug is lossy
    because `-` is ambiguous with path separators). Streamed and stopped at the
    first hit: transcripts run to many MB, and the cwd is stamped near the top."""
    try:
        with open(file, encoding="utf-8", errors="replace") as f:
            for raw in f:
                line = raw.rstrip("\r\n")
                if '"cwd"' not in line:
                    continue
                cwd = _get_str(_parse_json(line), "cwd")
                if cwd:
                    return cwd
    except OSError:
        return None
    return None


def _newest_session(project_dir: Path) -> Path | None:
    """Newest session file in a project (by mtime), used to derive the project path."""
    best: tuple[Path, int] | None = None
    for p in _session_files(project_dir):
        m = _mtime_ms(p)
        if m is None:
            continue
        # `>=` mirrors Rust's max_by_key, which keeps the last of equal maxima.
        if best is None or m >= best[1]:
            best = (p, m)
    return best[0] if best else None


def _project_path(project_dir: Path, slug: str) -> str:
    newest = _newest_session(project_dir)
    cwd = _first_cwd(newest) if newest else None
    return cwd if cwd is not None else slug


def list_projects() -> list[dict[str, Any]]:
    projects_dir = _claude_dir() / "projects"
    try:
        with os.scandir(projects_dir) as it:
            entries = list(it)
    except OSError:
        # No Claude Code data on this machine yet: empty, not an error.
        return []

    out: list[dict[str, Any]] = []
    for entry in entries:
        if not entry.is_dir(follow_symlinks=False):
            continue
        slug = entry.name
        d = projects_dir / slug
        files = _session_files(d)
        if not files:
            continue

        last_activity: str | None = None
        for f in files:
            m = _mtime_ms(f)
            if m is None:
                continue
            iso = _rfc3339(m)
            if last_activity is None or iso > last_activity:
                last_activity = iso

        mem_dir = d / "memory"
        has_memory = False
        if _is_dir(mem_dir):
            try:
                has_memory = len(os.listdir(mem_dir)) > 0
            except OSError:
                has_memory = False

        out.append(
            {
                "slug": slug,
                "path": _project_path(d, slug),
                "sessionCount": len(files),
                "lastActivity": last_activity,
                "hasMemory": has_memory,
            }
        )

    # Most recently active project first (stable, like the TS sort).
    out.sort(key=lambda p: _opt_key(p["lastActivity"]), reverse=True)
    return out


def get_status() -> dict[str, Any]:
    """Probe for Settings: connected = `~/.claude` exists; also reports the
    project count and whether the Mavis brain is installed."""
    claude = _claude_dir()
    if not _is_dir(claude):
        return {"available": False, "projectCount": 0, "mavisInstalled": False}
    project_count = len(list_projects())
    cmd = _read_text(claude / "commands" / "mavis.md")
    brain_path = None if cmd is None else extract_brain_path(cmd)
    mavis_installed = brain_path is not None and _is_dir(Path(brain_path))
    return {"available": True, "projectCount": project_count, "mavisInstalled": mavis_installed}


def _js_number_str(v: int | float) -> str:
    if isinstance(v, float) and v.is_integer() and abs(v) < 1e21:
        return str(int(v))
    return str(v)


def _value_to_id_string(v: Any) -> str:
    if isinstance(v, str):
        return v
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return _js_number_str(v)
    return json.dumps(v, separators=(",", ":"), ensure_ascii=False)


def _tool_result_text(item: dict[str, Any]) -> str:
    """tool_result `content` is either a string or an array of `{type:text, text}`."""
    c = item.get("content")
    if isinstance(c, str):
        return c
    if isinstance(c, list):
        return "".join(t for t in (_get_str(x, "text") for x in c) if t is not None)
    return ""


def _parse_task_number(text: str) -> str | None:
    parts = text.split("#")
    if len(parts) < 2:
        return None
    digits = re.match(r"[0-9]*", parts[1]).group(0)  # type: ignore[union-attr]
    return digits or None


def _parse_session(file: Path) -> dict[str, Any] | None:
    """Parse one transcript into a session summary, reconstructing its task list."""
    name = file.name
    ext = _extname(name)
    sid = name[: -len(ext)] if ext else name
    content = _read_text(file)
    if content is None:
        return None

    title: str | None = None
    last_prompt: str | None = None
    started_at: str | None = None
    last_activity: str | None = None
    message_count = 0

    tasks: list[dict[str, Any]] = []
    id_index: dict[str, int] = {}
    # tool_use_id of a TaskCreate -> (subject, activeForm), pending its result.
    pending_creates: dict[str, tuple[str, str | None]] = {}

    for line in _lines(content):
        parsed = _parse_json(line)
        if parsed is _MISSING:
            continue
        v = parsed if isinstance(parsed, dict) else None

        typ = _get_str(v, "type")
        if typ == "ai-title":
            t = _get_str(v, "aiTitle")
            if t is not None:
                title = t
        elif typ == "last-prompt":
            p = _get_str(v, "lastPrompt")
            if p is not None:
                last_prompt = p
        elif typ in ("user", "assistant"):
            message_count += 1

        ts = _get_str(v, "timestamp")
        if ts is not None:
            if started_at is None:
                started_at = ts
            last_activity = ts

        msg = v.get("message") if v is not None else None
        content_arr = msg.get("content") if isinstance(msg, dict) else None
        if not isinstance(content_arr, list):
            continue

        for item in content_arr:
            if not isinstance(item, dict):
                continue
            itype = _get_str(item, "type")
            if itype == "tool_use":
                tool = _get_str(item, "name") or ""
                inp = item.get("input")
                inp = inp if isinstance(inp, dict) else None
                if tool == "TaskCreate":
                    tu_id = _get_str(item, "id")
                    if tu_id is not None:
                        subject = _get_str(inp, "subject")
                        pending_creates[tu_id] = (
                            subject if subject is not None else "(untitled task)",
                            _get_str(inp, "activeForm"),
                        )
                elif tool == "TaskUpdate":
                    tid = (
                        _value_to_id_string(inp["taskId"])
                        if inp is not None and "taskId" in inp
                        else None
                    )
                    st = _get_str(inp, "status")
                    if tid is not None and st is not None:
                        idx = id_index.get(tid)
                        if idx is not None:
                            tasks[idx]["status"] = st
            elif itype == "tool_result":
                tu_id = _get_str(item, "tool_use_id")
                if tu_id is not None and tu_id in pending_creates:
                    subject, active_form = pending_creates.pop(tu_id)
                    # Result reads "Task #N created successfully: ...".
                    num = _parse_task_number(_tool_result_text(item))
                    task_id = num if num is not None else str(len(tasks) + 1)
                    id_index[task_id] = len(tasks)
                    tasks.append(
                        {
                            "id": task_id,
                            "subject": subject,
                            "status": "pending",
                            "activeForm": active_form,
                        }
                    )

    counts = {"total": len(tasks), "pending": 0, "inProgress": 0, "completed": 0, "other": 0}
    for t in tasks:
        s = t["status"]
        if s == "pending":
            counts["pending"] += 1
        elif s == "in_progress":
            counts["inProgress"] += 1
        elif s == "completed":
            counts["completed"] += 1
        else:
            counts["other"] += 1

    return {
        "id": sid,
        "title": title,
        "lastPrompt": last_prompt,
        "startedAt": started_at,
        "lastActivity": last_activity,
        "messageCount": message_count,
        "tasks": tasks,
        "counts": counts,
    }


def _unquote(raw: str) -> str:
    s = _trim(raw)
    if len(s) >= 2 and ((s[0] == '"' and s[-1] == '"') or (s[0] == "'" and s[-1] == "'")):
        return s[1:-1]
    return s


def _parse_memory_doc(raw: str) -> tuple[str | None, str | None, str]:
    """Pull `description` and `metadata.type` out of the YAML frontmatter and
    return (description, memType, body). Line-based, not a full YAML parser."""
    trimmed = _trim_start(raw)
    if not trimmed.startswith("---"):
        return None, None, _trim(raw)
    description: str | None = None
    mem_type: str | None = None
    closed = False
    fm_line_count = 1  # opening fence
    all_lines = _lines(trimmed)
    for line in all_lines[1:]:
        fm_line_count += 1
        t = _trim(line)
        if t == "---":
            closed = True
            break
        if t.startswith("description:"):
            description = _unquote(_trim(t[len("description:"):]))
        elif t.startswith("type:"):
            mem_type = _trim(t[len("type:"):])
    body = _trim("\n".join(all_lines[fm_line_count:])) if closed else _trim(raw)
    return description, mem_type, body


def _parse_memory(memory_dir: Path) -> dict[str, Any]:
    index = _read_text(memory_dir / "MEMORY.md")
    files: list[dict[str, Any]] = []
    try:
        entries = os.listdir(memory_dir)
    except OSError:
        entries = []
    for name in entries:
        if _extname(name) != ".md" or name == "MEMORY.md":
            continue
        raw = _read_text(memory_dir / name)
        if raw is None:
            continue
        description, mem_type, body = _parse_memory_doc(raw)
        files.append({"name": name, "description": description, "memType": mem_type, "body": body})
    files.sort(key=lambda f: f["name"])
    return {"index": index, "files": files}


def _is_bare_folder_name(slug: str) -> bool:
    """Equivalent of `slug === path.win32.basename(slug)` (no separators, no drive)."""
    if "/" in slug or "\\" in slug:
        return False
    if len(slug) >= 2 and slug[1] == ":" and slug[0].isascii() and slug[0].isalpha():
        return False
    return True


def get_project_detail(slug: str) -> dict[str, Any]:
    """Sessions, reconstructed tasks and memory for one ~/.claude/projects/<slug>.

    Raises ValueError("unknown Claude Code project: <slug>") for a bad or
    missing slug.
    """
    # The slug is a single folder name: refuse anything that could walk out of it.
    if not slug or not _is_bare_folder_name(slug) or slug in (".", ".."):
        raise ValueError(f"unknown Claude Code project: {slug}")
    d = _claude_dir() / "projects" / slug
    if not _is_dir(d):
        raise ValueError(f"unknown Claude Code project: {slug}")

    proj_path = _project_path(d, slug)
    sessions = [s for s in (_parse_session(f) for f in _session_files(d)) if s is not None]
    # Most recently active session first: the top one is the "current" work.
    sessions.sort(key=lambda s: _opt_key(s["lastActivity"]), reverse=True)
    memory = _parse_memory(d / "memory")
    return {"slug": slug, "path": proj_path, "memory": memory, "sessions": sessions}


# ---------------------------------------------------------------------------
# Mavis brain integration
#
# Mavis is a separate long-term-memory system. Its brain is a markdown repo
# whose location is declared in ~/.claude/commands/mavis.md. We discover the
# brain path from that file and surface per-project records only: index.md
# (summary), notes.md and progress.md. Each project's index.md frontmatter has
# a `path:` that matches a real working directory, the same path derived for
# Claude Code projects, which lets the frontend link the two.
# ---------------------------------------------------------------------------


def extract_brain_path(mavis_md: str) -> str | None:
    """Brain root from mavis.md. Prefers a backticked path ending in `CLAUDE.md`;
    falls back to the "brain at <path>" phrase."""
    for seg in mavis_md.split("`"):
        s = _trim(seg)
        lower = s.lower()
        if lower.endswith("claude.md") and (":\\" in s or ":/" in s or s.startswith("/")):
            root = re.sub(r"[\\/]+$", "", s[: len(s) - len("claude.md")])
            if root != "":
                return root
    idx = mavis_md.find("brain at ")
    if idx != -1:
        rest = mavis_md[idx + len("brain at "):]
        m = re.search(r"[\n.]", rest)
        p = _trim(rest[: m.start() if m else len(rest)])
        if p != "":
            return p
    return None


def _split_frontmatter(raw: str) -> tuple[str | None, str]:
    """Split a markdown doc into (frontmatter, body); frontmatter is a leading --- ... --- block."""
    trimmed = _trim_start(raw)
    if trimmed.startswith("---"):
        after = trimmed[3:]
        pos = after.find("\n---")
        if pos != -1:
            fm = after[:pos].strip("\r\n")
            rest = after[pos + 4:]
            nl = rest.find("\n")
            body = "" if nl == -1 else rest[nl + 1:]
            return fm, _trim(body)
    return None, _trim(raw)


def _fm_field(fm: str, key: str) -> str | None:
    prefix = f"{key}:"
    for line in _lines(fm):
        t = _trim(line)
        if t.startswith(prefix):
            return _unquote(_trim(t[len(prefix):]))
    return None


def _read_opt(p: Path) -> str | None:
    s = _read_text(p)
    if s is None:
        return None
    s = _trim(s)
    return s or None


def _parse_mavis_projects(projects_dir: Path) -> list[dict[str, Any]]:
    # `last_accessed` is used for ordering only; it is not part of the payload.
    try:
        with os.scandir(projects_dir) as it:
            entries = list(it)
    except OSError:
        return []
    rows: list[tuple[str | None, dict[str, Any]]] = []
    for entry in entries:
        if not entry.is_dir(follow_symlinks=False):
            continue
        d = projects_dir / entry.name
        index = _read_text(d / "index.md")
        if index is None:
            continue
        maybe_fm, body = _split_frontmatter(index)
        fm = maybe_fm if maybe_fm is not None else ""
        name = _fm_field(fm, "name")
        progress = _read_opt(d / "progress.md")
        notes = _read_opt(d / "notes.md")
        rows.append(
            (
                _fm_field(fm, "last_accessed"),
                {
                    "name": name if name is not None else entry.name,
                    "path": _fm_field(fm, "path"),
                    "description": body,
                    "progress": progress if progress is not None else "",
                    "notes": notes if notes is not None else "",
                },
            )
        )
    # Most recently accessed first.
    rows.sort(key=lambda r: _opt_key(r[0]), reverse=True)
    return [r[1] for r in rows]


def get_mavis_brain() -> dict[str, Any]:
    not_installed: dict[str, Any] = {"installed": False, "projects": []}
    cmd_text = _read_text(_claude_dir() / "commands" / "mavis.md")
    if cmd_text is None:
        return not_installed
    brain_path = extract_brain_path(cmd_text)
    if brain_path is None or not _is_dir(Path(brain_path)):
        return not_installed
    return {"installed": True, "projects": _parse_mavis_projects(Path(brain_path) / "projects")}

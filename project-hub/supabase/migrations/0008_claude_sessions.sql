-- 0008_claude_sessions.sql
-- The Claude page's sessions list (the user's request: keep it in the database,
-- not in the app's browser storage, which is tied to the page's address). Only
-- what's needed to list a session and resume it with `claude --resume`: the
-- conversation itself stays in Claude Code's own transcript on that machine.
-- Private to each user.

create table claude_sessions (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  -- The computer it ran on: Claude Code's transcript, and so --resume, only exist there.
  machine text not null,
  claude_session_id text not null,
  kind text not null check (kind in ('chat', 'terminal')),
  title text not null,
  account_id text not null,
  account_label text not null,
  -- { id, name, local_path } of the StashHub project it ran for, or null.
  project jsonb,
  model text,
  effort text,
  permission_mode text,
  remote text,
  started_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index claude_sessions_user_machine_idx on claude_sessions (user_id, machine, updated_at desc);

alter table claude_sessions enable row level security;

create policy "own claude sessions" on claude_sessions for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- 0007_task_github_links.sql
-- Phase 3 (GitHub task integration): a task records, as data rather than
-- description text, the git branch it is worked on and the pull request that
-- delivers it. Written by the `stash` skill's CLI (task-create / task-update
-- --branch / --pr, pr-done); shown in StashHub in Phase 4.
-- Several tasks may share one PR: pr-done closes every task linked to it.

alter table tasks add column branch text;
alter table tasks add column pr_url text;
alter table tasks add column pr_number integer;
alter table tasks add column pr_state text check (pr_state in ('open', 'draft', 'merged', 'closed'));
alter table tasks add column pr_merged_at timestamptz;

-- pr-done looks up all tasks linked to a PR; Phase 4 groups tasks by branch.
create index tasks_pr_url_idx on tasks (pr_url) where pr_url is not null;
create index tasks_branch_idx on tasks (project_id, branch) where branch is not null;

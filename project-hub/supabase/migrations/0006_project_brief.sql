-- 0006_project_brief.sql
-- Project brief + link to a local folder, for the shared Claude project memory.
-- StashHub writes the brief into <local_path>/.stashhub/ so that every Claude
-- account working in that folder (desktop app, CLI) reads the same objectives
-- and appends to the same memory log. See src-tauri/src/project_memory.rs.

alter table projects add column objectives text;
alter table projects add column success_criteria text;
-- Absolute path of the project's working folder on this machine.
alter table projects add column local_path text;
-- Project-relative copies, e.g. '.stashhub/requirements/spec.pdf'.
alter table projects add column requirement_files text[] not null default '{}';

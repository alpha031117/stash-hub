-- One-time setup, run as the postgres superuser:
--   psql -U postgres -h localhost -f api/scripts/create_db.example.sql
create role stashhub login password 'CHANGE_ME';
create database stashhub owner stashhub;

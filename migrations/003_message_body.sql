-- Bodies are decoded and capped at extraction time so a hostile multi-megabyte
-- email can never become an unbounded row. Rows written before this migration
-- keep an empty body; only new mail is captured.
alter table messages
  add column if not exists body_text text not null default '',
  add column if not exists body_truncated boolean not null default false;

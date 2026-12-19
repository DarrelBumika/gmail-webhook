alter table deliveries
  add column if not exists discord_chunks_sent integer not null default 0
    check (discord_chunks_sent >= 0);

alter table messages
  add column if not exists is_bulk boolean not null default false;

alter table runtime_config
  add column if not exists ai_daily_cap integer;

alter table runtime_config drop constraint if exists runtime_config_ai_daily_cap_check;
alter table runtime_config add constraint runtime_config_ai_daily_cap_check
  check (ai_daily_cap is null or ai_daily_cap >= 0);

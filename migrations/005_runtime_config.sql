-- Single-row runtime configuration, the same pattern as settings (id = 1).
-- Secrets are AES-256-GCM ciphertext produced by src/crypto.ts; the API only
-- ever reads them back into memory and never returns the plaintext.
create table if not exists runtime_config (
  id smallint primary key default 1 check (id = 1),
  google_client_id text,
  google_client_secret text,
  pubsub_topic text,
  pubsub_audience text,
  pubsub_service_account text,
  ai_base_url text,
  ai_api_key text,
  ai_model text,
  ai_timeout_ms integer,
  discord_bot_token text,
  discord_channel_id text,
  discord_timeout_ms integer,
  discord_max_chunks integer,
  public_base_url text,
  message_body_max_chars integer,
  updated_at timestamptz not null default now()
);

insert into runtime_config (id) values (1) on conflict (id) do nothing;

-- Values already stored through /settings are dashboard-owned, not environment
-- defaults, so they become the new source of truth for model and channel.
update runtime_config
   set ai_model = settings.model
  from settings
 where runtime_config.id = 1
   and settings.id = 1
   and runtime_config.ai_model is null
   and settings.model is not null;

update runtime_config
   set discord_channel_id = settings.discord_channel_id
  from settings
 where runtime_config.id = 1
   and settings.id = 1
   and runtime_config.discord_channel_id is null
   and settings.discord_channel_id is not null;

alter table mailboxes
  add column if not exists reconnect_required boolean not null default false;

alter table mailboxes
  add column if not exists reconnect_reason text;
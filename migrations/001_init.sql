create table if not exists mailboxes (
  id uuid primary key default gen_random_uuid(),
  owner_id text not null,
  email text not null,
  encrypted_refresh_token text not null,
  history_id text not null,
  watch_expires_at timestamptz not null,
  last_synced_at timestamptz,
  target_url text,
  status text not null default 'active' check (status in ('active', 'error')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, email)
);

create table if not exists messages (
  id uuid primary key default gen_random_uuid(),
  mailbox_id uuid not null references mailboxes(id) on delete cascade,
  gmail_message_id text not null,
  sender text not null default '',
  subject text not null default '',
  snippet text not null default '',
  received_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (mailbox_id, gmail_message_id)
);

create table if not exists deliveries (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references messages(id) on delete cascade,
  status text not null default 'pending'
    check (status in ('pending', 'delivered', 'failed')),
  attempts integer not null default 0,
  last_error text,
  next_retry_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (message_id)
);

create index if not exists idx_mailboxes_owner_status
  on mailboxes (owner_id, status);

create index if not exists idx_messages_mailbox_received
  on messages (mailbox_id, received_at desc);

create index if not exists idx_deliveries_pending
  on deliveries (status, next_retry_at);

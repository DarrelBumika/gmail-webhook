-- The bridge forwards to Hermes, so the per-mailbox target URL is gone.
-- Existing rows keep their other columns; deliveries are still per message.
alter table mailboxes drop column if exists target_url;
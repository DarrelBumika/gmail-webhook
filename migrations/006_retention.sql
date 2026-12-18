-- Retention purge deletes messages by storage time; deliveries cascade with
-- their message row. The raw AI response duplicated ai_decision/ai_output/
-- ai_reason, so stop persisting it and clear existing plaintext copies.
create index if not exists idx_messages_created_at
  on messages (created_at);

update deliveries
   set ai_raw = null
 where ai_raw is not null;

-- Chotu as a Claude skill: there is no webhook server any more. Every heartbeat polls Telegram; plain-text
-- messages wait here until Claude answers them in the same run (references/chat.md).
CREATE TABLE IF NOT EXISTS inbox (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  bot          TEXT NOT NULL,                     -- main | alert
  text         TEXT NOT NULL,
  received_at  TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending',   -- pending | answered
  answer       TEXT,
  answered_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_inbox_status ON inbox(status, received_at);
-- 'chat' = a normal message · 'agent' = sent with /agent: the user is talking to Chotu about its own behaviour and
-- Claude may edit the standing instructions/examples (kv 'agent:config', see references/chat.md).
ALTER TABLE inbox ADD COLUMN mode TEXT NOT NULL DEFAULT 'chat';

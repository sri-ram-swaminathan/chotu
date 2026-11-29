-- Analyze agent: LinkedIn / X posts you send (screenshots or pasted text) → which companies are worth researching.
-- Kept so the ✅ Research buttons work later, and so you can ask "what posts did I analyze last week?".
CREATE TABLE post_analyses (
  id           TEXT PRIMARY KEY,
  input_text   TEXT,               -- your caption / pasted post text
  image_count  INTEGER NOT NULL DEFAULT 0,
  extraction   TEXT,               -- JSON: what the post says (companies, ideas), read from the image
  result       TEXT,               -- JSON: verdict per company (research | maybe | skip) + ideas
  model        TEXT,
  created_at   TEXT NOT NULL
);
CREATE INDEX idx_post_analyses_created ON post_analyses(created_at);

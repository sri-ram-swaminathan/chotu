-- /review: you approve or reject what Chotu is looking at (deadlines, PhD/program postings, companies).
--
-- deadlines.review
--   pending  — copied from a posting (e.g. a PhD listing on AcademicTransfer). Hidden from the brief,
--              reminders and calendar until you keep it: listing pages bring in many irrelevant PhDs.
--   auto     — from a source you chose (a program in targets.yaml, found by the deadline hunter). Shown,
--              but still offered in /review so you can drop it.
--   approved — you kept it (or you added it yourself: personal / chat).
--   rejected — you rejected it. Never shown or re-added.
ALTER TABLE deadlines ADD COLUMN review TEXT NOT NULL DEFAULT 'auto';
-- jobs.review / companies.review: NULL = not reviewed yet | approved | rejected
ALTER TABLE jobs ADD COLUMN review TEXT;
ALTER TABLE companies ADD COLUMN review TEXT;

UPDATE deadlines SET review = 'approved' WHERE kind = 'personal';
UPDATE deadlines SET review = 'pending' WHERE job_id IS NOT NULL AND status IN ('open', 'rolling');
UPDATE deadlines SET review = 'rejected' WHERE status = 'dismissed';
CREATE INDEX idx_deadlines_review ON deadlines(review, status);

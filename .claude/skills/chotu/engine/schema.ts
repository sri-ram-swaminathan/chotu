// A compact description of the database for Claude (`schema`), used when answering questions with `sql`.
export const SCHEMA_DOC = `SQLite (Cloudflare D1). Timestamps are ISO-8601 UTC text; compare with datetime('now','-7 days').
companies(id, name, normalized_name, review NULL|approved|rejected (/review), domain, region, tags, ind_sponsor 0/1, funded_stage, funding_eur, headcount,
     visa_status confirmed|likely|unknown|unlikely, visa_evidence, visa_checked_at, ats, ats_slug, source, last_fetched_at)
jobs(id, company_id, kind job|internship|phd|accelerator|hackathon|event, title, location, url, description, deadline, posted_at,
     stage new|filtered_out|ranked|scored|score_failed|recommended|decided, filter_reason, review NULL|approved|rejected, visa confirmed|likely|unknown|blocked, keyword_score, first_seen_at)
postings(job_id, source, url, seen_at)  -- every place a job was seen
scores(job_id, fit 0-10, interest 0-10, combined (ranking, 0-10), summary, fit_evidence JSON, fit_gaps JSON, interest_evidence JSON, scored_at,
  career-ops rubric 1-5: co_global, co_cv_match, co_north_star, co_comp, co_culture, co_red_flags, co_red_flag_notes JSON,
  co_archetype, co_band strong_apply|apply|maybe|skip, co_decision Apply|Consider|Skip|Research first, co_legitimacy high|caution|suspicious)
recommendations(id, job_id NULL for outreach, company_id, slot_type best|explore, status pending|applied|ignored,
     ignore_reason interest|fit|visa|location|seniority|company|timing|other, reason_note, pitch, checkin_count, created_at, decided_at)
     -- status 'applied' = you decided to apply (an application row exists)
alerts(id, job_id, score, status sent|applied|ignored, reason, reason_note, sent_at, decided_at)
applications(id, job_id, company_id, status intent|applied|outreach_sent|replied|interview|offer|rejected|withdrawn, channel, notes, created_at, updated_at)
application_events(id, application_id, type intent|applied|outreach_sent|replied|interview|offer|rejected|withdrawn|note, note, source, at)
     -- "applications submitted in a period" = application_events with type IN ('applied','outreach_sent') and \`at\` in range
company_research(id, company_id, dossier JSON, outreach JSON, sources JSON, created_at)
company_interest(company_id, reason, input, created_at)  -- companies you flagged with /like, and why
research_reports(id, request, status queued|done|failed, report JSON, created_at)
deadlines(id, org, title, kind accelerator|phd|hackathon|event|job|personal, date YYYY-MM-DD or NULL=rolling, status open|rolling|done|dismissed,
     confidence verified|unverified, evidence, source_url, review pending|auto|approved|rejected — only auto/approved are shown to the user)
emails(id, from_addr, subject, received_at, category job_alert|application_update|opportunity|funding_news|newsletter|noise, summary)
prep_items(id, title, unit, daily_target, weekly_target, total_target, deadline) · prep_logs(item_id, day YYYY-MM-DD, amount, note, at)
contacts(first_name, last_name, company, normalized_company, position)  -- LinkedIn connections
sponsors(normalized_name, name, kvk)  -- the IND register of recognised sponsors (~13k rows)
post_analyses(id, input_text, image_count, extraction JSON {platform, author, summary, companies[{name, domain, context}], ideas[]},
     result JSON {summary, companies[{name, verdict research|maybe|skip, what_they_do, why, visa, next_step}], ideas[{idea, why}], take}, created_at)
     -- LinkedIn / X posts the user sent as screenshots or /analyze text
inbox(id, mode chat|agent, text, received_at, status pending|answered, answer)  -- your Telegram chat with Chotu
tasks(id, type, payload JSON, status queued|running|done|failed, last_error, created_at) · runs(kind, started_at, stats, error)
kv(key, value)  -- e.g. 'beliefs' (what Chotu learned about your preferences)`;

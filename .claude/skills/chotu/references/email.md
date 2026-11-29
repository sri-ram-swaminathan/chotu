# Email triage (`process_email` task)

These emails come from the user's dedicated job-search inbox (Gmail). `task show` gives you the email. Classify it:

| category | meaning | also return |
|---|---|---|
| `job_alert` | lists one or more job postings (LinkedIn/Indeed/Welcome to the Jungle alerts, digests) | `jobs` |
| `application_update` | about an application the user submitted (confirmation, rejection, interview invite, recruiter reply, offer) | `application_update` |
| `opportunity` | one non-job opportunity with a deadline: hackathon, accelerator call, PhD position, fellowship, competition, event | `opportunity` |
| `funding_news` | news about startups raising money, launching or expanding | `companies` |
| `newsletter` | other newsletters and articles | — |
| `noise` | marketing, receipts, security codes, spam | — |

Extraction rules:

- **jobs**: every posting listed. Use the exact URLs present in the email; links are listed at the end under
  LINKS. Skip ads and "similar searches" links.
- **application_update**: `event` is one of `applied|replied|interview|offer|rejected`. Add `action_needed` and a
  `deadline` (YYYY-MM-DD) if the email asks for something.
- **opportunity**: give a `relevance` of 0-10 for the candidate and a `why`. Use `chotu profile --brief` if you
  need it. At 5 or more it's added to the pool; at 6 or more with a deadline within 7 days the user is pinged.
- **companies**: give each a `relevance` of 0-10 (would the candidate want to work there?). At 5 or more it's
  tracked; at 7 or more a dossier is queued.

```json
{
  "category": "job_alert",
  "summary": "one sentence",
  "jobs": [{"title": "", "company": "", "location": null, "url": "https://…", "snippet": null}],
  "application_update": {"company": "", "role": null, "event": "interview", "action_needed": "pick a slot", "deadline": "2026-12-03"},
  "opportunity": {"title": "", "organization": "", "kind": "hackathon|accelerator|phd|event|job", "url": null, "location": null, "deadline": null, "relevance": 7, "why": ""},
  "companies": [{"name": "", "domain": null, "stage": null, "amount_eur": null, "location": null, "what": "", "relevance": 6}]
}
```

Include only the field that matches the category. Fresh job-alert matches go to the alert agent automatically.

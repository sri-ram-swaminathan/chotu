# Watched pages and /add

## `watch_extract`: a watched page changed

These are pages without an API: PhD portals, accelerator calls, startup lists. The engine hashes each page and
only asks you when it changes. `task show` gives the URL, its `kind` and the page text.

- **kind `companies`** (a list of startups, etc.): extract every company listed and rate how relevant each is
  as an employer for the candidate, 0-10 (`chotu profile --brief`). Return
  `{"companies": [{"name": "", "domain": null, "what": "", "relevance": 7}]}`. At 6 or more it's tracked; at 8 or
  more a dossier is queued.
- **any other kind** (phd, accelerator, hackathon, event, job): extract every opportunity listed. Use absolute
  URLs if present, and dates as YYYY-MM-DD. Return
  `{"items": [{"title": "", "organization": "", "url": null, "location": null, "deadline": null, "description": null}]}`.
  Return `{"items": []}` if the page has none (e.g. a cookie wall). Submitting still records the page state.

## `add_job_url`: the user sent `/add <url> [description]`

`task show` gives the page text, the user's pasted text, or a note that the page couldn't be fetched. If it
couldn't be fetched, try WebFetch yourself. If that also fails, `task fail` it and
`chotu send "Couldn't read that page (login wall?). Send /add &lt;url&gt; followed by the pasted description."`.

Extract the job. `description` is the full responsibilities and requirements text, cleaned up:

```json
{"company": "", "title": "", "location": null, "kind": "job|internship|phd|accelerator|hackathon|event", "deadline": null, "description": ""}
```

Then score it: `chotu score next` lists it first. The verdict goes to the user on Telegram automatically.

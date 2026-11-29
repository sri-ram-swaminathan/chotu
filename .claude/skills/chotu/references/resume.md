# Tailored CV (`tailor_resume` task)

This task is queued when the user taps "I'll apply" or "Applying now". `task show` gives the job, the company
dossier, and the master CV with every bullet indexed: `(0) …`, `(1) …`.

Tailor a one-page resume for this role. You may **only** use content from the master CV.

- Pick the 2-4 most relevant experience entries and the 2-3 most relevant projects, with at most 4 bullets
  each, most relevant first.
- For each output bullet, `from` lists the indexes of the source bullets it's based on, and `text` is a
  tightened rewrite that mirrors the job's language where that's truthful.
- Never add numbers, tools or claims that aren't in the cited source bullets.
- **skills**: select and reorder the candidate's existing skills by relevance. Add nothing new.
- **summary**: 2 sentences, only true claims. **headline**: one line aimed at this role.

```json
{
  "headline": "ML Engineer — computer vision & uncertainty",
  "summary": "…",
  "experience": [{"id": "<entry id>", "bullets": [{"from": [0, 2], "text": "…"}]}],
  "projects": [{"id": "<entry id>", "bullets": [{"from": [1], "text": "…"}]}],
  "skills": {"Languages": ["Python"], "ML": ["PyTorch"]}
}
```

The guardrails drop unknown entries and invalid indexes, revert any bullet that has a number not in its
source, and drop skills that aren't in the CV. The engine renders the user's LaTeX template and an HTML
preview and sends both to Telegram as files.

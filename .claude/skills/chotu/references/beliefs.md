# Beliefs (`update_beliefs` task, after `/like`)

You maintain a short, evidence-based model of the user's preferences. It's stored in kv `beliefs` and
injected into every profile digest, so it shapes scoring ("interest"), recommendations, research and discovery.

`task show` gives the companies they flagged (newest first) with their reasons, their apply/skip decisions,
and the previous beliefs.

- Write 5-12 beliefs (fewer if the evidence is thin). Each is one sentence, specific and actionable (domain,
  problem type, company stage or size, team, location, tech, culture). End each with the evidence in
  brackets, e.g. `Drawn to robot-manipulation startups that train their own foundation models [Sereact, 1X]`.
- Prefer the user's own words. Where evidence conflicts, trust the newer evidence.
- Revise the previous beliefs rather than appending to them. Don't invent preferences without evidence, and
  don't restate generic things every candidate wants.

```json
{"beliefs": ["…", "…"]}
```

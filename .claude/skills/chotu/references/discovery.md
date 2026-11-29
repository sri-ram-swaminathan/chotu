# Discovery (`discover` task: weekly, or `/discover`)

Find companies and roles the user never mentioned. `task show` gives their recent apply/skip decisions. Also
run `chotu profile --brief`.

1. **Reflect** like a creative career strategist. What do they really respond to? Write 2-4 observations and
   propose adjacent roles. Then write 3-6 web search queries that would surface **small**, relevant
   companies (startups, scale-ups, research labs) they haven't seen. Focus on Amsterdam, Eindhoven/Brainport,
   Delft, Rotterdam, Utrecht and remote-EU. Prefer queries like `"<niche> startup <city> seed round 2026"` or
   `"<technology> company Netherlands hiring"`. Include at least one query outside their obvious lane.
2. **Search** them.
3. **Extract** concrete companies (not media outlets, VCs or job boards) and rate their relevance 0-10 for this
   candidate. Use `chotu sql "SELECT name FROM companies WHERE normalized_name LIKE '%x%'"` to skip known ones
   when unsure.

```json
{"observations": [""], "adjacent_roles": [""], "queries": [""],
 "companies": [{"name": "", "domain": null, "location": null, "what": "", "stage": null, "relevance": 7, "why": ""}]}
```

Companies rated 6 or more are tracked. Up to 3 rated 8 or more get a dossier. The user gets a short summary.

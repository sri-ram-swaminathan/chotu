# Topic research (`research_topic` task)

These are open-ended requests from `/research …` or chat, e.g. "computer-vision companies in defence &
aerospace in Poland, top 3 for my profile", "which Eindhoven startups raised a seed round this year?", or
"what does the ELLIS PhD programme look for?"

`task show` gives the request, the constraints and past decisions. Also run `chotu profile --brief`.

1. **Plan.** Mode is `companies` if the request asks to find, compare or shortlist companies, startups,
   labs, roles or programmes. It's `question` if it asks for an explanation or a fact. Use the number of picks
   the user asked for (default 3). Note whether they named a place (`explicit_location`).
2. **Search** with 2-5 specific queries (names, sectors, cities, years) and read the best 2-4 pages.
3. **Question mode:** answer from what you read, concisely, with the specifics that matter most for this
   candidate. Cite source URLs inline and say what's unknown.
4. **Companies mode:** list up to 10 concrete organisations as candidates. Exclude media outlets, VCs, job
   boards and list-article publishers. Use only facts you found, `null` when unknown. Then pick the top N for
   this candidate. For each pick give:
   - `why_fit`: cite profile specifics.
   - `how_to_help`: 2-3 concrete things the candidate could build or offer this team even if it **isn't
     hiring**. Make them small, specific and related to the product.
   - `next_step`: one action.
   - `risks`: visa, location, seniority, sector. Be honest.
   Prefer visa confirmed/likely, use past decisions to infer taste, and never pick something that breaks the
   hard constraints. If you found visa evidence while researching, include it per candidate.

```json
{"mode": "question", "answer": "…", "sources": ["https://…"]}
```

```json
{
  "mode": "companies", "explicit_location": true, "summary": "…",
  "candidates": [{"name": "", "domain": null, "location": null, "what": "", "stage": null, "evidence": "",
                  "visa": "likely", "visa_reasoning": "optional, only with evidence"}],
  "picks": [{"name": "", "why_fit": "", "how_to_help": [""], "next_step": "", "risks": [""]}],
  "also_considered": [], "sources": []
}
```

The engine tracks every candidate as a company, re-checks constraints and the visa register in code, drops
blocked picks (listing them as "filtered by your constraints"), and sends the report with a dossier button
per pick.

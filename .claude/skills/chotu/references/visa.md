# Visa checks (`visa_check` task)

The candidate is a non-EU (Indian) graduate who needs work-visa sponsorship (in the Netherlands, the highly skilled
migrant / kennismigrant route through an IND recognised sponsor).

The cheap layers already ran in code: the IND register, the 60-day cache, and the early-stage startup rules.
You're asked only when web evidence is needed. `task show` gives the company, the job location and suggested
queries.

Search (2-4 queries, read 1-2 pages: their careers/FAQ page, job ads that mention visa or relocation, a
government sponsor register for the job's country, e.g. the UK licensed sponsor register or German Blue Card
hires). Then give a verdict:

- **confirmed**: public evidence that they sponsor (careers page, job ads mentioning visa/relocation support,
  a government sponsor register, Blue Card hires).
- **likely**: a large international employer with many foreign hires but no explicit statement.
- **unlikely**: an explicit statement that they don't sponsor, or roles that require citizenship or security
  clearance. For the Netherlands, also an established Dutch company that is **not** an IND recognised sponsor.
- **unknown**: not enough evidence.

Submit:

```json
{"verdict": "likely", "reasoning": "2-3 sentences citing the evidence", "sources": ["https://…"]}
```

"unlikely" companies are never recommended or alerted, so require real evidence for it. Alerts and
recommendations waiting on this verdict continue automatically after `task done`.

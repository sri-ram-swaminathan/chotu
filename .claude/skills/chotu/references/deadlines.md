# Deadline hunting (`hunt_deadlines` task)

Each task is one program from targets.yaml (an accelerator, PhD program or hackathon). It runs daily until a
deadline is known, then weekly. `task show` gives the program, today's date and suggested queries.

Search, and read the program's **own** website first. List **every** batch, cohort or call mentioned from
the last 3 months onwards, including ones whose deadline has passed:

- `batch`: its name ("Spring 2027 (X27)", "Cohort 12", "2027 PhD call").
- `deadline`: YYYY-MM-DD, or `null` if no date is written. **Never infer a date that isn't written down.**
- `status`:
  - `upcoming`: deadline in the future.
  - `open`: applications open now, deadline stated.
  - `rolling`: reviewed on a rolling basis, no deadline.
  - `late_applications`: deadline passed, late applications still accepted.
  - `closed`: deadline passed.
  - `unknown`.
- `evidence`: the exact sentence stating the deadline or status, copied verbatim.
- `source_url`: where you read it.

```json
{"batches": [{"batch": "", "deadline": "2027-03-01", "status": "upcoming", "evidence": "Applications close on 1 March 2027.", "source_url": "https://…"}]}
```

A date only counts as verified if your evidence sentence actually contains it. Reminders go out 14, 7, 3 and
1 days before. When the user mentions a deadline in chat, use
`chotu deadline add --org … --title … --kind … --date YYYY-MM-DD [--evidence …] [--url …]`.

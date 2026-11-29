# Daily recommendations

The rules live in code and `recs pick` enforces them:

- At most 2 pending at once and 2 new per day (`/more` lifts the per-day cap, never the pending cap).
- New ones only when something asked: the 11:00 daily run (after the check-in), a decision that freed a
  slot, or `/more`.
- No company the user applied to, has pending, rejected ("don't like company"), or the visa agent marked
  "unlikely". No job the user was already alerted about. Nothing below the career-ops bar.
- Slot "best" = the single strongest opportunity to act on today. Slot "explore" = an exploration pick (a PhD,
  an accelerator, startup outreach, a visa-"likely" startup), so Chotu doesn't only reinforce what it knows.

## Your part

`chotu recs candidates` shows the slot to fill, its candidates (key, score, career-ops line, visa gate,
summary) and the user's past decisions with reasons.

Choose by weighing the score (a career-ops "Apply" beats "Consider"), the stated goals, and especially the
**past decisions**. Avoid what they keep skipping (and why); lean toward what they applied to. Then write a
one-sentence pitch: why this, why today (deadline, freshness, a specific match with their CV or goals).

```bash
chotu recs pick job:<id> --pitch "Fresh Series-A robotics posting; your [msc-thesis] uncertainty work is exactly their perception problem."
```

- `visa_gate: "needs_check"`: do the queued `visa_check` task first (see `chotu tasks`), then pick.
- After a pick, run `recs candidates` again for the next free slot (the slot type may change).
- If no candidate is honestly worth the user's time, run `chotu recs done` rather than sending filler.
- The engine sends the card (fit/interest, career-ops dimensions, evidence, gaps, dossier, buttons) to Telegram.

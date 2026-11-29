# Company research: dossier and outreach (`research_company` task)

The goal is a dossier good enough to write a highly specific outreach email with a concrete proof-of-work
idea, so the candidate isn't applicant #10,000. It usually concerns a startup or scale-up.

## Do the research

`task show` gives the company row, the open role (if any), the people the candidate knows there (LinkedIn) and
the previous dossier. Then:

1. Find the official website if the domain is missing. Search `"<name> company official website"` and skip
   LinkedIn, Crunchbase, Wikipedia, Glassdoor and similar.
2. Read the homepage and the about/team/careers pages (WebFetch, or `chotu fetch <url>`).
3. Search for funding, investors, recent news (this year), key people (founders, CTO, the likely hiring
   manager), tech stack and hiring signals.
4. **Visa:** if `on_ind_register` is true and the role is in the Netherlands, it's `confirmed`. Otherwise
   look for evidence as in [visa.md](visa.md). Early-stage startups rarely publish a policy: for funded ones,
   say "likely, pitch directly".
5. Stop when you can fill the dossier. Use 3-8 searches or page reads, not 30.

Run `chotu profile --writing` before writing the outreach: you need the CV and the candidate's writing voice.

## Dossier rules

Use **only facts you found**. Write "unknown" rather than guessing. Score `fit_for_me` and `interest_for_me`
0-10 against the candidate profile (5 = neutral). Proof-of-work ideas must be small (1-5 days), concrete,
directly relevant to the company's product, and buildable by this candidate with their skills. On visa: the
candidate needs Dutch/EU work sponsorship. Use `"confirmed"` only if the company is on the IND register or
states that it sponsors.

## Outreach rules

This is cold outreach from a graduating MSc student to one specific person.

- At most 150 words in the body. Open with something specific about **their** company, not about the sender.
- Reference at most two concrete proof points from the profile, using only facts actually in it. Never invent
  metrics or experience.
- Offer the proof-of-work idea as something the candidate will build or share. End with a low-friction ask:
  a 15-minute call, or feedback on the idea.
- Don't mention visas in the first email. No clichés ("I hope this finds you well", "passionate", "synergy").
- Match the tone and phrasing of the writing samples.
- Pick the best recipient from the dossier's people (founder or CTO at small companies).
- If the candidate knows someone there, also write `warm_intro_message`: a short, friendly note asking that
  contact for an intro or advice.

## Submit

```json
{
  "domain": "example.com",
  "dossier": {
    "one_liner": "", "product": "", "customers": "", "business_model": "", "stage": "seed|series-a|…|unknown",
    "funding": {"total_eur": 8000000, "last_round": "Series A, 2026", "investors": []},
    "headcount_estimate": "25", "hq": "Amsterdam", "locations": [], "tech_stack": [], "recent_news": [], "hiring_signals": [],
    "people": [{"name": "", "role": "", "why_contact": ""}],
    "visa_assessment": {"verdict": "confirmed|likely|unknown|unlikely", "reasoning": ""},
    "fit_for_me": {"score": 7, "reasons": []}, "interest_for_me": {"score": 8, "reasons": []},
    "pain_points_i_could_help_with": [], "proof_of_work_ideas": [{"title": "", "description": "", "effort_days": 3}],
    "red_flags": []
  },
  "outreach": {"recipient_name": "", "recipient_role": "CTO", "channel": "email|linkedin", "subject": "", "body": "",
               "proof_of_work": {"title": "", "description": "", "effort_days": 3}, "warm_intro_message": null, "follow_up_days": 5},
  "sources": ["https://…"]
}
```

`outreach` may be `null` when there's genuinely nobody to write to. The engine stores the dossier, updates the
company (domain, stage, funding, headcount, visa verdict) and sends the Telegram summary with a
"Show outreach draft" button.

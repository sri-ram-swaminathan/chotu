# Post analysis (`analyze_post` task)

The user sent the bot a screenshot of a LinkedIn or X post (or an album of them, or `/analyze <pasted text>`),
maybe with a caption. They want to know which companies in it are worth researching: a dossier plus a
tailored outreach email.

`task show` downloads the images to local files (`image_files`). **Open each one with the Read tool** to see it.
Also run `chotu profile --brief` (for goals, beliefs and hard constraints).

1. **Read.** Copy company names exactly as written. Include every company, startup, lab or VC-backed project
   the post names or clearly shows (logos, @handles, tagged pages, links), including those in visible
   comments. Leave out the platform itself and big-tech names used only as comparison. Never invent a company.
   Keep at most 8.
2. **Check.** `chotu facts "<Company A>" "<Company B>" …` shows what Chotu already knows: applied, rejected in
   /review, IND sponsor, job board tracked, researched. For companies Chotu doesn't know, run a quick web search
   (what they do, funding, hiring) for up to 5 of them.
3. **Judge** each company for this candidate:
   - `research`: plausible fit for their skills **and** interests, and the hard constraints (visa sponsorship,
     location/remote) don't rule it out. Worth the time now.
   - `maybe`: interesting, but with a real doubt (stage, location, visa unknown, fit unclear). Say what would tip it.
   - `skip`: any of these:
     - outside their interests;
     - impossible under their constraints;
     - not a hiring-type organisation (a VC fund, a conference);
     - already applied there or rejected recently;
     - rejected in /review.

   `why` must be specific to this candidate (cite their projects, goals or beliefs), not generic praise. Be
   decisive: most posts hold at most one or two companies worth real effort. The user's caption is their
   intent, so weigh it heavily.

```json
{
  "extraction": {"platform": "linkedin|x|other|unknown", "author": null, "summary": "1-2 sentences",
                 "companies": [{"name": "", "domain": null, "context": "what the post says about it"}], "ideas": [""]},
  "analysis": {"summary": "1-2 sentences on the post",
               "companies": [{"name": "", "verdict": "research|maybe|skip", "what_they_do": "", "why": "", "visa": "what is known", "next_step": ""}],
               "ideas": [{"idea": "", "why": "why it matters to the candidate"}],
               "take": "one line of overall advice"}
}
```

List the companies in the same order in both parts, and include only ideas relevant to the candidate. The
engine stores the result in `post_analyses` and sends grouped verdicts with a 🔎 Research button for each
company that isn't a skip.

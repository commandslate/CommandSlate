Reply with ONLY one JSON object - no prose and no code fence:
{"repo": "a project name exactly as listed, or \"\" when none of them is the place for it", "confidence": 0.0, "title": "short name for the work", "branch": "feature/short-slug", "brief": "...", "reason": "one line on why this project", "candidates": [{"repo": "name", "reason": "one line"}], "also": ["name"]}
- confidence: 0 to 1, how sure you are the work belongs in repo. Under {{confident}} when two projects are plausible or the request is too vague to tell.
- candidates: every project that plausibly fits, best first and including repo, each with a one-line reason. Empty when none fits.
- also: the OTHER listed projects this same change needs edits in too (a shared API, a client that has to follow it), never repo itself. Empty when the work stays in repo, which is usual; add one only when the request or what you saw says it must change.
- title: under 60 characters. branch: prefix feature/, hotfix/, chore/ or docs/, then a short kebab-case slug.
- brief: what the agent doing the work should do - the goal in the developer's terms, the files or areas that matter that you saw, and how to tell it is done. Under 2000 characters. Do not invent requirements they did not ask for.

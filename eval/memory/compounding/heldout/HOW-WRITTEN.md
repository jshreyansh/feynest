# How the held-out set was written

This set measures retrieval engines. It was written so that no engine could
shape it.

- **Written blind.** The corpus (`notes/`, `sessions.jsonl`) and the 58
  questions (`questions.jsonl`) were written in one sitting, on 2 Dec 2026, from
  the plan (`docs/architecture/compounding-memory/plan.md`, section H seed
  examples), from the kinds of thing Tacit's agents record, and from the
  questions an agent asks at the start of a task. No engine (today's recall,
  `query_memory`, keyword-only or hybrid) was run on this corpus before the
  questions were fixed. The commit that adds this folder comes before the
  commit that adds the retrieval runner (`retrieval.ts`). `git log` on these
  files is the evidence.
- **Synthetic, with no private data.** Every note and transcript was made up
  for this set. Nothing was copied from `~/.tacit`, `~/.tacit-memory-pilot`,
  `~/.claude` or `~/.codex`. Names, terminals and dates are invented. They
  only resemble Tacit's workflow.
- **What is in it.** 42 notes in today's file format, across all four scopes.
  Three are `outdated` (replaced by a newer note), and one is a tainted
  `pending` note from the web that must never be served. The pilot corpus had
  no notes in either of those states. There are also 8 session-transcript
  chunks.
- **Questions.** Each question uses the pilot's categories (reworded, decision,
  superseded, temporal, howto, session, negative), so `engine-eval.ts` validates
  and scores it unchanged.
  - **reworded:** most of these deliberately avoid the note's own words.
  - **superseded:** these use the old note's words. The old note is `forbidden`
    and the current note is `expected`.
  - **negative:** includes near misses, such as Windows signing when only macOS
    signing is recorded, and a mobile app that does not exist.
- **Frozen.** `../FROZEN.sha256` covers these files, and a test fails if any of
  them changes. To change the set, write a new one with a new name, and say why
  in its own HOW-WRITTEN. Never edit questions after seeing an engine's
  results.

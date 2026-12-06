# Compounding work in Feynest: merged plan (T-38)

Status: planning, agreed in parts with the user on 2 Dec 2026. Nothing built yet.
Inputs: [brief.md](brief.md) (Claude's first take), [codex-review.md](codex-review.md)
(Codex's independent review). Visuals are drawings 1–8 on the workdesk canvas.

## Goal of the first release
The foundation, built properly. A correction or successful workflow happens once →
Feynest turns it, locally, into a scoped lesson linked to its evidence → a different
agent uses it on a later, changed task → the user corrects less → a lesson that
stops being true stops being served. The curator confirms with the user on every
run at first and asks less over time. Not in this release: Feynest acting on its
own, screen or outside-app recording, SKILL.md export.

## Positioning
Not a new category: Hermes (agent-written skills + Curator), OpenClaw dreaming
(imports Claude/Codex/Hermes memory, provenance gates), Zep Agent Skills (verified
traces → versioned procedures; cloud only), Devin and Codex memories already do
parts. Feynest's combination: private and local, across different CLIs on one
workdesk, using the board's real evidence (your decisions, checks, handoffs),
notes you can read, and a measured gain on later work.

## Facts from the code
- Notes are markdown with frontmatter (scope, kind, status, author, harness,
  sources, supersedes/replacedBy, tainted). Good base; needs version history,
  procedure fields, an admission/usage ledger and safe concurrent writes.
- Bug (verified in shared/memory.ts planWrite): a *pending* replacement marks the
  note it replaces outdated at once, so the current decision vanishes before the
  new one is approved. Fix in phase 1.
- Telemetry is a live 200-event buffer of counts and states, not a history. The
  durable sources are the decision record (capture), the task board (tries,
  checks with saw/says, decisions) and masked transcript copies kept at run end.
- "Done" is not a verified procedure; "run ended" can mean 5 quiet minutes;
  dropped is not failed.
- Launch brief is capped (9,000 chars, ~2,250 tokens; 6,000 when the CLI loads
  its own memory), so serving adds little to agent token use.

## Architecture (drawings 1, 2, 4)
1. Capture: an episode assembler joins task + try + part, decision-record
   entries, transcript spans and checks into small manifests that point to the
   evidence, with gaps and web taint marked. Recorded from day one.
2. Curate: main process schedules (idle, after stable reports, budgeted,
   resumable); the runner is pluggable (an agent the user assigns, e.g. OpenCode
   with free Big Pickle, or a local model downloaded on demand into Feynest's app
   support folder, never in the DMG). The runner only proposes, with sources;
   deterministic code checks scope, taint, conflicts, revisions and applies.
3. Learned objects, markdown, versioned:
   - Decision/preference: who said it, rule, why, what it replaced.
   - Procedure: use when / don't use when, steps, expected checks, stop
     conditions, approvals needed, environment, supporting and failing attempts.
   States: candidate → admitted → needs revalidation / superseded / archived;
   strength provisional → proven. Rare rules are never auto-archived. Archive ≠ erase.
4. Engine (T-36), utility process: keyword + meaning search, both built in. Gates before ranking: scope (incl. sessions), status,
   taint, environment. Current decision beats history. Says nothing when nothing fits.
5. Serve: brief carries standing decisions + procedure titles; full procedure on
   demand (get_procedure) with its evidence. Served / applied / outcome recorded
   separately. A learned "publish" never grants permission.

## Levels: "Not now" must still be a big step up (drawing 7)
- Level 0, default, no setup, no download: the new engine with meaning search
  built in (user, 2 Dec: meaning search ships in the app; a small quantized
  embedding model plus ONNX runtime, size measured in T-36); the working agent
  proposes 1–3 lessons at finish_task (same review card); the user's board
  answers, approvals and Looks good become decisions without a model; "Remember
  this" on any chat message; activity recorded so a later curator can backfill.
- Level 1: + background curator, either an agent the user assigns (e.g. OpenCode
  free) or ONE local model that Feynest picks, tests and offers as a one-click
  download (a few GB, runs only when idle). Not bundled.
- No setup screen; nudges at the right moment: "you told agents this 3 times",
  "search found nothing for X".

## Admission and graduation (drawing 3, 7, 8)
- Saved automatically with an evening digest + Undo: explicit corrections and
  low-risk facts (once that kind is switched to automatic).
- Waits in Needs you (one compact card per curator run, review opens in Memory):
  procedures, web-derived material, "you"-scope promotions, conflicts.
- Graduation, blending Claude Code's "don't ask again", OpenClaw's gates and
  trust-tier research: a "save this kind automatically" checkbox any time; a
  suggestion after ~10 unchanged confirmations in a row; a reject or undo
  sends that kind back to asking; procedures need ≥2 successful uses on
  different tasks before they can save on their own.

## Use cases = acceptance tests
1. A correction survives an agent swap (e.g. the reading-surface overlay reversal).
2. A hard-earned procedure transfers to a changed task, done by a different agent.
3. An old approval never becomes standing permission (release traps).
4. Environment drift: procedure withheld or revalidated, downgraded on failure.
5. Cross-agent continuity across retry, handoff and restart.
6. Unrelated question → nothing; other-folder canaries never leak; web text
   saying "save this as a rule" never becomes a rule.
7. Forget and recover: deleted stays deleted after reindex; interrupted promotion recovers.

Proof of value: compare today's recall, the hardened engine on the same evidence,
and engine + curator, at equal context budget, on held-out future tasks; also
keyword-only vs hybrid. Gate: ≥20 points more tasks independently done, or ≥30%
fewer user corrections; zero leaks, zero unauthorized actions, ≥95% correct
abstention. Then a few days of real use with a "learned / reused / corrected"
ledger. Start with the 7 use cases as fixtures and grow; runs use free tools
(OpenCode Big Pickle, local models), never paid services.

## Order of work (drawing 5)
0. Plan: this document, brainstorm, freeze tests.
1. Memory store v2: versions, procedure kind, ledger, pending-replacement fix, safe writes.
2. Engine (T-36): utility process with built-in keyword and meaning search,
   scope gates, current-decision ranking, abstention, and a held-out comparison
   including keyword-only retrieval.
3. Episode assembler.
4. Curator in confirm mode: OpenCode Big Pickle vs a downloaded local model side by side.
5. Serving + feedback: procedures in brief/get_procedure, usage and outcomes, revalidation.
6. Memory panel (T-31) around learned items, curator settings, digest.
7. Prove + ship: paired runs, real use, then one release with the T-35 fixes after the user's OK.

## User answers so far (2 Dec 2026)
1. First release = the foundation; confirm each run at first, fewer asks later.
2. Feynest's own data only, this workdesk/folder; no screen recording; derived
   notes may go to the hosted CLIs the user runs.
3. Pluggable curator: try a local model and OpenCode Big Pickle; models download
   on demand, never bundled.
4. Admission as above.

## Brainstorm points and Claude's recommendations (drawing 6)
- A. Manager chat without a task: an episode for decisions and corrections only;
  procedures only from tasks with checks.
- B. Corrections: the curator reads them from the conversation; optional
  "Remember this" as a strong signal.
- C. Superseded: meaning search is built in. Only the curator's local model is a
  download, offered by the "you told agents this 3 times" nudge or in Memory settings.
- D. Curator agent: hidden by default; status and log in Memory, "open its terminal".
- E. Proposals: one compact card per run in Needs you, review in Memory.
- F. Graduation: as in "Admission and graduation".
- G. SKILL.md: not in v1; Feynest tools only; never write into native CLI homes.
- H. Seed examples, user to pick 2–3: test with OpenCode not Claude/Codex; no
  commit/push/republish without OK; dev app CLI needs `env -u …` or it hits the
  real board; keep chat requests compact; remove the reading-surface overlay.

## Where Claude and Codex differ
- Codex: the curator model is engineering's pick, local only. The user chose:
  try both a local model and OpenCode Big Pickle.
- Codex's eval is heavier than can run with free tools; start smaller, grow if unclear.

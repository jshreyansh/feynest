# Compounding work in Feynest: memory + activity + curator (review brief)

Written by Claude for Codex's review (T-38), 2 Dec 2026. Restored after /tmp was
cleared by a restart.

## The user's vision (their words, lightly cleaned)
"A good workdesk and folder level memory, along with the activity captured in an
amazing manner, can be truly helpful — that's the promise of Feynest: the memory,
the activity (auto telemetry, sort of local), along with a curator like in
Hermes, can make it like your work and decisions get remembered. Eventually the
promise is that you don't have to skillify things; rather, based on what you do
across the workdesk, the curation of memory and data of your workflow is
automatically enriched for agents to use next time directly, so your work
compounds. Merge the concept of curators and memory cycles in leading harnesses
(OpenClaw, Hermes…) with our philosophy of activity/telemetry recording plus a
memory engine. Best user flow: I do the work on the workdesk and next time it's
already compounded; I don't have to separately make skills and test them end to
end — just some decision-making in the middle, and most of the work is inferred."
They want to finish and properly test the new memory system before publishing it
together with the pending UI fixes, and be sure it is "much much more valuable"
for what it was intended.

## Where things stood (2 Dec 2026)
- Memory: markdown notes in ~/.feynest/memory with scopes you / workdesk / folder /
  worktree; manager-only handover; `remember`, `forget`, `recall` (notes +
  decision record), `query_memory`; a memory brief injected at agent launch.
  Each CLI keeps its own memory; Feynest reads it, never writes. Web-tainted notes
  go to review. Code: shared/memory.ts, electron/memory-store.ts,
  electron/memory-ipc.ts, shared/recall.ts, MemoryView, ActivityView.
- Activity: local telemetry service, decision record, Activity page, task board
  (Done-when lines, parts, tries, reports, checks, decisions, Looks good, drops).
- T-34 pilot (branch memory-engine-pilot, worktree /Users/openclaw/tacit-memory-engine,
  docs/architecture/memory-engine-pilot.md there): Node SQLite FTS5 + MiniLM
  hybrid hit@5 77% vs 4.5% for searchNotes; no abstention; superseded decisions
  sometimes ranked; sessions not scoped; questions not held out; not packaged.
- T-36: harden that engine. T-31: Memory panel mockup (mockups/memory-panel-t31.html).

## Claude's first take
Prior art: Hermes Agent (agent-written SKILL.md + background Curator), OpenClaw
dreaming, Letta sleep-time agents, Screenpipe, Zep Agent Skills / Work2Skill /
"Record a skill". Claimed Feynest angle: Feynest holds verification signals (accepted
tasks, checked lines, tests, corrections) across many agents and CLIs, so it could
compile verified cross-agent procedures and decisions without hand-written skills.
Proposed order: problem statement + use cases → T-36 → curator → Memory panel.

## Hard constraints
Open source and local only, no hosted APIs or paid services for the engine.
Markdown notes stay the source of truth; indexes rebuildable. Never write to
~/.feynest, ~/.claude or ~/.codex from outside Feynest (read only). Private data stays
out of the repo. Platform boundary: system capabilities reach React only via
window.feynest.

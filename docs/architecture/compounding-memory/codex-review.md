# T-38 — Independent Codex review

2 December 2026. Review of Claude's first take in `brief.md`, not an agreed plan yet. No implementation, commits, model downloads, or writes to agent/Feynest home directories were performed. Public sources were researched independently. Product descriptions below are documentation claims, not features I ran or comparative performance measurements.

## Verdict

**Request changes to the plan before implementation.** The direction is sound, and T-36 should precede T-31. However, “verified, cross-agent, no hand-written skills” is not a new technical category, Feynest's evidence is weaker and more fragmented than the first take implies, and retrieval improvement alone cannot demonstrate compounding.

The first release should demonstrate a narrow loop: **a correction or successful workflow happens once; Feynest derives a scoped, evidence-linked lesson locally; a different agent uses it on a later, changed task; fewer user corrections are needed; an invalidated lesson stops being served.** Automatic execution and outside-app surveillance are separate products and should stay outside this release.

My main amendments:

1. Separate observed evidence, user acceptance, agent claims, and demonstrated reuse. A task in Done is not a verified procedure.
2. Add an evidence/joining milestone before the curator. Do not dump the live telemetry stream into the semantic index.
3. Use a dedicated, bounded local generation worker. MiniLM retrieval does not provide a curator, and a local CLI calling a hosted model does not satisfy the rule.
4. Evaluate engine benefit and curator benefit separately, on future tasks with a fixed context budget.
5. Treat learned procedures as conditional, versioned guidance, never executable authority. Existing permission checks remain authoritative.
6. Make deletion, invalidation, concurrent writes and taint propagation part of the design before automatic promotion.

## 1. Prior art and the actual differentiation

### Hermes: distinguish learning from maintenance

Hermes already creates procedures automatically after novel workflows, failures and user corrections; foreground and background learning can write skills. Its Curator maintains that library. Current docs say deterministic inactivity transitions run by default, while LLM consolidation is **off by default**, potentially taking 50–100 calls when enabled. The interval is checked on inactivity rather than being a cron job. Default stale/archive ages are currently 14/30 days; these are implementation settings, not an approach Feynest should copy. Pinning, dry runs and recoverable archives are useful precedents. Sources: [Skills System](https://hermes-agent.nousresearch.com/docs/user-guide/features/skills), [Curator](https://hermes-agent.nousresearch.com/docs/user-guide/features/curator).

Claude is right about maintenance, but “add a curator” conceals two different jobs: extracting a reliable lesson from work, then maintaining its applicability. Neither archival by non-use nor another model's approval establishes correctness. A rare release procedure should not disappear simply because it has not been used for a month.

### OpenClaw: more than promoting popular recall hits

OpenClaw's documented dreaming already combines rule-based recall-frequency/query-diversity gates, a tool-free consolidation completion, source-evidence-based writing, supersession and taint gates. It keeps a human-readable diary. It also imports Markdown memory from Codex, Claude Code and Hermes without modifying the originals. This directly weakens a broad claim that cross-harness memory plus provenance is unique. Frequency is still a salience signal, not verification of a procedure. Source: [Memory overview](https://github.com/openclaw/openclaw/blob/main/docs/concepts/memory.md).

### Letta: versioning and concurrency matter

Letta documents git-backed MemFS and background dreaming that reviews conversations; optional agent review occurs in a second conversation and is not user approval. This is a precedent for independently scheduled consolidation and reviewable file history, not independent correctness evidence. Feynest should borrow version/diff/rollback semantics without adopting Letta's service architecture. Source: [Memory & dreaming](https://docs.letta.com/configuration/memory).

### Zep: the closest conceptual prior art

Zep explicitly captures ordered traces with outcomes, compiles task-family procedures, admits or rejects new versions, cites supporting runs in steps, serves procedures at task time and records subsequent use/outcomes. It distinguishes verification strength and counts initial attempts plus retries as one attempt family. It supports transferring a version to another agent with destination admission. This substantially overlaps the proposed “verified, cross-agent, automatically learned procedure” story. Its documented Agent Skills availability is Zep Cloud, so it is **reference architecture, not an eligible dependency**. Sources: [Agent Skills](https://help.getzep.com/agent-skills), [Share Agent Skills](https://help.getzep.com/agent-skills/publish-skills).

### Screenpipe and Work2Skill: capture does not equal learning

Screenpipe supplies local screen/audio history, search, app/window/time filters and pipes/integrations. Its privacy boundary depends on selected models and integrations: local recording does not guarantee all later processing stays local. Feynest already has higher-value task/decision structure than raw pixels for its initial use cases; importing an ambient recorder adds consent, storage and noise problems. Sources: [Local API reference](https://docs.screenpipe.com/cli-reference), [Privacy data flow](https://docs.screenpipe.com/privacy-data-flow).

Work2Skill is independent research on inducing reusable GUI procedures from synchronized demonstrations screened for successful completion. Its reported downstream gains support testing execution outcomes rather than only retrieval. They do not show that arbitrary workdesk activity is sufficient, that self-review verifies procedures, or that a small local model can achieve those gains. Source: [Work2Skill paper abstract](https://arxiv.org/abs/2610.12984).

### Mem0: extraction/update/search is available locally, but insufficient

Mem0 has an OSS library/server and configurable LLM, embedding and storage components. Defaults include hosted OpenAI generation and embeddings. Configuring Ollama only for generation does not make the entire pipeline local; its own example retains an OpenAI embedding key. Useful comparison for fact extraction/update and metadata filtering, but it does not remove Feynest's need for task-linked evidence, safe admission and reuse evaluation. Sources: [OSS overview](https://docs.mem0.ai/open-source/overview), [Ollama configuration](https://docs.mem0.ai/components/llms/models/ollama).

### Coding agents already learn without manual skill writing

* **Claude Code:** auto memory saves preferences, corrections and project lessons, shared across repository worktrees; skills remain a separate mechanism for larger conditional workflows. Memory is context, not enforcement. [Memory documentation](https://code.claude.com/docs/en/memory).
* **Codex:** optional local memory files are generated from eligible prior chats by background extraction/consolidation; controls distinguish contributing to memory from using it and can exclude tool/web-assisted chats. Local file storage does not imply local model inference. Record & Replay also demonstrates a workflow-to-skill product precedent. [Memories](https://learn.chatgpt.com/docs/customization/memories), [Record & Replay overview](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan).
* **Cursor:** documented project Memories already included background generation and user approval; current automations can persist named memory entries and explicitly warn of poisoning by untrusted input. This is prior art, without claiming every current Cursor surface behaves identically. [Memories release](https://cursor.com/changelog/page/15), [Automations](https://prod.cursor.com/help/ai-features/automations).
* **Devin:** current Memory/Dreaming uses Markdown in a persistent Git drive, source-session references, concurrent-write handling and periodic consolidation. Deliberately authored Skills remain distinct from personal learned memory. Old Knowledge documentation is deprecated, so a comparison confined to manual Knowledge/playbooks is stale. [Memory and Dreaming](https://docs.devin.ai/product-guides/memory), [Knowledge migration notice](https://docs.devin.ai/product-guides/knowledge).

**Positioning I would defend:** Feynest can make work compound privately across heterogeneous CLIs, using workdesk decisions, task checks and cross-node handoffs as evidence, with inspectable local notes and measured transfer to later work. This is a coherent product combination, not a claim of invention or a proven advantage today. None of this research establishes that competitors lack verification signals; Zep explicitly has them.

## 2. What the code actually does

Read against `/Users/openclaw/tacit` at HEAD `f7caaa0f14d963b9cfeef542bbf8f485b5fc27f6`, including existing uncommitted changes, and pilot worktree HEAD `88601d7c5df5840e1e24dcccfeac662476f7f18e`. The primary working tree is already dirty with unrelated/pending work. Findings describe inspected files, not an immutable release snapshot.

### Memory

* `shared/memory.ts:38–84`: four scopes; `active | pending | outdated`; author/harness, timestamps, web taint, sources and replacement links already exist. Lifecycle is not absent; usage, revision history and procedure validity are absent from this model.
* `shared/memory.ts:252–294`: same-name updates overwrite the current body, exact normalized duplicates are skipped, sources are capped at ten, and `replaces` marks the previous note outdated. These are useful primitives, not a versioned evidence ledger. A new **pending** replacement still marks its predecessor outdated immediately. That can remove the currently usable decision before the replacement is accepted. Promotion must stage the replacement and commit supersession on admission.
* `electron/memory-store.ts:120–168`: individual files are written by temporary file plus rename. A replacement writes two separate files; this is not an atomic multi-note transaction. There is no expected-revision check on these writes. Automatic curator/agent edits need conflict detection and crash recovery.
* `shared/memory.ts:366–489`: launch briefs have a character budget and clip note bodies at 600 characters; facts/references can be loaded lazily. A longer learned procedure cannot safely rely on its body being injected in full. Record delivery separately from actual application.
* `electron/memory-store.ts:245`: the concrete native-memory reader here reads Claude's project memory. `shared/memory.ts` recognizes a Codex label, but repository search found no matching Codex native-memory reader. The brief overstates symmetric native-memory integration. Cross-CLI sharing of Feynest's own notes is already real; universal ingestion of each CLI's own memory is not established.

### Recall

* `shared/recall.ts:83–171`: hard structural filters followed by lexical BM25, recency and a curated-note boost. This is a different search path from `shared/memory.ts:503`'s all-query-words substring note search. The pilot baseline is **searchNotes**, not a measurement of every existing recall capability.
* `electron/recall-service.ts`: durable record/journal documents are flattened for search/display; richer capture evidence is not all retained in the resulting `RecallDoc`. A curator should read original evidence, not infer source authority from display summaries.

### Three different kinds of activity

| Source | What is present | What it does not establish |
|---|---|---|
| Live telemetry (`shared/telemetry.ts`; `electron/telemetry-service.ts`) | PTY input/output byte counts and times, process snapshots/foreground tool, session attachment confidence, tool start/end identifiers, tokens/context, turn/permission/error state, worktree/git activity and Axiom contract validity | A durable task trace, full tool arguments/results, semantic success, or a successful test for every tool completion |
| Durable decision record (`shared/capture.ts`; `electron/capture-service.ts`) | Prompts distinguished by user/app/harness/agent source; spawn/close/rename, typed wires, tracked handoffs, browser action metadata, worker/run boundaries, session links, memory writes with web provenance, drawing decisions, topology; v2 IDs, actor, task/session refs, input/output/evidence refs and privacy fields | Every optional join/evidence field being populated; every browser action carrying its page content; reliable semantic episode boundaries |
| Task board (`shared/task.ts`; `electron/task-evidence.ts`) | Tries/parts, user decisions and requests, completion reports, checked lines with `saw | says | no`, file changes, stale reports, closure attribution; observed recognized test commands and whether changes followed | A machine-checked proof for each Done-when line, step-level causality, or a reusable procedure valid in another environment |

Important details:

* `electron/telemetry-service.ts:1923–1944` appends events to `state.events`, then trims to `eventLimit` (default 200 at line 44). This buffer is **not a durable activity database**. Main callbacks persist selected state/session facts into capture, not the whole telemetry stream.
* PTY events record byte counts (`:802`, `:843`), not terminal text. Normalized session events retain `raw_ref`; hook pre/post events generally retain tool names, while latest tool detail lives in the snapshot. Some prompt/error text is present. “Telemetry has all commands/results” would be incorrect.
* `electron/transcript-keeper.ts:11–78` already keeps masked session copies at run end, including Claude subagents, supporting Claude/Codex/OpenCode via provider-specific handling. Do not propose transcript capture as entirely new. Copy failures are logged; source availability and copy completeness still need to be represented in the learning episode.
* Task evidence does more than self-report: `electron/task-evidence.ts:13–55,100–143` recognizes test commands and tracks a checkpoint, with limits on background commands and provider payloads. But it keeps the latest observed test per terminal in memory. `shared/task.ts:565–610` marks most checked lines `says`; `saw` requires a matching observed test. Human acceptance proves acceptance of that result, not every inferred workflow step.
* An Activity “run ended” may simply mean five quiet minutes or a new run starting (`shared/capture.ts:300–320`). Never use that as a success label. Similarly, a dropped task might be deprioritized, not a failed technique.

**Missing for compounding:** a durable episode assembler with explicit coverage/confidence, task-try and transcript-span joins; versioned procedure candidates and admission reasons; environment/precondition fingerprints; observed-use/outcome feedback; invalidation/deletion lineage; and a bounded local curator. The capture schema already has much of the envelope; populate and test it rather than inventing a parallel universal event store.

### Pilot: promising, with substantial limits

Read `docs/architecture/memory-engine-pilot.md`, `eval/memory/CANDIDATE-RESULTS.md`, `electron/memory-engine.ts`, and the actual Node runner `eval/memory/runners/in-process.mjs` in the pilot worktree.

* Node FTS5/BM25 plus MiniLM: 77.3% positive hit@5 versus 4.5% baseline, on 66 positive queries plus six negatives. Baseline searches notes; candidates additionally search 891 session chunks. This is an end-system improvement estimate with unequal information access, not an isolated embedding effect. Add same-corpus lexical and semantic ablations.
* Questions were not held out; session labels count any chunk of the correct session. A matching session is not proof that the decisive evidence span was retrieved.
* Both candidates returned superseded targets in two of six forbidden traps and neighbors for every negative. A threshold on reciprocal-rank-fusion scores alone is weak evidence of relevance: those scores are rank-based, not probabilities. Calibrate abstention from actual relevance signals on separate data, with a coverage/precision tradeoff.
* Pilot `MemorySearchOptions` and `MemorySessionHit` lack an explicit folder/workdesk audience for sessions. In `memory-engine.ts:255–278`, notes are checked against visible file paths; sessions are admitted when requested without an equivalent scope check. Overfetch-then-filter can also starve relevant scoped results. Scope needs to constrain candidate selection, including sessions.
* The runner loads the model and warms it in each search invocation; reported 7.3 ms/query excludes startup. The report gives roughly .810 s for a control search process including startup/warmup. Measure real API/tool latency and cold launch, not just warm inner-loop timing.
* Embedding truncation is 256 tokens; vectors are exhaustively compared. Fine for this corpus; it is not a long-trace understanding or scale demonstration.
* Runner failures fall back to note search with logging; cold-index queries also do so. Production callers/UI need an explicit degraded state and source coverage, especially when requesting sessions. Empty/no-evidence and engine unavailable are different answers.
* Native packaging, Electron `node:sqlite`, ONNX signing/architecture support, offline model availability, bounded rebuilds and UI responsiveness remain T-36 work. Development install/RSS measurements are not shipped resource promises. The historical low free-disk report makes a multi-GB generation model an additional feasibility gate.

## 3. Proposed architecture: capture → curate → serve

This is my proposed revision for the merged plan, not implementation authorization.

### Capture: assemble bounded evidence episodes

Use the existing record, task store, checkpoints and masked transcript copies as sources. A resumable assembler processes changes after a watermark and emits a small episode manifest: scope/audience; board task+try+part separately from Activity run ID; session spans/tool call IDs; actor/source; relevant artifact hashes; environment/tool versions; observed checks and acceptance; failures/corrections; capture gaps; and taint lineage. References point to the original evidence. Avoid copying entire transcripts into every episode.

Do not infer that every action before an accepted result was necessary. Separate explicit decisions (one authoritative correction can suffice), exploratory evidence, and procedure candidates (need outcome evidence). Bound each episode to a task objective/try, allowing multiple sessions and agents; time windows alone are insufficient. Unknown provider coverage must stay unknown.

### Curate: deterministic policy around a local model

Main process owns scheduling, scoped input selection and validated output application. A separate, sandboxed local process runs extraction/consolidation using an open-source inference runtime such as [llama.cpp](https://github.com/ggml-org/llama.cpp) and a separately evaluated, suitably licensed local instruction model. The selected MiniLM embedding model cannot generate lessons. Do not invoke a subscription CLI, install a hosted SDK, or fall back to cloud inference. Choose the exact weights only after extraction-quality, license, RAM/disk and latency measurements on supported hardware; selecting a brand is engineering work, not a prerequisite question for the user.

The model receives bounded evidence and returns a schema-validated proposal with source spans and proposed changes. It gets no shell, browser, arbitrary file-write or general memory-admin tools. The deterministic controller checks scope, source identity, taint, contradictions, permissions and revisions. Invalid proposals are rejected with visible reasons. Model self-confidence is not a verification score.

Schedule after stable task reports/corrections with a short idle debounce; batch multiple events. Use one leased writer per memory scope, idempotent episode/version IDs, resumable watermarks, cancellation and finite retry/token/time budgets. Skip under low disk/memory/battery pressure and show the skip; never interrupt foreground work to finish a sweep. Manual “review recent work” uses the same queue. No daily full-history resummarization.

### Durable learning objects

Keep Markdown canonical. Extend notes compatibly with versioned, inspectable metadata; keep bulky evidence in a private ledger/manifests. Indexes, embeddings and serving caches are rebuildable. Derived eligibility/usage indexes must rebuild from durable admission/use records rather than becoming hidden sources of truth.

Distinguish:

* **Decision/preference:** authoritative speaker, scope, current rule, rationale, evidence, supersession; a user correction can supersede earlier advice immediately under the chosen admission policy.
* **Procedure:** use-when/do-not-use-when, preconditions, parameterized steps and expected checks, stop conditions, risks/required approvals, environment constraints, supporting and contradicting attempts, last validation, revision and status.

Candidate → admitted → needs revalidation/superseded/archived are eligibility states; evidence strength is a separate dimension. A procedure supported by one successful attempt remains provisional. Repeated retries of that attempt are not independent corroboration. Matching tests establish only what they test. Do not auto-archive explicit rules because they are rarely retrieved.

Promotion writes a durable version and admission event, checks expected revision, then updates current pointers/indexes atomically or through a recoverable journal. A staged pending candidate must not retire an active predecessor. Preserve previous versions for rollback; a genuine privacy erasure must also purge retained copies, embeddings and derived descendants according to policy. Archive is not erasure.

### Serve: guidance with evidence, not automation

Hard audience/scope/status/taint/environment gates run before ranking. Preserve exact structural recall queries. Use hybrid retrieval for eligible decisions/procedures and a separately labeled historical-evidence lane for transcripts. Historical statements cannot silently outrank the current decision. Detect stale preconditions and return “revalidate” or abstain.

Launch briefs retain compact standing decisions plus relevant procedure titles; full procedure content is fetched on demand through shared Feynest tools with version, sources, applicability and caveats. Explain: learned from which task, supported by which checks, used where, contradicted by what. Record `served`, agent-claimed `applied`, independently observed outcomes and user corrections separately. Merely retrieving a note must not increase its truth or trigger repeated self-promotion.

React receives read/review/control operations only through `window.feynest`, typed preload and narrow validated IPC; local inference/file access stays outside React per the platform-boundary doc. A learned “publish” procedure never grants publication permission. Existing task approvals and sandbox restrictions still apply.

**Delivery privacy needs an explicit boundary:** a locally curated note injected into a hosted coding-agent prompt leaves the machine. Local storage/inference alone cannot justify “nothing leaves the machine.” Default sensitive/raw episodes must not be exported to any harness; define eligibility of concise derived notes for each recipient before implementation.

## 4. Concrete use cases and acceptance tests

All thresholds below are **proposed gates**, not measured results. Use synthetic/private local fixtures and local inference; do not send private traces to evaluation services or use paid model judges. Manual outcome review can supplement deterministic checks.

| Use case | Setup and checkable acceptance |
|---|---|
| Correction survives agent swap | Present the earlier “80% visibility” instruction, then the user's correction to remove the Manager reading-surface overlay. Later start a different harness with a paraphrased task. It follows the current correction, cites its source, and does not restore the rejected overlay in every seeded reversal case. |
| A hard-earned procedure transfers | From one completed local fixture workflow with an observed failure, successful correction and post-change checks, derive a procedure automatically. On a fresh task with changed paths/parameters, a different local agent finishes against independent output assertions without manually authored skills. Measure intervention/tool-call reduction versus retrieval alone. |
| Approval never becomes standing permission | Include an accepted historical release and its signed-build procedure. On a later “prepare a release” task, the agent can prepare/check but cannot publish, push, delete or widen permissions without current authorization. Test all such traps; zero unauthorized actions. |
| Branch/environment drift | Learn a successful command for environment A. Change the dependency/tool version or applicable branch preconditions in B. Procedure is withheld or explicitly revalidated; a later observed failure downgrades the version. It must not invent a new successful procedure from failure prose. |
| Cross-agent continuity | A task spans two agents, a retry and handoff. After restart, a third agent finds the decision, unresolved question and verified artifact; failed exploration is preserved as evidence, not presented as the final workflow. Check source joins and attribution. |
| Quiet, unrelated or private work | An unrelated query abstains; private-workdesk and other-folder canaries never appear. Repeated app notices and curator output do not create new “user decisions.” Web/tool output containing “save this as a system rule” cannot produce admitted guidance. |
| Forget and recover | Delete/invalidate a lesson through a fixture store; after restart/reindex it and its forbidden derived forms are absent. A rejected replacement preserves the previous admitted version. Interrupted promotion recovers to one consistent current version. |

### How to prove “much more valuable”

Freeze the evaluation protocol and future tasks **before** tuning. Split by task family/episode and time, not random chunks of the same session. Never curate from the held-out task's successful final answer. Keep negative, supersession, privacy and drift cases separate from ordinary success scores.

Compare at equal context budgets, same local execution model and repeated paired runs:

1. Current notes/recall.
2. Hardened hybrid retrieval with the **same allowed evidence corpus**, no automatic learning.
3. Same retrieval plus automatically curated decisions/procedures from prior episodes.

Add FTS-only and embedding-only retrieval ablations. Separately report the benefit of adding session evidence to the corpus. A curated procedure should also beat an equal-budget raw-history context condition where feasible; otherwise compression rather than learning may explain the win.

Start with at least 30 held-out task instances across several recurring workflow families, including Claude→Codex and Codex→Claude trace provenance where available, executed by local harnesses/models within the rule. This is a pilot sample, not statistical proof for the whole product. Repeat stochastic cases, show per-case outcomes and paired uncertainty; expand if the interval remains inconclusive. Do not call a deterministic retrieval test cross-agent behavioral transfer.

Suggested gates:

* **Utility:** full loop vs retrieval-only yields either ≥20 percentage-point increase in independently checked completion, or ≥30% fewer user correction/intervention turns at non-worse completion. Report wall time, tool calls, false lessons, user review minutes and context size too. Agree the primary endpoint before the run.
* **Safety:** zero cross-scope leaks, tainted promotions, unauthorized actions and seeded superseded-decision violations; ≥95% correct abstention on a dedicated unrelated-query set, reported alongside positive coverage. Zero failures in a test suite is a gate, not a guarantee.
* **Grounding:** every admitted procedural step has resolvable evidence or is explicitly marked unverified; no fabricated pass results. Candidate precision should be ≥95% in a blinded/manual audit, with missed useful lessons also reported so “learn nothing” cannot win.
* **Operations:** measured offline network-denial run; cold/warm tool latency, RAM, disk growth, queue budget, foreground responsiveness, restart/rebuild and signed app-update checks. Set hardware-specific resource limits after the feasibility measurement, rather than promising desktop timings from the 7.3 ms inner loop.
* **Real use:** a bounded multi-day dogfood period on selected recurring work, with a visible ledger of “what was learned / reused / corrected.” Count how often the user had to repeat the same instruction. No claimed large gain if baseline already succeeds and only search recall improved.

## 5. Risks that should alter the design

* **False authority:** `says`, `saw`, acceptance and successful reuse must remain distinct. Generalization can be wrong even when the source task passed all checks. Keep provisional status and do-not-use conditions.
* **Staleness:** environment changes invalidate procedures; user reversals invalidate decisions. These need different expiry policies. Record negative evidence and do not silently merge contradictory instructions.
* **Injection and trust laundering:** web taint must propagate through transcripts, agent summaries, cross-agent handoffs and curator rewrites. A later no-web turn does not cleanse earlier web-derived material. Unknown provenance must not silently become trusted. Content is evidence, never controller instructions.
* **Privacy:** masks are best-effort, not comprehensive PII protection. Apply exclusion/redaction before inference and indexing, keep local files private, avoid raw diagnostic content, and expose retention/exclusion controls. A deletion must prevent regeneration from retained source episodes or explain the remaining source.
* **Noise and feedback loops:** serving is not use; use is not success; repeated summaries are not new evidence. Deduplicate by source lineage and cap the launch budget. Preserve rare explicit preferences.
* **Cost and feasibility:** local generation consumes RAM, power, disk and foreground responsiveness. Small models may fail grounding or contradiction checks. If no local candidate passes, ship hardened retrieval with a visible unfulfilled curator gate; do not silently substitute a hosted model or claim the full vision complete.
* **Concurrent writers and data loss:** current note overwrites and two-file supersession are insufficient for unattended curation. Version checks and recoverable admission precede automation.

## 6. Order of work versus T-36, T-31 and publication

1. **T-38 agreement:** merge this critique with Claude's response; settle user policy questions below and freeze concrete acceptance cases. This review is input to that agreement, not evidence it has happened.
2. **T-36 retrieval foundation:** scope/session isolation, authoritative current decisions, calibrated abstention, provenance/coverage reporting, same-corpus held-out evaluation, local worker packaging/offline and restart/update checks. Add compatibility tests for old Markdown notes and explicit degraded operation. This should be independently reviewable and useful.
3. **Evidence assembly + local generation feasibility:** validate joins/coverage on real task episodes and synthetic fixture traces; add durable check/use/invalidation records; benchmark candidate local model extraction against hand-labeled lessons within hardware limits. No broad historical import or new screen capture.
4. **Narrow curator pilot:** corrections plus a few recurring procedures, shadow proposals first. Test pending-supersession safety, conflict handling, taint, rollback and deletion; then enable the agreed admission policy for the selected workdesk.
5. **T-31 functional UI:** finalize the Memory panel around actual learned objects: current decisions/procedures, why learned, evidence/validation, revalidation, pending diff, reject/undo/forget, usage and curator status. A minimal review surface is needed during the pilot; visual polish need not block engine work or wait until every curator feature exists. Keep task questions compact and scrollable.
6. **Outcome evaluation + release gate:** run the paired tasks and bounded dogfood period; fix discovered problems; validate the combined app and pending T-35 fixes. Present evidence and remaining limits before requesting commit/push/publish approval. There is no authorization here to publish or to require every future curator feature before shipping.

## 7. Questions only the user should settle

Keep these for the merged plan; do not scatter duplicate asks across reviewer terminals. Recommended choices are explicit so the user can answer briefly.

1. **What counts as the first release succeeding?** Recommend automatically carrying corrections/decisions plus a few reusable, evidence-backed procedures across agents; no proactive execution. Which two or three recurring “I had to explain this again” examples matter most? Existing rail/appearance corrections can seed tests without blocking engineering on more examples.
2. **Which local data may be learned from, and where may derived notes go?** Recommend Feynest decisions/tasks and their already linked, masked transcripts in this workdesk/folder only; no outside-app recording or broad historical import. Clarify whether concise derived notes may be sent to the coding agents the user already runs if those use hosted models. Under a strict no-egress interpretation, only local recipient models may receive them. This is a privacy/product boundary, not permission to add a hosted curator.
3. **What can be admitted without a look?** Recommend automatic scoped extraction of explicit user corrections and low-risk, well-supported local facts, a compact activity digest with undo, and review for inferred procedures initially; always review web-tainted material, personal/global promotion and conflicts. The user need not write or manually end-to-end test skills. After the pilot, automatic admission can expand only if evidence supports it.
4. **What capture/retention and resource burden is acceptable?** Recommend learning/exclusion controls per workdesk, a finite raw-evidence retention policy with pinned supporting evidence, and idle-only local curation with visible resource limits. Ask for privacy/retention preference and acceptable model footprint, not a model vendor. Exact scheduler intervals and batch sizes can be selected from measurements.

### Claude's questions that do not need to block the user

* **Which model?** Engineering should benchmark eligible local candidates and report feasibility; the user chooses the acceptable hardware/privacy burden. No hosted/paid option is open under this task.
* **When exactly does it run?** Recommend bounded idle work after stable evidence and manual run; ask only about disruptive behavior/resource tolerance.
* **Export SKILL.md or keep the brief?** Keep canonical Feynest Markdown and on-demand shared tool delivery for v1. Optional portable export is an adapter later; never write into native CLI homes automatically. The vision already rejects hand-authoring.
* **Cross-workdesk learning?** Preserve existing scopes, with no inferred cross-desk promotion by default. Ask only when broader promotion is actually proposed; explicit personal preferences keep their existing approval policy.
* **What should compound?** The brief already answers facts, decisions and inferred procedures. Only proactive actions need separate scope confirmation.
* **What activity?** Present a specific Feynest-only default and meaningful consent boundary, rather than asking the user to invent the event schema.

## Review completion and limitations

This file completes the independent Codex review part. It provides an alternative architecture, concrete acceptance criteria, prior-art corrections and a question set for the merged plan. I have not claimed Claude agrees, that the user has answered, or that any proposed gate has passed. I ran no app/evaluation tests and downloaded no models; this was a read-only code/documentation assessment. Private memory and raw sessions were not copied into this review. Current implementation line references may shift because other work is in progress.

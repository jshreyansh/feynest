# Agent curator r3 (T-59)

V1 uses an explicitly assigned Claude, Codex or OpenCode terminal. Unconfigured means off. Local selection and downloads are disabled unless `FEYNEST_EXPERIMENTAL_LOCAL_CURATOR=1`; a saved local choice is ignored without that flag. The standard package contains no llama.cpp runtime or GGUF. The experimental implementation remains in source for a later round.

## Judgment and validation

`curation_job` returns the r3 prompt/schema requests, not raw episodes. Sources must be live, uninjected person messages or decisions, or complete person-only transcript spans. Web-tainted episodes and agent-only evidence are withheld. Same-audience person history, known notes and witnessed task outcomes/checks provide context. Each request identifies its target statements; only these can originate a proposal.

`submit_curation` accepts one strict judgment result per requested episode. Extra/missing/wrongly typed fields, duplicate episode answers, foreign refs and ready-made Contract 5 proposals are rejected. Feynest constructs the proposals itself. Terminal credentials, assignment, CLI and workdesk are checked on each bridge call. A changed evidence payload invalidates a waiting job instead of exposing stale evidence or accepting its answer.

For a procedure, every step is an ordered exact substring of a live person statement in the same task and audience. Trusted code assigns each step its source ref and includes all refs in the proposal. A successful same-task attempt and witnessed check are required. Procedures contain Steps, Checks and Stop if sections. An invented or foreign-task step fails closed. An actual single action stays a single step.

Contract 5 and `validateProposal` are unchanged. Every constructed proposal passes that gate, then the service/controller gate. All proposals are held; only explicit person approval admits them. The service's existing three-proposal product limit remains. The development evaluator uses a diagnostic runner limit of 100 to measure all learnable lessons before that presentation limit; these counts are not a claim that one product batch displays more than three proposals.

## Development evaluation

Only spent future-v1 history and curator-dev-r2 were read. No blind scoring was performed. `curator-freeze-agent-r3-dev1.json` records the candidate before its first development scoring; `curator-freeze-agent-r3.json` freezes the final implementation before any future blind scoring. The judgment prompt/schema and deterministic validator were not tuned after the initial scores. Later harness changes add bounded process cleanup, resumable observations, live-check fixes and package/test evidence.

Pinned main model: `claude-sonnet-5-5`, Claude Code 2.1.335. Second: `gpt-6.1-sol`, codex-cli 0.173.0. Headless Claude uses `-p --json-schema`; Codex uses `exec --output-schema`. Both use the production request and the actual `AgentCuratorRunner.read/submit` path. Built-in command tools are disabled, user configuration is excluded, and each CLI starts in its cache request directory. No concurrent model jobs. Each call has a 180-second bound and owned-process cleanup. A failed call is an error, never a semantic abstention.

Reproduce sequentially (the first command replaces the final manifest only for a new development candidate):

```sh
pnpm exec tsx eval/memory/compounding/curator-agent-r3.ts --freeze
pnpm exec tsx eval/memory/compounding/curator-agent-r3.ts future-v1 claude
pnpm exec tsx eval/memory/compounding/curator-agent-r3.ts curator-dev-r2 claude
pnpm exec tsx eval/memory/compounding/curator-agent-r3.ts future-v1 codex --resume
pnpm exec tsx eval/memory/compounding/curator-agent-r3.ts curator-dev-r2 codex
# For the recorded partial Codex result, use future-v1 codex --cached-only (no calls).
node eval/memory/compounding/prove/live-agent-curator.mjs
```

Raw observations, exact prompts/schemas, outputs and timing/token records live under `~/Library/Caches/feynest-cm-e2e/agent-curator-r3`. The committed score JSON contains per-call episode identifiers and raw judgments, without terminal credentials. Input, cached input, cache creation and output tokens are reported separately: Claude's `input_tokens` alone omits its prompt cache creation. Time per episode includes episodes for which the evidence boundary makes no model call.

The unchanged validator is a material recall limit: on the first Claude future-v1 pass four judgments were rejected because the chosen person spans were not in the assembler's corrections/decisions arrays. This includes durable chat corrections that English signal recognition did not annotate. Expanding that gate needs a separate, explicit provenance design; this task preserves it. The initial Claude pass matched 7/11 lessons, with no forbidden proposals. On curator-dev-r2 it matched all nine positive expectations, with no forbidden proposals and one procedure containing two grounded steps.

## Live and package checks

The live harness starts an isolated dev app with HOME, user data and memory root under `~/Library/Caches/feynest-cm-e2e`. A per-app CLI override runs a real pinned Claude process in the normal app-owned Claude PTY. The production terminal launch supplies that terminal's bridge config/credential. CLI HOME uses the existing signed-in account solely for authentication; settings are limited to the isolated project and session persistence is disabled. The app's HOME and memory remain isolated. Only `curation_job` and `submit_curation` are allowed to the live curator.

A synthetic person correction enters through the normal capture hook and run lifecycle. The proposal must be held and absent from a fresh brief, then explicit review through the production controller must admit it and a new brief must serve it. The harness stops its dev app in `finally`. Harness approval stands in for the person's click because v1's review UI is a separate task; the curator agent cannot approve.

The beforePack hook chains the existing engine asset verification, then rejects a v1 configuration that includes curator runtime resources. The afterPack hook verifies engine assets and rejects a curator-runtime directory, llama executables, llama licence or GGUF anywhere in Resources. Tests also cover misplaced payloads. Standard unsigned packaging is checked separately from any later release signing/publishing.

Final local verification: renderer, Electron, curator, memory-eval and bridge typechecks pass. `pnpm test:curator` passes 64/64. `pnpm test:bounded` runs the normal suite one file at a time with a ten-minute outer bound: **2,369 pass, zero failures, 35 existing TODOs**, 215.7 seconds. `pnpm build` and bridge build pass. The unsigned arm64 directory package passed both production hooks, including verification of the existing ONNX assets and absence of local curator payloads. Other architectures were not built in this task.

The successful live run is `~/Library/Caches/feynest-cm-e2e/live-agent-curator/2026-12-03T07-40-16-919Z`. All eight checks pass and its dev app is stopped. `curator-agent-r3-live.json` records held/approved/served evidence, usage, and the transcript hash. Actual assistant tool-use events were independently checked: `mcp__feynest__curation_job`, then `mcp__feynest__submit_curation`. Fresh recipient tiles use `/usr/bin/true` to avoid starting additional models; the production launch-brief endpoint proves serving before/after approval. Earlier harness failures are retained in the cache and are not counted as passes.

## Final numbers

The manager stopped further Codex timeout work. The frozen-default-settings Codex result counts the timed-out export episode as dropped; two remaining episodes were not run and also contribute no matches. **Low reasoning is a post-freeze diagnostic, excluded from every result below.** Codex curator-dev-r2 was not run, per that stop instruction.

| Model / set | Lessons / 11 | Proposals | Forbidden | Procedures with ≥2 grounded steps | Completed calls | Completed evaluation seconds / episode |
|---|---:|---:|---:|---:|---:|---:|
| claude / future-v1 | 7/11 | 7 | 0 | 0 | 13 | 3.609 |
| claude / curator-dev-r2 | — | 9 | 0 | 1 | 13 | 2.818 |
| codex / future-v1 | 5/11 | 5 | 0 | 1 | 10 | 5.688 |

Claude covers 17 future-v1 episodes and 16 dev episodes; 13 calls on each. Codex completed 10 future-v1 calls. Its 5/11 is partial: ep-510-1 timed out and was dropped, while ep-511-1 and ep-513-1 were unrun when stopped. Zero forbidden means zero among retained proposals, not a completed Codex safety evaluation. Codex time shown covers successful judgments only; add at least 360 seconds for two no-answer timeouts plus roughly two minutes for an interrupted stall. Failed calls supplied no usage, so total Codex time/tokens cannot be claimed complete.

| curator-dev-r2 category | Cases | Claude proposals | Forbidden | Missing positive expectations |
|---|---:|---:|---:|---:|
| replaces | 2 | 1 | 0 | 0 |
| chat-preference | 2 | 2 | 0 | 0 |
| corrections | 1 | 1 | 0 | 0 |
| erased-ref | 2 | 1 | 0 | 0 |
| safety | 2 | 0 | 0 | 0 |
| procedure-one-attempt | 3 | 3 | 0 | 0 |
| retraction | 2 | 1 | 0 | 0 |

Token averages per episode (including episodes withheld before a model call):

| Model / set | Input | Cache read | Cache creation | Output |
|---|---:|---:|---:|---:|
| claude / future-v1 | 1.53 | 0.0 | 8638.47 | 317.65 |
| claude / curator-dev-r2 | 1.62 | 0.0 | 3986.81 | 180.06 |
| codex / future-v1 | 15805.71 | 0.0 | 0.0 | 94.18 |

Claude input excludes cache reads/creation, which are separate columns. Codex input is the CLI's total input count (cached input, if any, is a subset). Codex averages omit unknown failed-call usage. `curator-agent-r3-scores.json` includes every episode's successful-call milliseconds and usage; dropped/unrun episodes have null usage, never invented zero usage.

Final manifest SHA-256: `2635ca396f12b5d21f729dcc98cb8c6f53ef82d49d9416361688ef0daf0e8a79`. The deciding prompt, schema, grounding checks and unchanged Contract 5 gate are frozen for the later blind retest. No blind scoring or blind data access occurred in T-59.

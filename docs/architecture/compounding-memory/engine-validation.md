# T-36 engine validation, 2 December 2026

Branch `cm/engine`, worktree `/Users/openclaw/tacit-cm-engine`. Preserved the
interrupted draft in `4f9b009d`, merged current compounding-memory in `d7bfb7e7`,
then retained manager checkpoint `5eb9f268` (including bounded session run
windows). Subsequent fixes: `93b9291e`, `53ea84d5`, `db8853c2`.

## Result and remaining acceptance gaps

The built-in engine is wired into agent `recall` and `query_memory`. SQLite,
tokenization and quantized MiniLM inference run in an Electron utility process.
Markdown remains authoritative. No signing, notarization, push, publication,
installed-app change or main-branch change was performed.

This is **not full product acceptance**: one engine continuity check still
abstains, the pilot's unlinked active decision conflicts remain unresolved,
and the historical held-out result misses the recall quality bar. The manager
will commission fresh blind questions independently. Signed/notarized release
proof and live OpenCode agent acceptance remain pending.

## Retrieval measurements

Aggregates and category scores are in [engine-scores.json](engine-scores.json).
They contain no private query text or returned passages. The private detailed
outputs remain under `/private/tmp/feynest-engine-eval/` on this machine.

| Corpus / engine | hit@5 | Unrelated questions empty |
| --- | ---: | ---: |
| Original T-34 hybrid pilot | 77.3% | 0/6 |
| Pilot-dev / today's recall | 83.33% | 0/6 |
| Pilot-dev / today's query_memory | 4.55% | 6/6 |
| Pilot-dev / hardened keyword-only | 68.18% | 5/6 |
| Pilot-dev / final hardened hybrid | 90.91% | 6/6 |
| Historical held-out / today's recall | 78.85% | 1/6 |
| Historical held-out / today's query_memory | 0% | 6/6 |
| Historical held-out / raw keyword baseline | 94.23% | 0/6 |
| Historical held-out / hardened keyword-only | 50.00% | 6/6 |
| Historical first held-out / hardened hybrid | 75.00% | 6/6 |

Pilot-dev has 72 questions (66 positive); held-out has 58 (52 positive).
The first held-out run preceded subsequent engine fixes. It is historical,
not a score of the final commit. Its hybrid score is 3.85 points below today's
recall, exceeding the allowed two-point loss. We did not tune on these questions
or rerun them. The manager explicitly withdrew the need for a user decision;
the pending task question was withdrawn.

Development fixes used only pilot-dev and public acceptance fixtures. Defaults:
meaning floor 0.25, weak-meaning boundary 0.5, weighted word rescue 0.4,
keyword-only coverage 0.6. Unknown terms already receive the largest weight in
coverage; a second unknown-term veto was removed. Replacement names are indexed
as aliases on the current note, without copying superseded note content.

Compared with the uncalibrated current hybrid (96.97%), final development hit@5
falls 6.06 points; compared with the approved original pilot (77.3%) it rises
13.61 points. These are different baselines and should not be conflated.

Explicit `outdated`/replacement links are filtered before ranking. Historical
held-out has zero forbidden hits across its nine trap questions. All six pilot
forbidden-question checks still find an older note in the top ten: that private
snapshot contains conflicting older notes still marked active without replacement
links. The engine does not infer authority from semantic similarity or recency.
This means the pilot trap Done-when is **not met**.

A local 23 MiB cross-encoder experiment reached 90.91% development hit@5 with
six negatives empty, but still missed continuity checks. It was not selected:
the final embedding-only engine achieves the same development score. Experimental
assets were moved outside bundled resources and retained in `/private/tmp/`.
The optional reranker interface remains available for future measured trials.

## Scope, lifecycle and provenance

- Notes are loaded from the caller's visible directories and gated by audience,
  status, taint and procedure environment before FTS/vector ranking. A temporary
  eligible-only FTS5 corpus prevents hidden documents changing BM25 statistics.
- Recall record candidates are gated by exact workdesk and privacy, then passed
  through engine abstention. Legacy record fusion cannot reintroduce a rejected
  hit. Unknown workdesk denies record candidates.
- Sessions come only from Feynest's masked record copies. Complete record
  provenance, one workdesk, one folder, exact worktree and closed workspace run
  windows are required. Only timestamped user/assistant text inside those windows
  is indexed. Private, ambiguous, incomplete or malformed provenance is withheld.
- Scanning is bounded to 32 MiB total and 2 MiB per transcript. Exhausting record
  provenance budget withholds all sessions; transcript gaps report degraded
  coverage. Sessions without timestamps, cwd or complete run boundaries may be
  unavailable. This conservative coverage loss is intentional and visible.
- Production branch evidence comes from `git -C <caller cwd> branch --show-current`.
  Verified tool versions are not available yet: constrained procedures are withheld.
  The manager was notified that the serving stream needs an agreed verified
  environment source. The fixture adapter supplies fixture environment explicitly.
- History and recheck are explicit API flags. A temporal phrase does not silently
  enable history. Pending replacements do not displace current decisions.

The retrieval corpus adapter assigns a synthetic single audience: it measures
ranking, **not session isolation**. Isolation is verified independently by unit
and HTTP tests and the record loader's bounded-window test.

## Runtime and rebuild checks

The utility client correlates requests, handles exit/timeouts by returning empty
results with degraded coverage, and restarts on the next request. There is no
unsafe legacy fallback. Changes/deletions invalidate vectors synchronously;
failed sync rolls back both SQLite and in-memory state. Model identity includes
model hash, tokenizer hash and token limit. Tokenizer tests compare fixed Hugging
Face reference IDs for Unicode, special tokens and padding; inference validates
shape and pooling.

On warm-up, keyword retrieval is used until every eligible passage has a current
vector. This prevents unrelated cached vectors vetoing an exact match in a newly
indexed document. Coverage reports pending vectors. Keyword fallback has materially
lower quality (table above) and is not a separately recommended product mode;
the approved product bundles the meaning model.

`scripts/smoke-memory-api.ts` starts the actual HTTP router and an actual Electron
utility with temporary notes/record/index/userData. It passed both routes' four
unrelated queries, a valid record query and an other-workdesk canary check. Final
measurement: main PID 38299, utility PID 38412; cold 549 ms, warm p50 45.4 ms,
p90 64.9 ms (ten requests, tiny synthetic corpus, simultaneous machine load).
This is a wiring check, not a production latency benchmark. No live product agent
was launched. Product-agent proof belongs to the OpenCode-only prove stream.

## Final verification

- `pnpm typecheck`, `pnpm typecheck:electron`, `pnpm typecheck:memory-eval`: pass.
  Electron typecheck was repeated after the final core changes: pass.
- `pnpm exec vite build`: pass, with existing large-chunk/dynamic-import warnings.
  The utility worker was rebuilt after the final core change using the same
  esbuild options as Vite's worker plugin.
- Focused engine tests: **17 pass, zero fail**. Covers gates, explicit history,
  replacement aliases, rollback, persisted rebuild/deletion, tokenizer parity,
  pooling, mixed-cache warm-up, utility crash/timeout/correlation, bounded session
  provenance, private-corpus BM25 independence and actual HTTP route abstention.
- Plain `pnpm test`: 2,250 pass, nine fail, 35 TODO under concurrent machine load.
  Failures were OpenCode startup, agent-diagram routing, cookie-sync EPIPE,
  flowchart timing and OpenCode WAL-watch timing. No engine test failed.
- Reran the identical package test command with `--test-concurrency=2` inserted
  after `--test`: **2,295 total, 2,260 pass, zero fail, 35 TODO**, 153.3 s.
  No tests were omitted or assertions relaxed. This includes the frozen fixture
  checks. The unrestricted suite is therefore not claimed green.
- Acceptance adapter: **21 pass, one fail, 34 pending other-stream capabilities**.
  Remaining failure: `uc5.sessions-find-failed-attempt` abstains. No fixture was
  changed to match the implementation. The adapter deliberately claims only
  notes/search/session/history/environment capabilities, so its TODOs are not
  a score of other streams' implementation.
- `node scripts/fetch-memory-engine.mjs --check`: pass. Model and both ONNX
  runtime trees match their pinned hashes; no runtime download is performed.
- `git diff --check`: pass. Symlinked dependency directories remain untracked.

Full-suite logs: `/private/tmp/feynest-engine-final-tests.log` (unrestricted),
`/private/tmp/feynest-engine-bounded-tests.log` (bounded); acceptance:
`/private/tmp/feynest-engine-final-acceptance-2.json`.

## Unsigned packaging

Local packages use the following explicit release-disabled command:

```sh
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm exec electron-builder --mac --dir --arm64 --x64 \
  --config.mac.identity=null --config.mac.notarize=false --config.npmRebuild=false \
  --config.directories.output=/private/tmp/feynest-engine-unsigned --publish never
```

Dependency rebuild is disabled to preserve the shared development dependency
tree. This verifies engine resource packaging, not a complete release build or
Intel hardware execution. Actual architecture rebuild, signing, notarization,
Gatekeeper assessment, installer/update delivery and release size delta remain
for the separately authorized release.

The first inspection found that electron-builder excludes a source directory's
root `node_modules`: the model shipped but the runtime did not. `27329409` fixes
the mappings by copying the two runtime packages separately. An `afterPack` guard
now compares the packaged model/tokenizer, runtime entry points, native binding
and dylib against source hashes and rejects the other architecture's runtime.

The corrected arm64 and x64 unsigned packages both passed that guard. Both
ASARs contain the final 51,041-byte utility worker, SHA-256
`b303bc747adf23d1c1a40047b91460ffc69eac94ec7c67e5962ff66810d5f1ea`.
`file` identifies the ONNX bindings as arm64 and x86_64 respectively; each
package contains only its matching runtime.

| Uncompressed local package | arm64 | x64 |
| --- | ---: | ---: |
| Whole `.app`, regular file bytes | 567,085,759 (540.82 MiB) | 577,070,231 (550.34 MiB) |
| Added memory resources | 58,069,253 (55.38 MiB) | 61,984,973 (59.11 MiB) |
| Model + tokenizer + notice | 23,684,230 | 23,684,230 |
| Architecture runtime packages | 34,384,871 | 38,300,591 |

Resource increase excludes 51,041 bytes of worker and the small client/main-code
change. No equivalent pre-engine package was built, so this is an exact added
payload measurement, not a measured full-app or compressed-installer delta.

The API smoke also passed using the arm64 package's worker directly from
`app.asar` and its copied model/native runtime, while running an isolated dev
Electron host. Main PID 2528, utility PID 2536; cold 3,206 ms, warm p50 21.3 ms,
p90 31.9 ms. Both routes' unrelated queries were empty, a valid record was
retrieved, and the other-workdesk canary was withheld. This validates packaged
assets without starting the installed app or writing its data. It does not prove
the complete unsigned application launches or Intel runtime execution.

Artifacts: `/private/tmp/feynest-engine-unsigned/mac{,-arm64}/Feynest.app`; package log
`/private/tmp/feynest-engine-package.log`, packaged API log
`/private/tmp/feynest-engine-packaged-api.log`. These are local unsigned validation
artifacts of version 0.44.24; nothing was republished.

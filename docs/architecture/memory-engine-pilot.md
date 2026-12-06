# Memory engine pilot (T-34)

Goal: measure whether an open-source, local memory engine beats today's
`searchNotes` (shared/memory.ts) for `recall`/`query_memory`, on Feynest's own
questions, before the Memory panel redesign (T-31).

Markdown notes in `~/.feynest/memory` stay the source of truth. An engine is a
rebuildable index over them (and over past agent sessions), never the store.

## Shared contract (every worker codes to this)

Pilot data lives OUTSIDE the repo, because it contains private notes and
session text: `~/.feynest-memory-pilot/`. Never commit it. Never write to
`~/.feynest`, `~/.claude` or `~/.codex`: read only.

```
~/.feynest-memory-pilot/
  corpus.jsonl        one MemoryDoc per line (written by the eval worker)
  questions.jsonl     one EvalQuestion per line (eval worker)
  engines/<engine>/   each engine's install, venv, models and index
  results/<engine>.json
```

MemoryDoc (corpus line):
```json
{"id": "note:workdesk/left-rail-layout-decision" | "session:claude:<sessionId>#<chunk>",
 "source": "note" | "session",
 "scope": "you|workdesk|folder|worktree" (notes only),
 "kind": "decision|fact|howto|preference|reference|handover" (notes only),
 "title": "...", "text": "...", "updated": "ISO-8601", "path": "/abs/path"}
```
Session docs are chunks of one session (a window of user/assistant turns,
tool output trimmed). A question about a session counts as hit when any chunk
of that session is returned (`id` before `#`).

EvalQuestion:
```json
{"id": "q001", "query": "how do we lay out the left rail?",
 "category": "reworded|decision|superseded|temporal|howto|session|negative",
 "expected": ["note:workdesk/left-rail-layout-decision"],
 "forbidden": ["note:workdesk/old-wrong-note"],
 "explain": "why this is the answer"}
```
`negative` questions have `expected: []`; the right result is nothing relevant.

Engine runner (language-agnostic, so a Python engine fits):
```
<runner> index  --corpus ~/.feynest-memory-pilot/corpus.jsonl --store <dir>
<runner> search --store <dir> --questions ~/.feynest-memory-pilot/questions.jsonl --k 10 --out <results.jsonl>
```
results.jsonl lines: `{"id": "q001", "hits": [{"doc": "<doc id>", "score": 0.83}], "ms": 12.4}`.

The harness (`eval/memory/engine-eval.ts`, run with one command) runs each
runner, records index time, store size on disk, peak RSS, per-query latency,
and scores hit@1/hit@5/MRR per category plus forbidden-hit rate.

## In the app

`electron/` gets a `MemoryEngine` interface behind recall/query_memory:
`search(query, {limit, sources}) -> hits`, `rebuild()`, `onNotesChanged()`.
The default engine is today's `searchNotes`, so behavior is unchanged until an
engine is chosen. Engines run in the main process or a local child process,
never in React (platform boundary: docs/architecture/platform-boundary.md).

## Rules

- Nothing leaves the machine: no hosted APIs, no paid services, no API keys.
  Local embedding models only.
- Disk is tight (~4 GB free on 2 Dec 2026): prefer small models, report sizes,
  delete nothing outside `~/.feynest-memory-pilot` and this worktree.
- Don't commit; the manager commits the branch `memory-engine-pilot`.

## Results (2 Dec 2026)

Same frozen corpus (63 notes + 891 chunks from 91 Claude/Codex sessions on
this repo) and 72 questions for every engine. Detail and caveats:
`eval/memory/CANDIDATE-RESULTS.md`; reproduce: `eval/memory/CANDIDATES.md`;
harness: `node --experimental-strip-types eval/memory/engine-eval.ts`.

| Engine | Hit@1 | Hit@5 | Hit@10 | Query p50 | Index | Peak RSS |
|---|---:|---:|---:|---:|---:|---:|
| Today's searchNotes | 4.5% | 4.5% | 4.5% | 0.06 ms | 0.1 MiB | 160 MiB |
| MemPalace 3.12.0 (Python) | 53.0% | 66.7% | 81.8% | 61 ms | 91 MiB | 550 MiB |
| Node SQLite FTS5 + MiniLM | 54.5% | 77.3% | 87.9% | 7.3 ms | 18 MiB | 358 MiB |

MemPalace was better only on past-session questions (87.5% vs 62.5% hit@5).
Both semantic engines failed the same two safety checks: they returned
something for all 6 unrelated questions (no abstention), and on 2 of 6 trap
questions they returned the superseded decision.

## Recommendation

Build on the Node hybrid (BM25 + a swappable open embedding model) as Feynest's
own engine, and keep the runner slot so MemPalace or any newer open engine can
be re-measured with one command. Improvements flow in through the model
(newer open embedding models) and through any engine that beats it on this
eval. Before agents get it: an abstention threshold, supersession awareness
(replaces/outdated links rank the newer decision first), session results
scoped by folder, a held-out question set, and packaging (model ~87 MiB,
ONNX per architecture, signed; run in a utility process, not the main one).

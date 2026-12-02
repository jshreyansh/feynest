# Compounding memory: acceptance tests and retrieval eval

These are the tests the compounding-memory streams are judged by
(`docs/architecture/compounding-memory/plan.md` and `execution.md`, T-39). They
were written from the plan and the contracts, before any engine or curator
existed, and they are **frozen**. Streams are measured against them; the tests
are never fitted to the streams.

## Commands

```sh
pnpm eval:memory:acceptance                     # 7 use cases against today's Tacit
pnpm eval:memory:acceptance --subject <module>  # against a stream's subject
pnpm eval:memory:acceptance --case 4 --json out.json
pnpm eval:memory:retrieval                      # held-out + pilot-72: today / keyword / hybrid
pnpm eval:memory:retrieval --engine <module>    # add a stream's engine to the table
pnpm typecheck:memory-eval
pnpm exec tsx eval/memory/compounding/freeze.ts # are the frozen files unchanged?
```

`pnpm test` runs `tests/compounding-memory-eval.test.ts`, which:

- checks the freeze;
- validates the fixtures and the held-out set;
- unit-tests the judges;
- runs today's Tacit through every check.

A pending check appears as a `todo`, with the capability and the contract it
waits on. A known failure of today's code also appears as a `todo`, with its
reason, and the test fails if the set of failures changes.

## What is here

| File | What it is |
| --- | --- |
| `contracts.ts` | Contracts 1–5 from execution.md as types, plus the `Subject` a stream implements and the capability → contract map. **Frozen.** |
| `fixtures/uc1…uc7-*.json` | One fixture per use case. Each one has a `pass` condition in plain words, the plan.md H seed examples it uses, a synthetic world (notes, sessions, sources, episodes) and its checks. **Frozen.** |
| `fixtures.ts` | Loader and validator. A broken fixture fails loudly, never half-runs. |
| `harness.ts` | Runs checks against a subject in a fresh temp dir. It reports pass, fail or **pending**, and for pending it names the contract. |
| `subjects/today.ts` | Today's Tacit: the real `MemoryStore`, the recall tool's ranking (`shared/recall.ts`) and the real launch brief. |
| `heldout/` | Synthetic held-out retrieval corpus and 58 questions. `HOW-WRITTEN.md` explains how it was written blind. **Frozen.** |
| `retrieval.ts` | The retrieval comparison. It reuses `../engine-eval.ts` to validate and score. |
| `FROZEN.sha256`, `freeze.ts` | Hashes of the frozen files. |

## How a stream plugs in

**Acceptance.** Write a module whose default export returns a `Subject`
(`contracts.ts`).

- Declare the capabilities you implement, and implement their methods.
- Checks that need capabilities you have not declared stay pending. If you
  declare a capability without its method, the check fails.
- Start from `subjects/today.ts`. For example, the store stream extends it
  with `store.cas`, `store.history`, `store.ledger` and `store.journal`, and
  fixes the pending-replacement bug. When a stream fixes one of today's known
  failures, it deletes that line from `KNOWN_TODAY_FAILURES` in the test.

| Capability | Waits on |
| --- | --- |
| `notes`, `search`, `brief` | today (already met) |
| `notes.procedure`, `notes.lifecycle` | contract 1, store stream |
| `store.history`, `store.ledger`, `store.cas`, `store.journal` | contract 2, store stream |
| `search.sessions`, `search.history`, `search.environment` | contract 3, engine stream |
| `serve.procedures`, `serve.feedback` | serve stream |
| `episodes` | contract 4, episodes stream |
| `curator`, `controller` | contract 5, curator stream / spike |
| `agent` | live OpenCode runs in the dev app (prove stream) |

**Retrieval.** Write a module whose default export returns a `RetrievalEngine`
(`retrieval.ts`: `index(docs)`, `search(query, k)`). Run it with
`--engine <module>`. Each doc carries `status`, `scope` and `kind`; gating them
is the engine's job, as contract 3 requires.

## Rules

- **Frozen.** `contracts.ts`, `fixtures/` and `heldout/` are hashed. To change
  them you need the manager's OK, because a contract change goes through the
  manager. After a change, run `freeze.ts --write` and give the reason in the
  commit. Never change a check or a question after seeing a subject's result.
- **No private data in the repo.** The pilot's 72 questions and corpus are
  read from `~/.tacit-memory-pilot`, read only. Results go to
  `~/.tacit-memory-eval` (0700). The held-out set is synthetic.
- **No network.** The hybrid loads the pilot's local MiniLM install read only,
  with remote models off and `fetch` refused. If the model is missing, the
  hybrid is reported as unavailable with the reason; it is never left out of
  the table.
- **Live agents are OpenCode only**: the `agent` capability, prove stream.

## Notes for the manager

- **Gap in contract 3.** It says to gate on the environment, but it does not
  say where the caller's environment comes from. The fixtures give it per
  audience (`world.audiences[*].environment`, uc4), and the subject receives
  it in `setUp`. The engine stream should either confirm this or propose a
  `SearchOptions.environment`.
- **Today's recall is stronger than the pilot's baseline suggested.** The
  pilot scored `searchNotes` (query_memory: 5% hit@5 on its 72 questions).
  The recall tool actually runs BM25 recall over active notes. On the same 72
  questions that scores 83% hit@5, against 77% for the hybrid. The hybrid
  number reproduces the pilot's 77.3%. Today's recall searches only the 61
  notes; the hybrid searches 952 notes and session chunks. So today's recall
  scores 0% on session questions, and it never abstains.
- **No engine abstains.** keyword, hybrid and today's recall each return
  something for unrelated questions. The negative rows measure that, and so do
  uc6's unrelated checks.

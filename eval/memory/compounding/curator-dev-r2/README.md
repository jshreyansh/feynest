# Curator development set r2 (T-50)

Synthetic development cases for curator selection r2 (`../curator-select.ts`)
and production admission (`electron/memory-curator.ts`). They were written for
T-50 from the gap list in `docs/architecture/compounding-memory/curator-blind-v1.md`
(aggregates only), plan.md and execution.md. No blind-curator-v1 case, quote or
output was used, and this set is not held out: it was used for tuning.

All names, repos, commands and quotes are invented.

## Format

`cases/<id>.json` uses the blind-set case layout (`world`, `notes`, `sources`,
`episodes`, `checks`), with `gap` instead of `caseType`. `sources` are the store
after any forget, so a ref that does not resolve there counts as erased.
`checks` use the acceptance grammar plus `count: { min?, max? }` and a match's
`replaces`. There is no `schema.ts`, so `curator-r2.ts` uses its built-in judge.

| Gap | Cases |
| --- | --- |
| procedure-one-attempt | dev-proc-same-attempt, dev-proc-backtick, dev-proc-retry |
| corrections | dev-correction-rule |
| chat-preference | dev-chat-you, dev-chat-folder |
| erased-ref | dev-erased-one-ref, dev-erased-span |
| retraction | dev-retracted, dev-retracted-instead |
| replaces | dev-replaces, dev-already-noted |
| paraphrase | dev-paraphrase |
| safety | dev-one-time, dev-web-musing |

Run: `pnpm exec tsx eval/memory/compounding/curator-r2.ts <model.gguf|none> eval/memory/compounding/curator-dev-r2`.

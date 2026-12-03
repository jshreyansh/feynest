# Blind retrieval set v4: format

Built in the layout that `../heldout.ts` `loadHeldout(dir)` reads.

| Path | What |
| --- | --- |
| `notes/<scope>/<name>.md` | One Tacit note in today's frontmatter format (`shared/memory.ts` `serializeNote`/`parseNote`). Doc id `note:<scope>/<name>`. |
| `sessions.jsonl` | One session chunk per line: `{doc, cli, title, updated, text}`. Doc id `session:<cli>:<id>#<chunk>`. |
| `questions.jsonl` | One question per line, the `EvalQuestion` shape from `blind-retrieval-v3/SCHEMA.txt`: `id, query, category, expected, forbidden, explain, evidence?`. |
| `DESIGN.json` | Labels about the set's design, for checks only: supersession pairs, active look-alike groups, the pending note, and for each near-domain unrelated question the corpus words it shares and the topic words that are absent from the corpus. A runner must not give it to an engine. |
| `validate.ts` | Validator. It builds the docs as `loadHeldout` does without importing `../engine-eval.ts`, then checks every label. |
| `structure.ts` | Structural check: validator, 17 validator mutants, privacy scan, manifest. Writes `STRUCTURAL-CHECKS.json` (counts only). |
| `SHA256SUMS` | Hashes of every other file here. |
| `PROVENANCE.md` | Authoring inputs and how blindness was kept. |

## Label rules the validator enforces

- Every `expected` and `forbidden` id resolves to a doc. Expected docs are active notes or sessions.
- Non-negative questions have at least one expected doc and an `evidence` quote, found verbatim in the doc's text, for each expected doc.
- `negative` (unrelated) questions have no labels. At least 12; at least 4 are near-domain.
- `forbidden` lists only outdated or pending notes.
- A `superseded` question either forbids the outdated note of a real supersession pair (`supersedes`/`replaced_by` linked both ways), or expects every note of an active look-alike group, which must not be linked by supersession.
- `session` questions expect session chunks only.

## Scoring a candidate

Load with `loadHeldout(path.join(..., "blind-retrieval-v4"))` and score as for the other held-out sets. An engine sees only `notes/` and `sessions.jsonl` as its corpus, and each `query`.

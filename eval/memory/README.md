# Local memory engine pilot

Run from the `memory-engine-pilot` worktree with Node 24 or newer:

```sh
node --experimental-strip-types eval/memory/engine-eval.ts
```

The default runner imports the actual `parseNote` and `searchNotes` from
`shared/memory.ts`. It indexes only notes and preserves current filtering,
ranking, limits and multiword AND matching. Sessions cannot match the baseline.
No new dependency is needed; baseline incremental install footprint is zero,
excluding the shared Node runtime and repository code.

Private inputs and outputs are in `~/.feynest-memory-pilot/`, never in git:

- `corpus.jsonl`: frozen note/session documents following the pilot contract.
- `questions.jsonl`: 72 human-authored queries with verified expected evidence.
- `corpus-manifest.json`, `questions-manifest.json`: provenance and counts.
- `engines/<name>/index/`: each runner's rebuildable index.
- `results/<name>.jsonl`: raw ranked results and runner-reported query latency.
- `results/<name>.json`: scores, resource measurements, input hashes and caveats.
- `results/<name>-index.log`, `results/<name>-search.log`: local process logs.

`--data /absolute/private/directory` selects another dataset. `--k 10` controls
retrieval depth (minimum 5). To measure other engines, supply `--config` with a
private JSON file containing an array of runner definitions:

```json
[
  {
    "name": "example",
    "command": ["/absolute/path/to/runner", "optional-fixed-argument"],
    "installDir": "/absolute/path/to/isolated/install"
  }
]
```

Commands are argument arrays, executed directly without a shell. The harness
appends the contract's `index --corpus ... --store ...` and
`search --store ... --questions ... --k ... --out ...` arguments. A shell script
runner must be executable or use `command: ["/bin/sh", "/absolute/script.sh"]`.
The optional `installDir` is measured recursively. Keep it separate from the
index directory if installation and index sizes should be disjoint. Symlinks
are excluded; hardlinked files are counted once. Unknown install footprint is
reported as null. Directory totals include logical and allocated file bytes.
Offline model flags are set for child processes; they are not a network
sandbox. Runner implementations must satisfy the no-network contract.

The harness invokes `/usr/bin/time -l` on macOS (`-v` on Linux) for separate
index/search CPU time and peak RSS. Unsupported platforms report null resource
fields. These values include process startup and runtime cost; peak RSS is the
OS high-water reading, not summed concurrent process-tree memory or installed
app memory. CPU seconds are not energy usage. Index wall time includes process
startup. Search wall time is separate from warm, per-query runner latency.

Scores are hit@1, hit@5, hit@k and MRR over positive questions, per category and
overall. Labels for a session accept any returned chunk of that session; rank
uses the original returned positions, so repeated chunks cannot improve rank.
Forbidden-hit rate uses questions with forbidden labels as its denominator.
Negative questions are excluded from positive hit/MRR denominators and report
empty-result rate separately. A nonempty nearest-neighbor response to a
negative is an abstention failure, not automatically a relevant false answer.
Malformed, duplicate, unknown or missing results fail the run.

## Dataset provenance and limits

The initial frozen snapshot contains 63 notes (all scopes and statuses), 891
chunks from 91 Claude/Codex sessions, about 11.9 MB. Session cwd must begin with
`/Users/openclaw/tacit`; turns at/after `2026-12-02T05:52:00Z` are excluded to
prevent the pilot from becoming its own evidence. Session IDs are provider
qualified; Claude subagent logs are distinguished from parent sessions. Duplicate
session exports are included once. Chunk windows retain user/assistant text,
trim tool output, and overlap by one turn. Sessions are capped at roughly 2 MiB
each; the session corpus cap defaults to 240 MiB. Large sessions may therefore
lose late turns. The corpus builder reads raw JSONL streams without external
services or modifying live notes or sessions.

To make a fresh local snapshot (not needed to reproduce the frozen evaluation):

```sh
python3 eval/memory/build-corpus.py
```

This changes the corpus and requires revalidating questions and rerunning all
engines. The private `build-questions.py` recipe stays beside the dataset;
question evidence is also validated by the harness. Never commit either private
JSONL file or that recipe. Note IDs preserve the scope directory identity, e.g.
`note:workdesk/<workdesk-id>/<slug>` and `note:folder/<folder-id>/<slug>`.
Optional `raw` preserves the note for exact baseline parsing, and `status`
preserves active/pending/outdated state. Legacy `event` kinds map to the
contract's `fact`; original metadata remains in `raw`.

The question mix is 16 reworded, 12 decision, 8 temporal, 15 how-to, 7
superseded, 8 session-only and 6 negative probes. Titles were not copied as
queries. Three short keyword how-to probes serve as baseline controls. No live
note currently has `status: outdated`; supersession probes instead forbid older
interpretations or release facts that are still present as active notes. This
is a documented evaluation limitation, not a claim that those notes were
marked outdated in the source. Pending notes are included in the corpus but
are not positive note targets; the baseline still excludes them.

Expected labels are checked against exact excerpts in the frozen corpus.
Session-only excerpts are absent from note bodies. Labels are not exhaustive:
other notes or sessions may independently discuss the same topic. The eight
session-only probes include historical test and Lantern work under the requested
cwd prefix, so report session retrieval separately from note retrieval. Negative
absence is a human judgment rather than a proof. Temporal questions are anchored
to dates/the snapshot, not the evolving live workdesk. This small authored set
is diagnostic, not a statistically representative product benchmark; it does not
measure answer generation or guarantee adoption quality.

## Verification

```sh
node --experimental-strip-types --test eval/memory/engine-eval.test.ts
pnpm exec tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --strict --skipLibCheck --allowImportingTsExtensions eval/memory/engine-eval.ts eval/memory/engine-eval.test.ts
```

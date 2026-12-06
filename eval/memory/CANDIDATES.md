# Candidate adapters (T-34)

Run from the `memory-engine-pilot` worktree on macOS with Python 3.12 at
`/usr/local/bin/python3` and Node 26 (Node's built-in SQLite is required):

```sh
/usr/local/bin/python3 eval/memory/setup-candidates.py
/usr/local/bin/python3 eval/memory/candidate-smoke.py
node --experimental-strip-types eval/memory/engine-eval.ts --config ~/.feynest-memory-pilot/runners.json
```

Setup is the **only online stage**: it downloads official PyPI/npm packages,
Chroma's checksum-verified MiniLM archive, and pinned Hugging Face model
configuration. It never reads notes or sessions. Dependency locks are in
`candidate-dependencies/`. Setup checks the 1.5 GiB free-space floor during
subprocesses; no global packages, CLI hooks, MCP registration or live-app
configuration are installed. Models and all runtime state stay under the
pilot directory. `FEYNEST_MEMORY_PILOT` overrides that directory for setup and
the runners (the harness separately accepts `--data`).

The shell runners use macOS `sandbox-exec` to deny **all networking**, including
native libraries. Python's socket audit hook / JavaScript's fetch denial and
offline model settings provide additional checks. Run the harness outside
another restrictive sandbox so the child can apply its sandbox profile.
These wrappers are macOS-specific; Linux needs an equivalent network namespace
or policy before claiming the same guarantee.

Both arms index the same `title + newline + text`, one record per corpus
document, without knowledge of eval labels. Like default `searchNotes`, they
exclude pending and outdated notes (a missing status defaults to active).
They use the **same fp32 ONNX
weights and tokenizer**, all-MiniLM-L6-v2 (384 dimensions), mean pooling,
normalization, 256-token truncation, CPU, two intra-op threads. Shared model
files are hardlinked to conserve disk. Long corpus chunks are retained in full
for lexical search but only the first 256 tokens enter their embeddings; this
limits semantic recall deep inside long session chunks. There is no LLM mining,
summary generation, question-specific prompt expansion or threshold tuning.

- **MemPalace 3.12.0 / ChromaDB 1.5.9:** imports the official
  `mempalace.palace.get_collection` and `mempalace.searcher.search_memories`
  APIs. Uses default hybrid ranking and vector candidate strategy, without
  generated closets. `source_file` is the corpus ID so returned IDs preserve
  the harness contract; original paths remain metadata. A scope/source supplies
  the room/wing. Returned score is upstream raw similarity, so hybrid rank can
  differ from similarity order. Upstream duplicate folding remains active.
- **In-process control:** Node SQLite FTS5 (`porter unicode61`) and local
  Transformers.js 4.3.2 / ONNX Runtime. Exact cosine scan plus FTS5 BM25,
  top 60 from each, reciprocal-rank fusion with constant 60 and equal weights.
  Stable ID tie-break; no Python, server, graph store, or external service.
  Linear vector scanning is appropriate to this small pilot, not a scaling
  claim. Native inference dependencies make this much larger than SQLite alone.

Both rebuild only their disposable indexes, including stale-document removal;
they never write source data. Neither arm has an abstention threshold, so
negative questions normally return neighbors and must be judged accordingly.
Models are loaded once per runner process. Both run one fixed, label-independent
warmup before measuring query latency; total search wall time includes startup
and warmup for both. No cold-cache or energy claim is made.

Install directories include assets, caches and (after an eval) index files.
The control's runtime now lives at `engines/inproc/` with its own package.json;
its rebuildable index remains at `engines/in-process/index/` (the runner name).
MemPalace keeps its index below its install directory. For incremental install
cost where the index is inside the install directory, subtract the index size;
keep caches in the total or explicitly identify them. Apparent size of the two
installs counts shared model bytes in each; combined physical disk use counts
their hardlinks once. Full session archives are not replicated: both consume
the eval worker's bounded corpus snapshot.

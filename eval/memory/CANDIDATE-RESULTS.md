# T-34 candidate results — 2 December 2026

Candidate work is complete; adoption remains the manager/user's decision. No
candidate is enabled in the app and no commit, push or release was made.

The queued control handover specified `engines/inproc/`. Its isolated runtime
was moved there after measurement; its index remains at
`engines/in-process/index/`. A full offline 72-query check verifies that relocation
preserves result IDs/ranking. Historical measurement JSON records the original
install path; the runner/config now use the requested path. Model assets and
dependencies were moved without reinstalling or downloading anything.

## Final measured run

72 questions: 66 positive, six negative. Same 954-document corpus and question
files for every runner. Candidates index 952 records: 61 active notes and 891
session chunks; the two pending notes are excluded, matching `searchNotes`.
Baseline searches only active notes, as the current app does.

| Engine | Hit@1 | Hit@5 | Hit@10 | MRR | Query p50 / p95 | Index time | Peak RSS* | Index | Install only** |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Current searchNotes | 4.5% | 4.5% | 4.5% | .0455 | .060 / .194 ms | .114 s | 160.3 MiB | .085 MiB | 0 incremental |
| MemPalace 3.12.0 | 53.0% | 66.7% | 81.8% | .6066 | 61.0 / 74.5 ms | 59.0 s | 549.8 MiB | 90.7 MiB | 592.9 MiB |
| Node FTS5 + MiniLM | 54.5% | 77.3% | 87.9% | .6460 | 7.33 / 11.8 ms | 48.6 s | 358.0 MiB | 17.6 MiB | 722.0 MiB |

*Maximum of index/search OS-reported RSS, not an aggregate process-tree measure.
Baseline includes the Node runner runtime. **Logical engine-directory size less
its separately measured index. Includes retained download archives/npm cache;
shared Node/Python base runtimes are excluded. Shared model hardlinks count in
each standalone installation. This is an untrimmed development install, not a
desktop packaging estimate. The Node runtime contains other-platform native
binaries and browser inference dependencies. No deletion/cleanup was performed.

MemPalace index CPU time was 93.41 s; control index CPU time was 90.26 s. These
are user + system CPU seconds, not battery energy measurements. Search process
wall time, including model startup and fixed warmup: MemPalace 5.89 s, control
.810 s, baseline .087 s. Per-query timings exclude fixed warmup for both.

| Category | Questions | Baseline hit@5 | MemPalace hit@5 | Control hit@5 |
|---|---:|---:|---:|---:|
| Reworded | 16 | 0% | 62.5% | 81.3% |
| Decision | 12 | 0% | 58.3% | 66.7% |
| Superseded | 7 | 0% | 57.1% | 71.4% |
| Temporal | 8 | 0% | 62.5% | 87.5% |
| How-to | 15 | 20.0% | 73.3% | 86.7% |
| Session | 8 | 0% | 87.5% | 62.5% |

Both candidates returned forbidden targets on **two of six labeled trap
questions** (33.3% forbidden-query hit rate, at k=10). Both returned neighbors
on all six negatives (0% empty-result rate). Baseline had no forbidden hits and
abstained on every negative, but missed most positives. Candidate abstention was
deliberately not tuned against these questions. Pending-note filtering does not
solve contradictory historical decisions whose status remains active.

## Recommendation for the manager

Keep the current default engine while evaluating a guarded semantic option.
This run supports adding local semantic retrieval, but does **not** establish
that MemPalace is better than the small control: control wins overall hit@5,
latency and index size on this snapshot. MemPalace wins session hit@5 and brings
an upstream ingestion/search project; adopting it adds Python distribution and
upstream lifecycle complexity. The Node control needs packaging work despite
having no Python/server dependency. Neither should be adopted without an
abstention policy, supersession/provenance handling, and a held-out evaluation.

Shipping the control in Electron would require keeping the roughly 87 MiB fp32
model local, trimming caches/unused platforms and browser inference assets,
and verifying `node:sqlite` availability in Electron's embedded Node build.
ONNX native binaries need per-architecture packaging, signing/notarization and
an app-bundle/update test. The 722 MiB measured install is not a promised shipped
size. Measured peak RSS is about 358 MiB in the standalone Node runner; running
it in the Electron main process could affect UI responsiveness, so inference
and rebuilding need a worker/child boundary and profiling before integration.

The control includes BM25 and fusion as well as embeddings. Therefore this
comparison cannot attribute the improvement solely to embeddings: a lexical-only
FTS5 ablation and an embedding-only ablation would be needed for that causal
claim. This is a retrieval pilot, not a production integration or scaling proof.

## Evidence and limitations

- Reproduce with [CANDIDATES.md](CANDIDATES.md). Dependency locks and exact model
  revision/checksum are included. A cross-runtime smoke assertion produced
  cosine **1.00000000** for the same note embedding; both use the same fp32
  weights/tokenizer, 256-token truncation, CPU and two inference threads.
- Smoke tests passed real-note title retrieval, valid result IDs, pending-note
  exclusion and stale-document removal on rebuild. Harness tests: seven passed.
  `git diff --check` and runner syntax checks passed. Full app tests/typechecks
  belong to the engine-slot/manager work and were not claimed here.
- Official PyPI `mempalace` 3.12.0, ChromaDB 1.5.9; official npm
  `@huggingface/transformers` 4.3.2. No hosted inference/API keys. Model setup is
  online, index/search use a macOS OS-level **deny-all-network** sandbox plus
  offline settings and language hooks. A native socket test returned
  `PermissionError`; complete indexing/search succeeded under this policy.
- All private corpus, questions, sample notes, installations, model assets,
  indexes and raw results remain under `~/.feynest-memory-pilot/`. No writes to
  source notes/session directories, installed app, or running dev app. Final
  free disk was about **1.8 GiB**, above the 1.5 GiB floor.
- Index measurements are a warm rebuild. MemPalace's persistent Chroma store
  grew from about 75 MiB on the first build to 91 MiB after rebuilding; its
  upserts/stale removal do not compact the store. Control vacuums its SQLite
  index. This is a real maintenance difference, not a pristine-size claim.
- An initial exploratory run omitted note-status filtering. Final numbers above
  come from the corrected run. No ranking, threshold or query-specific tuning
  followed the exploratory scores. Chroma approximation/rebuild behavior and
  shared-machine load can vary ranks and timing; no significance claim is made.
- MemPalace emits an upstream unknown-dimension warning on new collection
  identity creation: inspection found its cheap identity path records dimension
  zero before inference. Actual persisted vectors are 384 float32 values
  (1536 bytes), confirmed independently and by cross-runtime parity. No upstream
  package was patched.
- Corpus is the eval worker's bounded historical snapshot, not all ~2.4 GB of
  session archives. Long chunks embed only their first 256 tokens. Labeled
  questions are small, manually selected and not a held-out population sample.
- Full private evidence: `results/{baseline,mempalace,in-process}.json`, their
  `.jsonl` hits, and index/search logs under the pilot root.

Final corpus SHA256: `1ca8f4e024bf98f7421f13904a7ac055ead41b27404f162935aac0836207dd4a`.
Questions SHA256: `05dacfb42e8c3bcb3424f11a70e78998f0110d658da83d0946ae55dc05c5aee4`.

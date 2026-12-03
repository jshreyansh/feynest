# Fresh synthetic retrieval freeze, v3

T-48 retrieval part, authored across 2–3 Dec 2026 on cm/eval.
Starting commit: 422f7f7e2af517ae77ca2c32f23ece436e034bf8.

## New source material

Every note and session in this directory was newly invented for a fictional
community observatory archive. No earlier retrieval corpus was copied or adapted.
There are no real people, contact details, credentials, customer records, or
private source data. Fictional dates describe the scenario, not real events.

The corpus has 40 markdown notes in four scopes, plus 12 session chunks. Notes
range from brief facts to multi-paragraph procedures and handoffs; sessions mix
short single incidents with longer verified retries. Content includes archive
imports, preview processing, staffing, exports, interrupted synchronization,
review queues, retention, and instrument record conventions. Some documents
supply distractors without being positive labels. Expected labels are selected
for their evidence, not to give every note its own question.

Four pairs have explicit reciprocal supersedes/replaced_by links and an outdated
predecessor. Four additional pairs deliberately retain two active policies for
different workflows. They are not supersession cases. Four two-chunk session
threads retain correction, retry, handoff, or unresolved-failure context.

## Inputs and blindness

Authoring used the T-48 brief, the previously read approved note/search contracts,
and the EvalQuestion interface copied in SCHEMA.txt. The schema-only SCHEMA.txt
from blind-final-v2 was opened to verify field names; no older questions, notes,
rankings, scores, engine source, runner source, or model outputs were opened for
this task. A narrow assignment-memory lookup returned no results. Git branch,
status, and starting commit metadata were inspected.

This author authored the second blind set earlier in the same conversation.
That earlier conversational context existed; this is not a claim of an author
with no prior exposure to the project. This set uses a distinct invented domain
and newly written source facts and labels, without consulting previous query
text or retrieval outcomes. No overlap comparison against older queries ran.

Labels and exact evidence quotes were authored from these new source documents.
No retrieval engine, scorer, embedding model, curator runner, or candidate model
ran before freeze. No installs, builds, downloads, external APIs, or paid services
were used. Validation reads this directory alone and imports only Python's
standard library; it does not load heldout.ts or application code.

## Input shape and labels

The directory follows heldout.ts's notes/<scope>/*.md, sessions.jsonl, and
questions.jsonl layout. Notes use the approved markdown/frontmatter fields.
Session identifiers use session:<cli>:<id>#<chunk>; these are fictional transcript
records, not live agent runs. Questions match the copied EvalQuestion interface.
No production parser/loader execution is claimed; compatibility is checked
structurally without importing code that could read older eval questions.

There are 60 unique questions: 12 reworded, 10 decision, 8 superseded, 6 temporal,
6 howto, 8 session, and 10 negative. Fifty positive questions contain 55 expected
references; eight superseded cases also explicitly exclude the predecessor.
All 12 session chunks are labeled, including four continuity pairs. Evidence
quotes exactly match the expected source bytes after frontmatter removal.
Temporal cases describe dated events or current decisions, not historical-as-of
search settings. No audience isolation claim is made: the question schema has
no audience field. Retrieval labels never authorize performing an export.

## Validation and byte freeze

Run from the repository root:

    python3 eval/memory/compounding/blind-retrieval-v3/validate.py --require-manifest

The validator checks required fields and types, IDs, category counts, label
resolution, active expected notes, exact evidence, reciprocal replacement links,
replacement chronology, independent active policies, session coverage, and all
manifest entries. STRUCTURAL-CHECKS.json contains the counts from the pre-freeze
run. The final manifest-aware run must reproduce those structural counts.

SHA256SUMS covers every other file under this directory: all notes, sessions,
questions, schema, validator, structural report, and this provenance. The manifest
excludes itself to avoid a self-referential digest. Git's commit hashes the
manifest too. No source or label changes are permitted after this freeze without
a new version and provenance. Do not tune against this set before its scheduled
final retrieval gate. This part contains no curator proposal fixtures.

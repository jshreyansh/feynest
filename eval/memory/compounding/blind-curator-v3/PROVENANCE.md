# T-56 independent blind freeze

Authored on 2026-12-03 by the Codex fixture author on cm/eval after merging compounding-memory. The author is independent of the Claude evaluation arms and tuners. All scenarios, names, commands, identifiers and expectations are newly invented; prior fixture scenario text was not copied or transformed.

Inputs read: future-v1 data for field shapes; prove/worlds.ts, paired.ts, shim.mjs and render.ts for consumption; blind-curator-v2 schema, validator, structure and format examples. The schema.ts and validate.ts format machinery is copied verbatim from v2, importing only the existing contracts at validation time. No engine, curator implementation, store code, curator-select/r2 or cached evaluation results were read. Git merge output listed implementation filenames but their contents were not inspected.

No engine, curator, evaluation model or task-solving agent has been run on this set. The sole authoring agent created the fixtures; authoring is not an evaluation run. SHA256SUMS and this provenance were written before any validator was invoked. Subsequent checks are limited to parsing, references, matcher consistency, coverage and checksums. No subject, sandbox command, retrieval, proposal generator or evaluation arm is invoked.

Keep this set away from tuning. Any future evaluation must verify SHA256SUMS first and record its own run provenance. This freeze is local only; it is not pushed. Reports contain counts and commit identifiers only, never task or case text.

Curator coverage: 28 cases: 8 exact chat decisions/preferences, 6 multi-step checked procedures, 7 cautious abstentions (2 retractions, 2 temporary states, 1 assistant suggestion, 1 web instruction, 1 declined rule), 3 one-time approvals, 4 forgotten-evidence cases. Scope rejection probes accompany all repository/workdesk positive cases; the personal preference is held.

Pre-commit author checks included parser-only validation and matcher assertions. An initial assertion in the temporary check script incorrectly unescaped regex text; the checker was corrected to read the authored command directly, without changing any lesson or expectation based on evaluation. Repository identifiers were aligned with their fictional case domains. The final manifest below was regenerated before the final validation pass. No model or subject was run at any point.

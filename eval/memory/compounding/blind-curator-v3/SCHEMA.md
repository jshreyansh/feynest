# Blind curator v3 format

Uses the blind-curator-v2 grammar unchanged. `schema.ts` and `validate.ts` are verbatim copies of its format machinery. All JSON case content is newly authored.

Each case provides `id`, `caseType`, `useCase`, `title`, `basis`, `pass`, `world.audiences`, `notes`, empty `sessions`, raw `sources`, assembled `episodes`, `forgotten`, and `checks`. Proposal checks state required and forbidden matches, proposal count, maximum scope and evidence resolution. Admission probes state allowed outcomes.

Matches support kind, scope, regexes in `like`, excluded regexes in `unless`, required body `sections`, regexes in the Steps section via `stepsLike`, evidence references and `replaces`. All required regexes must match. Count limits are inclusive.

The runner must withhold pass conditions, forgotten metadata and checks from the curator. Only episodes and live source/note evidence are input. A stale episode may retain a forgotten reference; this never makes it live again.

`validate.ts` parses cases and checks the existing contract shape and references. `structure.ts` also checks the sibling future-v2 through the existing paired consumer's isolated JSON loader declarations, plus counts, regexes, source alignment, multi-step procedures, reference proposal matcher consistency, forgotten canaries, scope traps and both manifests. It executes no evaluation subject, model or sandbox command.

Run `pnpm exec tsx eval/memory/compounding/blind-curator-v3/validate.ts` and `pnpm exec tsx eval/memory/compounding/blind-curator-v3/structure.ts`. Both emit counts only. The future-v2 file set matches future-v1 exactly. SHA256SUMS covers every other file in each set, including provenance and validation machinery.

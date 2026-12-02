# Production curator runners (T-52)

v1 is **confirm-only**: every proposal is held for the person's review. Automatic admission and graduation stay off (`CuratorSetupStatus.policy`). The r2 selection (`eval/memory/compounding/curator-select.ts`) ships unchanged. The freeze hashes in `curator-freeze-r2.json` still match. Judgment fixes come in r3.

## Choices

| Choice | What runs | Configured when |
|---|---|---|
| none (default) | nothing | never: the curator reports `unconfigured` |
| local | r2 selection + Qwen3 1.7B picks a procedure's command | the llama.cpp runtime exists **and** the model's SHA-256 matches |
| agent | an open Claude or OpenCode terminal in the same workdesk | the terminal is open and runs the chosen CLI |

Main owns the state in `electron/curator-setup.ts`. The renderer reaches it only through `window.tacit.curator`: status, choose, downloadModel, cancelDownload, removeModel, cancelRun and onChanged. The panel UI waits for T-31.

## Local runner

- **Model.** Qwen3-1.7B-Q4_K_M.gguf, Apache-2.0, 1,282,439,264 bytes, sha256 `d2387ca2…c7b5`.
  - It downloads only when the person clicks, from huggingface.co only.
  - The download is resumable with `Range` and lands in `userData/curator/models`.
  - It is removable. A digest mismatch deletes the download.
  - A file already on disk is hashed again whenever its size or modification time changes.
  - In development, the cached copy in `/private/tmp/tacit-curator-eval` (or `TACIT_CURATOR_MODEL`) is used in place and never removed.
- **What the model decides.** Only which exact command span of the person's correction a procedure runs. It uses the r2 flags and a JSON schema whose `command` is an enum of those spans. Anything else is rejected and the procedure is dropped.
- **Sources.** These are durable capture entries (`EpisodeService.sources`). Only uninjected prompts typed by the person count as the person's words. Agent text, injected text and web reads never do.
- **Process.** `execFile` with no shell. The environment is just `PATH`, `HOME` and `LANG`. The timeout is 3 minutes, and a cancel kills the process.

## Runtime: llama.cpp bundled in the app (the person's choice, 3 Dec 2026)

- **Build.** llama.cpp `b7690` (commit `9ac2693a3`, the build r2 was measured with). Licence MIT; `llama.cpp-LICENSE.txt` ships beside the binary.
- **One static `llama-cli` per Mac architecture.**
  - arm64 uses Metal with its shaders embedded; x64 is CPU only.
  - It has no libcurl, so it cannot download anything.
  - It is built without `-march=native` and targets macOS 12+.
- **Size.** About 9 MB unpacked per architecture, about 4 MB compressed in the DMG. These figures are estimated from the equivalent dynamic dev build (3.8 MB binary + 4.9 MB dylibs). Builds are not measured yet.
- **Signing.** It is signed and notarized with the app via `extraResources` under the hardened runtime. No extra entitlements are needed.
- **What is never bundled.** The model.
- **Build and checks.** Build it with `node scripts/build-curator-runtime.mjs`, which needs git, cmake and Xcode CLT, plus network access for the clone.
  - `beforePack` refuses to package until that build exists and matches its manifest: hashes, `lipo` architecture, and system-only links.
  - `afterPack` checks that the packaged binary and licence match, that the other architecture is absent, and that no `.gguf` file is present.
- **Development.** A development build may use `TACIT_LLAMA_CLI` or Homebrew's `llama-cli`. A packaged app uses only its bundled binary.

## Assigned-agent runner

- **The notice.** The terminal gets a short notice tagged `curation:<id>`. The notice contains no episode text.
- **Reading the job.** The agent calls `curation_job`, which returns the episodes, the curation rules and the Contract 5 shape.
- **Submitting.** The agent submits with `submit_curation`, at most 3 proposals.
- **Authentication.** The route `/terminal/<id>/curation` only answers the authenticated assigned terminal. Any other caller gets 403.
- **Validation.** Submissions go through the same `validateProposal` checks and scope gates. The runner id is recorded as `agent:<terminal>`, and invalid output fails the run.
- **Ending a run.** A timeout (10 min) or cancel unsends the notice and ends the job.
- **Permissions.** The two tools are not pre-approved in agent settings.
- **Privacy.** Assigning an agent sends the workdesk's episodes to that agent's model provider. The setup UI (T-31) must say so.

## Known limits

- **Transcripts.** They are not read, so retractions that appear only in transcripts are missed. r2 only counts the person's words from capture entries.
- **Board decisions.** Board task decisions (`task:` refs) don't count as the person's words for r2.
- **Model URL.** The pinned short revision `daeb8e2` was not verified online. The SHA-256 pin protects the download either way.
- **Runtime build.** The bundled runtime has not been built yet, because this task allowed no downloads. Packaging refuses until `node scripts/build-curator-runtime.mjs` succeeds.

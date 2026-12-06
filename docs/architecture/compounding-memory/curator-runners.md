# Production curator runners (T-52, T-53)

v1 is **confirm-only**: every proposal is held for the person's review. Automatic admission and graduation stay off (`CuratorSetupStatus.policy`). The r2 selection (`eval/memory/compounding/curator-select.ts`) ships unchanged. The freeze hashes in `curator-freeze-r2.json` still match. Judgment fixes come in r3.

## Choices

| Choice | What runs | Configured when |
|---|---|---|
| none (default) | nothing | never: the curator reports `unconfigured` |
| local | r2 selection + Qwen3 1.7B picks a procedure's command | the llama.cpp runtime exists **and** the model's SHA-256 matches |
| agent | an open Claude or OpenCode terminal in the same workdesk | the terminal is open and runs the chosen CLI |

Main owns the state in `electron/curator-setup.ts`. The renderer reaches it only through `window.feynest.curator`: status, choose, downloadModel, cancelDownload, removeModel, cancelRun and onChanged. The panel UI waits for T-31.

## Local runner

- **Model.** Qwen3-1.7B-Q4_K_M.gguf, Apache-2.0, 1,282,439,264 bytes, sha256 `d2387ca2…c7b5`.
  - It downloads only when the person clicks, from huggingface.co only.
  - The download is resumable with `Range` and lands in `userData/curator/models`.
  - It is removable. A digest mismatch deletes the download.
  - A file already on disk is hashed again whenever its size or modification time changes.
  - In development, the cached copy in `~/Library/Caches/feynest-curator-eval` (or `FEYNEST_CURATOR_MODEL`; never under `/tmp`, which a restart wipes) is used in place and never removed.
- **What the model decides.** Only which exact command span of the person's correction a procedure runs. It uses the r2 flags and a JSON schema whose `command` is an enum of those spans. Anything else is rejected and the procedure is dropped.
- **Sources.** These are durable capture entries (`EpisodeService.sources`). Only uninjected prompts typed by the person count as the person's words. Agent text, injected text and web reads never do.
- **Process.** `execFile` with no shell. The environment is just `PATH`, `HOME` and `LANG`. The timeout is 3 minutes, and a cancel kills the process.

## Runtime: llama.cpp bundled in the app (the person's choice, 3 Dec 2026)

- **Build.** llama.cpp `b7690` (commit `9ac2693a3`, the build r2 was measured with). Licence MIT; `llama.cpp-LICENSE.txt` ships beside the binary.
- **One static `llama-cli` per Mac architecture.**
  - At b7690, `llama-cli` is the server-based CLI (`tools/cli`). That is the binary r2 was measured with; `llama-completion` is the older one. So the build turns on `LLAMA_BUILD_SERVER` but compiles only the `llama-cli` target.
  - arm64 uses Metal with its shaders embedded, plus Accelerate; x64 is CPU only, plus Accelerate.
  - It has no libcurl and no TLS: cpp-httplib is compiled without OpenSSL, BoringSSL or LibreSSL. So it cannot fetch from an https URL, and our invocation never passes a URL anyway.
  - It is built without `-march=native` or OpenMP and targets macOS 12+.
  - It links only system libraries and frameworks.
  - The depth-1 clone stamps `--version` as `version: 1 (9ac2693)`, because llama.cpp counts commits. The commit is checked at clone time and again by `--check`.
- **Size (measured T-53, 3 Dec 2026).**

  | | arm64 | x64 |
  |---|---:|---:|
  | `llama-cli` | 9,420,632 B (8.98 MiB) | 9,718,248 B (9.27 MiB) |
  | gzip -9 | 3,167,739 B (3.02 MiB) | 3,332,399 B (3.18 MiB) |
  | sha256 | `e5941dd3…6a65` | `5d58be2b…9a9c` |

  Each package carries only its own architecture's binary, plus the 1,078-byte licence. `resources/curator-runtime/manifest.json` records the tag, the full commit and every file's SHA-256.
- **Signing.** It is signed and notarized with the app via `extraResources` under the hardened runtime. No extra entitlements are needed.
- **What is never bundled.** The model.
- **Build and checks.** Build it with `node scripts/build-curator-runtime.mjs`, which needs git, cmake and Xcode CLT, plus network access for the clone.
  - `beforePack` refuses to package until that build exists and matches its manifest: hashes, `lipo` architecture, system-only links (no curl or TLS even from the system), and `--version` reporting the pinned commit (Intel through Rosetta).
  - Scratch goes to `~/Library/Caches/feynest-llama-build`, never `/tmp` (`FEYNEST_LLAMA_WORK` overrides).
  - `afterPack` checks that the packaged binary and licence match, that the other architecture is absent, and that no `.gguf` file is present.
- **Development.** A development build may use `FEYNEST_LLAMA_CLI` or Homebrew's `llama-cli`. A packaged app uses only its bundled binary.

## Unsigned packages with the engine and curator (T-53)

Built locally with signing and notarization off, the same way as the earlier engine check:

```sh
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm exec electron-builder --mac --dir --arm64   # then --x64
  --config.mac.identity=null --config.mac.notarize=false --config.npmRebuild=false
  --config.directories.output=~/Library/Caches/feynest-t53-unsigned --publish never
```

Both packages passed `beforePack` (memory-engine resources and the curator runtime for that architecture) and `afterPack`. The `afterPack` checks confirmed:
- the packaged engine model, native runtime and llama-cli match their sources;
- the other architecture is absent;
- no `.gguf` file is present.

A separate scan found no `.gguf` anywhere in either `.app`, and each main executable is its own architecture only.

| Regular-file bytes | arm64 | x64 |
|---|---:|---:|
| Whole `.app` (unsigned) | 574,292,663 (547.69 MiB) | 584,574,751 (557.49 MiB) |
| Memory engine (model + ONNX runtime) | 58,069,253 | 61,984,973 |
| Curator runtime (llama-cli + licence) | 9,421,710 | 9,719,326 |
| `ditto` zip of the `.app` | 191,564,915 | 198,446,021 |

**Compared with 0.44.24.** The only 0.44.24 build on this Mac is the installed arm64 app, which was measured read-only and not modified.

| arm64 | 0.44.24 (installed, signed) | this branch (unsigned) | increase |
|---|---:|---:|---:|
| `.app` regular-file bytes | 505,910,190 | 574,292,663 | **+68,382,473 (+65.2 MiB, +13.5%)** |
| `ditto` zip | 161,289,791 | 191,564,915 | **+30,275,124 (+28.9 MiB, +18.8%)** |

Where the arm64 increase comes from:
- memory engine: +58,069,253
- curator runtime: +9,421,710
- `app.asar` (code): +256,384
- Frameworks: +836,808, and `_CodeSignature`/MacOS: −93,586. These come from signing differences between the signed release and the unsigned build.

There is no 0.44.24 x64 package to compare against. Its increase in added payload is +71,704,299 bytes (engine + curator). The zip is a proxy for the update download; DMG and `.zip` release artifacts weren't built, because that needs signing.

### Packaged arm64 smoke

The installed app, its data and the dev app weren't touched.

- **Memory engine.** `scripts/smoke-memory-api.ts`, bundled and run in an isolated dev Electron host, forked the **packaged** worker (`app.asar/dist-electron/memory-worker.cjs`). That worker used the packaged model and ONNX runtime.
  - Utility PID 8471, separate from main PID 8467.
  - Cold 2,118 ms; warm p50 13.7 ms, p90 14.9 ms.
  - 4/4 unrelated queries were empty on both routes, the other-workdesk canary was withheld, and the known record was found.
- **Curator runtime.** `resolveLlamaRuntime({ packaged: true })` resolved the packaged `curator-runtime/darwin-arm64/llama-cli` (sha256 `e5941dd3…6a65`). The GGUF came from outside the bundle, in `~/Library/Caches/feynest-curator-eval`, and was verified against its pin in 604 ms.
  - Through the production `LocalCuratorRunner` and `MemoryCuratorService`, a synthetic correction produced state `review`.
  - It held one procedure, ``Run `prettier --write src/app`.``, from runner `local`. No note was admitted.
  - The run took 7,399 ms.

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
- **Model URL.** Verified on 3 Dec 2026 (T-53). `CuratorModelStore` downloaded the pinned URL at revision `daeb8e2` in 981 s, and both the store and `shasum` matched the pinned SHA-256.
- **Runtime build.** `resources/curator-runtime/` is gitignored, so every packaging machine runs `node scripts/build-curator-runtime.mjs` once. Packaging refuses without it.
- **Signing.** The unsigned packages prove packaging, not hardened-runtime behaviour. Running the signed, notarized `llama-cli` with Metal is checked at release.
- **Intel.** Intel execution is checked only through Rosetta (`--version`); x64 inference was not run.

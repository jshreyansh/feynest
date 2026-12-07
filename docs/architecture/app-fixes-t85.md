# App fixes recovered on 7 December 2026

The previous manager and both Claude workers stopped at their shared account's
usage limit. The task board and their native session records agree: T-79–82
were committed; T-83 had an unfinished CSS edit; T-84 had an approved mockup
but no implementation. The manager completed the latter two on `feynest`.

| Task | Local commit | Outcome and evidence |
| --- | --- | --- |
| T-79 video fullscreen | `50826f1f` | Inspected the guest-window resize setting. Worker reproduced/fixed the two-webview case in Electron 41.2.1 with YouTube, fullscreen/windowed and Escape/button exits. This was a standalone Electron harness, not the complete app. |
| T-80 viewed images | `f32216d8` | Inspected scoped tool-call lookup, main-process image serving, missing-image handling and history block keys. Worker reports native Codex and Claude live checks, viewer and missing-file checks; screenshots in `~/Library/Caches/feynest-t80/`. Related tests passed again. Past read-only sessions still use ordinary tool rows. |
| T-81 working/stuck signals | `d4f4eb2a` | Inspected chat activity wiring, long-tool handling, telemetry and tray membership. Related tests passed again. Controlled chat-event replay in the actual isolated app showed the working dot, then removed it when the turn ended. No new native-provider 10+ minute render was run. A terminal tool with no spinner/output for over five minutes remains a known telemetry limitation. |
| T-82 unified search | `ae056e79` | Worker implemented approved mockup, including commands and keyboard navigation. Rechecked in isolated app: Cmd+P focuses search; `term` shows the Terminal tile, open terminal and commands; Escape closes. Existing fuzzy ranking remains intentionally unchanged; its loose matches were an optional question, not an approved change. |
| T-83 full-width + | `1cbe8257` | Button and list both measure 207 CSS px expanded and 31 px collapsed. Dark/light, tooltip, hover and menu opening checked. Original worker's CSS retained. |
| T-84 profile shortcuts | `db860536` | Approved direction A: up to four named recent-profile tiles, All list, New profile and Manage profiles. Checked one-click opening, creation, zero/one-profile states, dark/light. Recency is saved on profiles, validated on restore, with existing tile timestamps as fallback for older documents. |

## Validation

- `pnpm test:bounded`: 2,509 passed, zero failed; 35 TODO (2,544 counted),
  about 242 seconds. This began before the final T-84 edits.
- Final related checks: 165 passed, zero failed, covering profile ordering,
  snapshot restore, identity migration/access, viewed images, search, task runner,
  tray and telemetry. The profile/snapshot subset also passed after the final edits.
- Both `pnpm typecheck` and `pnpm typecheck:electron` passed. `git diff --check` passed.
- Real app checks reused the worker's isolated Vite :5397 / CDP :9467 instance,
  with its own home and user-data directories. UI fixtures changed only this instance.
  There were no renderer page errors during the menu run.
- Local evidence is intentionally untracked under `.t85-proof/`: `check-ui.mjs`,
  `check-dot.mjs`, `ui-results.json`, `dot-results.json`, dark/light expanded and
  collapsed sidebar screenshots, profile menus, unified search and working dot.
  Screenshots were visually inspected. Event replay is controlled input, not a
  claim of a new native-provider end-to-end run.

## Delivery boundary

All six changes are committed locally. Nothing was pushed or released; version
remains 0.46.0. The installed app and the person's :9339 / `~/.tacit-dev` app
were not replaced, stopped or restarted. T-83/T-84 are reported for visual review.
The one-time Feynest installation and version bump were previously discussed
but not approved; installing would interrupt the current manager and agents.

The landing-page batch was already deployed as `9de63ba`, and the person said
it worked in the previous manager's conversation. Older memory and queued app
tasks were not reopened during this recovery.

# Phase 1 local verification

19 Dec 2026, T-118, try 5. All 12 pieces are implemented on `feat/artifacts`.
Export, Share, Publish and cloud resources remain outside this phase.

## Isolated live run

```sh
node tests/artifacts-e2e/run.mjs --keep --out /Users/openclaw/tacit-artifacts/test-results/artifacts-phase1/try5-complete
```

51 of 51 checks passed, with none skipped. The installed Feynest app and any existing dev
instance were left alone. The harness starts its own app with a separate home,
user-data directory, workdesk, terminal credential, API port and debugging port.
Its app process group is stopped when the run ends; `--keep` preserves fixtures.

Through the actual MCP bridge, an agent created a report with six generated JPEG
images, a 1080p H.264 video, local chart data and a binary glTF model (32.1 MB of
generated source media), plus standalone Vega-Lite and 3D artifacts. The run
checked all four artifact tools and confirmed the tool list has no publish or
artifact export tool.

Checks included:

- Path rejection and refusal to copy files from outside the permitted folders.
- Own-file access; blocked network fetches/images, disk and other artifacts;
  absent Node/preload APIs; blocked popups and external navigation.
- Internet allowed with the switch on, blocked after turning it off; disk
  access stays blocked with the switch on.
- Update to v2, unchanged media hard-linked between snapshots, changed HTML
  stored separately, live reload, and restore of v1 as v3.
- PNG returned by `screenshot_artifact`.
- An externally written artifact discovered by the watcher.
- Rail entry, place counts, folder selection, kind filter, search, thumbnails,
  Open, Show on canvas and Reveal in Finder (the latter recorded by a test stub).
- Full-view version list and internet switch.

The user approved the fixture Trash step (approval `f7149c9380`). The live test
verified the app asks for confirmation, then the generated Field notes fixture
moves and disappears from the listing. The harness stubs `shell.trashItem` to
rename only that fixture into a `trash/` directory inside its isolated profile;
it never uses the person's Finder or system Trash.

## Screenshots

All six were inspected: no onboarding/confirmation overlay, readable chrome,
correct dark/light surfaces, rendered report, chart and 3D model.

Local evidence directory: `test-results/artifacts-phase1/try5-complete/` (ignored by git).

| View | Dark | Light |
|---|---|---|
| Canvas tiles | `canvas-tiles-dark.png` | `canvas-tiles-light.png` |
| Full view | `full-view-dark.png` | `full-view-light.png` |
| Artifacts page | `artifacts-page-dark.png` | `artifacts-page-light.png` |

Also retained: `screenshot_artifact-tool.png` and `results.json` (individual checks
and isolated profile path). Earlier failed/preflight attempts are retained in
sibling directories, and are not the verification evidence above.

## Automated checks and corrections

`pnpm typecheck` and `pnpm typecheck:electron` passed unpiped after the final
application changes. `pnpm test:bounded` passed with 2,922 passes, zero failures
and 35 existing todo cases (2,957 total). A fresh bounded run after the final
card-navigation change also passed with those counts (272.5 seconds).

The scheme/unit tests cover traversal, absolute/encoded paths and symlink
escapes, range serving, versions/restore/hard links, discovery and scoped tools.
A regression test covers blocked navigation, redirects and popups.

The live run found and corrected two application defects: blocked artifact
navigation had been forwarded to the system browser, bypassing its network
policy; and card Open/Show on canvas left the Artifacts page covering the
destination. Title-based tool lookup now accepts unique titles and rejects
ambiguous titles. Harness fixes dismiss first-run onboarding through its Escape
handler, use the actual tool response shape, and check visible card actions.

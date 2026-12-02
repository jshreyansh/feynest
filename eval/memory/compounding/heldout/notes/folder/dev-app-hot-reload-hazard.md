---
name: dev-app-hot-reload-hazard
description: "Stop the dev app before editing store files"
scope: folder
kind: fact
status: active
author: "terminal:t-05"
harness: "claude"
created: 2026-11-25T18:00:00.000Z
updated: 2026-11-25T18:00:00.000Z
tainted: false
---

On 25 Nov 2026 a half-finished edit was hot-reloaded into the running dev app and wiped its saved state. Stop the dev app first, edit, then start it again.

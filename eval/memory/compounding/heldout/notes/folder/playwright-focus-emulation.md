---
name: playwright-focus-emulation
description: "Playwright keeps hidden Electron windows 'visible'"
scope: folder
kind: fact
status: active
author: "terminal:t-06"
harness: "codex"
created: 2026-12-01T10:14:00.000Z
updated: 2026-12-01T10:14:00.000Z
tainted: false
---

Playwright's Electron page turns on focus emulation, so after BrowserWindow.hide() document.visibilityState still reads visible. Turn the emulation off on the original page session for real hidden-window tests.

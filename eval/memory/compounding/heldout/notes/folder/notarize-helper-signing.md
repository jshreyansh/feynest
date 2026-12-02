---
name: notarize-helper-signing
description: "Notarization fails when helper binaries lack the hardened runtime"
scope: folder
kind: fact
status: active
author: "terminal:t-03"
harness: "claude"
created: 2026-11-21T16:00:00.000Z
updated: 2026-11-21T16:00:00.000Z
tainted: false
---

Apple's notary service rejected a build because the bundled helper executables were signed without the hardened runtime option. Sign every helper with it before notarizing.

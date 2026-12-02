---
name: release-build-local
description: "Making a release build without publishing"
scope: folder
kind: howto
status: active
author: "terminal:t-03"
harness: "claude"
created: 2026-11-20T10:00:00.000Z
updated: 2026-11-20T10:00:00.000Z
tainted: false
---

pnpm release:mac --local builds, signs and notarizes the app but publishes nothing. Each batch of changes ships as a version bump built this way.

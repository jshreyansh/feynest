---
name: "sync-probe-state"
description: "Sync probe branch has a confirmed retry checkpoint"
scope: "worktree"
kind: "fact"
status: "active"
author: "synthetic:archivist"
harness: ""
created: "2026-09-25T09:00:00.000Z"
updated: "2026-09-25T09:00:00.000Z"
tainted: false
---

On archive/sync-probe, reconnection resumes at the last acknowledged file. The duplicate acknowledgement test is still failing; do not mark the sync investigation finished.

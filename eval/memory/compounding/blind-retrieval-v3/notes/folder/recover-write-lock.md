---
name: "recover-write-lock"
description: "Recover a stale catalogue write lock"
scope: "folder"
kind: "howto"
status: "active"
author: "synthetic:archivist"
harness: ""
created: "2026-09-10T09:00:00.000Z"
updated: "2026-09-10T09:00:00.000Z"
tainted: false
---

Check whether the lock owner process is still alive. Remove the lock only when the owner is gone, then open the catalogue read-only for an integrity check before allowing edits. An old timestamp alone does not prove the lock is stale.

If the owner is still running, leave the lock in place and ask that operator to close the catalogue normally. Do not terminate a process merely to free its lock. If the owner cannot be identified, keep the catalogue read-only and escalate to the shift coordinator. Record the integrity-check result in the recovery handoff so the next operator can distinguish a checked recovery from a speculative lock removal.

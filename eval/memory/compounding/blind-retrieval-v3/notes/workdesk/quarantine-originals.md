---
name: "quarantine-originals"
description: "Imported originals are immutable"
scope: "workdesk"
kind: "decision"
status: "active"
author: "synthetic:user"
harness: ""
created: "2026-09-10T09:00:00.000Z"
updated: "2026-09-10T09:00:00.000Z"
tainted: false
---

Keep imported source scans unchanged in the originals directory. Corrections are separate sidecar records; never overwrite the scan to repair a spelling error.

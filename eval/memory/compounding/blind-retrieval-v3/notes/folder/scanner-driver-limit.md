---
name: "scanner-driver-limit"
description: "The older scanner driver truncates wide scans"
scope: "folder"
kind: "fact"
status: "active"
author: "synthetic:archivist"
harness: ""
created: "2026-09-24T09:00:00.000Z"
updated: "2026-09-24T09:00:00.000Z"
tainted: false
---

Scanner driver 3.2 truncates images wider than 12000 pixels. Driver 3.3 fixes this. Until upgraded, scan large plates as overlapping sections and preserve both section originals.

---
name: "scanner-dark-border"
description: "Dark scanner border can confuse crop detection"
scope: "folder"
kind: "fact"
status: "active"
author: "synthetic:archivist"
harness: ""
created: "2026-09-10T09:00:00.000Z"
updated: "2026-09-10T09:00:00.000Z"
tainted: false
---

A dark border on the flatbed can be mistaken for the plate edge. Put the matte gray backing sheet behind the scan and rerun edge detection; keep a manual crop fallback for damaged plates.

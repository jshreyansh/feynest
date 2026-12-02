---
name: "archive-save-current"
description: "Save the catalogue after a short pause"
scope: "workdesk"
kind: "decision"
status: "active"
author: "synthetic:user"
harness: ""
created: "2026-09-19T09:00:00.000Z"
updated: "2026-09-19T09:00:00.000Z"
tainted: false
supersedes: "archive-save-old"
---

Wait two seconds after the last edit, then save the catalogue. A deliberate Save action flushes immediately. This replaces writing after every field change, which overloaded the removable drive.

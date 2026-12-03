---
name: "read-only-import"
description: "Import from a write-protected source card"
scope: "folder"
kind: "howto"
status: "active"
author: "synthetic:archivist"
harness: ""
created: "2026-09-10T09:00:00.000Z"
updated: "2026-09-10T09:00:00.000Z"
tainted: false
---

Mount source cards read-only before importing. Copy files into the staging directory, compare checksums, then build metadata from the staging copy. Leave the source card untouched.

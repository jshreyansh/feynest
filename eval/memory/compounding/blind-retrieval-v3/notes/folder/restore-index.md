---
name: "restore-index"
description: "Rebuild the search index from catalogue records"
scope: "folder"
kind: "howto"
status: "active"
author: "synthetic:archivist"
harness: ""
created: "2026-09-10T09:00:00.000Z"
updated: "2026-09-10T09:00:00.000Z"
tainted: false
---

Back up the catalogue, stop the index worker, and rebuild from admitted catalogue records and their sidecars. Exclude staging imports. Verify record totals before restarting the worker.

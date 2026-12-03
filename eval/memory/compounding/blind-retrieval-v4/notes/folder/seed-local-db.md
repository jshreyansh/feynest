---
name: seed-local-db
description: "Seed the local database"
scope: folder
kind: howto
status: active
author: "terminal:t-3"
harness: "claude"
created: 2026-01-14T10:00:00Z
updated: 2026-01-14T10:00:00Z
tainted: false
---

Run `make db-up`, then `make seed-demo`. That creates 3 districts, 40 stations and 300 bikes. `make db-reset` wipes it.

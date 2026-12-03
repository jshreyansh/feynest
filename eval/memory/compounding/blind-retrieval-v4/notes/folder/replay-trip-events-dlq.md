---
name: replay-trip-events-dlq
description: "Replay trip events from the dead-letter queue"
scope: folder
kind: howto
status: active
author: "terminal:t-9"
harness: "opencode"
created: 2026-06-22T10:00:00Z
updated: 2026-06-22T10:00:00Z
tainted: false
---

Run `spoke events replay --from-dlq --since 2h --dry-run` first and check the count. Then run it again without `--dry-run`. Replays are idempotent by trip id, so running one twice is safe.

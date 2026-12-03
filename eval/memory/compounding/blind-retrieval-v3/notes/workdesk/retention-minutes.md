---
name: "retention-minutes"
description: "Temporary conversion logs expire quickly"
scope: "workdesk"
kind: "decision"
status: "active"
author: "synthetic:user"
harness: ""
created: "2026-09-10T09:00:00.000Z"
updated: "2026-09-10T09:00:00.000Z"
tainted: false
---

Delete temporary image-conversion logs after seven days. Preserve the catalogue audit trail; it is not a conversion log and has no seven-day expiry.

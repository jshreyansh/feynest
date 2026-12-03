---
name: "cloud-cover-empty"
description: "Missing cloud cover is unknown"
scope: "workdesk"
kind: "decision"
status: "active"
author: "synthetic:user"
harness: ""
created: "2026-09-10T09:00:00.000Z"
updated: "2026-09-10T09:00:00.000Z"
tainted: false
---

An empty cloud-cover field means unknown, not clear sky. Store an explicit unknown value when normalizing old observation cards.

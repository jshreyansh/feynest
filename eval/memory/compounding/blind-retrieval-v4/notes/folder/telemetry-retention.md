---
name: telemetry-retention
description: "How long dock telemetry is kept"
scope: folder
kind: decision
status: active
author: "you"
harness: ""
created: 2026-06-10T09:30:00Z
updated: 2026-06-10T09:30:00Z
tainted: false
---

Dock telemetry (heartbeats, lock events and voltage samples) is kept for 180 days, then rolled up into daily counts.

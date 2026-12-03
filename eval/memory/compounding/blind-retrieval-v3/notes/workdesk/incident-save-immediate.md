---
name: "incident-save-immediate"
description: "Incident reports save immediately"
scope: "workdesk"
kind: "decision"
status: "active"
author: "synthetic:user"
harness: ""
created: "2026-09-19T09:00:00.000Z"
updated: "2026-09-19T09:00:00.000Z"
tainted: false
---

Persist an incident report as soon as the operator confirms it. Safety reports must not wait for the catalogue editor debounce timer. The incident workflow has its own save policy.

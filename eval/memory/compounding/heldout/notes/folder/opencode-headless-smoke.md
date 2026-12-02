---
name: opencode-headless-smoke
description: "Headless OpenCode smoke test"
scope: folder
kind: procedure
status: active
author: "curator:opencode"
harness: ""
created: 2026-11-27T12:00:00.000Z
updated: 2026-11-27T12:00:00.000Z
tainted: false
---

## Use when
A change to agent launch needs a quick live check.

## Steps
1. Run opencode run --model opencode/big-pickle --format json "say ok".
2. The last JSON event must be a finished message.

## Stop if
- OpenCode asks to log in.

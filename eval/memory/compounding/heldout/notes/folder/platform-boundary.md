---
name: platform-boundary
description: "The renderer reaches capabilities only through window.tacit"
scope: folder
kind: decision
status: active
author: "you"
harness: "claude"
created: 2026-10-25T09:00:00.000Z
updated: 2026-10-25T09:00:00.000Z
tainted: false
---

React code never touches Node or Electron directly. Every capability goes through window.tacit with a narrow, validated IPC call; no speculative Rust or Tauri work.

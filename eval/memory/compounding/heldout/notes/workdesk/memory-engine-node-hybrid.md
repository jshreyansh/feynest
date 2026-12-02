---
name: memory-engine-node-hybrid
description: "Memory engine: keyword plus meaning search built into Tacit in Node"
scope: workdesk
kind: decision
status: active
author: "you"
harness: "codex"
created: 2026-12-02T06:30:00.000Z
updated: 2026-12-02T06:30:00.000Z
tainted: false
supersedes: memory-engine-sidecar-lean
---

Chosen 2 Dec 2026 over a Python sidecar: SQLite FTS5 BM25 plus a small local embedding model, fused by rank. Faster, smaller, no Python, and the model can be swapped later. Open source and local only.

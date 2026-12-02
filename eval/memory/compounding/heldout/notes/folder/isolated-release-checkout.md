---
name: isolated-release-checkout
description: "Release builds from an isolated checkout need the nested dependency folders"
scope: folder
kind: howto
status: active
author: "terminal:t-02"
harness: "codex"
created: 2026-12-01T20:44:00.000Z
updated: 2026-12-01T20:44:00.000Z
tainted: false
---

Clone the release state, then copy the root node_modules and also tacit-bridge, hydra and browse node_modules. The root folder alone misses the MCP SDK the bridge needs.

---
name: symlinked-node-modules
description: "Worktrees symlink node_modules; never commit them"
scope: folder
kind: fact
status: active
author: "terminal:t-01"
harness: "claude"
created: 2026-12-02T09:00:00.000Z
updated: 2026-12-02T09:00:00.000Z
tainted: false
---

Each cm worktree links node_modules, and the agent, browse, eval, hydra and tacit-bridge dependency folders, to the main checkout. They show as untracked; never add them to a commit.

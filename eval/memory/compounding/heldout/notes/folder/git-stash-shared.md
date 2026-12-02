---
name: git-stash-shared
description: "The git stash is shared by all worktrees"
scope: folder
kind: fact
status: active
author: "terminal:t-09"
harness: "claude"
created: 2026-11-22T09:00:00.000Z
updated: 2026-11-22T09:00:00.000Z
tainted: false
---

Every worktree of the repository shares one stash stack, and other sessions push and pop it. Never use a bare git stash pop; tag the entry and apply it by its hash.

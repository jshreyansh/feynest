---
name: test-command
description: "Running the unit tests"
scope: folder
kind: howto
status: active
author: "terminal:t-02"
harness: "codex"
created: 2026-11-05T09:00:00.000Z
updated: 2026-11-05T09:00:00.000Z
tainted: false
supersedes: test-command-vitest
---

pnpm test runs the unit tests through tsx --test. Run it unpiped so failures are visible; new test files must be added to the script's list.

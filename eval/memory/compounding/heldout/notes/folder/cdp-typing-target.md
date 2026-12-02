---
name: cdp-typing-target
description: "Prove the focused terminal before typing through CDP"
scope: folder
kind: howto
status: active
author: "terminal:t-06"
harness: "codex"
created: 2026-11-18T12:00:00.000Z
updated: 2026-11-18T12:00:00.000Z
tainted: false
---

Before sending keystrokes over the DevTools protocol, check that the focused xterm is the test terminal, not one of the user's. Reload the page after editing the runtime store.

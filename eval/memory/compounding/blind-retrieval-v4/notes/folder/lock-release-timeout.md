---
name: lock-release-timeout
description: "How long a dock waits for the lock to release"
scope: folder
kind: decision
status: active
author: "you"
harness: ""
created: 2026-11-04T14:00:00Z
updated: 2026-11-04T14:00:00Z
tainted: false
supersedes: lock-release-timeout-v1
---

The dock lock release timeout is 8 seconds. It was 5 seconds until the firmware 4.2 rollback showed riders on rev B docks timing out while the latch motor warmed up.

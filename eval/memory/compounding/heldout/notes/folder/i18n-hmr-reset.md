---
name: i18n-hmr-reset
description: "Editing translation files resets the dev app's state"
scope: folder
kind: fact
status: active
author: "terminal:t-05"
harness: "claude"
created: 2026-11-15T10:00:00.000Z
updated: 2026-11-15T10:00:00.000Z
tainted: false
---

Hot reload after an i18n edit remounts the app and loses in-memory state. It only happens in development; restart the dev app to capture again.

---
name: dev-app-cli-env
description: "The dev app's CLI must run under env -u or it reaches the installed app"
scope: folder
kind: howto
status: active
author: "you"
harness: ""
created: 2026-11-26T15:00:00.000Z
updated: 2026-11-26T15:00:00.000Z
tainted: false
---

Terminals started inside Tacit inherit TACIT_API_URL and TACIT_TOKEN. Run the dev build's CLI as env -u TACIT_API_URL -u TACIT_TOKEN pnpm tacit … so it talks to the dev instance, not the real board.

---
name: "weather-csv-semicolon"
description: "Weather sensor exports use semicolons"
scope: "workdesk"
kind: "decision"
status: "active"
author: "synthetic:user"
harness: ""
created: "2026-09-18T09:00:00.000Z"
updated: "2026-09-18T09:00:00.000Z"
tainted: false
---

Weather sensor CSV exports continue to use semicolons. The legacy weather station importer still requires them. This decision is independent of the visitor log export format.

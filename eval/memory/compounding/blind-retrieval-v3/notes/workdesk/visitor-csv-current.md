---
name: "visitor-csv-current"
description: "Visitor log export now uses commas"
scope: "workdesk"
kind: "decision"
status: "active"
author: "synthetic:user"
harness: ""
created: "2026-09-18T09:00:00.000Z"
updated: "2026-09-18T09:00:00.000Z"
tainted: false
supersedes: "visitor-csv-old"
---

From 18 September, visitor log CSV exports use commas and quote fields containing commas. The receiving archive replaced its spreadsheet importer; this replaces the semicolon rule for visitor logs only.

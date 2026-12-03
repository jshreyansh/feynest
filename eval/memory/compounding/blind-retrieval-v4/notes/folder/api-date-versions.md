---
name: api-date-versions
description: "How the partner API is versioned"
scope: folder
kind: decision
status: active
author: "you"
harness: ""
created: 2026-03-03T09:00:00Z
updated: 2026-03-03T09:00:00Z
tainted: false
---

The partner API is versioned by date in the Spoke-Version header, for example 2026-03-01. Breaking changes only ship in a new dated version, and each old version keeps working for 12 months.

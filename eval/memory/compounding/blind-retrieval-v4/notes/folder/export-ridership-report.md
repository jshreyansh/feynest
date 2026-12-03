---
name: export-ridership-report
description: "Produce the monthly ridership report"
scope: folder
kind: howto
status: active
author: "you"
harness: ""
created: 2026-04-01T10:00:00Z
updated: 2026-04-01T10:00:00Z
tainted: false
---

On the first working day of the month, run `spoke reports ridership --month <YYYY-MM> --format xlsx` and upload the file to the shared reports folder. The numbers exclude staff test trips.

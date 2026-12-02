---
name: "exif-timezone"
description: "Camera timestamps have no timezone"
scope: "folder"
kind: "fact"
status: "active"
author: "synthetic:archivist"
harness: ""
created: "2026-09-10T09:00:00.000Z"
updated: "2026-09-10T09:00:00.000Z"
tainted: false
---

The scanning camera writes EXIF timestamps without a timezone. Treat them as local site time only when the capture log identifies the site; otherwise mark the timezone unknown.

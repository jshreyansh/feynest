---
name: "sync-interruption"
description: "Resume a partly uploaded archive batch"
scope: "folder"
kind: "howto"
status: "active"
author: "synthetic:archivist"
harness: ""
created: "2026-09-10T09:00:00.000Z"
updated: "2026-09-10T09:00:00.000Z"
tainted: false
---

Resume from the last acknowledged file identifier. Verify the remote checksum before marking a file complete. Never restart the whole batch solely because the progress window was closed.

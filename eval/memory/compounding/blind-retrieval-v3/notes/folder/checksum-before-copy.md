---
name: "checksum-before-copy"
description: "Verify plate scan transfers"
scope: "folder"
kind: "howto"
status: "active"
author: "synthetic:archivist"
harness: ""
created: "2026-09-10T09:00:00.000Z"
updated: "2026-09-10T09:00:00.000Z"
tainted: false
---

Before copying plate scans to the archive drive, generate a SHA-256 manifest. After copying, recompute the destination hashes and compare every entry. A matching file count is insufficient; stop on any mismatch.

The manifest belongs to the transfer batch and records paths relative to the source root. Keep file names unchanged while comparing; a rename otherwise looks like a missing file and a new file. Check destination files after the copy tool has closed its output handles, rather than hashing half-written files.

For the verification record, keep the batch identifier, expected entry count, mismatch count, and manifest location. A successful copy command or a progress bar at 100 percent is only evidence that the tool stopped. It does not establish that every byte arrived intact. If a destination hash differs, recopy that file from the read-only source and compare again before admitting the batch.

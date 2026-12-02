---
name: "catalogue-test-isolation"
description: "Tests use a temporary catalogue"
scope: "folder"
kind: "howto"
status: "active"
author: "synthetic:archivist"
harness: ""
created: "2026-09-10T09:00:00.000Z"
updated: "2026-09-10T09:00:00.000Z"
tainted: false
---

Every importer test creates a temporary catalogue and its own staging directory. Never point a test at the volunteer archive. Remove temporary files only after the test has finished reading them.

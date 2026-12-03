---
name: "unicode-sort"
description: "Search folding does not alter display names"
scope: "folder"
kind: "fact"
status: "active"
author: "synthetic:archivist"
harness: ""
created: "2026-09-10T09:00:00.000Z"
updated: "2026-09-10T09:00:00.000Z"
tainted: false
---

Search normalizes accents for matching, but display names preserve the source spelling. Sorting uses the folded key as a secondary value; the visible label remains unchanged.

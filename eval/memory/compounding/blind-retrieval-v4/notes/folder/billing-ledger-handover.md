---
name: billing-ledger-handover
description: "Billing ledger migration status"
scope: folder
kind: handover
status: active
author: "terminal:t-44"
harness: "claude"
created: 2026-11-10T10:00:00Z
updated: 2026-11-28T17:00:00Z
tainted: false
---

Moving billing from the old invoices table to the ledger. Done: double-writes since 10 November 2026 and a backfill to January 2025. Next: reconcile Q3, switch reads to the ledger, then drop the double-writes. Blocked on finance signing off the reconcile tolerance.

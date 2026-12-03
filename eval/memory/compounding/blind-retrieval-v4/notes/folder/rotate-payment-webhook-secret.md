---
name: rotate-payment-webhook-secret
description: "Rotate the payment webhook secret without downtime"
scope: folder
kind: howto
status: active
author: "terminal:t-17"
harness: "claude"
created: 2026-08-04T10:00:00Z
updated: 2026-08-04T10:00:00Z
tainted: false
---

1. Create the new secret in the payment provider's dashboard but do not activate it.
2. `spoke secrets put billing/webhook-secret-next`.
3. Deploy billing; it accepts both secrets.
4. Activate the new secret in the dashboard.
5. After an hour with no signature failures, `spoke secrets promote billing/webhook-secret-next`.

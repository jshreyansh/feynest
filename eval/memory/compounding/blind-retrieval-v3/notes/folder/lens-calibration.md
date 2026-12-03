---
name: "lens-calibration"
description: "Calibration cards live with instrument records"
scope: "folder"
kind: "reference"
status: "active"
author: "synthetic:archivist"
harness: ""
created: "2026-09-10T09:00:00.000Z"
updated: "2026-09-10T09:00:00.000Z"
tainted: false
---

Lens calibration cards are filed under instruments/calibration, indexed by instrument serial and calibration date. Observation logs refer to the card identifier, not a copied calibration table.

Each card records the instrument identifier, calibration date, operator role, and the measured reference grid. A new calibration creates another card; it does not overwrite an earlier measurement used by historical observations. The observation record should continue to resolve to the calibration used at capture time.

When the instrument identifier is unreadable on an imported card, queue it for manual matching rather than attaching the newest available calibration. Similar lens names are not proof that the hardware is the same. This directory convention specifies how to find a card; it does not contain the actual serial numbers or optical specifications.

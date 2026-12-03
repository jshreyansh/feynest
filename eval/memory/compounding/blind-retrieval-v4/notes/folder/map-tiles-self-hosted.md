---
name: map-tiles-self-hosted
description: "The rider app map uses self-hosted vector tiles"
scope: folder
kind: decision
status: active
author: "you"
harness: ""
created: 2026-08-21T13:00:00Z
updated: 2026-08-21T13:00:00Z
tainted: false
supersedes: map-tiles-hosted-raster
---

The rider app map uses our self-hosted vector tiles, served by the tiles service. We moved off the hosted raster tile plan because of its per-request cost and blurry rendering on high-density screens.

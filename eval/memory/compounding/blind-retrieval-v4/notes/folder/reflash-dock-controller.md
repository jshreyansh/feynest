---
name: reflash-dock-controller
description: "Flash new firmware onto a dock controller"
scope: folder
kind: howto
status: active
author: "terminal:t-22"
harness: "codex"
created: 2026-10-28T10:00:00Z
updated: 2026-10-28T10:00:00Z
tainted: false
---

1. Put the dock into service mode from the ops app.
2. Connect the USB-serial cable to the controller's J4 header.
3. Run `spoke dockctl flash --port /dev/ttyUSB0 --image fw/dock-4.3.1.bin`.
4. Hold the reset button for 3 seconds when prompted.
5. Check that `spoke dockctl status` reports the new version and that the lock cycles twice.

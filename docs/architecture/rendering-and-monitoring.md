# Rendering and monitoring overhead

Native terminal processes and agent execution do not depend on Chromium drawing
frames. Ordinary PTY output is captured, recorded and batched in main without
extending a rendering lease. The existing covered-window override remains for cross-site browser input compatibility;
its removal needs a verified true-occlusion check.
On return to the window, the existing focus/show lifecycle IPC and visibility
observer refresh terminals and rebuild their WebGL atlas as needed.

Browser automation has different requirements: real input and screenshots can
require drawing even while the window is covered. BrowserService keeps a driven
guest unthrottled throughout an action, including long actions, then permits
throttling after its ten-second settling window. The main window also receives
a reference-counted hold throughout each driven action, followed by a ten-second
settling lease checked every five seconds. Cleanup releases the hold on success
or failure, and overlapping actions keep it until the last release. PTYs cannot
request that lease.

Process monitoring shares an in-flight whole-system query and reuses its parsed
result for up to one second from query start. Each terminal still selects its own
descendants. A failed refresh rejects; no stale successful result substitutes for
it. The separate resume guard keeps its fresh process check.

The session-history scanner still discovers and stats files on its normal ten-
second cadence. It caches parsed summaries by provider and filesystem identity,
size and timestamps, recomputes live/idle aging each scan, and publishes only
changed history lists. Managed-session telemetry independently publishes merged
lists when their contents change; a renderer reload receives a fresh copy even
when the list is empty. Subscribing requests that current list after the
listener is installed, so a late subscription cannot miss the initial data. Changes, truncation, replacement and expiry invalidate the cache.
Kimi's external project mapping stays fresh. Full replay reads remain uncached.
Overlapping scans are coalesced; stopped generations cannot publish. Discovery
failures warn and retain the last published list until a successful retry.

Validation should use an isolated app and the same workload before and after:
visible, minimized, covered, hidden and restored windows; ongoing PTY output and
exit delivery; real input to a cross-site canvas while covered; browser settling;
and session/process monitoring changes and failures. Playwright enables focus
emulation on its page session, so its default visibility/frame samples are not a
valid background-rendering benchmark. Use raw CDP without focus emulation.

A reduction in queries, parsing or animation callbacks is not a battery-life
measurement. Attribute visual effects with controlled traces before changing
appearance. Do not suspend inactive agents as a rendering optimization: running
jobs and session continuity need a separate lifecycle design.

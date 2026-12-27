# What a working agent costs the window

`node eval/perf/working-cost.mjs` (isolated dev app, fake `claude`, two chats).
CPU % of one core, averaged over 10 s. Window = the main window's renderer.

## 4 Dec 2026, before (0.45.0 code)

| State | Window | GPU process |
|---|---|---|
| Idle | 0.2 | 0.1 |
| One chat working | 3.3 | 9.2 |
| Two chats working | 14.5 | 19.7 |
| Two working, CSS animations off | 11.6 | 7.9 |
| Two working, orbit animation off | 8.5 | 15.3 |
| Two working, both off | 0.4 | 0.6 |

The whole cost of "working" was two kinds of animation:
- the orbit around the agent's icon (`AgentOrbit`, a requestAnimationFrame loop at the display rate);
- CSS loops (working shimmer, pulse dots, the manager's breathing).

Nothing else ran. A JS profile showed the main thread 91% idle: the cost is
Chromium drawing a frame on every refresh, up to 120 Hz.

In the installed app with a large workdesk (17 terminals, blurred panels), one
working manager chat cost ~50% window + ~40% GPU + ~40% WindowServer.

## After

Changes:
- CSS loops move in steps, at about 6 to 12 changes a second (`loop-frame-rate` in `src/index.css`).
- The orbit runs at 20 fps, and stops while off screen.

| State | Window | GPU process |
|---|---|---|
| One chat working | 2.8 | 2.3 |
| Two chats working | 6.0–7.2 | 6.9–7.3 |

Tried, no gain: giving the animated elements their own compositing layer
(`will-change: transform; contain: paint`).

# What idle agents cost in memory

## 4 Dec 2026: the bridge

Every agent's Feynest tools came from its own MCP server process: the Node
bridge, which in the app is Electron running as Node. Now each agent runs the
native connector (`feynest-bridge/native/feynest-mcp.c`), which passes messages
to `/mcp`, where Feynest serves the same tools in its main process
(`feynest-bridge/src/endpoint.ts`). `FEYNEST_BRIDGE_NODE=1` brings the old one back.

| Per agent | RSS | Footprint |
|---|---|---|
| Node bridge (Electron as Node) | 85–88 MB | 32 MB |
| Native connector | 1.5 MB | 1.2 MB |

- `node eval/perf/bridge-e2e.mjs`: isolated app, 19 checks (tools, identity, refusals, prompts, memory, no orphans).
- `npx tsx eval/perf/real-cli-connector.ts claude codex opencode`: the real CLIs call a tool through it (one short model call each). All pass.

## 4 Dec 2026: sleeping agents

An idle Claude Code or Codex terminal stops its process after the time set in
Settings → Agent (20 min by default) and resumes its session when anything
reaches it. On restore they wait asleep instead of all starting. The manager,
the tile in focus, and agents with mail, a question to answer or a task under
way stay awake. One agent CLI process is 150–350 MB.

- `node eval/perf/sleep-e2e.mjs`: isolated app, 24 checks (restore asleep; wake by
  manager prompt, typing, composer, focus; prompts arrive once; idle sleep;
  manager stays awake; restart; close; no orphans).
- `npx tsx eval/perf/real-cli-wake.ts claude|codex`: a real session restored asleep
  answers a message written while it woke (2.5 s for both).

## 27 Dec 2026: canvas zoom, artifact pages, idle CPU

`node eval/perf/canvas-pan-bench.mjs` (isolated dev app, 12 fake agents, 16
artifacts; development build, so compare runs with each other only):

| | Before | After |
|---|---|---|
| Zoom, script per frame | 21.9 ms | 11.9 ms |
| Zoom, p95 frame | 66.7 ms | 35.1 ms |
| Pan, script per frame | 8 ms | 4.7 ms |
| Page processes started by zooming out and back | 56 | 2 |
| Memory settled / after zooming | 1180 / 1574 MB | 940 / 1303 MB |

Panning held about 60 fps both times. What's left of the late zoom frames is
mostly Chromium redrawing, not our script.

- Artifact pages load when near the view, up to 6 at once, and stay loaded
  through a zoom (`src/artifacts/livePages.ts`).
- The canvas root, wires and tiles no longer re-render on every viewport frame.

Idle main process with Antigravity terminals open: a sample of the installed
0.64.1 showed blocks of 80–100 ms about every 600 ms. Each read of agy's summaries
database deleted its `-wal` file, the folder watch saw that and read again,
and each read loaded the whole step log (up to 25 MB). `node:sqlite` spells the
option `readOnly`; `readonly` is ignored and opens for writing. Telemetry
service alone, six idle sessions, 20 s: 8.5% CPU and a longest block of 49 ms
before, 0.9% and 8 ms after.

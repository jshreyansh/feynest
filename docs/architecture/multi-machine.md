# Feynest Multi-Machine & Multi-Device Architecture (Frozen v1.0)

*Status: **Frozen** (21 Dec 2026) — Converged by Antigravity, Claude, and Codex; product decisions locked with user interview.*

## 1. Core Decision: One Unified Host/Client Model

Mobile multi-laptop switching and Desktop machine-to-machine / headless connectivity are **two client surfaces over one unified Host/Client architecture**.

```
Clients (iPhone, Desktop, future web/watch)      Hosts (each Feynest instance: 1 data dir, 1 key, 1 room)
  - own device identity keys                       - hostId, alias, kind (laptop/desktop/server), channel (prod/dev)
  - HostRegistry (list of paired hosts)   <--E2EE--> - DeviceStore (paired clients + capability grants)
  - read-only cached snapshots                     - Workdesks (each owned by exactly ONE host)
                                                       - Manager, agents, chats, tasks, asks, artifacts, canvas
```

### Five Frozen Invariants
1. **A Host is one running Feynest instance, not a physical computer.** Prod (`~/.feynest`) and Dev (`~/.feynest-dev`) on the same Mac already have separate keys and Cloudflare Durable Object relay rooms. Custom dev instances must also use an isolated instance state root + lockfile so two dev processes never share one room.
2. **One owner, zero sync.** Every workdesk, chat, task, and artifact belongs to **exactly one Host**. Clients cache encrypted read-only snapshots offline (`"As of 14:02"`) and never merge or sync state between hosts.
3. **Host-qualified addressing everywhere.** All routes, caches, pending sends, voice sessions, and async callbacks address `(hostId, workdeskId, entityId)`. Nothing falls back implicitly to "the current host".
4. **Identity is independent of transport route.** Whether connected via Cloudflare Relay, LAN, Tailscale, or SSH, clients verify the host's pinned identity key and seal all payloads with pairwise AES-256-GCM.
5. **Zero Feynest accounts, host-local secrets.** No cloud sign-in is required. Agent provider sign-ins, browser cookies, `.env` files, and secret prompts stay on the host where they live.

---

## 2. Locked Product Decisions (21 Dec 2026 Interview)

| Decision | Locked Direction |
| --- | --- |
| **Mobile multi-host UX** | **Host switcher** at the top of the sidebar (one machine's workdesks at a time, with Dev/Prod/Online/Offline badges + `+ Add a host`) **plus a unified cross-host "Needs you" inbox** so approvals and asks from any laptop are 1 tap away without mixing workdesk lists. |
| **Desktop multi-machine priority** | **Remote workdesks in Desktop's navigator** grouped by Host first (see & steer chat, tasks, artifacts, agents on another Mac/server from your laptop), before cross-machine delegation. |
| **Zero-account cross-machine pairing** | **Phone-as-Keyring Introductions:** once the iPhone is paired with Host A and Host B, it can introduce them via Face ID over its two existing E2EE channels (explicit, revocable on either host, zero Feynest accounts). |
| **Work vs Personal trust model** | **Same trust rules across user's machines** — Work & Personal hosts can freely connect and collaborate once introduced (while every host retains local per-peer revocation and permission enforcement). |
| **Phase 1 delivery vehicle** | **Ship Phase 1 Mobile Multi-Host over Expo OTA first** (reusing the existing Keychain JSON slot in `FeynestKeysModule.swift`, which already keys `sessions[macId]` and `seq.<macId>` per host), then follow with native Keychain migration + encrypted host-named push notifications in the next TestFlight binary. |
| **Transport strategy** | **Relay-first on a Feynest-owned domain (`relay.feynest.si`)** for Phases 1–2b (outbound WSS, zero ports, works through NAT/firewalls), then add optional direct **LAN / Tailscale** route racing under the same E2EE keys in Phase 2d. |
| **Execution gate** | Architecture doc and memory decisions frozen first; coding begins only on explicit user go-ahead. |

---

## 3. Existing Codebase Baseline & Phase 0 Bugs to Fix First

### Already Compatible With Zero Relay Routing Changes
- `relay/src/core.ts` (`RoomCore` / Durable Object per `roomId`) already supports one iPhone joining N independent rooms and a Desktop joining another Host's room as `role: "device"`, `kind: "other"`.
- `mobile/app/modules/feynest-keys/ios/FeynestKeysModule.swift` already stores crypto sessions by `macId` (`sessions[macId]`) and monotonic command counters per host (`UserDefaults` `seq.<macId>`).
- `electron/mobile-bridge/device-store.ts` already supports many paired devices per host with per-device derived AES-256-GCM keys (`device-crypto.ts`).

### Three Real Faults to Fix in Phase 0
1. **Sleeping-Mac >2 min silent text loss:** The relay queues frames for 7 days, but `MobileBridge.handleWire()` silently drops commands stamped >2 minutes ago without replying — leaving the phone stuck on `"Sending"` forever.
   - *Fix:* Hold unsent text messages locally on the client until the host is online, then stamp and send (keeping the strict 2-minute staleness check for approvals only). Have `MobileBridge` emit an explicit `too_old` error reply instead of dropping silently.
2. **One-sided disconnect (`unpair`):** Disconnecting on iPhone only clears local storage; the Mac and relay keep the device and keep pushing.
   - *Fix:* Send an explicit `leave` / `remove_device` command (and relay APNs cleanup) before clearing local host credentials.
3. **Workdesk state coupled to Electron renderer (`window.__tcApi`):** `electron/main.ts` currently queries `mainWindow.webContents.executeJavaScript(...)` for workdesk inventory and mutations.
   - *Fix (Phase 2a):* Stepwise extraction into a main-process `HostCore` (1. publish snapshots to main → 2. move commands to main → 3. extract Electron-free runtime) while keeping React strictly behind the typed preload boundary (`window.tacit` / `window.feynest`).

---

## 4. Target Data Models & Boundaries

```ts
export type HostId = string; // preserves existing macId for migrated v1 hosts

export interface HostProfile {
  hostId: HostId;
  displayName: string; // user-editable local alias
  reportedName: string;
  channel: "prod" | "dev" | "unknown";
  kind: "laptop" | "desktop" | "server" | "unknown";
  identity: { roomId: string; agreePublicKey: string };
  relayUrl: string;
  routes?: Array<{ id: string; kind: "lan" | "tailscale"; endpoint: string; enabled: boolean }>;
  pairedAt: string;
  lastUsedAt?: string;
  wireVersion: 1 | 2;
}

export interface HostRegistry {
  schemaVersion: 1;
  activeHostId: HostId | null;
  hosts: Record<HostId, HostProfile>;
}

export interface EntityRef {
  hostId: HostId;
  workdeskId: string;
  terminalId?: string;
}
```

- **OTA-safe Phase 1 storage migration:** Read existing `pairedMac` JSON from `PhoneKeys.pairedMac()`. If it is a legacy single `PairedMac`, wrap it losslessly into `HostRegistry` (`schemaVersion: 1`) preserving `macId`, `roomId`, `macAgreeKey`, and `seq.<macId>` without resetting counters or forcing re-pairing.
- **Connection strategy (Phase 1):** Active host maintains full live WebSocket (`open_chat`, tasks, artifacts); inactive paired hosts maintain lightweight summary connections (or negotiated `subscribe: "summary" | "full"`) while foregrounded so the unified **"Needs you"** strip stays live and host switching is instant. In iOS background, sockets suspend and APNs takes over.
- **Peer capability grants (Phase 2b):** Before Desktop-to-Desktop launches, extend `DeviceStore` with explicit per-client roles (`view`, `answer`, `drive`, `manage`) and filter both command dispatch and `tellAll` broadcasts by grant.

---

## 5. Phased Implementation Plan

### Phase 0 — Foundation Fixes (Small)
- Hold offline text sends on client until host online + `too_old` error from `MobileBridge` (keep 2-min limit for approvals).
- Two-sided `unpair` / `leave` + relay APNs unregister.
- Include host `channel` (`prod`/`dev`), `kind`, and alias in pairing & `hello`; isolate custom dev instance state roots.
- Move default relay URL to `relay.feynest.si` with signed relay-move support.
- Add `roomId` to APNs `feynest` payload (`relay/src/apns.ts`) for exact host routing on notification tap.

### Phase 1 — Mobile Multi-Host Profiles (Medium — Ships via OTA First)
- `HostRegistry` storage + lossless migration from single `PairedMac` (zero re-pairing).
- Refactor singleton `MacLink` into `MultiHostManager` owning per-host `HostSession` instances + host-qualified routes, caches, and async callbacks.
- Sidebar **Host Switcher** (with online/asleep/dev badges + `+ Add a host` + rename/forget) + unified cross-host **"Needs you"** strip + host name pill in chat header/composer whenever >1 host is paired.
- Encrypted per-host offline snapshot cache (`"As of HH:MM"`).
- APNs token fan-out across all paired rooms + notification-tap routing by `roomId`.
- *Follow-up TestFlight native build:* Dedicated Keychain `hostRegistry.v1` account + Notification Service Extension for E2EE host-named push banners (`"Work MacBook · App Factory needs you"`).

### Phase 2 — Desktop Remote Hosts & Headless Daemon (Large)
- **2a (`HostCore`):** Move workdesk state & commands out of renderer `window.__tcApi` into main process (unlocks closed-window reachability + headless).
- **2b (Desktop Client & Introductions):** Per-client capability grants, Phone Face ID Introductions (`introduce_peer` signed by phone biometric key), `FeynestHostClient` over shared `host-protocol.ts`, and **remote workdesks grouped by Host** in Desktop's navigator.
- **2c (Headless `feyn host`):** Evolve `headless-runtime/` onto `HostCore` (`feyn host up | pair | status | service install`) with 1-click `~/.ssh/config` onboarding from Desktop.
- **2d (Multi-Route Fast Path):** Optional direct LAN / Tailscale handshake racing under the same E2EE keys + live terminal streaming + chunked artifact transfer.

### Phase 3 — Cross-Machine Agent Delegation (Large)
- Prerequisite: close **T-115 (`scoped-worker-delegation`)**.
- Directed one-way delegation grants (no transitive A→B→C chaining), hop limits, idempotency keys, git commit/patch transfer (never `.env`, never auto-merge), and global **"Stop everywhere"**.

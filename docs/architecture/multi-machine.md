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
| **Mobile multi-device UX** | **Floating Liquid Glass bottom nav** (`[Chat \| Tasks \| Artifacts]` + separate circular `[Devices]` button that auto-hides on scroll). **Single `Devices` hub** (`DevicesSheet`) handles 1-tap switching, rename, per-device push alerts (Dev defaults `Off`), two-sided disconnect, and `+ Pair another device`; `Settings` keeps one compact `Paired Devices (N) ›` row opening that same sheet. Sidebar keeps its existing Workdesk switcher untouched at the top and a switchable Device footer at the bottom-left. Normal `.dmg` apps show **zero `PROD` badges** (only local dev builds show a subtle `DEV` badge). |
| **Tasks & Artifacts scope** | Zero redundant heading above Tasks/Artifacts; one header Scope pill opens an **iOS bottom tray** with a unified hierarchical **`Device → Workdesk` multi-select checkbox tree** (shared across Tasks and Artifacts) with real Feynest statuses (`Needs you`, `Working`, `Next`, `Later`, `Done`). |
| **Push notifications** | Two-step: Step 1 (immediate via Relay + Mac) sends sanitized `Device · Workdesk` + `Agent · Action` context, sets `apns-collapse-id` per thread, and embeds `roomId` + `terminalId` in `feynest` payload for exact tap routing. Step 2 (next TestFlight binary) adds iOS Notification Service Extension for E2EE 1–2 line message preview snippets. |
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

### Phase 0 — Foundation Fixes (Shipped)
- Hold all offline text sends on phone until Mac is online (editable/cancellable) + stamp fresh timestamp on wake + explicit `too_old` refusal from `MobileBridge` (strict 2-min `clockSkewMs` preserved).
- Two-sided `unpair` / `leave` + relay APNs token clearing (`token: null`).
- Editable **"This Mac's name"** in `src/components/PhoneSettings.tsx` (persisted in `mobile.json`, sent in QR invite & live `hello`), plus `channel: "dev"` ONLY on dev builds (zero `PROD` tags).
- Rich contextual & collapsed pushes (`Device · Workdesk` + `Agent · Action`, `apns-collapse-id`, `roomId` + `terminalId` in APNs `feynest` payload).

### Phase 1 — Mobile Multi-Device & Craft Polish (Shipped in Expo OTA #2)
- `DeviceRegistry` (`schemaVersion: 1`) + lossless `v1 → v2` migration inside existing Keychain `pairedMac` slot (zero re-pairing, zero native rebuild).
- `MultiHostManager` coordinating N live `MacLink` sessions with APNs token fan-out and exact `roomId` + `terminalId` notification tap routing.
- Floating Liquid Glass bottom nav (`[Chat | Tasks | Artifacts]` + `[Devices]`, auto-hides on scroll), single `DevicesSheet` hub (bottom nav + Sidebar footer + compact `Paired Devices (N) ›` row in Settings), and iOS bottom-tray hierarchical `Device → Workdesk` multi-select Scope filter across Tasks & Artifacts.
- Chat craft polish: untouched real `AgentOrb` (+ device name in `AgentContextSheet` subtitle), anchored Liquid Glass `+` popover (`Camera`, `Photos` | `New task`, `New agent`), long-press blurred `MessageFocusOverlay` with native iOS draggable partial text selection (`Reply / Quote`, `Copy`, `Share`, zero emojis), and untruncated Question Tray options.
- *Follow-up TestFlight native build:* Dedicated Keychain `hostRegistry.v1` account + Notification Service Extension (Step 2 E2EE snippet previews).

### Phase 2 — Desktop Remote Hosts & Headless Daemon (Large)
- **2a (`HostCore`):** Move workdesk state & commands out of renderer `window.__tcApi` into main process (unlocks closed-window reachability + headless).
- **2b (Desktop Client & Introductions):** Per-client capability grants, Phone Face ID Introductions (`introduce_peer` signed by phone biometric key), `FeynestHostClient` over shared `host-protocol.ts`, and **remote workdesks grouped by Host** in Desktop's navigator.
- **2c (Headless `feyn host`):** Evolve `headless-runtime/` onto `HostCore` (`feyn host up | pair | status | service install`) with 1-click `~/.ssh/config` onboarding from Desktop.
- **2d (Multi-Route Fast Path):** Optional direct LAN / Tailscale handshake racing under the same E2EE keys + live terminal streaming + chunked artifact transfer.

### Phase 3 — Cross-Machine Agent Delegation (Large)
- Prerequisite: close **T-115 (`scoped-worker-delegation`)**.
- Directed one-way delegation grants (no transitive A→B→C chaining), hop limits, idempotency keys, git commit/patch transfer (never `.env`, never auto-merge), and global **"Stop everywhere"**.

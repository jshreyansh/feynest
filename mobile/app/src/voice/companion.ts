import type { MobileScheduleSummary } from "../../../../shared/mobile-protocol";
import type { DeviceSummary } from "../link/multiHostManager";
import { deviceLabel, type RadarAsk, type RadarThread, type WorldRadar } from "./signalPool";
import type { OrbState } from "./stageState";

/**
 * Who the companion is: its name, its look, and what each state looks like.
 * State is told by motion and light alone, so any palette fits every state.
 *
 * Pure (no React Native), tested in tests/mobile-glasses-voice.test.ts.
 */

export const DEFAULT_COMPANION_NAME = "Concierge";
export const COMPANION_NAME_MAX = 24;

/**
 * A name and nothing more. It goes into the voice model's instructions inside
 * quotes, so it can't hold a new line, an invisible character, or anything
 * that closes a quote or opens a tag.
 */
export function cleanCompanionName(raw: unknown): string {
  if (typeof raw !== "string") return DEFAULT_COMPANION_NAME;
  const line = raw
    .normalize("NFC")
    .replace(/[\s\p{Cc}\p{Zl}\p{Zp}]+/gu, " ")
    .replace(/[\p{C}"“”„«»`<>{}[\]\\|]/gu, "")
    .replace(/ {2,}/g, " ")
    .trim();
  return Array.from(line).slice(0, COMPANION_NAME_MAX).join("").trim() || DEFAULT_COMPANION_NAME;
}

export const COMPANION_LOOKS = ["orb", "bird", "photo"] as const;
export type CompanionLook = (typeof COMPANION_LOOKS)[number];
export const isCompanionLook = (v: unknown): v is CompanionLook => (COMPANION_LOOKS as readonly unknown[]).includes(v);

/** The colours themselves are in ui/theme.ts (`ORB_PALETTES`). */
export const ORB_PALETTE_IDS = ["obsidian", "tungsten", "cassette", "slide", "verdigris", "dusk"] as const;
export type OrbPaletteId = (typeof ORB_PALETTE_IDS)[number];
export const isOrbPaletteId = (v: unknown): v is OrbPaletteId => (ORB_PALETTE_IDS as readonly unknown[]).includes(v);

/** A 256 px JPEG is around 20 KB; this leaves room for a busy one and nothing more. */
export const PHOTO_MAX_CHARS = 90_000;
/** Only a picture this phone made itself: never an address it would have to load. */
export const isCompanionPhoto = (v: unknown): v is string =>
  typeof v === "string" && v.length <= PHOTO_MAX_CHARS && /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(v);

// ── state, as light and motion ──────────────────────────────────────────────

export interface Light {
  /** Where the voice moves the light: below 0 gathers it in, above 0 pushes it out. */
  reach: number;
  /** How much the voice brightens it. */
  lift: number;
  glow: number;
  /** One breath, in ms; 0 holds still. */
  breath: number;
  /** How fast the clouds go round; 0 holds still. */
  swirl: number;
  /** A breath of cool (below 0) or warm (above 0) over the palette. */
  warmth: number;
}

export const LIGHT: Readonly<Record<OrbState, Light>> = Object.freeze({
  idle: { reach: 0, lift: 0, glow: 0.32, breath: 3200, swirl: 0.4, warmth: 0 },
  connecting: { reach: 0, lift: 0, glow: 0.36, breath: 1500, swirl: 1.1, warmth: 0 },
  listening: { reach: -0.75, lift: 0.9, glow: 0.5, breath: 2600, swirl: 0.8, warmth: -1 },
  thinking: { reach: 0, lift: 0, glow: 0.52, breath: 1100, swirl: 2.6, warmth: -0.3 },
  speaking: { reach: 1.25, lift: 1, glow: 0.7, breath: 1700, swirl: 1.4, warmth: 1 },
  confirming: { reach: 0, lift: 0, glow: 0.62, breath: 0, swirl: 0, warmth: 0 },
  muted: { reach: 0, lift: 0, glow: 0.14, breath: 0, swirl: 0, warmth: 0 },
  hold: { reach: 0, lift: 0, glow: 0.14, breath: 0, swirl: 0, warmth: 0 },
});

export interface Pose {
  /** Headphones on, laptop up: only while it's really thinking or using a tool. */
  desk: boolean;
  /** The beak follows its voice. */
  talks: boolean;
  /** Head to one side, listening. */
  tilt: boolean;
  /** Eyes closed. */
  rests: boolean;
  /** Breathes, blinks and looks around. */
  lively: boolean;
}

export function poseOf(state: OrbState, working: boolean): Pose {
  const rests = state === "muted" || state === "hold";
  // A permission is on the line, or it can't hear you: nothing busy on show.
  const desk = !rests && state !== "confirming" && (working || state === "thinking");
  return { desk, talks: state === "speaking", tilt: state === "listening" && !desk, rests, lively: !rests && state !== "confirming" };
}

// ── the hub ─────────────────────────────────────────────────────────────────

const TOP = 3;

export interface HubSchedule {
  key: string;
  title: string;
  where: string;
  cadence: string;
  nextRunAt: number | null;
}

export interface Hub {
  online: number;
  devices: number;
  /** What needs you: how many, and the first few with where they came from. */
  asks: { total: number; top: Array<RadarAsk & { key: string; where: string; workdeskId?: string }> };
  running: { total: number; top: Array<RadarThread & { where: string }> };
  schedules: { total: number; top: HubSchedule[] };
}

/** What the hub shows, from the Macs that are online: an old picture isn't "now". */
export function hubOf(radar: WorldRadar, devices: ReadonlyArray<Pick<DeviceSummary, "macId" | "schedulesByWorkdesk">>): Hub {
  const online = radar.devices.filter((d) => d.online);
  const many = radar.devices.length > 1;
  const names = new Map(online.map((d) => [d.macId, deviceLabel(d)]));
  const where = (macId: string, workdesk: string): string => {
    const name = names.get(macId);
    return many && name && name !== workdesk ? `${workdesk} · ${name}` : workdesk;
  };
  const threads = online.flatMap((d) => d.workdesks.flatMap((w) => w.threads));
  const asks = radar.asks.filter((a) => names.has(a.macId));
  const running = threads.filter((t) => t.status === "working");
  const schedules = online.flatMap((d) => {
    const loaded = devices.find((x) => x.macId === d.macId)?.schedulesByWorkdesk ?? {};
    return d.workdesks.flatMap((w) =>
      (loaded[w.workdeskId]?.items ?? [])
        .filter((s: MobileScheduleSummary) => s.enabled)
        .map((s): HubSchedule => ({ key: `${d.macId}|${s.id}`, title: s.title, where: where(d.macId, w.name), cadence: s.cadenceLabel, nextRunAt: s.nextRunAt })),
    );
  });
  schedules.sort((a, b) => (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity) || a.title.localeCompare(b.title));
  return {
    online: online.length,
    devices: radar.devices.length,
    asks: {
      total: asks.length,
      top: asks.slice(0, TOP).map((a) => {
        const workdeskId = threads.find((t) => t.macId === a.macId && t.terminalId === a.terminalId)?.workdeskId;
        return { ...a, key: `${a.macId}|${a.terminalId}:${a.requestId}`, where: where(a.macId, a.workdesk), ...(workdeskId ? { workdeskId } : {}) };
      }),
    },
    running: { total: running.length, top: running.slice(0, TOP).map((t) => ({ ...t, where: where(t.macId, t.workdesk) })) },
    schedules: { total: schedules.length, top: schedules.slice(0, TOP) },
  };
}

const devicesWord = (n: number): string => `${n} ${n === 1 ? "device" : "devices"}`;

/** "Online · 2 devices", under the name. */
export function presenceLine(hub: Pick<Hub, "online" | "devices">): string {
  if (!hub.devices) return "No Mac paired";
  if (!hub.online) return "Offline";
  return hub.online === hub.devices ? `Online · ${devicesWord(hub.online)}` : `Online · ${hub.online} of ${devicesWord(hub.devices)}`;
}

export const quietLine = (hub: Pick<Hub, "online">): string => (hub.online ? `All quiet across ${devicesWord(hub.online)}` : "Your Macs are away");

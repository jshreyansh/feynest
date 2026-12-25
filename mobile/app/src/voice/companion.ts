import type { AvatarCompanion, AvatarFraming, AvatarPhase, AvatarState, AvatarStatusEvent, AvatarVisemes } from "../../modules/feynest-avatar";
import { deviceLabel, type RadarAsk, type WorldRadar } from "./signalPool";
import type { OrbState } from "./stageState";
import type { Detent } from "./transcript";

/**
 * Who the companion is: its name, and what each state looks like. State is
 * told by motion and light alone, never by a color.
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

/** The colours themselves are in ui/theme.ts (`ORB_PALETTES`). */
export const ORB_PALETTE_IDS = ["obsidian", "tungsten", "cassette", "slide", "verdigris", "dusk"] as const;
export type OrbPaletteId = (typeof ORB_PALETTE_IDS)[number];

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
}

export const LIGHT: Readonly<Record<OrbState, Light>> = Object.freeze({
  idle: { reach: 0, lift: 0, glow: 0.32, breath: 3200, swirl: 0.4 },
  connecting: { reach: 0, lift: 0, glow: 0.36, breath: 1500, swirl: 1.1 },
  listening: { reach: -0.75, lift: 0.9, glow: 0.5, breath: 2600, swirl: 0.8 },
  thinking: { reach: 0, lift: 0, glow: 0.52, breath: 1100, swirl: 2.6 },
  speaking: { reach: 1.25, lift: 1, glow: 0.7, breath: 1700, swirl: 1.4 },
  confirming: { reach: 0, lift: 0, glow: 0.62, breath: 0, swirl: 0 },
  muted: { reach: 0, lift: 0, glow: 0.14, breath: 0, swirl: 0 },
  hold: { reach: 0, lift: 0, glow: 0.14, breath: 0, swirl: 0 },
});

// ── the companion in 3D ─────────────────────────────────────────────────────

export interface CompanionModel {
  label: string;
  url: string;
  /** The download is thrown away unless it's exactly this. */
  sha256: string;
  bytes: number;
}

/** The 3D characters offered. The native view knows one more, `him`, whose model was too heavy for a cold start. */
export type CompanionCharacter = Exclude<AvatarCompanion, "him">;

/** The 3D ones. Another model is a new url, hash and size here, by an update over the air. */
export const COMPANION_MODELS: Readonly<Record<CompanionCharacter, CompanionModel>> = Object.freeze({
  her: {
    label: "Her",
    url: "https://github.com/jshreyansh/feynest/releases/download/companion-models-v1/her-minimal.vrm",
    sha256: "c959f0aa92ce87e5383956a0992b7e52107a6cce4bba8e67754b1d7137fa0876",
    bytes: 16_143_796,
  },
  her2: {
    label: "Her",
    url: "https://github.com/jshreyansh/feynest/releases/download/companion-models-v1/her-editorial.vrm",
    sha256: "11710f5d679ab3ed9c6d9ba36d484995dab7962ffc9763a803351392a735062e",
    bytes: 16_154_136,
  },
});

/** Who it can be: one of the 3D characters, or the silver orb, which downloads nothing. */
export type CompanionChoice = CompanionCharacter | "orb";

/** `detail` tells apart two with the same name. */
export const COMPANION_CHOICES: readonly { id: CompanionChoice; label: string; detail?: string }[] = Object.freeze([
  { id: "her", label: COMPANION_MODELS.her.label, detail: "Minimal" },
  { id: "her2", label: COMPANION_MODELS.her2.label, detail: "Editorial" },
  { id: "orb", label: "Orb" },
]);
export const DEFAULT_COMPANION: CompanionChoice = "her";

export const isCompanionChoice = (v: unknown): v is CompanionChoice => COMPANION_CHOICES.some((o) => o.id === v);

/** Who is really on screen: a build without 3D shows the orb, whatever was chosen. */
export const companionShown = (choice: CompanionChoice, has3D: boolean): CompanionChoice => (has3D ? choice : "orb");

/** How much of the character the camera takes in: head to thigh on the full screen, face and shoulders on the half sheet. */
export const framingOf = (detent: Detent): AvatarFraming => (detent === "full" ? "full" : "half");

export const MOUTH_SHUT: Readonly<AvatarVisemes> = Object.freeze({ aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 });

/** What the character does. Work never hides that it's talking, or waiting for your word. */
export function avatarStateOf(orb: OrbState, working: boolean): AvatarState {
  if (orb === "confirming" || orb === "speaking") return orb;
  if (orb === "thinking" || (working && (orb === "idle" || orb === "listening"))) return "working";
  return orb === "listening" ? "listening" : "idle";
}

export interface AvatarLoad {
  phase: AvatarPhase;
  /** 0…1 in whole percents, so the bar and the words agree. */
  progress: number;
  title: string | null;
  detail: string | null;
}

const megabytes = (bytes: number): string => (bytes / 1_048_576).toFixed(1);

/** What the stage says while the character is on its way. `bytes` is the model's size, for when the download doesn't say. */
export function avatarLoadOf(e: AvatarStatusEvent, bytes: number): AvatarLoad {
  if (e.phase === "parsing") return { phase: e.phase, progress: 1, title: "Waking up…", detail: null };
  if (e.phase === "error") {
    const why = typeof e.message === "string" ? e.message.trim().slice(0, 120) : "";
    return { phase: e.phase, progress: 0, title: "Couldn't load your companion", detail: why || "You can still talk" };
  }
  if (e.phase !== "downloading") return { phase: e.phase, progress: 0, title: null, detail: null };
  const total = e.totalBytes && e.totalBytes > 0 ? e.totalBytes : bytes;
  const part = e.progress ?? (e.loadedBytes ?? 0) / total;
  const progress = Math.floor(Math.min(Math.max(Number.isFinite(part) ? part : 0, 0), 1) * 100) / 100;
  const loaded = Math.min(e.loadedBytes ?? progress * total, total);
  return { phase: e.phase, progress, title: `Downloading companion… ${Math.round(progress * 100)}%`, detail: `${megabytes(loaded)} / ${megabytes(total)} MB` };
}

// ── the hub ─────────────────────────────────────────────────────────────────

const TOP = 3;

export interface Hub {
  online: number;
  devices: number;
  /** What needs you: how many, and the first few with where they came from. */
  asks: { total: number; top: Array<RadarAsk & { key: string; where: string; workdeskId?: string }> };
}

/** What the hub shows, from the Macs that are online: an old picture isn't "now". */
export function hubOf(radar: WorldRadar): Hub {
  const online = radar.devices.filter((d) => d.online);
  const many = radar.devices.length > 1;
  const names = new Map(online.map((d) => [d.macId, deviceLabel(d)]));
  const where = (macId: string, workdesk: string): string => {
    const name = names.get(macId);
    return many && name && name !== workdesk ? `${workdesk} · ${name}` : workdesk;
  };
  const threads = online.flatMap((d) => d.workdesks.flatMap((w) => w.threads));
  const asks = radar.asks.filter((a) => names.has(a.macId));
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
  };
}

const devicesWord = (n: number): string => `${n} ${n === 1 ? "device" : "devices"}`;

/** "Online · 2 devices", under the name. */
export function presenceLine(hub: Pick<Hub, "online" | "devices">): string {
  if (!hub.devices) return "No Mac paired";
  if (!hub.online) return "Offline";
  return hub.online === hub.devices ? `Online · ${devicesWord(hub.online)}` : `Online · ${hub.online} of ${devicesWord(hub.devices)}`;
}

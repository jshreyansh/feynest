import { useSyncExternalStore } from "react";
import * as feynestGlasses from "../../modules/feynest-glasses";
import type { GlassesCaptureOptions, GlassesCaptureResult, GlassesPermissionStatus, GlassesState } from "../../modules/feynest-glasses";
import { MOBILE_LIMITS } from "../../../../shared/mobile-protocol";
import type { OutPicture } from "../link/macLink";

/**
 * What the person's glasses see, one photo at a time, for whoever they show it
 * to: the live voice (tools.ts, `look_through_glasses`), an agent on a Mac, or
 * a message being written.
 *
 * A photo is only ever taken because the person asked for one. "Send that to
 * Claude" means the last one, for two minutes. The last five can be asked for
 * by name ("the first one") for ten, and then they're dropped from memory. No React Native in here: `fitWith` brings the
 * one thing that needs it.
 */

/** How long "that photo" means the last one. */
export const LAST_PHOTO_MS = 2 * 60_000;
/** How many photos can still be asked for, and for how long. */
export const KEPT_PHOTOS = 5;
export const KEPT_PHOTO_MS = 10 * 60_000;
/** The module gives up by itself after 50 seconds (`FGCaptureSeconds`), and says why. This is for when it never answers. */
const CAPTURE_MS = 55_000;
/**
 * Dual-profile glasses capture:
 * - `fast` (640px @ 0.55, ~35–55 KB JPEG): conversational looks to OpenAI Realtime — 7–10× smaller over cellular and much faster vision tokenization.
 * - `hd` (1200px @ 0.72, 1600px tall max): Mac agents (Claude/Codex/Antigravity), chat composer, fine print/code/receipts, and Settings Test Snap.
 */
export type GlassesCaptureProfile = "fast" | "hd";
export const FAST_CAPTURE: GlassesCaptureOptions = { maxWidth: 640, quality: 0.55 };
export const HD_CAPTURE: GlassesCaptureOptions = { maxWidth: 1200, quality: 0.72 };

export interface GlassesVisionShot {
  id: string;
  /** Its place among the photos taken since the last ones were forgotten, from 1. */
  no: number;
  /** Which resolution profile produced this photo. */
  profile?: GlassesCaptureProfile;
  /** The JPEG, for the live voice. */
  base64: string;
  /** The same photo, ready for `macLink.say`. */
  picture: OutPicture;
  /** When it was taken. */
  at: number;
}

/** The part of the native module this uses, so tests can stand in for it. */
export interface GlassesNative {
  getGlassesState(): GlassesState | Promise<GlassesState>;
  subscribeGlassesState(listener: (state: GlassesState) => void): () => void;
  checkGlassesCameraPermission(): Promise<GlassesPermissionStatus>;
  captureGlassesPhoto(options?: GlassesCaptureOptions): Promise<GlassesCaptureResult>;
  stopGlassesLiveVision(): Promise<unknown>;
  setGlassesKeepWarm?(seconds: number): Promise<void>;
}

/** `shrinkPhoto`: makes a photo's base64 fit `budget`, or null when it can't. */
export type FitPhoto = (uri: string, width: number, height: number, budget: number) => Promise<OutPicture | null>;

/** Why there's no photo, in words for the person. `detail` is what the module itself said, for finding out what went wrong. */
export class GlassesVisionError extends Error {
  constructor(
    words: string,
    readonly detail?: string,
  ) {
    super(words);
  }
}

/** Until the module has answered, and on builds without it. */
const UNAVAILABLE: GlassesState = { available: false, registrationState: "unavailable", devices: [], activeDeviceName: null, sessionState: "idle", streamState: "stopped", cameraPermission: "unknown", liveVisionActive: false };

export const WORDS = {
  unavailable: "This version of Feynest can't use the glasses' camera.",
  unregistered: "Your glasses aren't connected to Feynest. Connect them in your companion's settings.",
  registering: "Finish connecting your glasses in the Meta AI app first.",
  away: "Your glasses aren't connected right now. Put them on and check they're on in the Meta AI app.",
  outdated: "Feynest can't use these glasses' camera. Check for an update in the Meta AI app.",
  permission: "Feynest isn't allowed to use the glasses' camera. Allow it in your companion's settings.",
  slow: "The glasses didn't send a photo in time. Try again.",
  tooBig: "That photo was too big to send. Try again.",
  failed: "The glasses couldn't take a photo. Try again.",
  network: "Feynest needs Local Network access to get photos from your glasses. Turn it on in iPhone Settings → Privacy & Security → Local Network, then try again.",
  folded: "Your glasses are folded. Open them, put them on and try again.",
  notWorn: "Put your glasses on, then try again.",
  battery: "Your glasses' battery is too low for the camera. Charge them and try again.",
  hot: "Your glasses are too warm to use the camera. Let them cool down and try again.",
  power: "Your glasses can't power the camera right now. Wait a minute and try again.",
  health: "Your glasses are too warm or too low on battery to use the camera. Give them a rest and try again.",
  busy: "The glasses' camera is busy. Wait a moment and try again.",
  disconnected: "Feynest lost the connection to your glasses. Check they're on and connected in the Meta AI app, then try again.",
} as const;

/**
 * What the module's reasons mean. It names the SDK's camera errors (`HingesClosed`);
 * a session's come as the SDK's sentence. The first match wins, so the ones that
 * say what to do come before the vague ones.
 */
const REASONS: readonly (readonly [RegExp, string])[] = [
  [/LocalNetworkPermissionDenied|local network permission/i, WORDS.network],
  [/PermissionDenied|permissions? denied/i, WORDS.permission],
  [/NotRegistered|not registered/i, WORDS.unregistered],
  [/HingesClosed|hinges/i, WORDS.folded],
  [/not being worn|DeviceNotWorn/i, WORDS.notWorn],
  [/BatteryLow|battery (is )?(critically|too) low/i, WORDS.battery],
  [/ThermalHot|thermal/i, WORDS.hot],
  [/PeakPowerLimit|peak power/i, WORDS.power],
  [/DeviceHealthCritical/, WORDS.health],
  [/needs? an update|SDK version/i, WORDS.outdated],
  [/DeviceNotConnected|DeviceNotFound|DeviceDisconnected|device disconnected|no eligible device/i, WORDS.disconnected],
  [/\(Busy\)|already exists|already active/i, WORDS.busy],
  [/Timeout|timed out/i, WORDS.slow],
];

/** The module's own reason, short enough to show: Expo puts "Calling … has failed → Caused by:" before it. */
function nativeDetail(e: unknown): string | undefined {
  const said = (e instanceof Error ? e.message : typeof e === "string" ? e : "").split(/Caused by:\s*/).pop()!.replace(/\s+/g, " ").trim();
  return said ? said.slice(0, 240) : undefined;
}

/** A failure in the module, in words, or null when it says nothing we know. */
const reasonWords = (detail: string | undefined): string | null => REASONS.find(([is]) => detail !== undefined && is.test(detail))?.[1] ?? null;

/** What the person should read or hear about a failed look. */
export const visionErrorWords = (e: unknown): string => (e instanceof GlassesVisionError ? e.message : WORDS.failed);

/** What the module said about it, for Settings to show small under the words. */
export const visionErrorDetail = (e: unknown): string | null => (e instanceof GlassesVisionError ? e.detail : nativeDetail(e)) ?? null;

export const glassesConnected = (s: GlassesState): boolean => s.available && s.registrationState === "registered" && s.devices.some((d) => d.linkState === "connected");

/** The + menu offers the glasses once they're set up; whether they're on is said when it's tapped. */
export const glassesSetUp = (s: GlassesState): boolean => s.available && s.registrationState === "registered";

/** Why a photo can't be taken now, or null when it can be tried. Not the permission: what the module remembers of that may be old. */
export function glassesBlocker(s: GlassesState): string | null {
  if (!s.available) return WORDS.unavailable;
  if (s.registrationState === "registering") return WORDS.registering;
  if (s.registrationState !== "registered") return WORDS.unregistered;
  const connected = s.devices.filter((d) => d.linkState === "connected");
  if (!connected.length) return WORDS.away;
  if (!connected.some((d) => d.compatible)) return WORDS.outdated;
  return null;
}

/** The settings card's one line. */
export function glassesStatus(s: GlassesState): { line: string; connected: boolean } {
  if (!s.available) return { line: "Not included in this build", connected: false };
  if (s.registrationState === "registering") return { line: "Waiting for Meta AI…", connected: false };
  if (!glassesConnected(s)) return { line: "Not connected", connected: false };
  const name = s.activeDeviceName || s.devices.find((d) => d.linkState === "connected")?.name || "Ray-Ban Meta";
  return { line: `${name} · Connected`, connected: true };
}

export class GlassesVision {
  private state: GlassesState = UNAVAILABLE;
  private watching = false;
  private readonly listeners = new Set<() => void>();
  private taking: Promise<GlassesVisionShot> | null = null;
  private kept: GlassesVisionShot[] = [];
  private count = 0;
  private forget: ReturnType<typeof setTimeout> | null = null;
  private fit: FitPhoto | null = null;
  private named = 0;
  private ids = 0;

  constructor(
    private readonly native: GlassesNative,
    private readonly now: () => number = Date.now,
    private readonly captureMs = CAPTURE_MS,
  ) {}

  // ── state ───────────────────────────────────────────────────────────────

  /** The same object until something changes, as React needs. */
  getState = (): GlassesState => this.state;

  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    this.watch();
    return () => void this.listeners.delete(l);
  };

  /** Once, for good: glasses come and go while no screen is looking. */
  private watch(): void {
    if (this.watching) return;
    this.watching = true;
    this.native.subscribeGlassesState((s) => this.show(s));
    void this.refresh();
  }

  private async refresh(): Promise<GlassesState> {
    const before = this.state;
    const s = await this.native.getGlassesState();
    // Something newer may have been announced meanwhile.
    if (this.state === before) this.show(s);
    return s;
  }

  private show(s: GlassesState): void {
    this.state = s;
    for (const l of [...this.listeners]) l();
  }

  // ── photos ──────────────────────────────────────────────────────────────

  /** Makes photos that come out too big for a Mac fit. */
  fitWith(fit: FitPhoto): void {
    this.fit = fit;
  }

  /** One photo of what they're looking at. Asked for twice at once, it's the same one. Fails only with a `GlassesVisionError`. */
  capture = (profile: GlassesCaptureProfile = "hd"): Promise<GlassesVisionShot> => {
    this.taking ??= this.take(profile).finally(() => {
      this.taking = null;
    });
    return this.taking;
  };

  /** "That photo": the last one, for two minutes. */
  last = (): GlassesVisionShot | null => {
    const shot = this.recent().at(-1);
    return shot && this.now() - shot.at < LAST_PHOTO_MS ? shot : null;
  };

  /** The photos that can still be sent, oldest first. */
  recent = (): readonly GlassesVisionShot[] => {
    this.expire();
    return this.kept;
  };

  private expire(): void {
    const now = this.now();
    if (this.kept.some((s) => now - s.at >= KEPT_PHOTO_MS)) this.kept = this.kept.filter((s) => now - s.at < KEPT_PHOTO_MS);
    if (!this.kept.length) this.drop();
  }

  /** Keeps the glasses camera session warm during an active visual call so repeat looks skip re-joining. */
  keepWarm(seconds: number): void {
    void this.native.setGlassesKeepWarm?.(seconds).catch(() => {});
  }

  /** The conversation is over: the camera goes off if it was kept warm. */
  rest(): void {
    void this.native.setGlassesKeepWarm?.(0).catch(() => {});
    if (this.state.liveVisionActive) void this.native.stopGlassesLiveVision().catch(() => {});
  }

  /** Forgets them all, and counts from one again. */
  drop(): void {
    if (this.forget) clearTimeout(this.forget);
    this.forget = null;
    this.kept = [];
    this.count = 0;
  }

  private async take(profile: GlassesCaptureProfile): Promise<GlassesVisionShot> {
    let raw: GlassesCaptureResult;
    let late: ReturnType<typeof setTimeout> | undefined;
    const opts = profile === "fast" ? FAST_CAPTURE : HD_CAPTURE;
    try {
      const s = await this.refresh();
      const why = glassesBlocker(s);
      if (why) throw new GlassesVisionError(why);
      // Asking opens the Meta AI app, so that's for Settings; here it's only looked up.
      // The look-up goes through the glasses and can fail while the camera works, so only a real "denied" stops here.
      if (s.cameraPermission !== "granted" && (await this.native.checkGlassesCameraPermission().catch(() => "unknown")) === "denied") throw new GlassesVisionError(WORDS.permission);
      raw = await Promise.race([
        this.native.captureGlassesPhoto(opts),
        new Promise<never>((_, no) => {
          late = setTimeout(() => no(new GlassesVisionError(WORDS.slow)), this.captureMs);
        }),
      ]);
    } catch (e) {
      if (e instanceof GlassesVisionError) throw e;
      // Taken off or folded halfway through: say that, rather than the SDK's own words.
      const s = await this.refresh().catch(() => null);
      const detail = nativeDetail(e);
      console.warn(`[glasses] no photo: ${detail ?? "no reason given"}`);
      // Folding them also drops the connection, and "open them" says more than "not connected".
      const reason = reasonWords(detail);
      const words = reason === WORDS.folded || reason === WORDS.battery ? reason : ((s && glassesBlocker(s)) ?? reason ?? (s?.cameraPermission === "denied" ? WORDS.permission : WORDS.failed));
      throw new GlassesVisionError(words, detail);
    } finally {
      clearTimeout(late);
    }
    if (!raw.base64) throw new GlassesVisionError(WORDS.failed);
    const picture = await this.pictureOf(raw);
    this.expire();
    const at = this.now();
    this.count += 1;
    const shot: GlassesVisionShot = { id: `shot-${at}-${++this.ids}`, no: this.count, profile, base64: picture.attachment.data, picture, at };
    this.kept = [...this.kept, shot].slice(-KEPT_PHOTOS);
    if (this.forget) clearTimeout(this.forget);
    this.forget = setTimeout(() => this.drop(), KEPT_PHOTO_MS);
    // Under Node a waiting timer would hold the process open.
    (this.forget as { unref?: () => void }).unref?.();
    return shot;
  }

  private async pictureOf(raw: GlassesCaptureResult): Promise<OutPicture> {
    if (raw.base64.length <= MOBILE_LIMITS.attachmentChars) {
      return { uri: raw.uri, width: raw.width, height: raw.height, attachment: { name: `glasses-${this.now()}-${this.named++}.jpg`, mime: raw.mime, data: raw.base64 } };
    }
    const smaller = await this.fit?.(raw.uri, raw.width, raw.height, MOBILE_LIMITS.attachmentChars).catch(() => null);
    if (!smaller) throw new GlassesVisionError(WORDS.tooBig);
    return smaller;
  }
}

export const glassesVision = new GlassesVision(feynestGlasses);

/** The glasses' connection, permission and camera, as they change. */
export function useGlassesState(): GlassesState {
  return useSyncExternalStore(glassesVision.subscribe, glassesVision.getState, glassesVision.getState);
}

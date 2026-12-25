import type { AudioRouteKind, NativeAudioBridge, NativeAudioCallbacks, VoiceVisemes } from "../../modules/feynest-voice/bridge";
import type { MultiLinkState } from "../link/multiHostManager";
import { MOUTH_SHUT } from "./companion";
import type { VoiceEngine } from "./glassesConfig";
import type { NoiseReductionMode } from "./glassesPrefs";
import { MuseRealtimeClient } from "./providers/museRealtime";
import { OpenAIRealtimeClient, toolLabel, type ApprovalOutcome, type RealtimePhase, type RealtimeSocketFactory, type VoiceDropReason, type VoiceResume } from "./providers/openaiRealtime";
import { clockLine, diffWorldRadar, radarText, type WorldRadar } from "./signalPool";
import { VOICE_TOOLS, type VoiceToolResult } from "./tools";

/**
 * One live call: OpenAI's or Meta Muse's voice joined to the phone's microphone
 * and speaker, kept up to date with what the Macs are doing.
 * docs/architecture/meta-glasses-mode-plan.md §10.
 *
 * It lends the microphone. While the phone reads out a permission and listens
 * for "confirm", or while someone dictates in a chat, the call's own capture is
 * off, so nothing said then can reach the model. Pure (no React Native).
 */

export type VoiceMode = "openai" | "muse" | "apple";

/** Live voice needs the chosen engine's own key and the native audio; anything less talks with Apple's. */
export const chooseVoiceMode = (o: { provider: VoiceEngine; hasKey: boolean; native: boolean }): VoiceMode =>
  o.provider !== "apple" && o.hasKey && o.native ? o.provider : "apple";

/**
 * Whether a call ended only because the network did (an iPhone going from Wi-Fi to LTE while the
 * glasses send a photo over their own hotspot): the next connection can take over.
 */
export const isTransientVoiceDrop = (reason: VoiceDropReason | undefined): boolean => reason === "network";

/** What OpenAI should filter out of this microphone. Undefined where the route isn't known: its own default. */
export function noiseReductionFor(mode: NoiseReductionMode, route: AudioRouteKind | null): "near_field" | "far_field" | null | undefined {
  if (mode === "off") return null;
  if (mode !== "auto") return mode === "near" ? "near_field" : "far_field";
  return route === null ? undefined : route === "speaker" ? "far_field" : "near_field";
}

/** What a call needs from whichever voice is on the line. */
type LiveVoiceClient = Pick<OpenAIRealtimeClient, "connect" | "close" | "setMuted" | "interrupt" | "playbackEnded" | "announce" | "brief" | "probe" | "sendImage" | "updateRadar">;

export type Speaker = "you" | "agent";

export interface LiveCallView {
  phase: Exclude<RealtimePhase, "idle" | "closed">;
  muted: boolean;
  toolActivity: string | null;
  /** Something else has the microphone: a phone call, or dictation. */
  onHold: boolean;
}

export interface LiveCallDeps {
  /** Set for a call with Meta Muse, which works out who's meant from this; without it, it's OpenAI. */
  muse?: { state: () => MultiLinkState };
  apiKey: string;
  voice: string;
  model?: string;
  audio: (callbacks: NativeAudioCallbacks) => NativeAudioBridge;
  setNativeMuted: (muted: boolean) => void;
  radar: WorldRadar;
  companionName?: string;
  /** Why this call was made, when it isn't an ordinary one. */
  directive?: string;
  /** This connection takes over from one that ended. */
  resume?: VoiceResume;
  noiseReduction?: "near_field" | "far_field" | null;
  runTool: (name: string, args: unknown) => Promise<VoiceToolResult>;
  /** The Mac's read-back and "confirm", on this iPhone. Resolves once the recogniser has let go of the mic. */
  confirm: (macId: string, terminalId: string, requestId: string) => Promise<ApprovalOutcome>;
  onView: (view: LiveCallView) => void;
  onCaption: (who: Speaker, text: string) => void;
  onLevel: (level: number, who: Speaker) => void;
  /** The shape of its mouth while it talks, and shut as soon as it doesn't. */
  onOutputVisemes?: (visemes: VoiceVisemes) => void;
  /** It ended by itself, and why. Not called after `end()`. */
  onDropped: (error: string, reason: VoiceDropReason) => void;
  /** What `announce` was given is being said. */
  onAnnounced?: () => void;
  /** It has answered from this photo. */
  onPhotoSeen?: (id: string) => void;
  socket?: RealtimeSocketFactory;
}

type Hold = "confirm" | "recognizer";
const MIC_AGAIN_MS = [250, 700] as const;

const id = (v: unknown): string => (typeof v === "string" ? v : "");

export class LiveCall {
  private readonly audio: NativeAudioBridge;
  private readonly client: LiveVoiceClient;
  /** The same client, when it's Muse: it can't see, so a photo is offered to an agent. */
  private readonly muse: MuseRealtimeClient | null = null;
  private readonly holds = new Set<Hold>();
  private interrupted = false;
  /** The mic was opened for the first time. */
  private capturing = false;
  private over = false;
  private looking = false;
  private radar: WorldRadar;
  private view: LiveCallView = { phase: "connecting", muted: false, toolActivity: null, onHold: false };

  constructor(private readonly d: LiveCallDeps) {
    this.radar = d.radar;
    this.audio = d.audio({
      onInputLevel: (v) => {
        if (this.view.phase !== "speaking") d.onLevel(this.view.muted ? 0 : v, "you");
      },
      onOutputLevel: (v) => {
        if (this.view.phase === "speaking") d.onLevel(v, "agent");
      },
      onOutputVisemes: (v) => {
        if (this.view.phase === "speaking") d.onOutputVisemes?.(v);
      },
      onPlaybackEnd: () => this.client.playbackEnded(),
      onInterruption: (active) => {
        this.interrupted = active;
        if (active) this.client.interrupt();
        this.showHold();
      },
      onError: (message) => this.drop(message, "mic"),
    });
    const audio = this.audio;
    const shared = {
      apiKey: d.apiKey,
      voice: d.voice,
      audio: {
        ...audio,
        startCapture: async (onChunk: (base64: string) => void) => {
          this.capturing = true;
          await audio.startCapture(onChunk);
          // Dictation began while it was connecting.
          if (this.holds.size) await audio.pause();
        },
      },
      radar: `${clockLine()}\n${radarText(d.radar)}`,
      ...(d.directive ? { directive: d.directive } : {}),
      ...(d.resume ? { resume: d.resume } : {}),
      onAnnounced: () => d.onAnnounced?.(),
      onPhotoSeen: (photo: string) => d.onPhotoSeen?.(photo),
      ...(d.companionName ? { companionName: d.companionName } : {}),
      runTool: d.runTool,
      confirmApproval: (request: VoiceToolResult) => this.confirm(request),
      onPhase: (phase: RealtimePhase) => {
        if (phase === "idle" || phase === "closed") return;
        d.onLevel(0, phase === "speaking" ? "agent" : "you");
        if (phase !== "speaking") d.onOutputVisemes?.(MOUTH_SHUT);
        this.show({ phase });
      },
      onCaption: (text: string) => void (text && d.onCaption("agent", text)),
      onUserCaption: (text: string) => d.onCaption("you", text),
      onToolActivity: (toolActivity: string | null) => this.show({ toolActivity }),
      onClosed: (error: string | null, reason: VoiceDropReason) => {
        if (this.over) return;
        this.over = true;
        d.onDropped(error ?? "The call ended.", reason);
      },
      ...(d.socket ? { socket: d.socket } : {}),
    };
    if (d.muse) this.client = this.muse = new MuseRealtimeClient({ ...shared, state: d.muse.state });
    else this.client = new OpenAIRealtimeClient({ ...shared, ...(d.model ? { model: d.model } : {}), noiseReduction: d.noiseReduction, tools: VOICE_TOOLS });
  }

  private show(p: Partial<LiveCallView>): void {
    if (this.over) return;
    this.view = { ...this.view, ...p };
    this.d.onView(this.view);
  }

  private showHold(): void {
    this.show({ onHold: this.interrupted || (this.holds.has("recognizer") && !this.holds.has("confirm")) });
  }

  start(): void {
    this.client.connect();
  }

  /** Hangs up. */
  end(): void {
    if (this.over) return;
    this.over = true;
    this.client.close();
  }

  private drop(message: string, reason: VoiceDropReason): void {
    if (this.over) return;
    this.end();
    this.d.onDropped(message, reason);
  }

  setMuted(muted: boolean): void {
    this.client.setMuted(muted);
    this.d.setNativeMuted(muted);
    if (muted) this.d.onLevel(0, "you");
    this.show({ muted });
  }

  /** Tells the model what changed since the last look, without a word out loud. */
  update(next: WorldRadar): void {
    const lines = diffWorldRadar(this.radar, next);
    this.radar = next;
    if (lines.length) this.client.updateRadar([...lines, clockLine()]);
  }

  /** Adds silent context without asking it to speak. */
  note(lines: readonly string[]): void {
    if (!this.over && lines.length) this.client.updateRadar(lines);
  }

  /** News: told when there's a pause. Null when it's been settled meanwhile. */
  announce(text: string | null): void {
    this.client.announce(text);
  }

  /** Something it must say now, and knows whatever they say first. */
  brief(text: string): void {
    this.client.brief(text);
  }

  /** Is the connection still there? If nothing comes back it ends as a dropped one. */
  probe(ms: number): void {
    if (!this.over) this.client.probe(ms);
  }

  /** Has it say one thing that isn't about an ask. */
  tell(line: string): void {
    this.client.announce(`Tell the user this in one short sentence: ${line}`);
  }

  /** Shows the model a photo, or, with Muse, has it offer the photo to an agent. False when it can't now. */
  sendImage(base64Jpeg: string, note?: string, photoId?: string): boolean {
    if (this.over) return false;
    return this.muse ? this.muse.offerPhoto(photoId) : this.client.sendImage(base64Jpeg, note, photoId);
  }

  /** The Glasses button: takes a photo and has the model say what it sees. False when it couldn't be shown; a failed photo throws. */
  async look(take: () => Promise<{ base64: string; id?: string }>, note: string): Promise<boolean> {
    // The first tap's photo is on its way.
    if (this.looking) return true;
    this.looking = true;
    const label = toolLabel("look_through_glasses");
    this.show({ toolActivity: label });
    try {
      const { base64, id: photoId } = await take();
      return this.sendImage(base64, note, photoId);
    } finally {
      this.looking = false;
      if (this.view.toolActivity === label) this.show({ toolActivity: null });
    }
  }

  // ── lending the microphone ─────────────────────────────────────────────

  /** The recogniser is about to listen. */
  async lend(): Promise<void> {
    if (!this.holds.has("confirm")) this.client.interrupt();
    await this.hold("recognizer");
  }

  /** The recogniser is done. */
  back(): void {
    void this.release("recognizer");
  }

  private async hold(why: Hold): Promise<void> {
    this.holds.add(why);
    this.showHold();
    await this.audio.pause();
  }

  private async release(why: Hold): Promise<void> {
    if (!this.holds.delete(why)) return;
    this.showHold();
    // Never after the call: that would leave the microphone open with nobody on the line.
    if (this.holds.size || this.over || !this.capturing) return;
    // The phone's own recogniser, or a call that just ended, can hold on to it a moment longer.
    for (const wait of MIC_AGAIN_MS) {
      try {
        return await this.audio.resume();
      } catch {
        await new Promise<void>((done) => setTimeout(done, wait));
        if (this.holds.size || this.over) return;
      }
    }
    try {
      await this.audio.resume();
    } catch {
      this.drop("The microphone didn't start again.", "mic");
    }
  }

  private async confirm(request: VoiceToolResult): Promise<ApprovalOutcome> {
    await this.hold("confirm");
    try {
      return await this.d.confirm(id(request.macId), id(request.terminalId), id(request.requestId));
    } finally {
      await this.release("confirm");
    }
  }
}

// ── the phone's own call screen ─────────────────────────────────────────────

/** An agent's call, as iOS showed it. */
export interface RingingCall {
  uuid: string;
  callerName?: string;
  roomId?: string;
  terminalId?: string;
}

export interface PhoneLineDeps {
  available: () => boolean;
  start: (displayName: string) => Promise<string | null>;
  end: (uuid: string) => Promise<void>;
  setMuted: (muted: boolean) => Promise<void>;
  /** "Ring me when agents need me" is on. */
  ringMe: () => boolean;
  /** A conversation is open. */
  live: () => boolean;
  /** They answered: open the conversation about it. */
  onAnswer: (call: RingingCall) => void;
  /** Hung up from the Lock Screen, the glasses or a headset. */
  onHangUp: () => void;
  /** Muted from there. */
  onMute: (muted: boolean) => void;
  /** Another call ended while this conversation goes on: iOS has stopped its sound too. */
  onOtherEnded?: () => void;
}

/** iOS can take a moment to place a call. Talk doesn't wait longer than this for it. */
const DIAL_MS = 2_500;
/** iOS reports our own mute back to us within this. */
const ECHO_MS = 1_500;

/**
 * The conversation as a phone call, so it goes on with the phone locked and
 * the Lock Screen and glasses can mute or end it. What's done here is told to
 * iOS once, and what iOS says is never told back to it.
 */
export class PhoneLine {
  private uuid: string | null = null;
  private muted = false;
  private gen = 0;
  private dialing = false;
  /** Hung up before iOS told us which call it was. */
  private endedEarly: string | null = null;
  private readonly ringing = new Map<string, RingingCall>();
  private echoes: Array<{ muted: boolean; at: number }> = [];

  constructor(private readonly deps: PhoneLineDeps) {}

  /** iOS has this conversation as a call. */
  get up(): boolean {
    return this.uuid !== null;
  }

  get isMuted(): boolean {
    return this.muted;
  }

  get canCall(): boolean {
    return this.deps.available();
  }

  /** Places the call Talk or Siri asked for. Never throws: without it, the conversation still works with the app open. */
  async dial(displayName: string): Promise<void> {
    if (this.uuid || this.dialing || !this.canCall) return;
    const g = ++this.gen;
    this.dialing = true;
    this.endedEarly = null;
    this.reset();
    const placed = this.deps
      .start(displayName)
      .then((uuid) => {
        if (!uuid) return;
        if (g !== this.gen || this.uuid) return this.drop(uuid);
        if (this.endedEarly === uuid) return this.deps.onHangUp();
        this.uuid = uuid;
        if (this.muted) this.tellMuted();
      })
      .catch(() => {})
      .finally(() => {
        if (g === this.gen) this.dialing = false;
      });
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([placed, new Promise<void>((res) => (timer = setTimeout(res, DIAL_MS)))]);
    clearTimeout(timer);
  }

  /** The conversation is over: so is its call. */
  hangUp(): void {
    this.gen++;
    this.dialing = false;
    const uuid = this.uuid;
    this.uuid = null;
    this.reset();
    if (uuid) this.drop(uuid);
  }

  /** The mic button in the app. */
  setMuted(muted: boolean): void {
    if (this.muted === muted) return;
    this.muted = muted;
    if (this.uuid) this.tellMuted();
  }

  // ── what iOS says ─────────────────────────────────────────────────────

  incoming(call: RingingCall): void {
    // Turned off a moment ago, or already talking: the conversation that's open brings it up.
    if (!this.deps.ringMe() || this.deps.live()) return this.drop(call.uuid);
    this.ringing.set(call.uuid, call);
  }

  answered(uuid: string): void {
    if (uuid === this.uuid) return;
    const call = this.ringing.get(uuid) ?? { uuid };
    this.ringing.delete(uuid);
    const was = this.uuid;
    this.gen++;
    this.dialing = false;
    this.uuid = uuid;
    this.reset();
    if (was) this.drop(was);
    this.deps.onAnswer(call);
  }

  ended(uuid: string): void {
    this.ringing.delete(uuid);
    if (this.dialing && !this.uuid) this.endedEarly = uuid;
    if (uuid !== this.uuid) {
      if (this.deps.live()) this.deps.onOtherEnded?.();
      return;
    }
    this.uuid = null;
    this.gen++;
    this.reset();
    this.deps.onHangUp();
  }

  mutedByPhone(uuid: string, muted: boolean): void {
    if (uuid !== this.uuid) return;
    const now = Date.now();
    this.echoes = this.echoes.filter((e) => now - e.at < ECHO_MS);
    const own = this.echoes.findIndex((e) => e.muted === muted);
    // Our own change coming back, perhaps after a newer one.
    if (own >= 0) return void this.echoes.splice(0, own + 1);
    if (muted === this.muted) return;
    this.muted = muted;
    this.deps.onMute(muted);
  }

  private tellMuted(): void {
    this.echoes.push({ muted: this.muted, at: Date.now() });
    void this.deps.setMuted(this.muted).catch(() => {});
  }

  private drop(uuid: string): void {
    void this.deps.end(uuid).catch(() => {});
  }

  private reset(): void {
    this.muted = false;
    this.echoes = [];
  }
}

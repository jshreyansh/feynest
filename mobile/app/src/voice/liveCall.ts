import type { NativeAudioBridge, NativeAudioCallbacks } from "../../modules/feynest-voice/bridge";
import type { VoiceEngine } from "./glassesConfig";
import { OpenAIRealtimeClient, type ApprovalOutcome, type RealtimePhase, type RealtimeSocketFactory } from "./providers/openaiRealtime";
import { diffWorldRadar, radarText, type WorldRadar } from "./signalPool";
import { VOICE_TOOLS, type VoiceToolResult } from "./tools";

/**
 * One live call: OpenAI's Realtime connection joined to the phone's microphone
 * and speaker, kept up to date with what the Macs are doing.
 * docs/architecture/meta-glasses-mode-plan.md §10.
 *
 * It lends the microphone. While the phone reads out a permission and listens
 * for "confirm", or while someone dictates in a chat, the call's own capture is
 * off, so nothing said then can reach the model. Pure (no React Native).
 */

export type VoiceMode = "realtime" | "apple";

/** Live voice needs all three; anything less talks with Apple's. */
export const chooseVoiceMode = (o: { provider: VoiceEngine; hasKey: boolean; native: boolean }): VoiceMode =>
  o.provider === "openai" && o.hasKey && o.native ? "realtime" : "apple";

export type Speaker = "you" | "agent";

export interface LiveCallView {
  phase: Exclude<RealtimePhase, "idle" | "closed">;
  muted: boolean;
  toolActivity: string | null;
  /** Something else has the microphone: a phone call, or dictation. */
  onHold: boolean;
}

export interface LiveCallDeps {
  apiKey: string;
  voice: string;
  model?: string;
  audio: (callbacks: NativeAudioCallbacks) => NativeAudioBridge;
  setNativeMuted: (muted: boolean) => void;
  radar: WorldRadar;
  companionName?: string;
  runTool: (name: string, args: unknown) => Promise<VoiceToolResult>;
  /** The Mac's read-back and "confirm", on this iPhone. Resolves once the recogniser has let go of the mic. */
  confirm: (macId: string, terminalId: string, requestId: string) => Promise<ApprovalOutcome>;
  onView: (view: LiveCallView) => void;
  onCaption: (who: Speaker, text: string) => void;
  onLevel: (level: number, who: Speaker) => void;
  /** It ended by itself, and why. Not called after `end()`. */
  onDropped: (error: string) => void;
  socket?: RealtimeSocketFactory;
}

type Hold = "confirm" | "recognizer";

const id = (v: unknown): string => (typeof v === "string" ? v : "");

export class LiveCall {
  private readonly audio: NativeAudioBridge;
  private readonly client: OpenAIRealtimeClient;
  private readonly holds = new Set<Hold>();
  private interrupted = false;
  /** The mic was opened for the first time. */
  private capturing = false;
  private over = false;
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
      onPlaybackEnd: () => this.client.playbackEnded(),
      onInterruption: (active) => {
        this.interrupted = active;
        if (active) this.client.interrupt();
        this.showHold();
      },
      onError: (message) => this.drop(message),
    });
    const audio = this.audio;
    this.client = new OpenAIRealtimeClient({
      apiKey: d.apiKey,
      voice: d.voice,
      ...(d.model ? { model: d.model } : {}),
      audio: {
        ...audio,
        startCapture: async (onChunk) => {
          this.capturing = true;
          await audio.startCapture(onChunk);
          // Dictation began while it was connecting.
          if (this.holds.size) await audio.pause();
        },
      },
      tools: VOICE_TOOLS,
      radar: radarText(d.radar),
      ...(d.companionName ? { companionName: d.companionName } : {}),
      runTool: d.runTool,
      confirmApproval: (request) => this.confirm(request),
      onPhase: (phase) => {
        if (phase === "idle" || phase === "closed") return;
        d.onLevel(0, phase === "speaking" ? "agent" : "you");
        this.show({ phase });
      },
      onCaption: (text) => text && d.onCaption("agent", text),
      onUserCaption: (text) => d.onCaption("you", text),
      onToolActivity: (toolActivity) => this.show({ toolActivity }),
      onClosed: (error) => {
        if (this.over) return;
        this.over = true;
        d.onDropped(error ?? "The call ended.");
      },
      ...(d.socket ? { socket: d.socket } : {}),
    });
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

  private drop(message: string): void {
    if (this.over) return;
    this.end();
    this.d.onDropped(message);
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
    if (lines.length) this.client.updateRadar(lines);
  }

  /** An agent needs the person: says so when there's a pause. Null when it's been settled meanwhile. */
  announce(who: readonly string[] | null): void {
    this.client.announce(
      who?.length
        ? `Needs the user now: ${who.join("; ")}. Unless you already told them, say who it is and what it's about in one sentence, and ask what they'd like to do. Take the details from the radar and its updates.`
        : null,
    );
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
    try {
      await this.audio.resume();
    } catch {
      this.drop("The microphone didn't start again.");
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

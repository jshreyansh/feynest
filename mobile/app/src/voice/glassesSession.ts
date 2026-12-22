import * as Haptics from "expo-haptics";
import { AppState, type NativeEventSubscription } from "react-native";
import { useSyncExternalStore } from "react";
import { router } from "expo-router";
import { MOBILE_LIMITS, type MobileApprovalAsk, type MobileAsk, type MobileQuestionAsk } from "../../../../shared/mobile-protocol";
import { macLink } from "../link/app";
import type { MultiLinkState } from "../link/multiHostManager";
import { RISK_LABEL } from "../link/words";
import { cleanManagerName } from "../ui/theme";
import { pageOf, readBackPreview, speakable, spokenChoices, type EarReply } from "./earFormatter";
import { createNativeAudioBridge, getAudioRoute, isNativeVoiceAvailable, onRouteChange, setNativeMuted, setSpeakerOutput, type AudioRoute } from "../../modules/feynest-voice";
import { glassesConfig, mayUsePaidVoice, readByokKey, setGlasses, subscribeGlassesConfig, type GlassesConfig, type OpenReason } from "./glassesConfig";
import { contextualStrings, isBargeIn, matchIntent, type Intent, type MatchContext } from "./intentMatcher";
import { chooseVoiceMode, LiveCall, type Speaker, type VoiceMode } from "./liveCall";
import { modelForTier, type ApprovalOutcome } from "./providers/openaiRealtime";
import { acquireRecognizer, lendMicFrom, microphonePermission, onDeviceAvailable, recognizerHeld, recognizerIdle, speechPermission, takeMic, type RecognizerLease } from "./recognizer";
import { askKeyOf, buildWorldRadar, finishedBetween, spokenRadar, spokenThread, threadNamedIn, type WorldRadar } from "./signalPool";
import { isSpeaking, pickVoice, setVoice, speakNow, stopSpeaking } from "./speak";
import { executeVoiceTool, type VoiceToolResult, type VoiceView } from "./tools";
import { finishTools, putLine, putTool, raised, type Detent, type Transcript } from "./transcript";

/**
 * Voice for the whole app: ask what's running or waiting on any paired Mac,
 * and settle questions and permissions from any thread, through the phone's
 * speaker and microphone or glasses paired to it as a headset.
 * docs/architecture/meta-glasses-mode-plan.md §3–§4, §10.
 *
 *   off ─▶ ready ─▶ listening ─▶ confirming ─▶ sending
 *            ▲  ◀── speaking ◀──────────────────┘
 *
 * It sits above every chat and never writes into one: answers about the work
 * come from `buildWorldRadar`, and words it can't place go nowhere.
 *
 * Two engines, one conversation (`mode`). With an OpenAI key and Build 11's
 * native audio it's a live call (liveCall.ts); otherwise Apple's voice and
 * recogniser take turns, and everything heard is understood on this iPhone
 * (requiresOnDeviceRecognition): if that isn't available for the language, it
 * says so and doesn't listen.
 *
 * Either way a permission is settled here, by Apple's recogniser on this
 * iPhone. Only "confirm" allows one, and only one the Mac says voice may
 * allow; a risky one is spoken as a Face ID notice and the mic stays shut.
 */

/** Where this iPhone's own voice and recogniser are. */
type LocalPhase = "ready" | "speaking" | "listening" | "confirming" | "sending";
export type GlassesPhase = "off" | LocalPhase | "connecting" | "thinking";

export interface GlassesView {
  /** A conversation is open: you tapped Talk, or an agent rang. */
  live: boolean;
  mode: VoiceMode;
  phase: GlassesPhase;
  /** The last thing said, by you or the phone. */
  caption: { who: "you" | "agent"; text: string } | null;
  /** Seconds left before a read-back sends itself. */
  countdown: number | null;
  /** The words waiting in a read-back. */
  draft: string | null;
  /** The ask on the line, as `askKeyOf` gives it. */
  askKey: string | null;
  /** Who that ask is from: "QA reviewer · Tacit dev". */
  askFrom: string | null;
  /** A line that matters (no on-device speech, no microphone). */
  notice: string | null;
  /** The stage or its pill is up. */
  sheetOpen: boolean;
  /** How much of the screen it takes: the floating orb, the lower half, or all of it. */
  detent: Detent;
  /** `detent` is "orb": the rest of the app can be used. */
  minimized: boolean;
  /** Everything said and done since this conversation opened, in order. */
  transcript: Transcript;
  /** The last words each of you said. */
  youLine: string | null;
  agentLine: string | null;
  captionsEnabled: boolean;
  /** Live call only: your voice isn't sent, the call goes on. */
  muted: boolean;
  /** Live call only: a phone call or dictation has the microphone. */
  onHold: boolean;
  /** "Reading thread…", while the live voice uses a tool. */
  toolActivity: string | null;
  /** Null when this build can't tell. */
  audioRoute: AudioRoute | null;
  speakerOn: boolean;
  /** The first Talk: name and look, before anything opens. */
  setupOpen: boolean;
}

/** How loud it is, 0…1, and whose voice that is. */
export interface VoiceLevel {
  value: number;
  who: Speaker;
}

const OFF: GlassesView = Object.freeze({
  live: false,
  mode: "apple",
  phase: "off",
  caption: null,
  countdown: null,
  draft: null,
  askKey: null,
  askFrom: null,
  notice: null,
  sheetOpen: false,
  detent: "orb",
  minimized: true,
  transcript: Object.freeze([]) as Transcript,
  youLine: null,
  agentLine: null,
  captionsEnabled: true,
  muted: false,
  onHold: false,
  toolActivity: null,
  audioRoute: null,
  speakerOn: false,
  setupOpen: false,
}) as GlassesView;

const LANG = "en-US";
/** A listening window with no words in it closes after this. */
const WINDOW_MS = 8_000;
/** Words stopped this long ago: the phrase is over. */
const ENDPOINT_MS = 1_200;
/** Free-form read-back grace before it sends. */
const GRACE_S = 2;
/** Asks after this many misheard tries are left on the phone. */
const MAX_STRIKES = 2;

const NO_ON_DEVICE = "Speech on this iPhone isn't set up for English, so I won't listen. Nothing goes to the cloud. Add English in Settings, General, Keyboard, Dictation.";
/** The Devices sheet needs this long to slide away: iOS shows one modal at a time. */
const SHEET_SWAP_MS = 420;
/** A Mac's open asks can arrive this long after its workdesks. They were there before, so they don't ring. */
const SETTLE_IN_MS = 3_000;
/** A call an agent started ends this long after there's nothing left to say. */
const RING_LINGER_MS = 2_500;
/** A live call an agent started ends after this long with nobody talking: it has the microphone, and costs money. */
const RING_QUIET_MS = 30_000;
/** Any live call ends after this long of continuous silence so credits never drain silently in a pocket. */
const LIVE_IDLE_MS = 60_000;

const NOT_SENT = "I didn't send that to anyone. You can ask what's running, what's waiting, or about a thread by name.";
const NO_MIC_LIVE = "Feynest needs the microphone. Turn it on in Settings.";
const NO_MIC = "Feynest needs the microphone and speech recognition. Turn them on in Settings.";

type Purpose = "answer" | "command" | "readback";
interface Listen {
  ctx: MatchContext;
  purpose: Purpose;
  /** The person asked to talk (the mic button): this may take the mic from dictation. */
  explicit?: boolean;
}

/** An ask, and the Mac it came from. */
interface OpenAsk<A extends MobileQuestionAsk | MobileApprovalAsk = MobileQuestionAsk | MobileApprovalAsk> {
  key: string;
  macId: string;
  ask: A;
  who: string;
  workdesk: string;
}

type QuestionFocus = { kind: "question"; open: OpenAsk<MobileQuestionAsk>; index: number; answers: Record<string, string[]>; picked: number[] | null; strikes: number };
type ApprovalFocus = { kind: "approval"; open: OpenAsk<MobileApprovalAsk>; token: string; preparedAt: number; strikes: number };
type Focus = QuestionFocus | ApprovalFocus;

interface Draft {
  text: string;
  /** "Sending: …" or "Answer: …". */
  lead: string;
  commit: (text: string) => void;
}

const isVoiceAsk = (a: MobileAsk): a is MobileQuestionAsk | MobileApprovalAsk => a.kind === "question" || a.kind === "approval";
/** "Tell QA to…" is for an agent, not a question about one. */
const isErrand = (text: string): boolean => /^\s*(?:please\s+)?(?:tell|ask|message|send|have|get|make|let)\b/i.test(text);

/** Every ask that can be settled now, on every Mac that's online, oldest first. */
function openAsks(s: Pick<MultiLinkState, "devices">): OpenAsk[] {
  const out: OpenAsk[] = [];
  for (const d of s.devices) {
    if (!d.online) continue;
    for (const ask of d.asks) {
      if (!isVoiceAsk(ask)) continue;
      const wd = d.workdesks.find((w) => w.threads.some((t) => t.terminalId === ask.terminalId));
      const thread = wd?.threads.find((t) => t.terminalId === ask.terminalId);
      out.push({ key: askKeyOf(d.macId, ask), macId: d.macId, ask, who: thread ? cleanManagerName(thread.name) : "An agent", workdesk: wd?.name ?? d.displayName });
    }
  }
  return out.sort((a, b) => a.ask.at.localeCompare(b.ask.at));
}

const isQuestion = (o: OpenAsk): o is OpenAsk<MobileQuestionAsk> => o.ask.kind === "question";
const isApproval = (o: OpenAsk): o is OpenAsk<MobileApprovalAsk> => o.ask.kind === "approval";

class GlassesSession {
  private view: GlassesView = OFF;
  private level: VoiceLevel = { value: 0, who: "you" };
  private local: LocalPhase = "ready";
  private readonly listeners = new Set<() => void>();
  private readonly levelListeners = new Set<() => void>();

  /** The host is mounted: asks are watched. */
  private watching = false;
  private gen = 0;
  private lease: RecognizerLease | null = null;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private unsubLink: (() => void) | null = null;
  private unsubConfig: (() => void) | null = null;
  private appliedVoiceId: string | null | undefined = undefined;
  private appSub: NativeEventSubscription | null = null;
  private onDevice: boolean | null = null;

  private seen = new Set<string>();
  /** When each Mac's workdesks first arrived. */
  private arrived = new Map<string, number>();
  private queue: OpenAsk[] = [];
  private focus: Focus | null = null;
  /** An agent started this conversation; it ends by itself. */
  private rung = false;
  /** It opened on the free voice without asking for a paid one, so Talk can still change that. */
  private keptFree = false;
  private lineIds = 0;
  /** When the person stopped talking, until their words arrive. */
  private spokeAt: number | undefined;
  private lastState: MultiLinkState | null = null;
  private lastRadar: WorldRadar | null = null;
  private openTimer: ReturnType<typeof setTimeout> | null = null;
  private askingPermission = false;
  /** The live voice engine is waiting for the person's own word on a permission. */
  private confirmWaiter: ((o: ApprovalOutcome) => void) | null = null;
  private call: LiveCall | null = null;
  /** Finding out which engine this conversation gets. */
  private opening = false;
  private openGen = 0;
  private quietTimer: ReturnType<typeof setTimeout> | null = null;
  private routeSub: { remove(): void } | null = null;
  private draft: Draft | null = null;
  /** The thread's reply being read, for "more". */
  private reply: { ear: Pick<EarReply, "first" | "more">; page: number } | null = null;
  private prompt: { text: string; listen: Listen | null } | null = null;
  private lastLine = "";

  // ── store ──────────────────────────────────────────────────────────────

  getView = (): GlassesView => this.view;
  getLevel = (): VoiceLevel => this.level;

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };

  subscribeLevel = (l: () => void) => {
    this.levelListeners.add(l);
    return () => void this.levelListeners.delete(l);
  };

  private patch(p: Partial<GlassesView>): void {
    if (p.caption) p = { ...p, [p.caption.who === "you" ? "youLine" : "agentLine"]: p.caption.text };
    if (p.detent) p = { ...p, minimized: p.detent === "orb" };
    let changed = false;
    for (const k of Object.keys(p) as Array<keyof GlassesView>) {
      if (this.view[k] !== p[k]) {
        changed = true;
        break;
      }
    }
    if (!changed) return;
    this.view = { ...this.view, ...p };
    for (const l of this.listeners) l();
  }

  /** Shows a line and keeps it in the transcript. The same `id` again rewrites that line. */
  private said(who: Speaker, text: string, id = `${who}-${++this.lineIds}`, since?: number): void {
    this.patch({ caption: { who, text }, transcript: putLine(this.view.transcript, { id, kind: who, text, at: Date.now() }, since) });
  }

  private setLevel(v: number, who: Speaker = "you"): void {
    const value = Math.round(v * 20) / 20;
    if (value === this.level.value && who === this.level.who) return;
    this.level = { value, who };
    for (const l of this.levelListeners) l();
  }

  /** What this iPhone's own voice is doing. A live call shows its own phase instead. */
  private setLocal(p: LocalPhase): void {
    this.local = p;
    if (!this.call) this.patch({ phase: p });
  }

  // ── lifecycle ──────────────────────────────────────────────────────────

  /** Watches every Mac for new asks. Says and hears nothing until Talk, or a ring. */
  start(): void {
    if (this.watching) return;
    this.watching = true;
    this.seen = new Set();
    this.arrived = new Map();
    this.unsubLink = macLink().subscribe(this.onLink);
    this.unsubConfig = subscribeGlassesConfig(() => {
      this.syncVoice();
      this.onLink();
    });
    this.appSub = AppState.addEventListener("change", (s) => {
      // A live call goes on with the phone locked in a pocket.
      if (this.call || this.opening) return;
      // iOS stops the mic and the voice in the background anyway. Its own permission prompt isn't leaving.
      if (s === "background" || (s === "inactive" && !this.askingPermission)) this.hush();
    });
    this.routeSub = onRouteChange((route) => this.live && this.showRoute(route));
    this.tickTimer = setInterval(this.onTick, 1000);
    this.onLink();
  }

  stop(): void {
    if (!this.watching) return;
    this.end();
    this.watching = false;
    this.unsubLink?.();
    this.unsubLink = null;
    this.unsubConfig?.();
    this.unsubConfig = null;
    this.routeSub?.remove();
    this.routeSub = null;
    this.appSub?.remove();
    this.appSub = null;
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.tickTimer = null;
    this.lastState = null;
    this.lastRadar = null;
  }

  private syncVoice(): void {
    if (!this.live) return;
    const { voiceId } = glassesConfig();
    if (this.appliedVoiceId === voiceId) return;
    this.appliedVoiceId = voiceId;
    setVoice(voiceId, LANG);
    void pickVoice(LANG, voiceId).then((v) => setVoice(v?.identifier ?? null, LANG)).catch(() => {});
  }

  private get live(): boolean {
    return this.view.live;
  }

  private goLive(): void {
    if (this.live) return;
    this.local = "ready";
    this.patch({ ...OFF, captionsEnabled: this.view.captionsEnabled, live: true, phase: "ready" });
    this.showRoute(getAudioRoute());
    this.appliedVoiceId = undefined;
    this.syncVoice();
    void onDeviceAvailable(LANG).then((ok) => {
      this.onDevice = ok;
      if (!ok && this.live) this.patch({ notice: NO_ON_DEVICE });
    });
  }

  private showRoute(route: AudioRoute | null): void {
    const was = this.view.audioRoute;
    if (was && route && was.name === route.name && was.kind === route.kind) return;
    this.patch({ audioRoute: route, speakerOn: route?.kind === "speaker" });
  }

  /** Shows it at that size, once the Devices sheet is out of its way. */
  private present(detent: Detent): void {
    if (this.view.sheetOpen) return this.patch({ detent });
    const link = macLink();
    const swap = link.getState().devicesSheetOpen;
    if (swap) link.closeDevicesSheet();
    if (this.openTimer) clearTimeout(this.openTimer);
    this.openTimer = setTimeout(() => {
      this.openTimer = null;
      if (this.live) this.patch({ sheetOpen: true, detent });
    }, swap ? SHEET_SWAP_MS : 0);
  }

  /** The Talk button: opens the floating orb so you can keep using the app, or its sheet if it's already live. */
  talk(): void {
    if (!this.watching) return;
    if (this.live) {
      if (this.keptFree) this.leaveFreeVoice();
      return this.present(this.view.sheetOpen && this.view.detent !== "orb" ? this.view.detent : "half");
    }
    if (!glassesConfig().setupDone) return this.openSetup();
    this.goLive();
    this.present("orb");
    void this.openEngine("talk", () => void this.listen({ ctx: { kind: "idle" }, purpose: "command", explicit: true }));
  }

  private openSetup(): void {
    const link = macLink();
    const swap = link.getState().devicesSheetOpen;
    if (swap) link.closeDevicesSheet();
    if (this.openTimer) clearTimeout(this.openTimer);
    this.openTimer = setTimeout(() => {
      this.openTimer = null;
      if (!this.live) this.patch({ setupOpen: true });
    }, swap ? SHEET_SWAP_MS : 0);
  }

  /** Start talking (with what they chose), or Skip (with nothing changed): asked once, then the conversation they tapped for. */
  finishSetup(chosen: Partial<Pick<GlassesConfig, "companionName" | "companionLook" | "orbPalette" | "photoUri">> = {}): void {
    if (!this.view.setupOpen) return;
    setGlasses({ ...chosen, setupDone: true });
    this.patch({ setupOpen: false });
    this.talk();
  }

  /** Closed without choosing: nothing opens, and the next Talk asks again. */
  closeSetup(): void {
    this.patch({ setupOpen: false });
  }

  /** Talk was tapped while an alert was on the free voice: open the chosen one, and give it the ask that was on the line. */
  private leaveFreeVoice(): void {
    this.keptFree = false;
    this.rung = false;
    if (chooseVoiceMode({ provider: glassesConfig().provider, hasKey: true, native: isNativeVoiceAvailable() }) === "apple") return;
    const open = this.focus?.open;
    this.focus = null;
    this.prompt = null;
    this.dropDraft();
    if (open) this.queue = [open, ...this.queue];
    this.hush();
    void this.openEngine("talk", () => (this.queue.length ? this.pump() : void this.listen({ ctx: { kind: "idle" }, purpose: "command", explicit: true })));
  }

  // ── the live call ──────────────────────────────────────────────────────

  /** Starts a live call when this phone can have one, else runs `apple`. */
  private async openEngine(why: OpenReason, apple: () => void): Promise<void> {
    if (!mayUsePaidVoice(why, glassesConfig())) {
      this.keptFree = true;
      return apple();
    }
    const { provider, realtimeVoice, realtimeTier } = glassesConfig();
    const native = isNativeVoiceAvailable();
    // Without a look at the key, when that can't change the answer.
    if (chooseVoiceMode({ provider, hasKey: true, native }) === "apple") return apple();
    const g = ++this.openGen;
    const stale = () => g !== this.openGen || !this.live;
    this.opening = true;
    const useApple = (notice: string | null) => {
      this.opening = false;
      this.patch({ mode: "apple", phase: "ready", ...(notice ? { notice } : {}) });
      apple();
    };
    let key: string | null;
    try {
      key = await readByokKey("openai");
    } catch {
      return stale() ? undefined : useApple("Couldn't read your OpenAI key, so this is Apple's voice.");
    }
    if (stale()) return;
    if (!key) return useApple(null);
    this.patch({ mode: "realtime", phase: "connecting" });
    this.askingPermission = true;
    const allowed = await microphonePermission()
      .catch(() => false)
      .finally(() => {
        this.askingPermission = false;
      });
    if (stale()) return;
    if (!allowed) {
      this.opening = false;
      return this.patch({ mode: "apple", phase: "ready", notice: NO_MIC_LIVE });
    }
    // Dictation gives up the mic: the person asked to talk here.
    await takeMic();
    if (stale()) return;
    this.opening = false;
    this.connect(key, realtimeVoice, modelForTier(realtimeTier));
  }

  private connect(apiKey: string, voice: string, model: string): void {
    const radar = buildWorldRadar(macLink().getState());
    const call: LiveCall = new LiveCall({
      apiKey,
      voice,
      model,
      radar,
      companionName: glassesConfig().companionName,
      audio: createNativeAudioBridge,
      setNativeMuted,
      runTool: (name, args) => this.runTool(name, args),
      confirm: (macId, terminalId, requestId) => this.confirmForCall(macId, terminalId, requestId),
      onView: (view) => {
        if (this.call !== call) return;
        if (view.phase === "thinking" && this.view.phase === "listening") this.spokeAt = Date.now();
        const doing = view.toolActivity;
        const transcript =
          doing === this.view.toolActivity ? this.view.transcript
          : doing === null ? finishTools(this.view.transcript)
          : putTool(this.view.transcript, `tool-${++this.lineIds}`, doing, Date.now());
        this.patch({ ...view, transcript });
        this.watchQuiet();
      },
      onCaption: (who, text) => {
        if (this.call !== call) return;
        this.said(who, text, undefined, who === "you" ? this.spokeAt : undefined);
        if (who === "you") this.spokeAt = undefined;
        this.watchQuiet();
      },
      onLevel: (value, who) => {
        if (this.call === call) this.setLevel(value, who);
      },
      onDropped: (error) => {
        if (this.call === call) this.dropCall(error);
      },
    });
    this.call = call;
    this.lastRadar = radar;
    lendMicFrom(call);
    call.start();
    if (this.queue.length) this.announceAsks();
    this.showCard();
  }

  /** The live call ended by itself. Apple's voice takes over, and the stage says why. */
  private dropCall(error: string): void {
    this.closeCall();
    this.hush();
    this.patch({ mode: "apple", phase: "ready", notice: `${error} Using Apple's voice for now.`, muted: false, onHold: false, toolActivity: null, transcript: finishTools(this.view.transcript) });
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    this.settle();
  }

  private closeCall(): void {
    const call = this.call;
    this.call = null;
    this.openGen++;
    this.opening = false;
    if (this.quietTimer) clearTimeout(this.quietTimer);
    this.quietTimer = null;
    lendMicFrom(null);
    call?.end();
  }

  private runTool(name: string, args: unknown): Promise<VoiceToolResult> {
    // The permission they're talking about goes on the stage, for Deny and Face ID.
    if (name === "handle_approval" && args && typeof args === "object") {
      const { requestId } = args as { requestId?: unknown };
      const open = openAsks(macLink().getState()).find((o) => o.ask.requestId === requestId);
      if (open) {
        this.queue = [open, ...this.queue.filter((o) => o.key !== open.key)];
        this.showCard();
      }
    }
    return executeVoiceTool(name, args, { state: () => macLink().getState(), linkFor: (macId) => macLink().linkFor(macId), navigate: (view) => this.showOnPhone(view) });
  }

  /** Takes the app to a Mac, workdesk or chat, and leaves enough of the screen free to see it. */
  showOnPhone(view: VoiceView): boolean {
    const link = macLink();
    if (!link.switchDevice(view.macId)) return false;
    if (view.workdeskId) link.selectWorkdesk(view.workdeskId);
    link.closeDevicesSheet();
    // Settings and pages like it sit on top of the chat.
    if (router.canDismiss()) router.dismissAll();
    if (view.terminalId) router.replace({ pathname: "/chat/[id]", params: { id: view.terminalId } });
    else router.replace("/");
    if (this.view.detent === "full") this.patch({ detent: "half" });
    return true;
  }

  /** The read-back and "confirm", then the mic is free again. */
  private async confirmForCall(macId: string, terminalId: string, requestId: string): Promise<ApprovalOutcome> {
    const outcome = await this.confirmLocally(macId, terminalId, requestId);
    this.dropLease();
    await recognizerIdle();
    return outcome;
  }

  /** In a live call: the ask on the line, or the newest one that came up. */
  private showCard(): void {
    const open = this.focus?.open ?? this.queue[0] ?? null;
    this.patch({ askKey: open?.key ?? null, askFrom: open ? `${open.who} · ${open.workdesk}` : null });
  }

  private announceAsks(): void {
    this.call?.announce(this.queue.map((o) => `${o.who} in ${o.workdesk} ${o.ask.kind === "question" ? "asked a question" : "needs a permission"}`));
  }

  /** Ends a live call after continuous silence (30s for auto-rings, 60s for normal calls) so credits never drain idly. */
  private watchQuiet(): void {
    if (this.quietTimer) clearTimeout(this.quietTimer);
    this.quietTimer = null;
    if (!this.call || this.view.phase !== "listening") return;
    const ms = this.rung ? RING_QUIET_MS : LIVE_IDLE_MS;
    this.quietTimer = setTimeout(() => {
      if (this.call && this.view.phase === "listening") this.end();
    }, ms);
  }

  /** Stop this iPhone's own voice and recogniser now; whatever is asked stays open on the phone. A live call goes on. */
  private hush(): void {
    this.gen++;
    this.clearTimers();
    this.dropLease();
    stopSpeaking();
    this.setLevel(0);
    this.tellWaiter({ outcome: "left_on_phone" });
    if (this.live) this.rest();
  }

  /** Dictation (or a voice allow in the Dock) has the mic: this waits its turn. */
  private micBusyElsewhere(): boolean {
    return recognizerHeld() && !this.lease?.active;
  }

  private dropLease(): void {
    this.lease?.abort();
    this.lease = null;
  }

  private clearTimers(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  private later(ms: number, fn: () => void): ReturnType<typeof setTimeout> {
    const t = setTimeout(() => {
      this.timers.delete(t);
      fn();
    }, ms);
    this.timers.add(t);
    return t;
  }

  private cancelTimer(t: ReturnType<typeof setTimeout> | null): void {
    if (!t) return;
    clearTimeout(t);
    this.timers.delete(t);
  }

  // ── what the Macs say ──────────────────────────────────────────────────

  private onLink = (): void => {
    if (!this.watching) return;
    const s = macLink().getState();
    const now = Date.now();
    for (const d of s.devices) if (d.online && d.workdesksLoaded && !this.arrived.has(d.macId)) this.arrived.set(d.macId, now);
    const open = openAsks(s);
    const keys = new Set(open.map((o) => o.key));
    // Settled somewhere else (a tap, the Mac): drop it here too.
    this.queue = this.queue.filter((o) => keys.has(o.key));
    if (this.focus && !keys.has(this.focus.open.key)) this.dropFocus();
    // On a live call you hear about it wherever the phone is.
    const front = AppState.currentState === "active" || !!this.call;
    let news = false;
    for (const o of open) {
      if (this.seen.has(o.key)) continue;
      const since = this.arrived.get(o.macId);
      const isOld = since === undefined || now - since < SETTLE_IN_MS;
      // It came in while Feynest was away: it rings when you're back.
      if (!isOld && !front) continue;
      this.seen.add(o.key);
      if (isOld || !(this.live || glassesConfig().ringMe)) continue;
      this.queue.push(o);
      news = true;
    }
    if (this.call) {
      // The model hears what's new first, then is asked to bring it up.
      if (news) this.updateCall(s);
      if (news) this.announceAsks();
      else if (!this.queue.length) this.call.announce(null);
      return this.showCard();
    }
    if (this.queue.length && !this.live) this.ring();
    else this.pump();
  };

  /** An agent needs you, and no conversation is open: start one with its ask, floating so you don't lose your screen. */
  private ring(): void {
    // Dictation has the mic, or they're naming it: `onTick` tries again.
    if (this.micBusyElsewhere() || this.view.setupOpen) return;
    this.goLive();
    this.rung = true;
    this.present("orb");
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    void this.openEngine("ring", () => this.pump());
  }

  private updateCall(s: MultiLinkState): WorldRadar {
    const radar = buildWorldRadar(s);
    this.call?.update(radar);
    return radar;
  }

  private busy(): boolean {
    const p = this.local;
    return !!this.focus || !!this.draft || p === "speaking" || p === "listening" || p === "confirming" || p === "sending";
  }

  /** Takes the next ask when nothing else is going on. */
  private pump(): void {
    if (!this.live || this.call || this.opening || this.busy() || this.micBusyElsewhere()) return;
    const next = this.queue.shift();
    if (next) return void this.takeAsk(next);
    if (this.rung) this.later(RING_LINGER_MS, () => this.rung && !this.busy() && !this.queue.length && this.end());
  }

  private onTick = (): void => {
    if (!this.watching || (AppState.currentState !== "active" && !this.call)) return;
    const s = macLink().getState();
    if (s !== this.lastState) {
      this.lastState = s;
      if (this.live || glassesConfig().ringMe) {
        const radar = this.updateCall(s);
        // A finish is only a quiet cue: nothing is said, and the mic stays as it is.
        if (this.lastRadar && finishedBetween(this.lastRadar, radar).length && !this.busy()) {
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        }
        this.lastRadar = radar;
      } else {
        this.lastRadar = null;
      }
    }
    // Asks that came in while dictation had the mic, or while Feynest was away.
    if (this.call) this.onLink();
    else if (this.queue.length && !this.live) this.ring();
    else if (this.queue.length) this.pump();
    else if (!this.busy()) this.onLink();
  };

  // ── talking and listening ──────────────────────────────────────────────

  /**
   * Says a line, then listens if `after` says so. While it talks, the mic
   * only hears "stop", "wait" or "hold on" (the echo guard). `bargeable`
   * false keeps the mic shut, for a risky approval's Face ID notice. `then`
   * runs in place of settling, if nobody cut in.
   */
  private async say(text: string, after: Listen | null, bargeable = true, then?: () => void): Promise<void> {
    if (!this.live) return;
    // In a live call this voice only reads out a permission; the model says how it went.
    if (this.call && !this.confirmWaiter) return this.settle();
    const g = ++this.gen;
    this.clearTimers();
    this.dropLease();
    this.lastLine = text;
    this.setLocal("speaking");
    this.said("agent", text);
    this.patch({ countdown: null });
    if (bargeable && this.onDevice !== false && !this.micBusyElsewhere()) void this.openBargeIn(g);
    const said = await speakNow(text);
    if (g !== this.gen) return;
    this.dropLease();
    this.setLevel(0);
    if (then) then();
    else if (said && after) void this.listen(after);
    else this.settle();
  }

  /** Listens under the phone's voice, for a barge-in only. */
  private async openBargeIn(g: number): Promise<void> {
    if (!(await this.canListen(false))) return;
    if (g !== this.gen) return;
    const lease = await acquireRecognizer(
      {
        onResult: (text) => {
          if (g !== this.gen || !isSpeaking() || !isBargeIn(text)) return;
          const intent = matchIntent(text, { kind: "idle" });
          this.gen++;
          this.dropLease();
          stopSpeaking();
          this.said("you", text);
          if (intent.kind === "stop" && this.draft) this.dropDraft();
          this.settle();
        },
        onLost: () => {
          if (this.lease?.id === lease?.id) this.lease = null;
        },
      },
      this.options({ kind: "idle" }, false),
    );
    if (!lease) return;
    if (g !== this.gen || !isSpeaking()) {
      lease.abort();
      return;
    }
    this.lease = lease;
  }

  private options(ctx: MatchContext, meter: boolean) {
    return {
      lang: LANG,
      interimResults: true,
      continuous: false,
      addsPunctuation: false,
      requiresOnDeviceRecognition: true,
      iosVoiceProcessingEnabled: true,
      contextualStrings: contextualStrings(ctx),
      iosTaskHint: ctx.kind === "idle" || ctx.kind === "free_text" ? ("dictation" as const) : ("confirmation" as const),
      volumeChangeEventOptions: { enabled: meter, intervalMillis: 120 },
    };
  }

  /** Whether it may listen: permission granted and speech understood on this iPhone. */
  private async canListen(sayWhy: boolean): Promise<boolean> {
    if (this.onDevice === null) this.onDevice = await onDeviceAvailable(LANG);
    if (!this.onDevice) {
      this.patch({ notice: NO_ON_DEVICE });
      if (sayWhy) void this.say(NO_ON_DEVICE, null, false);
      return false;
    }
    this.askingPermission = true;
    const allowed = await speechPermission().finally(() => {
      this.askingPermission = false;
    });
    if (!allowed) {
      this.patch({ notice: NO_MIC });
      if (sayWhy) void this.say(NO_MIC, null, false);
      return false;
    }
    return true;
  }

  private async listen(l: Listen): Promise<void> {
    if (!this.live) return;
    const g = ++this.gen;
    this.clearTimers();
    if (!l.explicit && this.micBusyElsewhere()) {
      // Dictation has the mic: a read-back still goes, anything else waits for the mic button.
      if (l.purpose === "readback" && this.draft) return this.commitDraft();
      return this.settle();
    }
    if (!(await this.canListen(true))) return;
    if (g !== this.gen) return;
    this.setLocal(l.purpose === "readback" ? "confirming" : "listening");
    this.patch({ notice: null });

    let heard = "";
    let done = false;
    let endpoint: ReturnType<typeof setTimeout> | null = null;
    let countdown: ReturnType<typeof setTimeout> | null = null;
    const finish = (fn: () => void) => {
      if (done || g !== this.gen) return;
      done = true;
      this.cancelTimer(endpoint);
      this.cancelTimer(countdown);
      this.setLevel(0);
      fn();
    };

    const lease = await acquireRecognizer(
      {
        onResult: (text, final) => {
          if (done || g !== this.gen) return;
          // The echo guard: the phone's own voice is not the person.
          if (isSpeaking()) return;
          heard = text;
          if (text.trim()) {
            this.said("you", text, `heard-${g}`);
            this.patch({ countdown: null });
            this.cancelTimer(countdown);
            countdown = null;
          }
          if (final) {
            finish(() => {
              this.dropLease();
              this.heard(text, l);
            });
            return;
          }
          this.cancelTimer(endpoint);
          endpoint = this.later(ENDPOINT_MS, () => this.lease?.stop());
        },
        onEnd: () => {
          finish(() => {
            this.lease = null;
            if (heard.trim()) this.heard(heard, l);
            else this.silence(l);
          });
        },
        onError: (code, message) => {
          finish(() => {
            this.lease = null;
            if (code === "aborted") return this.settle();
            if (code === "no-speech" || code === "speech-timeout") return heard.trim() ? this.heard(heard, l) : this.silence(l);
            if (code === "language-not-supported" || code === "service-not-allowed") {
              this.onDevice = false;
              this.patch({ notice: NO_ON_DEVICE });
              return void this.say(NO_ON_DEVICE, null, false);
            }
            if (code === "not-allowed") {
              this.patch({ notice: NO_MIC });
              return void this.say(NO_MIC, null, false);
            }
            this.patch({ notice: message || "Listening stopped." });
            this.settle();
          });
        },
        onVolume: (v) => {
          if (!done && g === this.gen) this.setLevel(v);
        },
        onLost: () => {
          // Dictation in the composer took the mic: step aside quietly.
          finish(() => {
            this.lease = null;
            this.settle();
          });
        },
      },
      this.options(l.ctx, true),
    );
    if (!lease) {
      // Someone else took the mic while it was being handed over.
      if (!done && g === this.gen) finish(() => this.settle());
      return;
    }
    if (g !== this.gen || done) {
      lease.abort();
      return;
    }
    this.lease = lease;
    // Nobody spoke: close the window.
    this.later(WINDOW_MS, () => {
      if (!done && g === this.gen && !heard.trim()) this.lease?.stop();
    });
    if (l.purpose === "readback") {
      let left = GRACE_S;
      this.patch({ countdown: left });
      const step = () => {
        if (done || g !== this.gen || heard.trim()) return;
        left -= 1;
        if (left > 0) {
          this.patch({ countdown: left });
          countdown = this.later(1000, step);
          return;
        }
        finish(() => {
          this.dropLease();
          this.commitDraft();
        });
      };
      countdown = this.later(1000, step);
    }
  }

  /** Back to rest, then whatever is queued. */
  private settle(): void {
    if (!this.live) return;
    this.setLevel(0);
    // A live call is waiting on this: nobody said "confirm", so it stays on the phone.
    if (this.confirmWaiter) this.finishAsk();
    this.rest();
    this.pump();
  }

  private rest(): void {
    this.setLocal("ready");
    this.patch({ countdown: null });
    if (this.call) {
      // Nothing is asked here between confirms: the model has the conversation.
      this.focus = null;
      this.prompt = null;
      this.showCard();
    } else if (!this.focus) this.patch({ askKey: null, askFrom: null });
  }

  // ── what was heard ─────────────────────────────────────────────────────

  private heard(text: string, l: Listen): void {
    const intent = matchIntent(text.slice(0, MOBILE_LIMITS.maxTranscriptChars), l.ctx);
    if (this.control(intent, l)) return;
    if (this.draft) return this.onDraft(intent);
    const f = this.focus;
    if (f?.kind === "question") return this.onQuestion(f, intent);
    if (f?.kind === "approval") return this.onApproval(f, intent, text);
    if (l.ctx.kind === "offer" && intent.kind === "yes") return this.goThrough();
    if (intent.kind === "text") return this.lookUp(intent.text);
    this.settle();
  }

  /** Control words, the same everywhere. True when handled. */
  private control(intent: Intent, l: Listen): boolean {
    switch (intent.kind) {
      case "stop":
        stopSpeaking();
        if (this.draft) this.dropDraft();
        this.settle();
        return true;
      case "wait":
        this.settle();
        return true;
      case "done":
        void this.say("Okay.", null, true, () => this.end());
        return true;
      case "repeat":
        if (this.draft) this.startDraft(this.draft);
        else if (this.prompt) void this.say(this.prompt.text, this.prompt.listen);
        else if (this.reply) void this.say(pageOf(this.reply.ear, this.reply.page) ?? this.reply.ear.first, l);
        else if (this.lastLine) void this.say(this.lastLine, l);
        else this.settle();
        return true;
      case "more": {
        const r = this.reply;
        if (!r || this.focus || this.draft) return false;
        const line = pageOf(r.ear, r.page + 1);
        if (!line) {
          void this.say("That's all of it.", null);
          return true;
        }
        r.page += 1;
        void this.say(line, r.page < r.ear.more.length ? { ctx: { kind: "idle" }, purpose: "command" } : null);
        return true;
      }
      case "status":
      case "running":
      case "waiting":
        this.report(intent.kind, l);
        return true;
      default:
        return false;
    }
  }

  // ── what's going on ────────────────────────────────────────────────────

  private readonly idle: Listen = { ctx: { kind: "idle" }, purpose: "command" };

  /** Answers from what the Macs already reported. No chat hears about it. */
  private report(about: "status" | "running" | "waiting", l: Listen): void {
    const s = macLink().getState();
    const line = spokenRadar(buildWorldRadar(s), about);
    // In the middle of an ask: answer, then go back to it.
    if (this.focus || this.draft) return void this.say(line, l);
    if (about !== "running" && openAsks(s).length) return void this.say(`${line} Want to go through them?`, { ctx: { kind: "offer" }, purpose: "command" });
    void this.say(line, this.idle);
  }

  /** Takes every open ask in turn, oldest first. */
  private goThrough(): void {
    this.queue = openAsks(macLink().getState());
    for (const o of this.queue) this.seen.add(o.key);
    if (!this.queue.length) return void this.say("Nothing's waiting any more.", null);
    this.settle();
  }

  /** Something said with nothing open: a thread's name gets where it stands. Anything else goes nowhere, and it says so. */
  private lookUp(text: string): void {
    const s = macLink().getState();
    const t = isErrand(text) ? null : threadNamedIn(buildWorldRadar(s), text);
    if (!t) return void this.say(NOT_SENT, null);
    const reply = s.devices
      .find((d) => d.macId === t.macId)
      ?.workdesks.flatMap((w) => w.threads)
      .find((x) => x.terminalId === t.terminalId)?.lastReply;
    const { first, more } = spokenThread(t, reply);
    this.reply = { ear: { first, more }, page: 0 };
    this.prompt = null;
    void this.say(first, this.idle);
  }

  // ── read-backs ─────────────────────────────────────────────────────────

  private startDraft(d: Draft): void {
    this.draft = d;
    this.patch({ draft: d.text });
    void this.say(`${d.lead}: ${readBackPreview(d.text)}.`, { ctx: { kind: "readback" }, purpose: "readback" });
  }

  private onDraft(intent: Intent): void {
    const d = this.draft;
    if (!d) return this.settle();
    switch (intent.kind) {
      case "send":
      case "confirm":
      case "yes":
        return this.commitDraft();
      case "cancel":
      case "no":
      case "deny":
        this.dropDraft();
        return void this.say("Cancelled.", null);
      case "text":
        // A correction: the new words replace the old.
        return this.startDraft({ ...d, text: intent.text });
      default:
        return void this.say(`Say send, or cancel.`, { ctx: { kind: "readback" }, purpose: "readback" });
    }
  }

  private commitDraft(): void {
    const d = this.draft;
    if (!d) return this.settle();
    this.draft = null;
    this.patch({ draft: null, countdown: null });
    d.commit(d.text);
  }

  private dropDraft(): void {
    this.draft = null;
    this.patch({ draft: null, countdown: null });
  }

  /** Cancels the read-back from the screen. */
  cancelDraft(): void {
    if (!this.draft) return;
    this.gen++;
    this.clearTimers();
    this.dropLease();
    stopSpeaking();
    this.dropDraft();
    this.settle();
  }

  // ── questions ──────────────────────────────────────────────────────────

  private async takeAsk(open: OpenAsk): Promise<void> {
    this.prompt = null;
    this.reply = null;
    this.patch({ askKey: open.key, askFrom: `${open.who} · ${open.workdesk}` });
    if (isQuestion(open)) {
      if (open.ask.secret) return void this.say(`${open.who} needs a secret. Answer it on your Mac.`, null);
      this.focus = { kind: "question", open, index: 0, answers: {}, picked: null, strikes: 0 };
      return this.askQuestion(this.focus);
    }
    if (isApproval(open)) return this.takeApproval(open);
  }

  private questionContext(f: QuestionFocus): MatchContext {
    const q = f.open.ask.questions[f.index];
    return q.options?.length ? { kind: "options", options: q.options, multiSelect: q.multiSelect } : { kind: "free_text" };
  }

  private askQuestion(f: QuestionFocus, lead = ""): void {
    const q = f.open.ask.questions[f.index];
    const n = f.open.ask.questions.length;
    const parts: string[] = [];
    if (lead) parts.push(lead);
    else if (f.index === 0) parts.push(`${f.open.who} in ${f.open.workdesk} asks.`);
    if (n > 1) parts.push(`Question ${f.index + 1} of ${n}.`);
    parts.push(speakable(q.question).replace(/([^.?!])$/, "$1?"));
    if (q.options?.length) {
      parts.push(`${spokenChoices(q.options.map((o) => o.label))}.`);
      const rec = q.options.find((o) => o.recommended);
      if (rec) parts.push(`${speakable(rec.label)} is recommended; say yes for that.`);
      if (q.multiSelect) parts.push("Pick any.");
    }
    const listen: Listen = { ctx: this.questionContext(f), purpose: "answer" };
    const text = parts.join(" ");
    this.prompt = { text, listen };
    void this.say(text, listen);
  }

  private onQuestion(f: QuestionFocus, intent: Intent): void {
    const q = f.open.ask.questions[f.index];
    const listen: Listen = { ctx: this.questionContext(f), purpose: "answer" };
    if (f.picked) {
      // A multi-select pick waiting to be confirmed.
      if (intent.kind === "confirm" || intent.kind === "yes" || intent.kind === "send") return this.record(f, f.picked.map((i) => q.options![i].label));
      if (intent.kind === "options") return this.confirmPicks(f, intent.indexes);
      if (intent.kind === "no" || intent.kind === "cancel") {
        f.picked = null;
        return this.askQuestion(f, "Okay, again.");
      }
      return this.strike(f, "Say confirm, or pick again.", listen);
    }
    switch (intent.kind) {
      case "options": {
        if (q.multiSelect) return this.confirmPicks(f, intent.indexes);
        return this.record(f, [q.options![intent.indexes[0]].label]);
      }
      case "text": {
        // The draft owns the next turn; the question stays focused for when it commits.
        return this.startDraft({ text: intent.text, lead: "Answer", commit: (t) => this.record(f, [t]) });
      }
      case "skip":
        this.finishAsk();
        this.linkOf(f.open)?.answer(f.open.ask, null, "voice");
        return void this.say("Skipped.", null);
      case "cancel":
        return this.leaveOnPhone();
      case "yes":
      case "no":
        return void this.say(q.options?.length ? "Say an option, or skip." : "Say your answer, or skip.", listen);
      default:
        return this.strike(f, q.options?.length ? "I didn't catch that. Say an option, or skip." : "I didn't catch that. Say your answer, or skip.", listen);
    }
  }

  private confirmPicks(f: QuestionFocus, indexes: number[]): void {
    const q = f.open.ask.questions[f.index];
    f.picked = indexes;
    const labels = indexes.map((i) => q.options![i].label);
    void this.say(`${spokenChoices(labels, "and")}. Say confirm, or pick again.`, { ctx: this.questionContext(f), purpose: "answer" });
  }

  private record(f: QuestionFocus, values: string[]): void {
    if (this.focus !== f) return this.settle();
    const q = f.open.ask.questions[f.index];
    f.answers[q.id] = values;
    f.picked = null;
    f.strikes = 0;
    f.index += 1;
    if (f.index < f.open.ask.questions.length) return this.askQuestion(f, "Got it.");
    const link = this.linkOf(f.open);
    if (!link) return this.leaveOnPhone();
    // Finished first: the link drops the ask at once, and that mustn't look like someone else settled it.
    this.finishAsk();
    link.answer(f.open.ask, f.answers, "voice");
    void this.say("Sent.", null);
  }

  private strike(f: Focus, again: string, listen: Listen): void {
    f.strikes += 1;
    if (f.strikes > MAX_STRIKES) return this.leaveOnPhone();
    void this.say(again, listen);
  }

  /** Stops handling the ask by voice; it stays open on the phone. */
  private leaveOnPhone(): void {
    this.finishAsk();
    void this.say("Okay. It's on your phone.", null);
  }

  private finishAsk(outcome: ApprovalOutcome["outcome"] = "left_on_phone"): void {
    this.focus = null;
    this.prompt = null;
    this.patch({ askKey: null, askFrom: null });
    this.tellWaiter({ outcome });
  }

  /** The Mac an ask came from, whichever one is on screen. */
  private linkOf(open: Pick<OpenAsk, "macId">) {
    return macLink().linkFor(open.macId);
  }

  private dropFocus(): void {
    const speakingAboutIt = this.local !== "ready";
    this.finishAsk();
    this.draft = null;
    this.patch({ draft: null });
    if (speakingAboutIt) {
      this.hush();
      this.settle();
    }
  }

  // ── approvals ──────────────────────────────────────────────────────────

  private async takeApproval(open: OpenAsk<MobileApprovalAsk>): Promise<void> {
    const { ask, who } = open;
    if (ask.risk || !ask.allowVia.includes("voice")) {
      const label = ask.risk ? RISK_LABEL[ask.risk].toLowerCase() : null;
      this.tellWaiter({ outcome: "left_on_phone", spoken: "That needs Face ID on your phone." });
      // Never by voice: say so, and keep the mic shut.
      return void this.say(`${who} needs your permission${label ? `, and it ${label}` : ""}. That needs Face ID on your phone.`, null, false);
    }
    this.setLocal("sending");
    const g = ++this.gen;
    let prepared: { readBack: string; token: string };
    try {
      const link = this.linkOf(open);
      if (!link) throw new Error("not connected");
      prepared = await link.prepareVoiceAllow(ask);
    } catch {
      if (g !== this.gen) return;
      this.tellWaiter({ outcome: "left_on_phone" });
      return void this.say(`${who} needs your permission. I couldn't get it ready, so it's on your phone.`, null);
    }
    // Ended, hushed or cut off while the Mac was getting it ready.
    if (!this.live || g !== this.gen) return;
    if (!openAsks(macLink().getState()).some((o) => o.key === open.key)) {
      // Settled somewhere else meanwhile.
      this.tellWaiter({ outcome: "left_on_phone", spoken: "That was already settled." });
      return this.settle();
    }
    this.focus = { kind: "approval", open, token: prepared.token, preparedAt: Date.now(), strikes: 0 };
    const listen: Listen = { ctx: { kind: "approval" }, purpose: "answer" };
    const text = `${who}. ${prepared.readBack} Say confirm to allow, or deny.`;
    this.prompt = { text, listen };
    void this.say(text, listen);
  }

  private tellWaiter(o: ApprovalOutcome): void {
    const waiter = this.confirmWaiter;
    this.confirmWaiter = null;
    waiter?.(o);
  }

  /**
   * For the live voice engine (`confirmApproval`): settles one permission here,
   * with the Mac's own read-back and the word "confirm" heard on this iPhone.
   */
  confirmLocally(macId: string, terminalId: string, requestId: string): Promise<ApprovalOutcome> {
    const open = openAsks(macLink().getState()).filter(isApproval).find((o) => o.key === askKeyOf(macId, { terminalId, requestId }));
    if (!open || !this.live || this.busy()) return Promise.resolve({ outcome: "left_on_phone" });
    // A live call keeps it at the front, so its card stays up if it's left on the phone.
    if (!this.call) this.queue = this.queue.filter((o) => o.key !== open.key);
    this.tellWaiter({ outcome: "left_on_phone" });
    return new Promise((resolve) => {
      this.confirmWaiter = resolve;
      void this.takeAsk(open);
    });
  }

  private onApproval(f: ApprovalFocus, intent: Intent, transcript: string): void {
    const listen: Listen = { ctx: { kind: "approval" }, purpose: "answer" };
    switch (intent.kind) {
      case "confirm": {
        if (Date.now() - f.preparedAt > MOBILE_LIMITS.voiceTokenMs - 5_000) {
          // The Mac's token is about to lapse: get a fresh one and ask again.
          this.focus = null;
          this.prompt = null;
          return void this.takeApproval(f.open);
        }
        const link = this.linkOf(f.open);
        if (!link) return this.leaveOnPhone();
        this.finishAsk("allowed");
        link.allowByVoice(f.open.ask, f.token, transcript.slice(0, MOBILE_LIMITS.maxTranscriptChars));
        return void this.say("Allowed.", null);
      }
      case "deny": {
        const link = this.linkOf(f.open);
        if (!link) return this.leaveOnPhone();
        this.finishAsk("denied");
        link.deny(f.open.ask, "voice");
        return void this.say("Denied.", null);
      }
      case "cancel":
        return this.leaveOnPhone();
      case "yes":
        return this.strike(f, "To allow, say confirm. Or say deny.", listen);
      default:
        return this.strike(f, "I didn't catch that. Say confirm, or deny.", listen);
    }
  }

  // ── silence ────────────────────────────────────────────────────────────

  private silence(l: Listen): void {
    if (l.purpose === "readback" && this.draft) return this.commitDraft();
    // An ask stays focused: the mic button or "repeat" picks it up again.
    this.tellWaiter({ outcome: "left_on_phone" });
    this.settle();
  }

  // ── from the screen ────────────────────────────────────────────────────

  setDetent(detent: Detent): void {
    if (this.live) this.present(detent);
  }

  /** Down to the floating orb; the conversation goes on. */
  minimize(): void {
    this.setDetent("orb");
  }

  /** One size up: the orb opens the half sheet, and that fills the screen. */
  expand(): void {
    this.setDetent(raised(this.view.detent));
  }

  toggleCaptions(): void {
    this.patch({ captionsEnabled: !this.view.captionsEnabled });
  }

  /** The mic button. A live call mutes and stays up; Apple's voice starts or stops listening. */
  toggleMute(): void {
    if (!this.call) return this.toggleMic();
    this.rung = false;
    this.call.setMuted(!this.view.muted);
  }

  /** The phone's speaker, or the headset (the earpiece without one). Only a live call can choose. */
  toggleSpeaker(): void {
    if (this.call) setSpeakerOutput(!this.view.speakerOn);
  }

  /** The mic button: talk, finish talking, or cut the phone off. */
  toggleMic(): void {
    if (!this.live || this.call || this.opening) return;
    // You're talking now, so it doesn't hang up by itself.
    this.rung = false;
    const p = this.local;
    if (p === "speaking") {
      this.gen++;
      this.dropLease();
      stopSpeaking();
      return this.settle();
    }
    if (p === "listening" || p === "confirming") {
      this.lease?.stop();
      return;
    }
    if (p === "sending") return;
    const f = this.focus;
    if (f) return void this.listen({ ctx: f.kind === "approval" ? { kind: "approval" } : this.questionContext(f), purpose: "answer", explicit: true });
    void this.listen({ ctx: { kind: "idle" }, purpose: "command", explicit: true });
  }

  /** End: hang up, stop talking and listening, and close the stage. Open asks stay on the phone. */
  end(): void {
    if (this.openTimer) clearTimeout(this.openTimer);
    this.openTimer = null;
    this.closeCall();
    this.focus = null;
    this.draft = null;
    this.reply = null;
    this.prompt = null;
    this.queue = [];
    this.rung = false;
    this.keptFree = false;
    this.spokeAt = undefined;
    this.lastLine = "";
    this.hush();
    this.patch({ ...OFF, captionsEnabled: this.view.captionsEnabled });
  }

  /** Re-reads the ask in focus (from its card). */
  repeatPrompt(): void {
    if (this.prompt) void this.say(this.prompt.text, this.prompt.listen);
    else this.announceAsks();
  }

  dismissNotice(): void {
    this.patch({ notice: null });
  }
}

const session = new GlassesSession();

export function glassesSession(): GlassesSession {
  return session;
}

/** Reads the voice session's state; selectors return primitives or objects the session holds. */
export function useGlasses<T>(select: (v: GlassesView) => T): T {
  return useSyncExternalStore(session.subscribe, () => select(session.getView()), () => select(session.getView()));
}

/** Hears the level as it changes, for a shared value: nothing re-renders. */
export function onVoiceLevel(l: (level: VoiceLevel) => void): () => void {
  l(session.getLevel());
  return session.subscribeLevel(() => l(session.getLevel()));
}

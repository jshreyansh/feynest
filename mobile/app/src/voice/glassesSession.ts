import { requireOptionalNativeModule } from "expo";
import * as Haptics from "expo-haptics";
import { AppState, type NativeEventSubscription } from "react-native";
import { useSyncExternalStore } from "react";
import { router } from "expo-router";
import { kindUnknown, MOBILE_LIMITS, type MobileApprovalAsk, type MobileAsk, type MobileQuestionAsk } from "../../../../shared/mobile-protocol";
import { shrinkPhoto } from "../chat/photos";
import { NewsQueue } from "./announcements";
import { askOpening, holdingLine, incomingDirective, openRequest, resumeHistory, resumeNote } from "./briefs";
import { macLink } from "../link/app";
import type { MultiLinkState } from "../link/multiHostManager";
import { RISK_LABEL } from "../link/words";
import { cleanManagerName } from "../ui/theme";
import { pageOf, readBackPreview, speakable, spokenChoices, type EarReply } from "./earFormatter";
import { isNativeAvatarAvailable, setAvatarAudioLevel, setAvatarVisemes, triggerAvatarGesture, type AvatarGesture, type AvatarVisemes } from "../../modules/feynest-avatar";
import { companionShown, MOUTH_SHUT } from "./companion";
import { CueBridge, nativeCuesOf } from "./cueBridge";
import { Feedback } from "./feedback";
import * as FeynestVoice from "../../modules/feynest-voice";
import {
  createNativeAudioBridge,
  donateSiriCallShortcut,
  endNativeCall,
  getAudioRoute,
  getVoipToken,
  isCallKitAvailable,
  isNativeVoiceAvailable,
  onCallAnswered,
  onCallEnded,
  onCallMuted,
  onIncomingCall,
  onNetworkPath,
  onRouteChange,
  onSiriCallRequested,
  onVoipToken,
  setCallMuted,
  setNativeMuted,
  setSpeakerOutput,
  startOutgoingCall,
  type AudioRoute,
  type NetworkPathKind,
} from "../../modules/feynest-voice";
import { BYOK_SLOTS, glassesConfig, readByokKey, ringTarget, setGlasses, subscribeGlassesConfig, type GlassesConfig, type VoiceProvider } from "./glassesConfig";
import { glassesVision, visionErrorWords, type GlassesCaptureProfile, type GlassesVisionShot } from "./glassesVision";
import { contextualStrings, isBargeIn, matchIntent, type Intent, type MatchContext } from "./intentMatcher";
import { chooseVoiceMode, isTransientVoiceDrop, LiveCall, noiseReductionFor, PhoneLine, type RingingCall, type Speaker } from "./liveCall";
import { modelForTier, toolLabel, type ApprovalOutcome, type VoiceDropReason } from "./providers/openaiRealtime";
import { acquireRecognizer, lendMicFrom, microphonePermission, onDeviceAvailable, recognizerHeld, recognizerIdle, speechPermission, takeMic, type RecognizerLease } from "./recognizer";
import { askKeyOf, buildWorldRadar, endedBetween, finishedBetween, snippet, spokenRadar, spokenThread, threadKey, threadNamedIn, type RadarThread, type WorldRadar } from "./signalPool";
import { isSpeaking, pickVoice, setVoice, speakNow, stopSpeaking } from "./speak";
import { executeVoiceTool, threadMeant, type VoiceToolResult, type VoiceView } from "./tools";
import { ToolLedger } from "./toolLedger";
import { VoicePreview } from "./voicePreview";
import { discardPhotosWith, finishTools, forgetPhotos, putLine, putPhoto, putTool, raised, updatePhoto, type Detent, type Transcript } from "./transcript";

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
 * Two ways to talk, one conversation (`mode`). With a key for OpenAI or Meta
 * Muse and the native audio it's a live call (liveCall.ts); otherwise Apple's voice and
 * recogniser take turns, and everything heard is understood on this iPhone
 * (requiresOnDeviceRecognition): if that isn't available for the language, it
 * says so and doesn't listen.
 *
 * Either way a permission is settled here, by Apple's recogniser on this
 * iPhone, whichever voice is on. To iOS the conversation is a phone call
 * (`PhoneLine`), so it goes on with the phone locked. One opens by Talk, by
 * Siri, or by answering an agent's call; nothing else opens the microphone.
 * Only "confirm" allows one, and only one the Mac says voice may
 * allow; a risky one is spoken as a Face ID notice and the mic stays shut.
 */

/** Where this iPhone's own voice and recogniser are. */
type LocalPhase = "ready" | "speaking" | "listening" | "confirming" | "sending";
export type GlassesPhase = "off" | LocalPhase | "connecting" | "thinking";

export interface GlassesView {
  /** A conversation is open: you tapped Talk, asked Siri, or answered an agent's call. */
  live: boolean;
  /** The full-screen stage is open in preview so the character loads and idles before connecting. */
  standby: boolean;
  /** A live voice (OpenAI or Meta Muse), or Apple's taking turns. */
  mode: "realtime" | "apple";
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
  standby: false,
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
/** The soft warning, this long before a quiet call steps down to standby. */
const STANDBY_WARNING_MS = 10_000;
/** Talk within this picks the same conversation up after standby. */
const CARRY_MS = 30 * 60_000;
/** Both live voices hang up after an hour. A new connection takes over at the first pause from here, */
const ROLL_FROM_MS = 50 * 60_000;
/** or whatever is going on from here. */
const ROLL_BY_MS = 57 * 60_000;
/** Nobody has said anything for this long: a pause. */
const PAUSE_MS = 2_000;
/** After a photo, the connection has this long to show it survived the glasses' Wi-Fi. */
const PROBE_MS = 2_000;
/** Someone is reading a permission aloud or dictating: the new connection waits this long before looking again. */
const MIC_TAKEN_MS = 500;
/** On the level meter: someone is talking. */
const TALKING = 0.4;
/** Max automatic reconnect attempts on transient network switches (e.g. glasses Wi-Fi ↔ LTE). */
/** When to start the sound again after another call ended: iOS stops it a moment before or after saying so. */
const REVIVE_MS = [0, 400, 1_500] as const;
/** How long a task's request waits to be read in full, so finished work isn't told as a question. */
const KIND_WAIT_MS = 3_000;
const MAX_RECONNECTS = 4;
/** Settle delay after glasses capture finishes so iOS tears down the glasses Wi-Fi hotspot before reconnecting. */
const GLASSES_SETTLE_MS = 1_400;
const RECONNECT_BACKOFF_MS = [700, 1_500, 2_500, 3_500] as const;
const RECONNECT_HEALTHY_MS = 5_000;
const PENDING_PHOTO_MAX_MS = 60_000;

/** The agent's request may take this long to arrive after its call is answered: the phone was asleep. */
const CALLED_WAIT_MS = 20_000;
/** With Apple's voice and nothing going on, the phone call ends after this. */
const LINE_IDLE_MS = 60_000;
/** The exact request hasn't turned up after this (it was a task's, or renamed): the nearest one open is it. */
const CALLED_NEAR_MS = 4_000;
const CALLED_GONE = "That request isn't waiting any more.";

const NOT_SENT = "I didn't send that to anyone. You can ask what's running, what's waiting, or about a thread by name.";
const NO_MIC_LIVE = "Feynest needs the microphone. Turn it on in Settings.";
const NO_MIC = "Feynest needs the microphone and speech recognition. Turn them on in Settings.";

/** Marks a thread's end among the news, apart from the asks. */
const ENDED = "ended ";

/** With the photo from the Glasses button: nobody has said anything about it. */
const LOOK_NOTE = "This is what I'm looking at through my glasses right now. Tell me what you see that matters, in a sentence or two.";

/** What a live call was opened with. */
interface CallSpec {
  engine: VoiceProvider;
  apiKey: string;
  voice: string;
  model?: string;
}

/** A photo the live voice hasn't answered from yet. */
interface HeldPhoto {
  id: string;
  base64: string;
  note?: string;
  at: number;
  /** The connection that has it. */
  call: LiveCall | null;
}

/** How a connection takes over: from one that dropped, or without anyone noticing. */
type Resume = "dropped" | "quiet";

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

/** A photo from the glasses that waits for a yes. */
interface PhotoOffer {
  thread: RadarThread;
  ask: string | null;
  confirmBusy: boolean;
}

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
/** Finished work waiting for a look. */
const isCheck = (o: OpenAsk): boolean => isQuestion(o) && o.ask.questions.every((q) => q.kind === "check");
const isApproval = (o: OpenAsk): o is OpenAsk<MobileApprovalAsk> => o.ask.kind === "approval";

class GlassesSession {
  private view: GlassesView = OFF;
  private level: VoiceLevel = { value: 0, who: "you" };
  private mouthShaped = false;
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
  /** Whose call was answered, until its request is here. */
  private called: { macId: string | null; terminalId: string | null; at: number; until: number } | null = null;
  /** The name iOS showed when it rang. */
  private caller: string | undefined;
  /** What the call was about, until it has been said. */
  private briefing: { key: string; text: string } | null = null;
  private lineQuietSince: number | null = null;
  private phoneSubs: Array<{ remove(): void }> = [];
  private lastNetKind: NetworkPathKind | null = null;
  private ringSent = "";
  /** Task requests whose kind isn't known yet, since when. */
  private readonly unread = new Map<string, number>();
  private readonly line = new PhoneLine({
    available: isCallKitAvailable,
    start: startOutgoingCall,
    end: endNativeCall,
    setMuted: setCallMuted,
    ringMe: () => glassesConfig().ringMe,
    live: () => this.live,
    onAnswer: (call) => this.openFromIncomingCall(call),
    onHangUp: () => this.end(),
    onMute: (muted) => this.muteFromPhone(muted),
    onOtherEnded: () => this.reviveAudio(),
  });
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
  private callSpec: CallSpec | null = null;
  /** Reconnecting after a transient network switch (e.g. glasses Wi-Fi ↔ LTE). */
  private reconnecting = false;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private healthyTimer: ReturnType<typeof setTimeout> | null = null;
  /** Active glasses camera captures; reconnect waits until Meta DAT finishes tearing down the glasses hotspot. */
  private capturingGlasses = 0;
  private captureIdleWaiters: Array<() => void> = [];
  /** Kept until a reply that could see it has been spoken, however many connections that takes. */
  private held: HeldPhoto | null = null;
  /** A look failed with nobody on the line to hear about it. */
  private photoLost = false;
  /** One microphone and speaker for the whole conversation. */
  private bridge: CueBridge | null = null;
  private readonly feedback = new Feedback({
    play: (cue) => this.bridge?.playCue(cue) ?? false,
    stop: () => this.bridge?.stopCue(),
    busy: () => this.view.muted || this.view.onHold || this.view.phase === "speaking" || this.view.phase === "confirming" || !!this.bridge?.hearing,
  });
  private readonly ledger = new ToolLedger();
  private readonly news = new NewsQueue((text) => this.call?.announce(text));
  /** Threads the person gave work to or asked about in this conversation, by `threadKey`. */
  private follows = new Set<string>();
  private readyAt: number | null = null;
  private lastVoiceAt = 0;
  private warnTimer: ReturnType<typeof setTimeout> | null = null;
  /** When it stepped down to standby: Talk picks it up from there. */
  private restedAt: number | null = null;
  private carrying = false;
  /** Finding out which engine this conversation gets. */
  private opening = false;
  private openGen = 0;
  private quietTimer: ReturnType<typeof setTimeout> | null = null;
  private routeSub: { remove(): void } | null = null;
  private draft: Draft | null = null;
  private photoOffer: PhotoOffer | null = null;
  /** The thread's reply being read, for "more". */
  private reply: { ear: Pick<EarReply, "first" | "more">; page: number } | null = null;
  private prompt: { text: string; listen: Listen | null } | null = null;
  private lastLine = "";
  /** The size it was last open at in this call, to come back to. */
  private openedAt: Exclude<Detent, "orb"> = "full";
  /** The size it was when its page was opened from it. */
  private leftAt: Exclude<Detent, "orb"> = "full";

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
    if (p.detent && p.detent !== "orb") this.openedAt = p.detent;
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
    // Only its own voice moves its mouth, never yours.
    this.moveMouth(who === "agent" ? value : 0);
    for (const l of this.levelListeners) l();
  }

  /** Straight to the 3D companion, past React: this runs many times a second. */
  private moveMouth(level: number): void {
    if (isNativeAvatarAvailable()) setAvatarAudioLevel(level);
    if (!level) this.shapeMouth(MOUTH_SHUT);
  }

  /** The vowel it's on. Shut is said once: your own voice asks for it many times a second. */
  private shapeMouth(shape: AvatarVisemes): void {
    const open = Object.values(shape).some((v) => v > 0);
    if (!open && !this.mouthShaped) return;
    this.mouthShaped = open;
    if (isNativeAvatarAvailable()) setAvatarVisemes(shape);
  }

  /** Has the companion move. False when it's the orb, or this build can't. */
  private performGesture(gesture: AvatarGesture): boolean {
    return companionShown(glassesConfig().companionAvatar, isNativeAvatarAvailable()) !== "orb" && triggerAvatarGesture(gesture);
  }

  /** What this iPhone's own voice is doing. A live call shows its own phase instead. */
  private setLocal(p: LocalPhase): void {
    this.local = p;
    if (!this.call) this.patch({ phase: p });
  }

  // ── lifecycle ──────────────────────────────────────────────────────────

  /** Watches every Mac for new asks. Says and hears nothing until Talk, Siri, or a call you answer. */
  start(): void {
    if (this.watching) return;
    this.watching = true;
    this.seen = new Set();
    this.arrived = new Map();
    this.unsubLink = macLink().subscribe(this.onLink);
    this.unsubConfig = subscribeGlassesConfig(() => {
      this.syncVoice();
      this.syncRing();
      this.onLink();
    });
    this.appSub = AppState.addEventListener("change", (s) => {
      // A live call goes on with the phone locked in a pocket.
      if (this.call || this.opening || this.reconnecting || this.line.up) return;
      // iOS stops the mic and the voice in the background anyway. Its own permission prompt isn't leaving.
      if (s === "background" || (s === "inactive" && !this.askingPermission)) this.hush();
    });
    this.routeSub = onRouteChange((route) => this.live && this.showRoute(route));
    this.tickTimer = setInterval(this.onTick, 1000);
    this.onLink();
    // Who's calling before that it was answered: the app may have been opened by the call.
    this.phoneSubs = [
      onVoipToken(() => this.syncRing()),
      onIncomingCall((e) => this.line.incoming(e)),
      onCallEnded((e) => this.line.ended(e.uuid)),
      onCallMuted((e) => this.line.mutedByPhone(e.uuid, e.muted)),
      onCallAnswered((e) => this.line.answered(e.uuid)),
      onSiriCallRequested(() => this.talk()),
      onNetworkPath((path) => {
        const prev = this.lastNetKind;
        this.lastNetKind = path.kind;
        if (this.live && this.call && path.status === "satisfied" && prev && prev !== path.kind) {
          this.call.probe(1_500);
        }
      }),
    ];
    this.syncRing();
  }

  /** Tells every paired Mac where to ring, or to stop. Never while you're already talking: what's new is said on the line. */
  private syncRing(): void {
    const at = ringTarget(glassesConfig().ringMe, getVoipToken());
    if (!at) return;
    const to = this.live ? { ...at, token: null } : at;
    const key = JSON.stringify(to);
    if (key === this.ringSent) return;
    this.ringSent = key;
    macLink().setVoipToken(to.token, to.sandbox);
  }

  stop(): void {
    if (!this.watching) return;
    this.end();
    this.watching = false;
    this.unsubLink?.();
    this.unsubLink = null;
    this.unsubConfig?.();
    this.unsubConfig = null;
    for (const s of this.phoneSubs) s.remove();
    this.phoneSubs = [];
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
    const { voiceId, realtimeVoice, museVoice } = glassesConfig();
    if (this.appliedVoiceId !== voiceId) {
      this.appliedVoiceId = voiceId;
      setVoice(voiceId, LANG);
      void pickVoice(LANG, voiceId).then((v) => setVoice(v?.identifier ?? null, LANG)).catch(() => {});
    }
    // Both live voices lock `voice` for the life of a WebSocket session: hand off cleanly when
    // switching between female and male companions (or picking another voice) mid-call.
    const spec = this.callSpec;
    const voice = spec?.engine === "muse" ? museVoice : realtimeVoice;
    if (this.call && spec && spec.voice !== voice && this.view.phase !== "confirming") {
      this.swap({ ...spec, voice });
    }
  }

  /** An agent's ring that slipped through was ended, and iOS stopped this conversation's sound with it. */
  private reviveAudio(): void {
    REVIVE_MS.forEach((ms, i) => {
      setTimeout(() => {
        const bridge = this.bridge;
        if (!this.live || !bridge) return;
        bridge.revive().then(
          // Stopping also forgot that it was muted.
          (on) => void (on && this.view.muted && setNativeMuted(true)),
          () => void (i === REVIVE_MS.length - 1 && this.live && this.bridge === bridge && this.fallBack("The microphone didn't start again.")),
        );
      }, ms);
    });
  }

  private get live(): boolean {
    return this.view.live;
  }

  private goLive(carryOn = false): void {
    if (this.live) return;
    this.carrying = carryOn && this.restedAt !== null && Date.now() - this.restedAt < CARRY_MS;
    this.restedAt = null;
    if (!this.carrying) {
      forgetPhotos(this.view.transcript);
      this.ledger.clear();
      this.follows.clear();
    }
    // Its engine is this call's engine, and it's muted: gone before the call starts it.
    voicePreview.stop();
    this.local = "ready";
    const keepStage = this.view.standby && this.view.sheetOpen && this.view.detent !== "orb";
    const detent: Exclude<Detent, "orb"> = keepStage && this.view.detent !== "orb" ? this.view.detent : "full";
    this.openedAt = detent;
    this.patch({
      ...OFF,
      live: true,
      standby: false,
      phase: "ready",
      ...(this.carrying ? { transcript: this.view.transcript } : {}),
      ...(keepStage ? { sheetOpen: true, detent } : {}),
    });
    this.syncRing();
    this.showRoute(getAudioRoute());
    glassesVision.keepWarm(90);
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
      if (this.live || this.view.standby) this.patch({ sheetOpen: true, detent });
    }, swap ? SHEET_SWAP_MS : 0);
  }

  /** Opens the full-screen companion in standby preview: the character loads and idles without connecting or using the mic until you tap Talk. */
  openPreview(): void {
    if (!this.watching) return;
    if (this.live) return this.reopen();
    if (!glassesConfig().setupDone) return this.openSetup();
    if (this.view.standby) {
      return this.present(this.view.sheetOpen && this.view.detent !== "orb" ? this.view.detent : "full");
    }
    this.openedAt = "full";
    this.patch({
      ...OFF,
      standby: true,
      phase: "ready",
      transcript: this.view.transcript,
    });
    this.showRoute(getAudioRoute());
    this.present("full");
  }

  /** The Talk button: connects and starts talking (seamlessly in place if the preview stage is already open). */
  talk(): void {
    if (!this.watching) return;
    if (this.live) {
      return this.present(this.view.sheetOpen && this.view.detent !== "orb" ? this.view.detent : "full");
    }
    if (!glassesConfig().setupDone) return this.openSetup();
    const targetDetent = this.view.standby && this.view.sheetOpen && this.view.detent !== "orb" ? this.view.detent : "full";
    this.goLive(true);
    this.present(targetDetent);
    this.placeCall(() => void this.openEngine(() => void this.listen({ ctx: { kind: "idle" }, purpose: "command", explicit: true })));
  }

  /** Makes it a phone call first: iOS hands the call the microphone and speaker, and the engine starts on those. */
  private placeCall(then: () => void): void {
    const { companionName } = glassesConfig();
    donateSiriCallShortcut(companionName);
    if (!this.line.canCall) return then();
    const g = ++this.openGen;
    this.opening = true;
    this.patch({ phase: "connecting" });
    void this.line.dial(companionName).then(() => {
      if (g !== this.openGen || !this.live) return;
      this.opening = false;
      this.patch({ phase: "ready" });
      then();
    });
  }

  /** An agent's call was answered, perhaps with the phone locked: talk about what it's asking, in the voice they chose. */
  private openFromIncomingCall(call: RingingCall): void {
    // Already talking: what it asks is on the line, or will be.
    if (this.live) return;
    const link = macLink();
    const macId = call.roomId ? (link.deviceForRoom(call.roomId)?.macId ?? null) : null;
    this.goLive();
    // They answered, it wasn't their idea: it ends by itself when it's settled.
    this.rung = true;
    this.caller = call.callerName;
    this.called = { macId, terminalId: call.terminalId ?? null, at: Date.now(), until: Date.now() + CALLED_WAIT_MS };
    this.present("full");
    link.refresh();
    // Held until the engine is chosen, or Apple's voice would take the request first.
    this.opening = true;
    this.onLink();
    this.opening = false;
    void this.openEngine(() => (this.queue.length ? this.pump() : void this.say("One moment, I'm getting it from your Mac.", null, false)));
  }

  /** Muted or unmuted from the Lock Screen, the glasses or a headset. */
  private muteFromPhone(muted: boolean): void {
    this.rung = false;
    // While it connects, `connect` takes it from the line.
    if (this.call) this.call.setMuted(muted);
    else if (this.reconnecting) this.muteWhileAway(muted);
    else if (this.opening) return;
    else if (muted) this.hush();
    else if (this.local === "ready") this.toggleMic();
  }

  private muteWhileAway(muted: boolean): void {
    this.bridge?.stopCue();
    setNativeMuted(muted);
    this.patch({ muted });
  }

  private openSetup(): void {
    const link = macLink();
    const swap = link.getState().devicesSheetOpen;
    if (swap) link.closeDevicesSheet();
    if (this.openTimer) clearTimeout(this.openTimer);
    this.openTimer = setTimeout(() => {
      this.openTimer = null;
      if (!this.live && !this.view.standby) this.patch({ setupOpen: true });
    }, swap ? SHEET_SWAP_MS : 0);
  }

  /** Start with what they chose, or Skip: opens the preview stage so they can tap Talk when ready. */
  finishSetup(chosen: Partial<Pick<GlassesConfig, "companionName" | "companionAvatar">> = {}): void {
    if (!this.view.setupOpen) return;
    setGlasses({ ...chosen, setupDone: true });
    this.patch({ setupOpen: false });
    this.openPreview();
  }

  /** Closed without choosing: nothing opens, and the next Talk asks again. */
  closeSetup(): void {
    this.patch({ setupOpen: false });
  }

  // ── the live call ──────────────────────────────────────────────────────

  /** Starts a live call when this phone can have one, else runs `apple`. */
  private async openEngine(apple: () => void): Promise<void> {
    const { provider, realtimeVoice, realtimeTier, museVoice } = glassesConfig();
    const native = isNativeVoiceAvailable();
    // Without a look at the key, when that can't change the answer.
    const engine = chooseVoiceMode({ provider, hasKey: true, native });
    if (engine === "apple") return apple();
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
      key = await readByokKey(engine);
    } catch {
      const name = BYOK_SLOTS.find((k) => k.provider === engine)?.label;
      return stale() ? undefined : useApple(`Couldn't read your ${name} key, so this is Apple's voice.`);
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
    this.connect(
      engine === "muse" ? { engine, apiKey: key, voice: museVoice } : { engine, apiKey: key, voice: realtimeVoice, model: modelForTier(realtimeTier) },
      this.line.isMuted,
      this.carrying ? "quiet" : null,
    );
  }

  private async captureGlasses(profile: GlassesCaptureProfile = "hd"): Promise<GlassesVisionShot> {
    this.capturingGlasses += 1;
    this.syncFeedback();
    try {
      const shot = await glassesVision.capture(profile);
      const { uri, width, height } = shot.picture;
      if (this.live) this.patch({ transcript: putPhoto(this.view.transcript, { id: shot.id, kind: "photo", uri, width, height, at: Date.now(), status: "ready", shownTo: null, sentTo: [] }) });
      return shot;
    } catch (e) {
      if (this.reconnecting) this.photoLost = true;
      throw e;
    } finally {
      this.capturingGlasses = Math.max(0, this.capturingGlasses - 1);
      this.syncFeedback();
      // Joining the glasses' own Wi-Fi can leave a connection that looks open and isn't.
      this.call?.probe(PROBE_MS);
      if (this.capturingGlasses === 0 && this.captureIdleWaiters.length) {
        const waiters = this.captureIdleWaiters.splice(0);
        for (const wake of waiters) wake();
      }
      this.watchQuiet();
    }
  }

  // ── photos the live voice still owes an answer on ──────────────────────

  private markPhoto(id: string, status: "ready" | "sending" | "shown" | "failed"): void {
    const muse = this.callSpec?.engine === "muse";
    // Muse can't see: it offers the photo to an agent instead.
    const shown = status === "shown" && !muse;
    this.patch({
      transcript: updatePhoto(this.view.transcript, id, { status: status === "shown" && muse ? "ready" : status, ...(shown ? { shownTo: glassesConfig().companionName } : {}) }),
    });
  }

  /** Shows it to the live voice, or keeps it for the connection that's coming. False when there's neither. */
  private showPhoto(id: string, base64: string, note?: string): boolean {
    const call = this.call;
    const photo: HeldPhoto = { id, base64, note, at: Date.now(), call };
    this.held = photo;
    if (call?.sendImage(base64, note, id)) {
      this.markPhoto(id, "shown");
      return true;
    }
    if (this.live && (this.reconnecting || this.callSpec)) {
      photo.call = null;
      this.markPhoto(id, "sending");
      return true;
    }
    this.held = null;
    this.markPhoto(id, "failed");
    return false;
  }

  /** "Not sent · Retry" on a photo in the transcript. */
  retryPhoto(id: string): void {
    const shot = glassesVision.recent().find((s) => s.id === id);
    if (!shot) return this.patch({ notice: "That photo isn't kept any more. Take a new one." });
    if (!this.live) return this.patch({ notice: "Tap Talk first, then try the photo again." });
    if (this.showPhoto(id, shot.base64, LOOK_NOTE)) return this.patch({ notice: null });
    this.patch({ notice: "Only the live voice can look at a photo. You can still send it to an agent." });
  }

  /** The photo the next connection has to answer from, if it's still worth answering. */
  private photoOwed(): HeldPhoto | null {
    const p = this.held;
    if (!p) return null;
    if (Date.now() - p.at < PENDING_PHOTO_MAX_MS) return p;
    if (!p.call) {
      this.photoLost = true;
      this.markPhoto(p.id, "failed");
    }
    this.held = null;
    return null;
  }

  // ── the audio, and its small sounds ────────────────────────────────────

  private audio(): CueBridge {
    this.bridge ??= new CueBridge({
      create: createNativeAudioBridge,
      nativeCues: () => nativeCuesOf(FeynestVoice),
      onHeardAway: () => void (this.live && !this.call && this.feedback.once("heard")),
      onErrorAway: (message) => void (this.reconnecting && this.fallBack(message)),
    });
    return this.bridge;
  }

  /** Only for good: hung up, standby, or Apple's voice from here. */
  private stopAudio(): void {
    this.bridge?.stop();
    this.bridge = null;
  }

  private syncFeedback(): void {
    const { mode, phase } = this.view;
    this.feedback.set(
      !this.live || mode !== "realtime" ? "quiet"
      : this.capturingGlasses > 0 ? "looking"
      : this.reconnecting || (this.call && phase === "connecting") ? "reconnecting"
      : this.call && phase === "thinking" ? "working"
      : "quiet",
    );
  }

  private connect(spec: CallSpec, initialMuted = false, resume: Resume | null = null): void {
    const radar = buildWorldRadar(macLink().getState());
    const config = glassesConfig();
    if (resume) this.ledger.next();
    const photo = resume ? this.photoOwed() : null;
    const lost = !!resume && this.photoLost && !photo;
    this.photoLost = false;
    const entries = this.view.transcript;
    let readyHandled = false;
    const call: LiveCall = new LiveCall({
      apiKey: spec.apiKey,
      voice: spec.voice,
      model: spec.model,
      ...(spec.engine === "muse" ? { muse: { state: () => macLink().getState() } } : {}),
      radar,
      companionName: config.companionName,
      noiseReduction: noiseReductionFor(config.noiseReduction, this.view.audioRoute?.kind ?? null),
      ...(this.called || this.briefing ? { directive: incomingDirective({ callerName: this.caller, pendingSync: !this.briefing }) } : {}),
      ...(resume
        ? {
            resume: {
              note: resumeNote({ entries, photo: !!photo, photoLost: lost, done: this.ledger.completed, quiet: resume === "quiet" && !photo }),
              photo: photo ? { id: photo.id, base64: photo.base64, note: photo.note } : null,
              // A hand-over nobody noticed stays silent.
              owed: lost || (resume === "dropped" && openRequest(entries, false) !== null),
              heard: () => this.audio().takeHeard(),
              history: resumeHistory(entries),
            },
          }
        : {}),
      audio: (callbacks) => this.audio().attach(callbacks),
      setNativeMuted,
      runTool: (name, args) => this.runTool(name, args, call),
      confirm: (macId, terminalId, requestId) => this.confirmForCall(macId, terminalId, requestId, call),
      onView: (view) => {
        if (this.call !== call) return;
        if (view.phase === "thinking" && this.view.phase === "listening") this.spokeAt = Date.now();
        const doing = view.toolActivity;
        const transcript =
          doing === this.view.toolActivity ? this.view.transcript
          : doing === null ? finishTools(this.view.transcript)
          : putTool(this.view.transcript, `tool-${++this.lineIds}`, doing, Date.now());
        this.patch({ ...view, transcript });
        if (!readyHandled && view.phase !== "connecting") {
          readyHandled = true;
          this.readyAt = this.lastVoiceAt = Date.now();
          if (this.healthyTimer) clearTimeout(this.healthyTimer);
          this.healthyTimer = setTimeout(() => {
            this.healthyTimer = null;
            if (this.call === call) this.reconnectAttempts = 0;
          }, RECONNECT_HEALTHY_MS);
          if (photo && this.held === photo) this.markPhoto(photo.id, "shown");
          if (resume) this.feedback.ready();
        }
        // One that came while nobody could take it.
        const waiting = this.held;
        if (waiting && !waiting.call && view.phase !== "connecting" && view.phase !== "confirming") this.showPhoto(waiting.id, waiting.base64, waiting.note);
        this.syncFeedback();
        this.watchQuiet();
      },
      onCaption: (who, text) => {
        if (this.call !== call) return;
        if (who === "agent") this.briefing = null;
        this.said(who, text, undefined, who === "you" ? this.spokeAt : undefined);
        if (who === "you") this.spokeAt = undefined;
        this.watchQuiet();
      },
      onLevel: (value, who) => {
        if (this.call !== call) return;
        if (value >= TALKING) this.lastVoiceAt = Date.now();
        this.setLevel(value, who);
      },
      onOutputVisemes: (shape) => {
        if (this.call === call) this.shapeMouth(shape);
      },
      onAnnounced: () => {
        if (this.call === call) this.news.said();
      },
      onPhotoSeen: (id) => {
        if (this.held?.id === id) this.held = null;
      },
      onDropped: (error, reason) => {
        if (this.call === call) this.dropCall(error, reason);
      },
    });
    this.call = call;
    this.callSpec = spec;
    if (photo) photo.call = call;
    // What changed since the last look is still news when one connection takes over from another.
    if (!resume || !this.lastRadar) this.lastRadar = radar;
    lendMicFrom(call);
    if (initialMuted) call.setMuted(true);
    // Known before the first word, so even a "Hi" is answered with it.
    if (this.briefing) call.brief(this.briefing.text);
    else if (this.called) call.brief(holdingLine(this.caller));
    else if (this.rung && !resume) call.tell(CALLED_GONE);
    call.start();
    this.news.again();
    this.syncFeedback();
    this.showCard();
  }

  /**
   * The live call ended by itself. When only the network did (an iPhone going from Wi-Fi to LTE while
   * the glasses send a photo over their own hotspot), another connection takes over: the audio keeps
   * running, what's said meanwhile is kept, and a photo nobody answered goes along.
   */
  private dropCall(error: string, reason?: VoiceDropReason): void {
    const dying = this.call;
    const photo = this.held;
    if (photo && photo.call === dying) {
      photo.call = null;
      if (Date.now() - photo.at < PENDING_PHOTO_MAX_MS) this.markPhoto(photo.id, "sending");
      else this.held = null;
    }
    const spec = this.callSpec;
    // Its hour was up before a pause came. Not a fault, so it isn't counted as one.
    if (this.live && spec && reason === "expired" && this.readyAt !== null && Date.now() - this.readyAt >= ROLL_FROM_MS) return this.swap(spec, "dropped");
    if (!this.live || !spec || !isTransientVoiceDrop(reason) || this.reconnectAttempts >= MAX_RECONNECTS) return this.fallBack(error);

    const attempt = ++this.reconnectAttempts;
    const waitedForGlasses = this.capturingGlasses > 0 || !!this.held;
    this.closeCall(true);
    this.reconnecting = true;
    this.setLevel(0);
    // Dictation can still have the microphone, and gives it back to this.
    lendMicFrom({ lend: async () => this.bridge?.lend(), back: () => void this.bridge?.back().catch(() => {}) });
    const g = ++this.openGen;
    this.patch({
      mode: "realtime",
      phase: "connecting",
      notice: null,
      onHold: false,
      toolActivity: waitedForGlasses ? toolLabel("look_through_glasses") : null,
      transcript: finishTools(this.view.transcript),
    });
    this.syncFeedback();
    const again = (delayMs: number) => {
      if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        if (g !== this.openGen || !this.live || !this.reconnecting) return;
        // Joining now would open the microphone under the phone's own recogniser.
        if (this.confirmWaiter || recognizerHeld()) return again(MIC_TAKEN_MS);
        this.reconnecting = false;
        this.connect(spec, this.view.muted, "dropped");
      }, delayMs);
    };
    if (this.capturingGlasses > 0) {
      this.captureIdleWaiters.push(() => {
        if (g !== this.openGen || !this.live || !this.reconnecting) return;
        again(GLASSES_SETTLE_MS);
      });
    } else {
      const base = RECONNECT_BACKOFF_MS[Math.min(attempt - 1, RECONNECT_BACKOFF_MS.length - 1)];
      again(waitedForGlasses ? Math.max(base, GLASSES_SETTLE_MS) : base);
    }
  }

  /** The live voice can't go on: Apple's takes over. */
  private fallBack(error: string): void {
    if (this.held) this.markPhoto(this.held.id, "failed");
    this.closeCall();
    this.stopAudio();
    this.news.clear();
    this.hush();
    this.patch({ mode: "apple", phase: "ready", notice: `${error} Using Apple's voice for now.`, muted: false, onHold: false, toolActivity: null, transcript: finishTools(this.view.transcript) });
    this.syncFeedback();
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    this.settle();
  }

  /** A new connection takes over at once: another voice was chosen, or the hour is nearly up. */
  private swap(spec: CallSpec, how: Resume = this.view.phase === "listening" ? "quiet" : "dropped"): void {
    const muted = this.view.muted;
    const photo = this.held;
    // One it never answered from in all this time isn't owed any more.
    if (photo?.call && Date.now() - photo.at >= PENDING_PHOTO_MAX_MS) this.held = null;
    else if (photo) photo.call = null;
    this.closeCall(true);
    this.patch({ toolActivity: null, onHold: false, transcript: finishTools(this.view.transcript) });
    this.connect(spec, muted, how);
  }

  /** Before the hour is up: at a pause, or in time whatever happens. */
  private checkRollover(): void {
    if (!this.call || !this.callSpec || this.readyAt === null) return;
    const now = Date.now();
    const age = now - this.readyAt;
    const { phase, onHold } = this.view;
    if (age < ROLL_FROM_MS || onHold || phase === "confirming" || phase === "connecting") return;
    const pause = phase === "listening" && !this.ledger.busy && !this.capturingGlasses && now - this.lastVoiceAt >= PAUSE_MS;
    if (pause || age >= ROLL_BY_MS) this.swap(this.callSpec);
  }

  private closeCall(keepSpec = false): void {
    const call = this.call;
    this.call = null;
    this.readyAt = null;
    this.reconnecting = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (this.healthyTimer) clearTimeout(this.healthyTimer);
    this.healthyTimer = null;
    if (!keepSpec) {
      this.callSpec = null;
      this.reconnectAttempts = 0;
      this.held = null;
      this.photoLost = false;
      this.captureIdleWaiters = [];
    }
    this.openGen++;
    this.opening = false;
    this.clearQuiet();
    lendMicFrom(null);
    call?.end();
  }

  private runTool(name: string, args: unknown, call: LiveCall | null = null): Promise<VoiceToolResult> {
    // The permission they're talking about goes on the stage, for Deny and Face ID.
    if (name === "handle_approval" && args && typeof args === "object") {
      const { requestId } = args as { requestId?: unknown };
      const open = openAsks(macLink().getState()).find((o) => o.ask.requestId === requestId);
      if (open) {
        this.queue = [open, ...this.queue.filter((o) => o.key !== open.key)];
        this.showCard();
      }
    }
    const run = () =>
      executeVoiceTool(name, args, {
        state: () => macLink().getState(),
        linkFor: (macId) => macLink().linkFor(macId),
        navigate: (view) => this.showOnPhone(view),
        performGesture: (gesture) => this.performGesture(gesture),
        captureGlassesView: (profile) => this.captureGlasses(profile),
        lastGlassesPhoto: glassesVision.last,
        glassesPhotos: glassesVision.recent,
        onPhotoSent: (id, to) => this.photoSentTo(id, to),
        follow: (macId, terminalId, on) => {
          const key = threadKey({ macId, terminalId });
          if (on) this.follows.add(key);
          else this.follows.delete(key);
        },
        // To the connection that's there now, or held for the next if the glasses' Wi-Fi took this one.
        ...(call ? { sendVisionImage: (base64: string, note?: string, id?: string) => this.showPhoto(id ?? "", base64, note) } : {}),
      });
    if (!call) return run();
    return this.ledger.run(name, args, run).then((result) => {
      // The connection that asked is gone, and the next one was already told what was done: it hears about this too.
      if (this.call && this.call !== call && result.looked !== true) this.call.note([`An action from before the connection was replaced has finished. ${name}: ${JSON.stringify(result).slice(0, 400)}`]);
      return result;
    });
  }

  private photoSentTo(id: string, name: string): void {
    const was = this.view.transcript.find((e) => e.id === id);
    if (was?.kind !== "photo" || was.sentTo.includes(name)) return;
    this.patch({ transcript: updatePhoto(this.view.transcript, id, { sentTo: [...was.sentTo, name] }) });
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
  private async confirmForCall(macId: string, terminalId: string, requestId: string, call: LiveCall): Promise<ApprovalOutcome> {
    const outcome = await this.confirmLocally(macId, terminalId, requestId);
    this.ledger.record("handle_approval", { terminalId, requestId }, outcome);
    if (this.call && this.call !== call) this.call.note([`The permission [${requestId}] was settled on the phone: ${outcome.outcome}.`]);
    this.dropLease();
    await recognizerIdle();
    return outcome;
  }

  /** In a live call: the ask on the line, or the newest one that came up. */
  private showCard(): void {
    const open = this.focus?.open ?? this.queue[0] ?? null;
    this.patch({ askKey: open?.key ?? null, askFrom: open ? `${open.who} · ${open.workdesk}` : null });
  }

  /** All of what's open, from the card. */
  private announceAsks(): void {
    if (this.queue.length) this.call?.brief(`Tell the user about this again.\n${askOpening(this.queue)}`);
  }

  private clearQuiet(): void {
    for (const t of [this.quietTimer, this.warnTimer]) if (t) clearTimeout(t);
    this.quietTimer = this.warnTimer = null;
  }

  /** A live call costs money by the minute, so a quiet one steps down: to standby, or, when an agent made it and it's settled, it hangs up. */
  private watchQuiet(): void {
    this.clearQuiet();
    if (!this.call || this.reconnecting || this.called || this.capturingGlasses > 0 || this.ledger.busy || this.view.phase !== "listening") return;
    const settled = this.rung && !this.queue.length;
    const ms = settled ? RING_QUIET_MS : glassesConfig().idleMinutes * 60_000;
    if (!settled) {
      this.warnTimer = setTimeout(() => {
        this.warnTimer = null;
        this.feedback.once("warning");
      }, ms - STANDBY_WARNING_MS);
    }
    this.quietTimer = setTimeout(() => {
      this.quietTimer = null;
      if (!this.call || this.view.phase !== "listening") return;
      // Talking right now.
      if (Date.now() - this.lastVoiceAt < PAUSE_MS) return this.watchQuiet();
      if (settled) this.end();
      else this.goStandby();
    }, ms);
  }

  /** Closes the paid connection and the microphone. The stage and what was said stay, and Talk goes on from there. */
  private goStandby(): void {
    const { sheetOpen, detent, audioRoute } = this.view;
    this.hangUp();
    this.restedAt = Date.now();
    // Minimized, there's no stage to keep.
    if (sheetOpen && detent !== "orb") this.patch({ standby: true, phase: "ready", sheetOpen, detent, audioRoute });
  }

  /** Stop this iPhone's own voice and recogniser now; whatever is asked stays open on the phone. A live call goes on. */
  private hush(): void {
    this.gen++;
    this.clearTimers();
    this.dropLease();
    stopSpeaking();
    this.photoOffer = null;
    this.setLevel(0);
    // Said again even if the level was 0 already: a mouth left open is worse than a call too many.
    this.moveMouth(0);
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
    const waiting = this.queue.length;
    this.queue = this.queue.filter((o) => keys.has(o.key));
    if (waiting && !this.queue.length) this.watchQuiet();
    if (this.briefing && !keys.has(this.briefing.key)) this.briefing = null;
    for (const k of this.news.keys()) if (!k.startsWith(ENDED) && !keys.has(k)) this.news.drop(k);
    if (this.focus && !keys.has(this.focus.open.key)) this.dropFocus();
    // On a live call you hear about it wherever the phone is.
    const front = AppState.currentState === "active" || !!this.call || this.line.up;
    const fresh: OpenAsk[] = [];
    for (const o of open) {
      if (this.seen.has(o.key)) continue;
      if (this.live && kindUnknown(o.ask)) {
        const first = this.unread.get(o.key) ?? now;
        this.unread.set(o.key, first);
        if (now - first < KIND_WAIT_MS) continue;
      }
      this.unread.delete(o.key);
      const since = this.arrived.get(o.macId);
      const isOld = since === undefined || now - since < SETTLE_IN_MS;
      // It came in while Feynest was away: it's on the line if you're talking when you're back.
      if (!isOld && !front) continue;
      this.seen.add(o.key);
      if (isOld || !this.live) continue;
      this.queue.push(o);
      fresh.push(o);
    }
    // What it called about is told once it's known whether it's a question or finished work.
    const reading = !!this.called && now - this.called.at < KIND_WAIT_MS;
    const about = this.calledAbout(open).filter((o) => !reading || !kindUnknown(o.ask));
    if (about.length) {
      this.called = null;
      const first = new Set(about.map((o) => o.key));
      for (const k of first) this.seen.add(k);
      this.queue = [...about, ...this.queue.filter((o) => !first.has(o.key))];
      this.briefing = { key: about[0].key, text: askOpening(about) };
    }
    // The model hears what's new first, then is asked to bring it up.
    if (this.call && (fresh.length || about.length)) this.updateCall(s);
    if (about.length && this.briefing) {
      this.call?.brief(this.briefing.text);
      this.watchQuiet();
    }
    if (this.view.mode === "realtime") {
      for (const o of fresh) {
        if (about.includes(o)) continue;
        this.news.add({ key: o.key, kind: isCheck(o) ? "check" : o.ask.kind, who: o.who, workdesk: o.workdesk, about: snippet(isQuestion(o) ? (o.ask.questions[0]?.question ?? "") : isApproval(o) ? o.ask.readBack : "", 20) });
      }
    }
    if (this.call) return this.showCard();
    this.pump();
  };

  /** What the answered call is about, however long it has waited. */
  private calledAbout(open: readonly OpenAsk[]): OpenAsk[] {
    const c = this.called;
    if (!c) return [];
    const onMac = open.filter((o) => !c.macId || o.macId === c.macId);
    const exact = onMac.filter((o) => !c.terminalId || o.ask.terminalId === c.terminalId);
    if (exact.length || Date.now() - c.at < CALLED_NEAR_MS) return exact;
    return onMac.length ? onMac : [...open];
  }

  /** The request behind the call was settled somewhere else, or its Mac can't be reached. */
  private checkCalled(): void {
    // The exact one never came: the nearest one may be here already.
    if (this.called && Date.now() - this.called.at >= CALLED_NEAR_MS) this.onLink();
    if (!this.called || this.opening || this.reconnecting || Date.now() < this.called.until) return;
    this.called = null;
    this.watchQuiet();
    this.patch({ notice: CALLED_GONE });
    if (this.call) this.call.tell(CALLED_GONE);
    else if (!this.busy()) void this.say(CALLED_GONE, null);
  }

  /** Apple's voice has no call timer of its own, and a phone call left up keeps the microphone. */
  private checkLine(): void {
    if (!this.line.up || this.call || this.opening || this.reconnecting || this.called || this.busy()) {
      this.lineQuietSince = null;
      return;
    }
    this.lineQuietSince ??= Date.now();
    if (Date.now() - this.lineQuietSince >= LINE_IDLE_MS) this.end();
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
    if (!this.live || this.call || this.opening || this.reconnecting || this.busy() || this.micBusyElsewhere()) return;
    const next = this.queue.shift();
    if (next) return void this.takeAsk(next);
    if (this.rung && !this.called) this.later(RING_LINGER_MS, () => this.rung && !this.busy() && !this.queue.length && this.end());
  }

  private onTick = (): void => {
    if (!this.watching || (AppState.currentState !== "active" && !this.call && !this.reconnecting && !this.line.up)) return;
    this.checkCalled();
    this.checkLine();
    this.checkRollover();
    const s = macLink().getState();
    if (s !== this.lastState) {
      this.lastState = s;
      if (this.live) {
        const radar = this.updateCall(s);
        // A finish is only a quiet cue: nothing is said, and the mic stays as it is.
        if (this.lastRadar && finishedBetween(this.lastRadar, radar).length && !this.busy()) {
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        }
        if (this.lastRadar && this.view.mode === "realtime") {
          for (const { thread, how } of endedBetween(this.lastRadar, radar, this.follows)) {
            this.news.add({ key: `${ENDED}${threadKey(thread)}`, kind: how, who: thread.name, workdesk: thread.workdesk, about: how === "finish" ? thread.lastReply : undefined });
          }
        }
        this.lastRadar = radar;
      } else {
        this.lastRadar = null;
      }
    }
    // Asks that came in while dictation had the mic, or while Feynest was away.
    if (this.call) this.onLink();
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
    // Muted from the Lock Screen: it's still on the phone, for the mic button.
    if (!l.explicit && this.line.isMuted) return this.confirmWaiter ? this.settle() : this.rest();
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
    const offer = l.ctx.kind === "offer" ? this.photoOffer : null;
    // Asked again, the same yes still counts.
    if (intent.kind !== "repeat") this.photoOffer = null;
    if (this.control(intent, l)) return;
    if (offer && (intent.kind === "yes" || (intent.kind === "text" && /^send(?: it)?(?: anyway)?\W*$/i.test(intent.text)))) return void this.sendPhoto(offer);
    if (offer && intent.kind === "no") return void this.say("Okay, I didn't send it.", null);
    if (this.draft) return this.onDraft(intent);
    const f = this.focus;
    if (f?.kind === "question") return this.onQuestion(f, intent);
    if (f?.kind === "approval") return this.onApproval(f, intent, text);
    if (l.ctx.kind === "offer" && intent.kind === "yes") return this.goThrough();
    if (intent.kind === "look") return void this.look(intent);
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

  // ── through the glasses, on the free voice ─────────────────────────────

  private readonly offered: Listen = { ctx: { kind: "offer" }, purpose: "command" };

  /** Takes a photo and sends it where they said. Nothing on this iPhone can say what's in one, so without a thread it offers the manager. */
  private async look({ to, ask, again }: Pick<Extract<Intent, { kind: "look" }>, "to" | "ask" | "again">): Promise<void> {
    const thread = threadMeant(macLink().getState(), to);
    if (to && !thread) return void this.say("I'm not sure which thread you mean, so nothing was sent. Say its name.", this.idle);
    if (!again) {
      const g = ++this.gen;
      this.clearTimers();
      this.dropLease();
      this.setLocal("sending");
      const label = toolLabel("look_through_glasses");
      if (label) this.patch({ toolActivity: label, transcript: putTool(this.view.transcript, `tool-${++this.lineIds}`, label, Date.now()) });
      const why = await this.captureGlasses().then(() => null, visionErrorWords);
      if (this.view.toolActivity === label) this.patch({ toolActivity: null, transcript: finishTools(this.view.transcript) });
      // Ended, or a live call began.
      if (!this.live || g !== this.gen) return;
      if (why) return void this.say(why, null);
    }
    if (to && thread) return this.sendPhoto({ thread, ask, confirmBusy: false });
    const line = "I took the photo, but only OpenAI's live voice can tell you what's in it.";
    if (!thread) return void this.say(line, null);
    this.photoOffer = { thread, ask, confirmBusy: false };
    void this.say(`${line} Want me to send it to ${thread.name}?`, this.offered);
  }

  /** The last photo, to one thread. A busy one is only written to after a yes. */
  private async sendPhoto(o: PhotoOffer): Promise<void> {
    const { thread } = o;
    const g = ++this.gen;
    this.setLocal("sending");
    const r = await this.runTool("send_glasses_photo", { terminalId: thread.terminalId, macId: thread.macId, confirmBusy: o.confirmBusy, ...(o.ask ? { message: `${o.ask} (This is what I'm looking at, from my glasses.)` } : {}) });
    if (!this.live || g !== this.gen) return;
    if (r.sent === true) return void this.say(r.queued ? `${thread.name}'s Mac is offline. The photo goes when it's back.` : `Sent the photo to ${thread.name}.`, null);
    if (r.busy || r.waiting) {
      this.photoOffer = { ...o, confirmBusy: true };
      return void this.say(`${thread.name} is ${r.busy ? "busy" : "waiting for your answer"}. Send the photo anyway?`, this.offered);
    }
    void this.say(!thread.chat ? `${thread.name} is in terminal mode, so it can't get photos from the phone.` : typeof r.error === "string" ? r.error : "That didn't send.", null);
  }

  /** The Glasses button: looks right now. The live voice says what it sees; Apple's offers to send it. */
  lookNow(): void {
    if (!this.live || this.opening || this.reconnecting || this.view.onHold) return;
    this.rung = false;
    const call = this.call;
    if (!call) {
      // A question, a read-back or a photo on its way comes first.
      if (this.focus || this.draft || this.local === "sending") return;
      this.hush();
      return void this.look({ to: null, ask: null, again: false });
    }
    if (this.view.phase === "connecting" || this.view.phase === "confirming") return;
    this.patch({ notice: null });
    const failed = (notice: string) => {
      if (this.call !== call) return;
      this.patch({ notice });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    };
    let captured: GlassesVisionShot | null = null;
    const take = async () => {
      captured = await this.captureGlasses("fast");
      return captured;
    };
    void call.look(take, LOOK_NOTE).then(
      (ok) => {
        if (ok) {
          if (captured && this.call === call) {
            this.held = { id: captured.id, base64: captured.base64, note: LOOK_NOTE, at: Date.now(), call };
            this.markPhoto(captured.id, "shown");
          }
          return;
        }
        if (captured && this.showPhoto(captured.id, captured.base64, LOOK_NOTE)) return;
        failed("The photo couldn't be shown just now. Try again.");
      },
      (e: unknown) => failed(visionErrorWords(e)),
    );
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
    else if (f.index === 0) parts.push(`${f.open.who} in ${f.open.workdesk} ${isCheck(f.open) ? "finished a task" : "asks"}.`);
    if (n > 1) parts.push(`Question ${f.index + 1} of ${n}.`);
    parts.push(speakable(q.question).replace(/([^.?!])$/, q.kind === "check" ? "$1." : "$1?"));
    if (q.kind === "check") {
      // Yes accepts it, like any recommended choice. Anything else is what still needs doing.
      parts.push("Does it look good? Say yes, or say what's missing.");
    } else if (q.options?.length) {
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
    // Beside "looks good", anything said about finished work is what's missing.
    if (q.kind === "check" && intent.kind === "unmatched" && intent.transcript.trim()) intent = { kind: "text", text: intent.transcript.trim() };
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
    this.photoOffer = null;
    // An ask stays focused: the mic button or "repeat" picks it up again.
    this.tellWaiter({ outcome: "left_on_phone" });
    this.settle();
  }

  // ── from the screen ────────────────────────────────────────────────────

  setDetent(detent: Detent): void {
    if (this.view.standby) {
      if (detent === "orb") this.end();
      else this.present(detent);
      return;
    }
    if (this.live) this.present(detent);
  }

  /** Back from the bar or the floating orb, at the size it was last open. */
  reopen(): void {
    this.setDetent(this.openedAt);
  }

  /** Down to the bar, or the floating orb where there's no bar; the conversation goes on. */
  minimize(): void {
    this.setDetent("orb");
  }

  /** Its page opens, and the conversation gets out of the way: minimized, or closed if it hadn't started. */
  leaveForPage(): void {
    if (this.view.detent !== "orb") this.leftAt = this.view.detent;
    this.minimize();
  }

  /** Back from its page to the conversation, at the size it was left. */
  backFromPage(): void {
    if (!this.live) this.openPreview();
    this.setDetent(this.leftAt);
  }

  /** One size up: the orb opens the half sheet, and that fills the screen. */
  expand(): void {
    this.setDetent(raised(this.view.detent));
  }

  /** The mic button. A live call mutes and stays up; Apple's voice starts or stops listening. False while there's no microphone to act on yet. */
  toggleMute(): boolean {
    if (this.live && this.reconnecting) {
      this.muteWhileAway(!this.view.muted);
      this.line.setMuted(this.view.muted);
      return true;
    }
    if (!this.call) {
      if (!this.live || this.opening) return false;
      this.toggleMic();
      return true;
    }
    this.rung = false;
    const muted = !this.view.muted;
    if (muted) this.bridge?.stopCue();
    this.call.setMuted(muted);
    this.line.setMuted(muted);
    return true;
  }

  /** The phone's speaker, or the headset (the earpiece without one). Only a live call can choose. */
  toggleSpeaker(): void {
    if (this.call) setSpeakerOutput(!this.view.speakerOn);
  }

  /** The mic button: talk, finish talking, or cut the phone off. */
  toggleMic(): void {
    if (!this.live || this.call || this.opening || this.reconnecting) return;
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
    this.line.setMuted(false);
    const f = this.focus;
    if (f) return void this.listen({ ctx: f.kind === "approval" ? { kind: "approval" } : this.questionContext(f), purpose: "answer", explicit: true });
    void this.listen({ ctx: { kind: "idle" }, purpose: "command", explicit: true });
  }

  /** End: hang up, stop talking and listening, and close the stage. Open asks stay on the phone. */
  end(): void {
    this.hangUp();
    this.restedAt = null;
  }

  /** What was said, and its photos, stay until the next conversation begins. */
  private hangUp(): void {
    if (this.openTimer) clearTimeout(this.openTimer);
    this.openTimer = null;
    this.closeCall();
    this.stopAudio();
    this.news.clear();
    this.briefing = null;
    this.caller = undefined;
    this.line.hangUp();
    this.called = null;
    this.lineQuietSince = null;
    this.focus = null;
    this.draft = null;
    this.reply = null;
    this.prompt = null;
    this.queue = [];
    this.rung = false;
    this.spokeAt = undefined;
    this.lastLine = "";
    this.hush();
    glassesVision.rest();
    this.patch({ ...OFF, transcript: finishTools(this.view.transcript) });
    this.syncRing();
    this.syncFeedback();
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
glassesVision.fitWith(shrinkPhoto);

discardPhotosWith((uri) => {
  // It can still be asked for, or shown in the chat it was sent to.
  if (glassesVision.recent().some((s) => s.picture.uri === uri)) return;
  const files = requireOptionalNativeModule<{ FileSystemFile?: new (url: string) => { delete(): void } }>("FileSystem");
  if (files?.FileSystemFile) new files.FileSystemFile(uri).delete();
});

/** The voices in Settings, tried out loud. Never during a conversation. */
export const voicePreview = new VoicePreview({
  isLive: () => session.getView().live,
  readKey: () => readByokKey("openai"),
  prepare: async () => {
    // Asked here, not by the engine halfway through the line. It plays either way.
    await microphonePermission().catch(() => false);
    // Talk may have been tapped meanwhile: the microphone is the call's now.
    if (session.getView().live) return;
    stopSpeaking();
    await takeMic();
  },
  audio: createNativeAudioBridge,
  setNativeMuted,
});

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

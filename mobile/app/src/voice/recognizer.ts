import { ExpoSpeechRecognitionModule, type ExpoSpeechRecognitionOptions } from "expo-speech-recognition";

/**
 * One owner of the phone's speech recogniser at a time. The composer's
 * dictation, a voice allow in the Dock, and Glasses mode all listen through
 * here: a new owner takes over cleanly, the old one hears `onLost`, and
 * events from a session that was cut short never reach the next owner.
 */

export interface RecognizerHandlers {
  /** The words so far, and once more with `final` true. */
  onResult?: (text: string, final: boolean) => void;
  /** Listening ended normally (silence, `stop()`). */
  onEnd?: () => void;
  /** Listening failed. "aborted" and "no-speech" come here too; callers decide what's worth a line. */
  onError?: (code: string, message: string) => void;
  /** Input level, 0…1, when asked for with `volumeChangeEventOptions`. */
  onVolume?: (level: number) => void;
  /** Another owner took the recogniser. */
  onLost?: () => void;
}

export interface RecognizerLease {
  readonly id: number;
  /** Still the owner. */
  readonly active: boolean;
  /** Stop listening and deliver the final words. */
  stop(): void;
  /** Stop at once, without final words or `onEnd`. */
  abort(): void;
}

let seq = 0;
let owner: { id: number; handlers: RecognizerHandlers } | null = null;
/** Between `start()` and the native `end` event. */
let running = false;
let endWaiters: Array<() => void> = [];
let wired = false;

/** A live call holds the microphone between uses of the recogniser, and lends it. */
interface MicLender {
  /** Resolves once the microphone is free. */
  lend(): Promise<void>;
  /** The recogniser is done with it. */
  back(): void;
}
let lender: MicLender | null = null;

export function lendMicFrom(next: MicLender | null): void {
  lender = next;
}

/** Resolves when the recogniser has let go of the microphone. */
export const recognizerIdle = (): Promise<void> => waitForEnd(900);

/** Ends whoever is listening, so a live call can have the microphone. */
export async function takeMic(): Promise<void> {
  seq++;
  const previous = owner;
  owner = null;
  previous?.handlers.onLost?.();
  if (!running) return;
  ExpoSpeechRecognitionModule.abort();
  await waitForEnd(900);
}

/** Asks for the microphone only: a live call can start without speech recognition. */
export async function microphonePermission(): Promise<boolean> {
  return (await ExpoSpeechRecognitionModule.requestMicrophonePermissionsAsync()).granted;
}

function settleEnd(): void {
  running = false;
  lender?.back();
  const waiters = endWaiters;
  endWaiters = [];
  for (const w of waiters) w();
}

function wire(): void {
  if (wired) return;
  wired = true;
  ExpoSpeechRecognitionModule.addListener("result", (e) => {
    owner?.handlers.onResult?.(e.results[0]?.transcript ?? "", e.isFinal);
  });
  ExpoSpeechRecognitionModule.addListener("volumechange", (e) => {
    // -2…10, below 0 inaudible.
    owner?.handlers.onVolume?.(Math.max(0, Math.min(1, e.value / 10)));
  });
  ExpoSpeechRecognitionModule.addListener("error", (e) => {
    const o = owner;
    owner = null;
    o?.handlers.onError?.(e.error, e.message);
  });
  ExpoSpeechRecognitionModule.addListener("end", () => {
    const o = owner;
    owner = null;
    settleEnd();
    o?.handlers.onEnd?.();
  });
}

function waitForEnd(ms: number): Promise<void> {
  if (!running) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      endWaiters = endWaiters.filter((w) => w !== done);
      // The native side never said it ended; carry on rather than lock the mic forever.
      running = false;
      lender?.back();
      resolve();
    }, ms);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    endWaiters.push(done);
  });
}

/** Someone holds the recogniser now (dictation, a voice allow, Glasses mode). */
export function recognizerHeld(): boolean {
  return owner !== null;
}

/** Asks for the microphone and speech recognition. */
export async function speechPermission(): Promise<boolean> {
  const perm = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
  return perm.granted;
}

/**
 * Takes the recogniser and starts listening. Null when someone else claimed
 * it while this call waited for the previous session to end.
 */
export async function acquireRecognizer(handlers: RecognizerHandlers, options: ExpoSpeechRecognitionOptions): Promise<RecognizerLease | null> {
  wire();
  const id = ++seq;
  const previous = owner;
  owner = null;
  previous?.handlers.onLost?.();
  if (running) {
    ExpoSpeechRecognitionModule.abort();
    await waitForEnd(900);
  }
  if (seq === id && lender) await lender.lend();
  if (seq !== id) {
    if (!running) lender?.back();
    return null;
  }
  owner = { id, handlers };
  running = true;
  try {
    ExpoSpeechRecognitionModule.start(options);
  } catch (e) {
    owner = null;
    running = false;
    lender?.back();
    handlers.onError?.("start-failed", e instanceof Error ? e.message : String(e));
    return null;
  }
  return {
    id,
    get active() {
      return owner?.id === id;
    },
    stop() {
      if (owner?.id === id) ExpoSpeechRecognitionModule.stop();
    },
    abort() {
      if (owner?.id !== id) return;
      owner = null;
      ExpoSpeechRecognitionModule.abort();
    },
  };
}

/** Whether on-device recognition exists for `lang`, so nothing is sent to Apple's servers. */
export async function onDeviceAvailable(lang: string): Promise<boolean> {
  if (!ExpoSpeechRecognitionModule.supportsOnDeviceRecognition()) return false;
  try {
    const { installedLocales, locales } = await ExpoSpeechRecognitionModule.getSupportedLocales({});
    const want = lang.toLowerCase();
    const listed = (installedLocales.length ? installedLocales : locales).map((l) => l.toLowerCase().replace("_", "-"));
    return listed.length === 0 || listed.includes(want);
  } catch {
    // Unknown: start() with requiresOnDeviceRecognition reports it as language-not-supported.
    return true;
  }
}

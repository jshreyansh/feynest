import type { ITerminalAddon } from "@xterm/xterm";
import type { IImageAddonOptions } from "@xterm/addon-image";

/**
 * Default per-terminal inline image cache cap (MB).
 * Keeps inline image storage bounded instead of xterm's 128 MB default.
 */
export const DEFAULT_IMAGE_ADDON_STORAGE_LIMIT_MB = 32;

/**
 * Matches Sixel DCS (`ESC P <params> q` / C1 `0x90 <params> q`) and iTerm2
 * Inline Image Protocol OSC 1337 (`ESC ] 1337 ; [Multipart]File[Part]=` / C1 `0x9d ...`).
 */
const TERMINAL_IMAGE_SEQUENCE_RE =
  /(?:\x1bP|\x90)[0-9;]*q|(?:\x1b\]|\x9d)1337;(?:Multipart)?File(?:Part)?=/;

/** Maximum tail retained across chunk splits to catch partial DCS/OSC intros. */
const IMAGE_SEQUENCE_CARRY_CHARS = 32;

const OSC_1337_IMAGE_TARGETS = [
  "1337;File=",
  "1337;FilePart=",
  "1337;MultipartFile=",
] as const;

const INCOMPLETE_SIXEL_INTRO_RE = /^(?:\x1bP|\x90)[0-9;]{0,30}$/;

function isIncompleteOsc1337ImageIntro(afterIntro: string): boolean {
  if (afterIntro.length === 0) return true;
  // Once an OSC terminator arrives, the sequence is closed and cannot be an
  // incomplete image intro.
  if (
    afterIntro.includes("\x07") ||
    afterIntro.includes("\x1b\\") ||
    afterIntro.includes("\x9c")
  ) {
    return false;
  }
  for (const target of OSC_1337_IMAGE_TARGETS) {
    if (afterIntro.length < target.length && target.startsWith(afterIntro)) {
      return true;
    }
  }
  return false;
}

/**
 * Finds the start index (within `text`) of a trailing incomplete Sixel DCS or
 * iTerm2 OSC 1337 image intro that must be withheld from `xterm.write()` until
 * the next chunk confirms or disproves an inline image.
 *
 * Why withholding matters: xterm.js's `OscParser` latches its OSC 1337 handler
 * table the instant `;` arrives after `1337`. Writing `"\x1b]1337;Fi"` before
 * `ImageAddon` is loaded would latch `[]` and silently drop the rest of the
 * image even if `ImageAddon` loads when `"le=inline=1:..."` arrives.
 */
function findIncompleteImageIntroStart(text: string): number {
  const tailStart = Math.max(0, text.length - IMAGE_SEQUENCE_CARRY_CHARS);
  const tail = tailStart > 0 ? text.slice(tailStart) : text;

  let introOffset = -1;
  let introLen = 0;
  let isOsc = false;

  const check = (marker: string, osc: boolean) => {
    const idx = tail.lastIndexOf(marker);
    if (idx > introOffset) {
      introOffset = idx;
      introLen = marker.length;
      isOsc = osc;
    }
  };

  check("\x1bP", false);
  check("\x90", false);
  check("\x1b]", true);
  check("\x9d", true);

  if (introOffset < 0) return -1;

  const candidate = tail.slice(introOffset);
  if (isOsc) {
    return isIncompleteOsc1337ImageIntro(candidate.slice(introLen))
      ? tailStart + introOffset
      : -1;
  }
  return INCOMPLETE_SIXEL_INTRO_RE.test(candidate)
    ? tailStart + introOffset
    : -1;
}

export type ImageAddonConstructor = new (
  options?: IImageAddonOptions,
) => ITerminalAddon;

export type ImageAddonLoader = () => Promise<ImageAddonConstructor>;

const defaultImageAddonLoader: ImageAddonLoader = async () => {
  const mod = await import("@xterm/addon-image");
  const Ctor =
    mod.ImageAddon ??
    (mod as { default?: { ImageAddon?: ImageAddonConstructor } }).default
      ?.ImageAddon;
  if (typeof Ctor !== "function") {
    throw new Error("ImageAddon export missing from @xterm/addon-image");
  }
  return Ctor;
};

let activeLoader: ImageAddonLoader = defaultImageAddonLoader;
let cachedCtorPromise: Promise<ImageAddonConstructor> | null = null;

/** Fast check for Sixel or iTerm2 inline image escape sequences in a string. */
export function containsTerminalImageSequence(data: string): boolean {
  if (!data) return false;
  if (
    !data.includes("\x1bP") &&
    !data.includes("\x1b]") &&
    !data.includes("\x90") &&
    !data.includes("\x9d")
  ) {
    return false;
  }
  return TERMINAL_IMAGE_SEQUENCE_RE.test(data);
}

export interface ImageSequenceConsumeResult {
  /** Safe bytes ready to write to xterm (or queue ahead of lazy ImageAddon load). */
  emit: string;
  /** True when `emit` contains a confirmed Sixel / OSC 1337 inline image sequence. */
  triggerLoad: boolean;
}

/**
 * Stateful scanner that detects Sixel / iTerm2 inline image sequences across
 * arbitrary chunk splits while withholding unconfirmed `\x1b]1337;...` /
 * `\x1bP...` prefixes (`<= 32` chars) so xterm's `OscParser` never latches an
 * empty handler list before `ImageAddon` loads.
 */
export interface ImageSequenceScanner {
  /** Consumes a chunk, returning safe bytes to emit/queue and whether to trigger lazy load. */
  consume(chunk: string): ImageSequenceConsumeResult;
  /** Convenience boolean check for callers/tests that only test sequence detection. */
  scan(chunk: string): boolean;
  /** Flushes and returns any withheld unconfirmed prefix bytes (e.g. before explicit addon load). */
  takeHeld(): string;
  reset(): void;
}

export function createImageSequenceScanner(): ImageSequenceScanner {
  /** Withheld unconfirmed intro bytes not yet written to xterm. */
  let held = "";
  /**
   * True when the previous emitted chunk ended with a bare `\x1b` already
   * written to xterm (so xterm is in ESC state, NOT yet in OSC/DCS state).
   * Used only for detection so we never strand a standalone Escape byte.
   */
  let priorEmittedEsc = false;

  return {
    consume(chunk: string): ImageSequenceConsumeResult {
      if (!chunk) {
        return { emit: "", triggerLoad: false };
      }

      const raw = held ? held + chunk : chunk;
      const detectText = priorEmittedEsc ? `\x1b${raw}` : raw;

      if (containsTerminalImageSequence(detectText)) {
        held = "";
        priorEmittedEsc = false;
        return { emit: raw, triggerLoad: true };
      }

      const incompleteStartInDetect = findIncompleteImageIntroStart(detectText);
      if (incompleteStartInDetect >= 0) {
        // Convert index in `detectText` back into `raw` coordinates.
        // If the incomplete intro began at the already-emitted leading `\x1b`
        // (`incompleteStartInDetect === 0` while `priorEmittedEsc` is true),
        // withhold all of `raw` and keep `priorEmittedEsc = true` until confirmed.
        if (priorEmittedEsc && incompleteStartInDetect === 0) {
          held = raw;
          return { emit: "", triggerLoad: false };
        }
        const rawCut = priorEmittedEsc
          ? incompleteStartInDetect - 1
          : incompleteStartInDetect;
        const safePrefix = rawCut > 0 ? raw.slice(0, rawCut) : "";
        held = raw.slice(rawCut);
        priorEmittedEsc = false;
        return { emit: safePrefix, triggerLoad: false };
      }

      // Not an image sequence and does not end in an incomplete image intro.
      // Emit everything (including any previously withheld prefix that turned
      // out to be e.g. OSC 1337 SetUserVar) and remember only a trailing bare ESC.
      held = "";
      priorEmittedEsc = raw.endsWith("\x1b");
      return { emit: raw, triggerLoad: false };
    },

    scan(chunk: string): boolean {
      return this.consume(chunk).triggerLoad;
    },

    takeHeld(): string {
      const pending = held;
      held = "";
      priorEmittedEsc = false;
      return pending;
    },

    reset(): void {
      held = "";
      priorEmittedEsc = false;
    },
  };
}

/**
 * Dynamically loads `@xterm/addon-image` on first demand and caches the
 * resolved constructor across terminals. Failed loads clear the cache so a
 * later demand can retry cleanly.
 */
export function loadImageAddonConstructor(): Promise<ImageAddonConstructor> {
  if (!cachedCtorPromise) {
    cachedCtorPromise = activeLoader().catch((error) => {
      cachedCtorPromise = null;
      throw error;
    });
  }
  return cachedCtorPromise;
}

/** True once `@xterm/addon-image` has been requested/cached in this session. */
export function hasRequestedImageAddonLoad(): boolean {
  return cachedCtorPromise !== null;
}

/** Test hook: overrides the dynamic `@xterm/addon-image` loader and resets cache. */
export function setImageAddonLoaderForTesting(
  loader: ImageAddonLoader | null,
): void {
  activeLoader = loader ?? defaultImageAddonLoader;
  cachedCtorPromise = null;
}

/**
 * The conversation as Concierge shows it, and how much of the screen it takes.
 *
 * Pure (no React Native), tested in tests/mobile-glasses-voice.test.ts.
 */

/** ready: taken. sending: on its way to the live voice. shown: it has it. failed: it couldn't be shown. */
export type PhotoEntryStatus = "ready" | "sending" | "shown" | "failed";

/** A photo from the glasses. Only where it is on the phone, never the picture itself. */
export type PhotoTranscriptEntry = {
  id: string;
  kind: "photo";
  uri: string;
  width: number;
  height: number;
  at: number;
  status: PhotoEntryStatus;
  /** The live voice that saw it, or null: nobody has, or the voice can't see. */
  shownTo: string | null;
  /** The agents it was sent to, by name. */
  sentTo: readonly string[];
};

export type TranscriptEntry =
  | { id: string; kind: "you" | "agent"; text: string; at: number }
  | { id: string; kind: "tool"; label: string; done: boolean; at: number }
  | PhotoTranscriptEntry;

export type Transcript = readonly TranscriptEntry[];

/** A very long call drops its oldest lines. */
export const MAX_ENTRIES = 300;
/** Photos one conversation keeps. */
export const MAX_PHOTOS = 12;

let discard: ((uri: string) => void) | null = null;

/** Says how a photo's temporary file is deleted, once the transcript has let go of it. */
export function discardPhotosWith(fn: ((uri: string) => void) | null): void {
  discard = fn;
}

/** Deletes the files of photos that left the transcript. One an agent was sent may still be on show in its chat. */
export function forgetPhotos(gone: readonly TranscriptEntry[], still: Transcript = []): void {
  for (const e of gone) {
    if (e.kind !== "photo" || e.sentTo.length || still.some((x) => x.kind === "photo" && x.uri === e.uri)) continue;
    try {
      discard?.(e.uri);
    } catch {
      // Already gone, or in use: iOS clears its temporary folder itself.
    }
  }
}

function kept(t: Transcript): Transcript {
  if (t.length <= MAX_ENTRIES) return t;
  const next = t.slice(-MAX_ENTRIES);
  forgetPhotos(t.slice(0, -MAX_ENTRIES), next);
  return next;
}

const STAGE_WORDS =
  "(?:smil(?:es?|ing)|wav(?:es?|ing)|spin(?:s|ning)?|danc(?:es?|ing)|nod(?:s|ding)?|bow(?:s|ing)?|shrug(?:s|ging)?|think(?:s|ing)?|celebrat(?:es?|ing)|laugh(?:s|ing)?|chuckl(?:es?|ing)|giggl(?:es?|ing)|sigh(?:s|ing)?|wink(?:s|ing)?|grin(?:s|ning)?|clap(?:s|ping)?|cheer(?:s|ing)?|gestur(?:es?|ing)|blush(?:es?|ing)|beam(?:s|ing)?|warmly|softly|playfully|happily|gently)";
const STAGE_PAREN = new RegExp(`\\s*[(\\[]\\s*${STAGE_WORDS}(?:\\s+(?:warmly|softly|playfully|happily|gently|back|at\\s+you|right\\s+now))?\\s*[)\\]]`, "gi");
const STAGE_STAR = new RegExp(`\\s*\\*\\s*${STAGE_WORDS}(?:\\s+[a-z]+){0,3}\\s*\\*`, "gi");

/** Removes leaked stage-direction tags like `(Smiling)` or `*waves*` without touching real parenthetical info. */
export function cleanStageDirections(text: string): string {
  return text
    .replace(STAGE_PAREN, "")
    .replace(STAGE_STAR, "")
    .replace(/\s+([.,!?;:])/g, "$1")
    .replace(/ {2,}/g, " ")
    .trim();
}

/**
 * Adds a line, or rewrites the one with the same id: Apple's recogniser sends
 * a phrase again and again while it's being said.
 *
 * `since` is when the person stopped talking. A live call's words for them can
 * arrive after the reply has started, and still belong above it.
 */
export function putLine(t: Transcript, line: { id: string; kind: "you" | "agent"; text: string; at: number }, since?: number): Transcript {
  const text = (line.kind === "agent" ? cleanStageDirections(line.text) : line.text).trim();
  if (!text) return t;
  const i = t.findIndex((e) => e.id === line.id);
  if (i >= 0) {
    const was = t[i];
    if (was.kind === "tool" || was.kind === "photo" || was.text === text) return t;
    return t.map((e, n) => (n === i ? { ...was, text } : e));
  }
  const entry: TranscriptEntry = { ...line, text };
  const before = since === undefined ? -1 : t.findIndex((e) => e.at >= since);
  return kept(before < 0 ? [...t, entry] : [...t.slice(0, before), entry, ...t.slice(before)]);
}

export const putTool = (t: Transcript, id: string, label: string, at: number): Transcript => kept([...t, { id, kind: "tool", label, done: false, at }]);

/** Every tool that was running has finished. */
export const finishTools = (t: Transcript): Transcript =>
  t.some((e) => e.kind === "tool" && !e.done) ? t.map((e) => (e.kind === "tool" && !e.done ? { ...e, done: true } : e)) : t;

/** Adds a photo, or replaces the one with its id. Past `MAX_PHOTOS` the oldest one goes. */
export function putPhoto(t: Transcript, entry: PhotoTranscriptEntry): Transcript {
  if (t.some((e) => e.id === entry.id)) return t.map((e) => (e.id === entry.id ? entry : e));
  let next: Transcript = [...t, entry];
  const photos: TranscriptEntry[] = next.filter((e) => e.kind === "photo");
  if (photos.length > MAX_PHOTOS) {
    const gone = photos.slice(0, photos.length - MAX_PHOTOS);
    next = next.filter((e) => !gone.includes(e));
    forgetPhotos(gone, next);
  }
  return kept(next);
}

/** Changes what's known about a photo. The same transcript when there's no such photo, or nothing changed. */
export function updatePhoto(t: Transcript, id: string, patch: Partial<Omit<PhotoTranscriptEntry, "id" | "kind">>): Transcript {
  const was = t.find((e): e is PhotoTranscriptEntry => e.kind === "photo" && e.id === id);
  if (!was || (Object.keys(patch) as Array<keyof typeof patch>).every((k) => was[k] === patch[k])) return t;
  return t.map((e) => (e === was ? { ...was, ...patch } : e));
}

export type SpokenEntry = Extract<TranscriptEntry, { text: string }>;

/** The last thing anyone said, for the subtitles. */
export function latestLine(t: Transcript): SpokenEntry | null {
  for (let i = t.length - 1; i >= 0; i--) {
    const e = t[i];
    if (e.kind === "you" || e.kind === "agent") return e;
  }
  return null;
}

/** About three lines of subtitles on a phone. */
export const SUBTITLE_MAX = 110;
/** How long a letter of speech takes, roughly. */
const LETTER_MS = 62;
const PAGE_MIN_MS = 1_200;

/** What's said, a few lines at a time: whole sentences where they fit, whole words where they don't. */
export function subtitlePages(text: string, max = SUBTITLE_MAX): string[] {
  const pages: string[] = [];
  let page = "";
  const put = (piece: string) => {
    if (page && page.length + 1 + piece.length > max) {
      pages.push(page);
      page = "";
    }
    page = page ? `${page} ${piece}` : piece;
  };
  for (const sentence of text.trim().split(/(?<=[.!?…])\s+/)) {
    if (sentence.length <= max) put(sentence);
    else for (const word of sentence.split(/\s+/)) put(word);
  }
  if (page) pages.push(page);
  return pages;
}

/**
 * The words to show this long after the line came in. A reply's words arrive
 * all at once while it's still talking, so they're turned at about the pace of
 * speech. Your own words show their end, where you are. `next` is when to turn.
 */
export function subtitleAt(line: Pick<SpokenEntry, "kind" | "text">, elapsed: number): { text: string; next: number | null } {
  const pages = subtitlePages(line.text);
  if (line.kind === "agent") {
    let end = 0;
    for (const text of pages.slice(0, -1)) {
      end += Math.max(PAGE_MIN_MS, text.length * LETTER_MS);
      if (elapsed < end) return { text, next: end - elapsed };
    }
  }
  return { text: pages.at(-1) ?? "", next: null };
}

/** The floating orb, a sheet over the lower half of the app, or the whole screen. */
export type Detent = "orb" | "half" | "full";

export const raised = (d: Detent): Detent => (d === "orb" ? "half" : "full");
export const lowered = (d: Detent): Detent => (d === "full" ? "half" : "orb");

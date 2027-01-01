/**
 * Tells when someone keeps asking for the same thing, so Feynest can offer to
 * make it a schedule. Pure: what's kept on disk is up to electron/repeat-offers.ts.
 */

export const REPEATS_NEEDED = 3;
/** Older asks don't count towards an offer. */
export const REPEAT_WINDOW_DAYS = 60;

export interface RepeatOffer {
  /** Names the request without its words. */
  key: string;
  times: number;
}

/** Said to an agent, not asked of it: these add nothing to what a request is. */
const FILLER = new Set(
  "a an the please pls hey hi hello ok okay thanks thank you can could would will just now today tonight tomorrow again me my for us our i want need to this morning afternoon evening".split(" "),
);
/** A message of nothing but these answers the agent, it doesn't ask for work. */
const REPLY = new Set(
  "yes yep yeah no nope sure go ahead continue carry on keep going proceed do it that them all next done good great perfect nice looks fine right correct start begin resume retry try stop wait fix both first second one two option sounds lgtm approved approve agreed".split(" "),
);
const DATES =
  /\b\d{4}-\d{1,2}-\d{1,2}\b|\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b|\b(?:\d{1,2}(?:st|nd|rd|th)?\s+)?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?\b|\b(?:mon|tues|wednes|thurs|fri|satur|sun)day\b|\b\d{1,2}(?::\d{2})?\s?(?:am|pm)\b/g;
/** How Feynest opens what it writes itself, should someone paste one. */
const FROM_FEYNEST = /^\s*(?:\[from |\[feynest|feynest |task t-\d+)/i;

/**
 * The request without its manners, dates and punctuation, so near-identical
 * ones come out the same. Null when it isn't something to put on a schedule:
 * a short reply, a slash command, or a message Feynest wrote.
 */
export function requestShape(text: string): string | null {
  const raw = text.normalize("NFKC").trim();
  if (!raw || raw.startsWith("/") || FROM_FEYNEST.test(raw)) return null;
  const words = raw.toLowerCase().replace(DATES, " ").replace(/['’]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter((w) => w && !FILLER.has(w));
  if (words.length === 0 || words.every((w) => REPLY.has(w))) return null;
  const shape = words.join(" ");
  // Languages written without spaces come as one long word.
  const long = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u.test(shape) ? shape.length >= 6 : words.length >= 2 && shape.length >= 8;
  return long ? shape : null;
}

/** The person's own day, as YYYY-MM-DD. */
export const localDay = (at: Date): string =>
  `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;

export interface RepeatCount {
  times: number;
  /** The days it was asked on, each once. */
  days: readonly string[];
}

export const isRepeat = ({ times, days }: RepeatCount): boolean => times >= REPEATS_NEEDED && days.length >= REPEATS_NEEDED;

/** A schedule's name from the request it repeats. */
export function titleFromRequest(text: string): string {
  const line = text.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  if (line.length <= 60) return line;
  const cut = line.slice(0, 60);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 30)).trimEnd()}…`;
}

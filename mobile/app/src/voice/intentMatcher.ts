/**
 * What a short spoken phrase means, in the context it was said in. Pure (no
 * React Native), tested in tests/mobile-glasses-voice.test.ts.
 *
 * Strict on purpose. A phrase counts only when, after filler words like
 * "please" and "okay" are dropped, all of it is a command or names an option.
 * "Confirm" or "option two" counts. Someone nearby saying "two coffees,
 * please" does not. Anything else is `unmatched` and is never sent as an
 * answer or treated as a confirmation; the session asks again instead.
 *
 * Glasses mode, Phase 1: docs/architecture/meta-glasses-mode-plan.md §4.3.
 */

export interface OptionLike {
  label: string;
  recommended?: boolean;
}

export type MatchContext =
  /** A permission is open: only "confirm" allows. */
  | { kind: "approval" }
  /** A question with options to pick from. */
  | { kind: "options"; options: readonly OptionLike[]; multiSelect: boolean }
  /** A question that wants words (options: null), or a secret one. */
  | { kind: "free_text" }
  /** A read-back is waiting: "send", "cancel", or a correction. */
  | { kind: "readback" }
  /** "Want to go through them?" */
  | { kind: "offer" }
  /** Nothing open: a question about what's going on, or a control word. */
  | { kind: "idle" };

export type Intent =
  | { kind: "confirm" }
  | { kind: "deny" }
  | { kind: "cancel" }
  | { kind: "yes" }
  | { kind: "no" }
  /** Zero-based option indexes, in the order said; never empty. */
  | { kind: "options"; indexes: number[] }
  | { kind: "skip" }
  | { kind: "more" }
  | { kind: "repeat" }
  | { kind: "stop" }
  | { kind: "wait" }
  | { kind: "status" }
  /** "What's running?" across every workdesk. */
  | { kind: "running" }
  /** "What's waiting?" across every workdesk. */
  | { kind: "waiting" }
  | { kind: "send" }
  | { kind: "done" }
  /** Take a photo with the glasses, or use the last one (`again`). `to`: who it's for, as said. `ask`: what they should do with it. */
  | { kind: "look"; to: string | null; ask: string | null; again: boolean }
  /** Free text: an answer to a question, or something said with nothing open. */
  | { kind: "text"; text: string }
  | { kind: "unmatched"; transcript: string };

/** Dropped before matching: they carry no meaning in a command. */
const FILLER = new Set([
  "please", "ok", "okay", "um", "uh", "uhm", "erm", "hmm", "so", "just", "oh", "well", "alright", "right",
  "the", "a", "an", "one", "go", "with", "pick", "choose", "select", "take", "lets", "let's", "i", "say", "want", "id", "i'd", "like", "do", "it",
]);

/** Fillers that are also numbers or words that matter in some contexts; kept out of FILLER. */
const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, to: 2, too: 2, three: 3, four: 4, for: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
  "1st": 1, "2nd": 2, "3rd": 3, "4th": 4, "5th": 5,
};

/** Lowercase words, punctuation gone, curly quotes straightened. */
export function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[’`]/g, "'")
    .replace(/[^a-z0-9' ]+/g, " ")
    .split(/\s+/)
    .map((w) => w.replace(/^'+|'+$/g, ""))
    .filter(Boolean);
}

function phrase(ws: string[]): string {
  return ws.join(" ");
}

function withoutFiller(ws: string[]): string[] {
  return ws.filter((w) => !FILLER.has(w));
}

// Whole-phrase tables, matched after filler is dropped.
const STOP = new Set(["stop", "shut up", "quiet", "be quiet", "silence", "enough"]);
const WAIT = new Set(["wait", "hold on", "hang on", "pause", "wait wait", "hold"]);
const REPEAT = new Set(["repeat", "repeat that", "again", "say again", "say that again", "come again", "what", "pardon", "sorry"]);
const MORE = new Set(["more", "tell me more", "go on", "continue", "keep going", "and", "rest", "rest of it", "next"]);
const STATUS = new Set([
  "what's doing", "whats doing", "what is doing", "what's happening", "whats happening", "what is happening",
  "status", "how's going", "hows going", "how is going", "where is", "where's", "progress", "what's up", "whats up",
  "what are you doing", "what you doing", "what's going on", "whats going on",
]);
const RUNNING = new Set([
  "what's running", "whats running", "what is running", "what's working", "what is working", "who's working", "whos working", "who is working",
  "who's running", "anything running", "is anything running", "anyone working", "is anyone working", "what's everyone doing", "what is everyone doing",
]);
const WAITING = new Set([
  "what's waiting", "whats waiting", "what is waiting", "who's waiting", "whos waiting", "who is waiting", "anything waiting", "is anything waiting",
  "what needs me", "who needs me", "anyone need me", "does anyone need me", "anything need me", "does anything need me", "what needs my attention", "any questions",
]);
const GO_THROUGH = new Set(["go through them", "through them", "go through", "read them", "read them out", "answer them", "first", "first one", "start"]);
const SEND = new Set(["send", "send it", "send that", "yes send", "send now"]);
const DONE = new Set(["that's all", "thats all", "that is all", "done", "i'm done", "im done", "that's it", "thats it", "nothing else", "bye", "goodbye", "end", "end call"]);
const CONFIRM = new Set(["confirm", "i confirm", "confirmed", "confirm it", "confirm allow"]);
const DENY = new Set(["deny", "denied", "don't allow", "dont allow", "do not allow", "reject", "refuse", "block", "deny it"]);
const CANCEL = new Set(["cancel", "cancel that", "never mind", "nevermind", "forget it", "scratch that", "abort"]);
const YES = new Set(["yes", "yeah", "yep", "yup", "sure", "correct", "allow", "go ahead", "ahead", "approve", "do that", "sounds good", "yes please", "recommended"]);
const NO = new Set(["no", "nope", "nah", "no thanks", "don't", "dont", "not that"]);
const SKIP = new Set(["skip", "skip it", "skip this", "skip that", "pass", "next question", "no answer"]);
const ALL = new Set(["all", "all of them", "everything", "every one", "all them", "both"]);

// "This", or "this whiteboard", but not "this message": that's words, not something to photograph.
const SEEN = String.raw`(?:this|these)(?: (?!(?:message|note|text|reply|answer|link|file|task|thread|chat|to|and)\b)[\w-]+){0,2}`;
const VIEW = String.raw`(?:${SEEN}|what i(?:'m| am) (?:looking at|seeing)|what i see|my view)`;
const PHOTO = String.raw`(?:photo|picture|pic|snapshot|shot|image)`;
const GIVE = "(?:send|show|share)";
const OPENING = /^(?:(?:please|ok|okay|hey|so|can you|could you|now)[, ]+)+/i;
const looks = (pattern: string) => new RegExp(`^${pattern}$`, "i");
const SEND_LAST = looks(`${GIVE} (?:that|this|the|the last|my last|that last) ${PHOTO} (?:to|with) (?<to>.+)`);
const SEND_VIEW = looks(`${GIVE} ${VIEW} (?:to|with) (?<to>.+)`);
const LOOK_AND_SEND = looks(`(?:take a look at|look at|read|see) ${VIEW},? (?:and |then )*${GIVE} it (?:to|with) (?<to>.+)`);
const TAKE = looks(`(?:take|snap|grab) (?:a |another )?${PHOTO} (?:with|through|from|using) (?:my |the )?glasses(?:,? (?:and |then )*${GIVE} it (?:to|with) (?<to>.+))?`);
const LOOK = looks(`(?:(?:take a look at|look at|read|see) ${VIEW}|what am i (?:looking at|seeing)|what(?:'s| is) this|look through my glasses)`);

/** "Show this to Claude and fix it" → a photo for Claude, with "Fix it". Null when it isn't about looking. */
function lookOf(said: string): Extract<Intent, { kind: "look" }> | null {
  const text = said.replace(/[’`]/g, "'").replace(/\s+/g, " ").trim().replace(OPENING, "").replace(/[ .!?]+(?:please)?[ .!?]*$/i, "").replace(/,? please$/i, "");
  const last = SEND_LAST.exec(text);
  const hit = last ?? LOOK_AND_SEND.exec(text) ?? SEND_VIEW.exec(text) ?? TAKE.exec(text) ?? LOOK.exec(text);
  if (!hit) return null;
  const whole = hit.groups?.to;
  if (!whole) return { kind: "look", to: null, ask: null, again: false };
  const [, to, ask] = /^(.+?)(?:(?:,| and| then)+ (.+))?$/i.exec(whole)!;
  return { kind: "look", to, ask: ask ? ask[0].toUpperCase() + ask.slice(1) : null, again: !!last };
}

/** The words after filler, as a phrase, plus a version that keeps "the"/"one" for ordinals. */
function normalForms(transcript: string): { raw: string[]; core: string } {
  const raw = words(transcript);
  return { raw, core: phrase(withoutFiller(raw)) };
}

/** Whether the phrase, with or without its filler, is one of `set`. */
function said(set: ReadonlySet<string>, core: string, rawPhrase: string): boolean {
  return set.has(core) || set.has(rawPhrase);
}

function controlOf(core: string, rawPhrase: string): Intent | null {
  // The status question keeps its own fillers ("what's it doing"), so it checks the raw phrase first.
  const statusRaw = rawPhrase.replace(/\b(it|the agent|he|she|they|you|that|this)\b/g, "").replace(/\s+/g, " ").trim();
  if (STATUS.has(statusRaw) || said(STATUS, core, rawPhrase)) return { kind: "status" };
  // "what's running right now", "what's waiting for me"
  const plain = rawPhrase.replace(/ (?:right now|now|at the moment|today)$/, "").replace(/ (?:for|on) me$/, "");
  if (RUNNING.has(plain)) return { kind: "running" };
  if (WAITING.has(plain)) return { kind: "waiting" };
  if (said(STOP, core, rawPhrase)) return { kind: "stop" };
  if (said(WAIT, core, rawPhrase)) return { kind: "wait" };
  if (said(REPEAT, core, rawPhrase)) return { kind: "repeat" };
  if (said(MORE, core, rawPhrase)) return { kind: "more" };
  if (said(DONE, core, rawPhrase)) return { kind: "done" };
  return null;
}

/** "option 2", "number two", "the second one", "2", "two" → 1-based number. */
function optionNumber(ws: string[]): number | null {
  const marked = ws.some((w) => w === "option" || w === "number" || w === "choice");
  const tokens = ws.filter((w) => !FILLER.has(w) && w !== "option" && w !== "number" && w !== "choice");
  // "one" is filler ("the second one"), so it's a number only when it stands alone or after "option".
  if (!tokens.length) return ws.includes("one") && (marked || ws.length === 1) ? 1 : null;
  if (tokens.length !== 1) return null;
  const t = tokens[0];
  if (/^\d{1,2}$/.test(t)) return Number(t);
  const n = NUMBER_WORDS[t];
  // "to"/"too"/"for" alone are too common in speech to be numbers without "option"/"number".
  if (n !== undefined && (t === "to" || t === "too" || t === "for") && !marked) return null;
  return n ?? null;
}

function labelWords(label: string): string[] {
  return withoutFiller(words(label));
}

/**
 * Which option a part of a phrase names, or null. Exact label first; then a
 * phrase whose words all belong to exactly one label ("staging" for "Deploy
 * to staging"); then a number.
 */
function optionIndex(part: string, options: readonly OptionLike[]): number | null {
  const raw = words(part);
  const core = withoutFiller(raw);
  if (!core.length && !raw.length) return null;
  const spoken = phrase(core);
  const labels = options.map((o) => labelWords(o.label));
  const exact = labels.findIndex((l) => phrase(l) === spoken && spoken.length > 0);
  if (exact >= 0) return exact;

  const n = optionNumber(raw);
  // A number names an option only when no label is literally that word.
  if (n !== null && n >= 1 && n <= options.length) return n - 1;

  if (core.length) {
    const holders = labels
      .map((l, i) => ({ i, l }))
      .filter(({ l }) => core.length <= l.length && core.every((w) => l.includes(w)));
    if (holders.length === 1) return holders[0].i;
  }
  return null;
}

/** "lint and tests", "one, three", "option 1 and option 3" → parts. */
function partsOf(transcript: string): string[] {
  return transcript
    .toLowerCase()
    .split(/\s*(?:,|&|\+|\band\b|\bplus\b|\balso\b)\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
}

function matchOptions(transcript: string, ctx: Extract<MatchContext, { kind: "options" }>, core: string, rawPhrase: string): Intent | null {
  const { options, multiSelect } = ctx;
  if (!options.length) return null;
  const whole = optionIndex(transcript, options);
  if (whole !== null) return { kind: "options", indexes: [whole] };

  if (said(YES, core, rawPhrase)) {
    const rec = options.findIndex((o) => o.recommended);
    // "Yes" picks the recommended option; with none, it means nothing on its own.
    return rec >= 0 ? { kind: "options", indexes: [rec] } : { kind: "yes" };
  }
  if (multiSelect) {
    if (said(ALL, core, rawPhrase)) return { kind: "options", indexes: options.map((_, i) => i) };
    const parts = partsOf(transcript);
    if (parts.length > 1) {
      const picked: number[] = [];
      for (const p of parts) {
        const i = optionIndex(p, options);
        if (i === null) return null; // one part we can't place spoils the whole phrase
        if (!picked.includes(i)) picked.push(i);
      }
      return { kind: "options", indexes: picked };
    }
  }
  if (said(NO, core, rawPhrase)) return { kind: "no" };
  return null;
}

/**
 * What `transcript` means in `ctx`. Never guesses: if it isn't clearly a
 * command or an option, it's `unmatched`.
 */
export function matchIntent(transcript: string, ctx: MatchContext): Intent {
  const text = transcript.trim();
  const { raw, core } = normalForms(text);
  if (!raw.length) return { kind: "unmatched", transcript };
  const rawPhrase = phrase(raw);

  const control = controlOf(core, rawPhrase);
  if (control) return control;

  switch (ctx.kind) {
    case "approval": {
      if (said(CONFIRM, core, rawPhrase)) return { kind: "confirm" };
      if (said(DENY, core, rawPhrase) || said(NO, core, rawPhrase)) return { kind: "deny" };
      if (said(CANCEL, core, rawPhrase)) return { kind: "cancel" };
      if (said(YES, core, rawPhrase)) return { kind: "yes" }; // not an allow: the session asks for "confirm"
      return { kind: "unmatched", transcript };
    }
    case "options": {
      if (said(SKIP, core, rawPhrase)) return { kind: "skip" };
      if (said(CANCEL, core, rawPhrase)) return { kind: "cancel" };
      if (said(CONFIRM, core, rawPhrase)) return { kind: "confirm" };
      return matchOptions(text, ctx, core, rawPhrase) ?? { kind: "unmatched", transcript };
    }
    case "free_text": {
      if (said(SKIP, core, rawPhrase)) return { kind: "skip" };
      if (said(CANCEL, core, rawPhrase)) return { kind: "cancel" };
      return { kind: "text", text };
    }
    case "readback": {
      if (said(SEND, core, rawPhrase) || said(YES, core, rawPhrase) || said(CONFIRM, core, rawPhrase)) return { kind: "send" };
      if (said(CANCEL, core, rawPhrase) || said(NO, core, rawPhrase) || said(DENY, core, rawPhrase)) return { kind: "cancel" };
      // Anything else is a correction: the new words replace the read-back.
      return { kind: "text", text };
    }
    case "offer": {
      if (said(YES, core, rawPhrase) || said(GO_THROUGH, core, rawPhrase)) return { kind: "yes" };
      if (said(NO, core, rawPhrase) || said(CANCEL, core, rawPhrase)) return { kind: "no" };
      return lookOf(text) ?? { kind: "text", text };
    }
    case "idle": {
      if (said(CANCEL, core, rawPhrase)) return { kind: "cancel" };
      if (said(SEND, core, rawPhrase)) return { kind: "send" };
      return lookOf(text) ?? { kind: "text", text };
    }
  }
}

/** Words that guard a confirmation: the echo guard lets these through while the phone talks. */
export function isBargeIn(transcript: string): boolean {
  const raw = words(transcript);
  const core = phrase(withoutFiller(raw));
  const rawPhrase = phrase(raw);
  return said(STOP, core, rawPhrase) || said(WAIT, core, rawPhrase);
}

/**
 * Phrases to bias the recogniser toward in this context (iOS caps these at
 * 100). Options' labels come first, since they're the least predictable.
 */
export function contextualStrings(ctx: MatchContext): string[] {
  const base = ["stop", "wait", "hold on", "repeat", "more", "status", "what's running", "what's waiting", "what's it doing", "that's all"];
  const list: string[] = [];
  switch (ctx.kind) {
    case "approval":
      list.push("confirm", "deny", "cancel");
      break;
    case "options":
      ctx.options.forEach((o, i) => list.push(o.label, `option ${i + 1}`));
      list.push("skip", "yes", "no");
      if (ctx.multiSelect) list.push("all of them", "and");
      break;
    case "free_text":
      list.push("skip", "cancel");
      break;
    case "readback":
      list.push("send", "cancel");
      break;
    case "offer":
      list.push("yes", "no");
      break;
    case "idle":
      list.push("look at this", "what am I looking at", "take a photo with my glasses", "show this to Claude", "show this to Codex", "show this to my manager", "send that photo to");
      break;
  }
  const out: string[] = [];
  for (const s of [...list, ...base]) {
    const t = s.trim().slice(0, 60);
    if (t && !out.includes(t)) out.push(t);
  }
  return out.slice(0, 100);
}

import type { MemoryDraft, MemoryNote, MemoryScope } from "./memory.js";

/**
 * Write-time supersession: an agent saves a correction with `remember` but
 * doesn't say which note it corrects (`replaces`), so the old note and the
 * new one would both stay live and both be served. This guesses the note it
 * replaces, in the same scope only, and says how sure it is:
 *
 * - `replace`: link them (the old note is kept, outdated, and can be put
 *   back). It takes two of three signals, one of them a sign of change:
 *   the new note contradicts something the old one asserts ("never edit
 *   CHANGELOG.md" against "add a line to CHANGELOG.md"), the names share most
 *   of their words, the new note covers most of what the old one says.
 * - `suggest`: same subject, but not clearly a change. Nothing is linked;
 *   the agent is told it may replace that note and can pass `replaces`.
 *
 * It never guesses across scopes (it only sees one scope's notes), from or
 * onto a note shaped by web content, or onto the person's own notes (`you`
 * scope: suggestions only, the person decides), and when two notes are
 * equally likely it links neither.
 */

export interface ReplacementCandidate {
  name: string;
  description: string;
  /** high: linked; medium: only suggested. */
  confidence: "high" | "medium";
  /** Why, in a few words each. */
  why: string[];
}

export interface ReplacementGuess {
  /** The note to mark outdated, when sure enough. */
  replace: ReplacementCandidate | null;
  /** Notes it may replace, when not sure enough to link. */
  suggest: ReplacementCandidate[];
}

const NONE: ReplacementGuess = { replace: null, suggest: [] };

/** Words that say nothing about a note's subject. */
const STOP = new Set(
  (
    "a an the and or but if then so of to in on at by for with from into onto as is are was were be been being it its this that these those " +
    "there here we you they i he she me us our your their my do does did done doing have has had having can could should would will shall may might must " +
    "not no never dont don't doesnt didnt isnt arent wont cant only also just very too more most less much many some any all each every both either " +
    "neither such own same other another than when where which who whom what why how about above below over under again further once up down out off " +
    "use used uses using make makes made keep kept get gets got go goes went put puts set sets run runs ran need needs needed want wants " +
    "always now today yet still ever already instead rather anymore longer note notes thing things way ways time times one two first last new old " +
    "via per like etc e g ie eg please ok yes"
  ).split(/\s+/),
);

/** A word or a path-like token (`CHANGELOG.md`, `docs/changes`, `port 3000`). */
const TOKEN = /[a-z0-9][a-z0-9._/-]*[a-z0-9]|[a-z0-9]/g;

function stem(word: string): string {
  if (/[./]/.test(word) || /\d/.test(word)) return word;
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (word.length > 5 && word.endsWith("ing")) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith("ed")) return word.slice(0, -2);
  if (word.length > 4 && word.endsWith("es") && !word.endsWith("ses")) return word.slice(0, -1);
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

function tokens(text: string): string[] {
  return (text.toLowerCase().replace(/[’']/g, "").match(TOKEN) ?? []).map((t) => t.replace(/^[./-]+|[./-]+$/g, ""));
}

/** The words that carry meaning, stemmed; path-like tokens also give their parts. */
function terms(text: string): Set<string> {
  const out = new Set<string>();
  for (const t of tokens(text)) {
    if (!t || STOP.has(t)) continue;
    out.add(stem(t));
    if (/[./_-]/.test(t)) for (const part of t.split(/[./_-]+/)) if (part.length > 2 && !STOP.has(part)) out.add(stem(part));
  }
  return out;
}

/** A name's words: `changelog-via-docs-changes` → changelog, doc, change. */
function nameTerms(name: string): Set<string> {
  return new Set(name.split("-").filter((w) => w.length > 1 && !STOP.has(w)).map(stem));
}

/** Words after which what follows is denied: "never edit X", "not X", "instead of X". */
const NEGATE_BEFORE =
  /\b(never|not|no longer|no more|don'?t|do not|doesn'?t|does not|shouldn'?t|should not|mustn'?t|must not|stop|avoid|instead of|rather than|nor)\b/g;
/** Words before which what came is denied: "X is wrong", "X is outdated". */
const NEGATE_AFTER = /\b(?:is|are|was|were)\s+(?:wrong|outdated|obsolete|stale|deprecated|incorrect|retired|no longer (?:true|used|right|correct))\b/g;
/** A note that reads as a change of mind. */
const CHANGE_WORDING =
  /\b(correct(?:ed|ion|s)?|wrong|instead|no longer|not any ?more|any ?more|actually|changed?|replac(?:es|ed|ing)|outdated|mistaken|used to|from now on|switch(?:ed)? to|moved to|now (?:we|it|they|the|use|go))\b/;

const WINDOW_AFTER = 6;
const WINDOW_BEFORE = 4;

/** Split into sentences, so a denial doesn't reach across one. */
function sentences(text: string): string[] {
  return text.toLowerCase().replace(/[’']/g, "'").split(/(?<=[.!?;:])\s+|\n+/).filter((s) => s.trim());
}

/** The terms a text denies, each in a short window around a denial. */
function denied(text: string): Set<string> {
  const out = new Set<string>();
  for (const sentence of sentences(text)) {
    for (const m of sentence.matchAll(NEGATE_BEFORE)) {
      const after = tokens(sentence.slice(m.index! + m[0].length)).slice(0, WINDOW_AFTER);
      for (const t of after) addTerm(out, t);
    }
    for (const m of sentence.matchAll(NEGATE_AFTER)) {
      const before = tokens(sentence.slice(0, m.index!)).slice(-WINDOW_BEFORE);
      for (const t of before) addTerm(out, t);
    }
  }
  return out;
}

function addTerm(into: Set<string>, t: string): void {
  if (!t || STOP.has(t)) return;
  into.add(stem(t));
}

/** What a note asserts: its terms, less those it itself denies. */
function asserted(note: Pick<MemoryNote, "description" | "body">): Set<string> {
  const text = `${note.description}\n${note.body}`;
  const all = terms(text);
  const no = denied(text);
  // Only whole tokens are denied, so a path keeps its parts unless they were denied too.
  return new Set([...all].filter((t) => !no.has(t)));
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/** How much of the old note's content the new one covers. */
function coverage(old: Set<string>, now: Set<string>): number {
  if (old.size === 0) return 0;
  let hit = 0;
  for (const x of old) if (now.has(x)) hit++;
  return hit / old.size;
}

const NAME_SAME = 0.5;
const COVER_SAME = 0.4;

/**
 * The note in `existing` (one scope's notes) that `draft` most likely
 * replaces. Only for a new note written by an agent without `replaces`.
 */
export function guessReplacement(existing: readonly MemoryNote[], scope: MemoryScope, draft: MemoryDraft): ReplacementGuess {
  if (draft.replaces) return NONE;
  if (draft.tainted) return NONE;
  if (draft.kind === "procedure" || draft.kind === "handover" || draft.kind === "event") return NONE;
  const name = draft.name;
  const newText = `${draft.description}\n${draft.body}`;
  const newTerms = terms(`${name.replace(/-/g, " ")}\n${newText}`);
  const newName = nameTerms(name);
  const newDenies = denied(newText);
  const changeWording = CHANGE_WORDING.test(newText.toLowerCase());

  const scored: Array<ReplacementCandidate & { sure: boolean; score: number }> = [];
  for (const old of existing) {
    if (old.name === name || old.scope !== scope) continue;
    if (old.status !== "active" && old.status !== "recheck") continue;
    if (old.tainted || old.native) continue;
    if (old.kind === "procedure" || old.kind === "handover" || old.kind === "event") continue;

    const oldAsserts = asserted(old);
    const oldName = nameTerms(old.name);
    const nameSim = jaccard(oldName, newName);
    const sharedName = [...oldName].some((w) => newName.has(w));
    const cover = coverage(oldAsserts, newTerms);
    // What the old note asserts and the new one denies.
    const contradicted = [...oldAsserts].filter((t) => newDenies.has(t));
    const contradicts = contradicted.length > 0;

    const why: string[] = [];
    if (contradicts) why.push(`it denies what "${old.name}" says (${contradicted.slice(0, 3).join(", ")})`);
    if (nameSim >= NAME_SAME) why.push(`similar name (${Math.round(nameSim * 100)}% of words shared)`);
    else if (sharedName) why.push(`names share "${[...oldName].filter((w) => newName.has(w)).join(", ")}"`);
    if (cover >= COVER_SAME) why.push(`covers ${Math.round(cover * 100)}% of what "${old.name}" says`);
    if (changeWording) why.push("reads as a correction");

    const strong = [contradicts, nameSim >= NAME_SAME, cover >= COVER_SAME].filter(Boolean).length;
    // Sure: a sign of change and two strong signals; or the same subject restated as a correction.
    const sure =
      (contradicts && strong >= 2) ||
      (changeWording && nameSim >= 0.6 && cover >= 0.5);
    const maybe =
      sure ||
      contradicts ||
      (changeWording && (sharedName || cover >= 0.34)) ||
      (nameSim >= NAME_SAME && cover >= COVER_SAME);
    if (!maybe) continue;
    const score = (sure ? 1 : 0) + (contradicts ? 0.4 : 0) + nameSim * 0.25 + cover * 0.25 + (changeWording ? 0.1 : 0);
    scored.push({ name: old.name, description: old.description, confidence: sure ? "high" : "medium", why, sure, score });
  }
  if (scored.length === 0) return NONE;
  scored.sort((a, b) => b.score - a.score);
  const sure = scored.filter((c) => c.sure);
  const strip = ({ sure: _s, score: _n, ...c }: ReplacementCandidate & { sure: boolean; score: number }): ReplacementCandidate => c;
  const unsure = (c: ReplacementCandidate) => ({ ...c, confidence: "medium" as const });
  // The person's own notes are theirs to retire; two equally likely notes is a guess.
  if (scope === "you" || sure.length !== 1) return { replace: null, suggest: scored.slice(0, 2).map(strip).map(unsure) };
  return { replace: strip(sure[0]), suggest: scored.filter((c) => c !== sure[0]).slice(0, 1).map(strip) };
}

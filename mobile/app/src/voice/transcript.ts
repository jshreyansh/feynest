/**
 * The conversation as Concierge shows it, and how much of the screen it takes.
 *
 * Pure (no React Native), tested in tests/mobile-glasses-voice.test.ts.
 */

export type TranscriptEntry =
  | { id: string; kind: "you" | "agent"; text: string; at: number }
  | { id: string; kind: "tool"; label: string; done: boolean; at: number };

export type Transcript = readonly TranscriptEntry[];

/** A very long call drops its oldest lines. */
export const MAX_ENTRIES = 300;
const kept = (t: Transcript): Transcript => (t.length > MAX_ENTRIES ? t.slice(-MAX_ENTRIES) : t);

/**
 * Adds a line, or rewrites the one with the same id: Apple's recogniser sends
 * a phrase again and again while it's being said.
 *
 * `since` is when the person stopped talking. A live call's words for them can
 * arrive after the reply has started, and still belong above it.
 */
export function putLine(t: Transcript, line: { id: string; kind: "you" | "agent"; text: string; at: number }, since?: number): Transcript {
  const text = line.text.trim();
  if (!text) return t;
  const i = t.findIndex((e) => e.id === line.id);
  if (i >= 0) {
    const was = t[i];
    if (was.kind === "tool" || was.text === text) return t;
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

/** The floating orb, a sheet over the lower half of the app, or the whole screen. */
export type Detent = "orb" | "half" | "full";

export const raised = (d: Detent): Detent => (d === "orb" ? "half" : "full");
export const lowered = (d: Detent): Detent => (d === "full" ? "half" : "orb");

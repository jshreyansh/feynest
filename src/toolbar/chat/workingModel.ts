import type { ChatTranscript } from "../../../shared/chat-transcript";

/**
 * The line at the foot of a chat while the agent works: a word for what it's
 * up to, and how long this turn has run. The word is picked once per turn,
 * from the message that started it, so it holds still while you read and
 * comes back the same after a restart.
 */

/** When this turn began: the message that started it (not one that only steered it). */
export function turnStartedAt(t: Pick<ChatTranscript, "messages" | "running">): number | null {
  if (!t.running) return null;
  for (let i = t.messages.length - 1; i >= 0; i--) {
    const m = t.messages[i];
    if (m.role !== "user" || m.steered) continue;
    const at = Date.parse(m.at);
    return Number.isFinite(at) ? at : null;
  }
  return null;
}

/** What starts the turn, to pick its word from: the message's id, or none. */
export function turnSeed(t: Pick<ChatTranscript, "messages">): string {
  for (let i = t.messages.length - 1; i >= 0; i--) {
    const m = t.messages[i];
    if (m.role === "user" && !m.steered) return m.id;
  }
  return "";
}

/** One of `words`, the same one every time for the same seed. */
export function workingWord(seed: string, words: readonly string[]): string {
  if (words.length === 0) return "";
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return words[(h >>> 0) % words.length];
}

/** 8s, 1m 05s, 1h 02m. */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

/** It stopped to ask you something: the line says so instead of a word. */
export function waitsOnYou(t: Pick<ChatTranscript, "approvals" | "questions">): boolean {
  return t.approvals.length > 0 || t.questions.some((q) => !q.afterTurn);
}

/** The `n`th playful word of a stretch: a new one each time, never the same twice running. */
export function playfulWord(seed: string, n: number, words: readonly string[]): string {
  const word = workingWord(`${seed}:${n}`, words);
  if (n === 0 || words.length < 2 || word !== playfulWord(seed, n - 1, words)) return word;
  return words[(words.indexOf(word) + 1) % words.length];
}

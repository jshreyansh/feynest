/** Consumption is separate from current context occupancy and account allowance. */
export interface ChatUsage {
  /** Stable native identity: repeated snapshots replace, never add. */
  id: string;
  source: "claude" | "codex" | "acp";
  scope: "main" | "session";
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  completeness: "complete" | "partial";
}
const object = (v: unknown): Record<string, unknown> => v && typeof v === "object" ? v as Record<string, unknown> : {};
export const tokenCount = (v: unknown): number | undefined => typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined;
export function claudeUsage(id: unknown, raw: unknown): ChatUsage | null {
  if (typeof id !== "string" || !id) return null;
  const u = object(raw);
  const input = tokenCount(u.input_tokens), output = tokenCount(u.output_tokens);
  if (input === undefined || output === undefined) return null;
  const cacheRead = tokenCount(u.cache_read_input_tokens), cacheWrite = tokenCount(u.cache_creation_input_tokens);
  return { id: `claude:${id}`, source: "claude", scope: "main", input: input + (cacheRead ?? 0) + (cacheWrite ?? 0), output,
    ...(cacheRead === undefined ? {} : { cacheRead }), ...(cacheWrite === undefined ? {} : { cacheWrite }),
    completeness: cacheRead === undefined || cacheWrite === undefined ? "partial" : "complete" };
}
export function codexUsage(id: string, raw: unknown): ChatUsage | null {
  const u = object(raw), input = tokenCount(u.inputTokens), output = tokenCount(u.outputTokens), cacheRead = tokenCount(u.cachedInputTokens);
  if (input === undefined || output === undefined) return null;
  // Codex inputTokens already includes cachedInputTokens.
  return { id: `codex:${id}`, source: "codex", scope: "session", input, output,
    ...(cacheRead === undefined ? {} : { cacheRead }), completeness: cacheRead === undefined ? "partial" : "complete" };
}
export function acpUsage(id: string, raw: unknown): ChatUsage | null {
  const u = object(raw), input = tokenCount(u.inputTokens), output = tokenCount(u.outputTokens);
  if (input === undefined || output === undefined) return null;
  const cacheRead = tokenCount(u.cachedReadTokens) ?? tokenCount(u.cacheReadTokens) ?? tokenCount(u.cachedInputTokens);
  const cacheWrite = tokenCount(u.cachedWriteTokens) ?? tokenCount(u.cacheWriteTokens);
  return {
    id: `acp:${id}`,
    source: "acp",
    scope: "main",
    input,
    output,
    ...(cacheRead === undefined ? {} : { cacheRead }),
    ...(cacheWrite === undefined ? {} : { cacheWrite }),
    completeness: cacheRead === undefined ? "partial" : "complete",
  };
}
export function totalChatUsage(readings: Record<string, ChatUsage>) {
  const values = Object.values(readings);
  return values.length ? values.reduce((a, u) => ({ input: a.input + u.input, output: a.output + u.output,
    cacheRead: a.cacheRead + (u.cacheRead ?? 0), cacheWrite: a.cacheWrite + (u.cacheWrite ?? 0),
    cacheKnown: a.cacheKnown && u.cacheRead !== undefined, partial: a.partial || u.completeness === "partial" }), { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheKnown: true, partial: false }) : null;
}

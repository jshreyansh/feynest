/** Shared policy; the driver performs the native operation. */
export interface ContextControls { compact: boolean }
export type CompactionStatus = "running" | "completed" | "failed" | "interrupted";
export interface Compaction { status: CompactionStatus; error?: string }
/** A suggestion, never an automatic model call: unknown occupancy cannot trigger one. */
export function suggestCompaction(context: { used: number; window: number | null } | null): boolean {
  return !!context && Number.isFinite(context.used) && context.used >= 200_000;
}
export function advertisedCompact(commands: unknown): boolean {
  return Array.isArray(commands) && commands.some((c) => c === "compact" || (!!c && typeof c === "object" && (c as { name?: unknown }).name === "compact"));
}

export interface ContextPolicy { mode: "suggest" | "auto"; threshold: number }
export const DEFAULT_CONTEXT_POLICY: ContextPolicy = { mode: "auto", threshold: 300_000 };
/** T-16: the workdesk manager's chat reads its context on every step of long sessions, so it compacts earlier. */
export const MANAGER_CONTEXT_POLICY: ContextPolicy = { mode: "auto", threshold: 150_000 };
export function contextPolicy(value: unknown): ContextPolicy | null {
  if (!value || typeof value !== "object") return null;
  const p = value as Partial<ContextPolicy>;
  return (p.mode === "suggest" || p.mode === "auto") && typeof p.threshold === "number" && Number.isInteger(p.threshold) && p.threshold >= 100_000 && p.threshold <= 1_000_000 ? { mode: p.mode, threshold: p.threshold } : null;
}

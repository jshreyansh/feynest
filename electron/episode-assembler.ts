import { maskSecrets } from "../shared/secret-mask";
import type { Episode, EpisodeInput } from "../shared/episodes";

/** Shared by capture and the older fixture-source adapter. A default capture
 * decision is not an explicit decision. Text can supply a correction candidate,
 * never a decision or an approval. Curator review still determines the lesson. */
export function episodeSignalKind(text: string, explicitIntent?: "decision" | "correction" | "observation"): "decision" | "correction" | "evidence" {
  if (explicitIntent === "decision" || explicitIntent === "correction") return explicitIntent;
  if (explicitIntent === "observation") return "evidence";
  return /\b(?:that's|that request|instead|wrong|don't|keep requests)\b/i.test(text) ? "correction" : "evidence";
}

/** No historical repository relationship can be inferred from different paths.
 * Retain folder/worktree metadata, but expose no curation evidence when unsure. */
export function episodeFolderVerified(folder: string | null, recordedPath: string | null | undefined): boolean {
  return !!folder && !!recordedPath && folder === recordedPath;
}

export function assembleEpisode(input: EpisodeInput, now = new Date()): Episode {
  if (!input.task && !input.chat) throw new Error("Episode needs a task try or bounded chat");
  if (input.chat && (!Number.isFinite(Date.parse(input.chat.from)) || !Number.isFinite(Date.parse(input.chat.to)) || Date.parse(input.chat.to) < Date.parse(input.chat.from))) throw new Error("Invalid chat bounds");
  const signals = input.signals.filter((s) => s.user);
  const items = (kind: "decision" | "correction") => signals.filter((s) => s.kind === kind).map(({ at, text, ref }) => ({ at, text: maskSecrets(text).slice(0, 4000), ref }));
  return {
    id: input.id, scope: { ...input.scope },
    ...(input.task ? { task: { ...input.task } } : {}), ...(input.chat ? { chat: { ...input.chat } } : {}),
    agents: input.agents.map((a) => ({ ...a })), outcome: input.outcome,
    corrections: items("correction"), decisions: items("decision"),
    checks: input.checks.map((c) => ({ ...c, line: maskSecrets(c.line) })),
    evidence: [...new Set([...input.evidence, ...input.signals.map((s) => s.ref), ...input.checks.map((c) => c.ref)])],
    gaps: [...new Set(input.gaps)], webTainted: input.webTainted,
    environment: input.environment ?? { repo: input.scope.folder, branch: null, tools: {} },
    assembled_at: now.toISOString(),
  };
}

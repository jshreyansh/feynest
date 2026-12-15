import type { PromptTargetNode } from "./node-prompt";
import { isLive, type ActivityJob, type LivenessView } from "../shared/agent-activity";

/**
 * Backs the close_node MCP tool: closing an agent-started terminal or browser
 * that is no longer needed, so a spawn → work → close loop doesn't only grow.
 * The workdesk manager can close any agent-started node; any other agent can
 * only close nodes it started itself.
 *
 * Kept out of api-server.ts, like node-prompt.ts, so the rules can be tested
 * without a window or a renderer.
 */

export type BusyState = "busy" | "idle" | "unknown";

/** The telemetry fields the busy check reads. */
export interface BusySnapshot extends LivenessView {
  task_status?: "running" | "idle" | "unknown";
  pty_alive: boolean;
  foreground_tool?: string;
}

/**
 * Whether a terminal is in the middle of something. An agent's comes from its
 * turn tracking. A shell has no turns, so it is busy while a command runs in
 * it. An agent Feynest can't track (Antigravity today, SHR-108) is unknown.
 * Work it left running in the background keeps it busy after its turn ends:
 * closing it would end that too.
 */
export function busyStateOf(
  terminalType: string | null | undefined,
  snapshot: BusySnapshot | null,
  runningJobs: readonly ActivityJob[] = [],
): BusyState {
  if (!snapshot) return "unknown";
  // It has no process left, in its terminal or its chat: nothing to lose.
  if (!isLive(snapshot)) return "idle";
  if (terminalType === "shell") return snapshot.foreground_tool ? "busy" : "idle";
  if (snapshot.task_status === "running" || runningJobs.length > 0) return "busy";
  if (snapshot.task_status === "idle") return "idle";
  return "unknown";
}

export interface NodeCloseDeps {
  findNode: (id: string) => Promise<PromptTargetNode | null>;
  /** May look at its processes first, so it's asked just before closing. */
  busyState: (node: PromptTargetNode) => BusyState | Promise<BusyState>;
  /** What it left running in the background, to say why it's busy. */
  runningJobs?: (node: PromptTargetNode) => readonly ActivityJob[];
  close: (input: {
    kind: "terminal" | "browser";
    id: string;
    reason?: string;
  }) => Promise<{ ok: boolean; reason?: string }>;
}

function fail(status: number, code: string, message: string): never {
  throw Object.assign(new Error(message), { status, code });
}

/** Why it's busy, when its turn is over but its background work isn't. */
function stillRunning(jobs: readonly ActivityJob[]): string {
  const shown = jobs.slice(0, 3).map((job) => `"${job.name}"`).join(", ");
  const more = jobs.length > 3 ? ` and ${jobs.length - 3} more` : "";
  return ` It has work running in the background: ${shown}${more}.`;
}

export interface NodeCloseOptions {
  /**
   * Whether the caller holds the workdesk manager role (default true).
   * Managers can close any agent-started node; non-managers can only close
   * nodes they started themselves (`startedBy === "terminal:" + requesterId`).
   */
  isManager?: boolean;
}

export async function closeNode(
  deps: NodeCloseDeps,
  requesterId: string,
  body: unknown,
  options: NodeCloseOptions = {},
): Promise<{ ok: true; kind: "terminal" | "browser"; id: string }> {
  const isManager = options.isManager !== false;
  const input = (body ?? {}) as Record<string, unknown>;
  const { kind, id, force, reason } = input;

  if (kind !== "terminal" && kind !== "browser") {
    fail(400, "invalid_kind", "kind must be \"terminal\" or \"browser\".");
  }
  if (typeof id !== "string" || id.trim() === "") {
    fail(400, "invalid_id", "id is required: the node to close (from list_nodes).");
  }
  if (force !== undefined && typeof force !== "boolean") {
    fail(400, "invalid_force", "force must be true or false.");
  }
  if (reason !== undefined && typeof reason !== "string") {
    fail(400, "invalid_reason", "reason must be text.");
  }
  if (kind === "terminal" && id === requesterId) {
    fail(400, "self_target", "That id is you. You can't close your own terminal.");
  }

  const node = await deps.findNode(id);
  if (!node) {
    fail(404, "not_found", `No node with id "${id}" on this canvas; it may already be closed. Call list_nodes for current ids.`);
  }
  if (node.kind !== kind) {
    fail(400, "wrong_kind", `"${id}" is a ${node.kind}, not a ${kind}.`);
  }

  const startedBy = node.startedBy ?? "user";
  // What the person opened is theirs to close, whatever its state; force
  // doesn't change that. Agents close only what agents started.
  if (startedBy === "user") {
    fail(
      403,
      "user_node",
      `"${id}" was opened by the user, so agents can't close it, even with force. Ask the user to close it if it should go.`,
    );
  }
  if (!isManager && startedBy !== `terminal:${requesterId}`) {
    fail(
      403,
      "not_owner",
      `"${id}" was started by another agent (${startedBy}), so only that agent or the workdesk manager can close it.`,
    );
  }

  if (kind === "terminal" && force !== true) {
    const state = await deps.busyState(node);
    if (state === "busy") {
      const jobs = deps.runningJobs?.(node) ?? [];
      fail(
        409,
        "busy",
        `Terminal "${id}" is in the middle of a task, so it was not closed; closing now would lose that work.${jobs.length > 0 ? stillRunning(jobs) : ""} Wait for it to finish, or pass force: true.`,
      );
    }
    if (state === "unknown") {
      fail(
        409,
        "status_unknown",
        `Feynest can't tell whether terminal "${id}" is working (its agent doesn't report turns to Feynest, or it has not been given a task yet), so it was not closed. If you're sure it's done, pass force: true.`,
      );
    }
  }

  const trimmedReason = typeof reason === "string" && reason.trim() ? reason.trim() : undefined;
  const result = await deps.close({ kind, id, ...(trimmedReason ? { reason: trimmedReason } : {}) });
  if (!result.ok) {
    // Closed by someone else between the lookup and now.
    fail(404, "not_found", `"${id}" was already gone when Feynest went to close it.`);
  }
  return { ok: true, kind, id };
}

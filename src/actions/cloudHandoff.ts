import type { CloudVendor } from "../../shared/execution-target";
import type {
  HandoffBlocker,
  HandoffRecordV1,
  MoveToCloudRequest,
} from "../../shared/handoff-contract";
import type { ChatTranscript } from "../../shared/chat-transcript";
import { isWorkspaceManagerBriefing } from "../../shared/manager-role";
import { useChatDraftStore } from "../stores/chatDraftStore";
import { buildCloudRequest, cloudApi, cloudOpensInChat, useCloudExecutionStore } from "../stores/cloudExecutionStore";
import { useHandoffStore } from "../stores/handoffStore";
import { useManagerChatStore } from "../stores/managerChatStore";
import { useProjectStore } from "../stores/projectStore";
import { visibleCanvasCenter } from "./dockActions";
import { sendToManagerChat, startTerminalChat } from "./managerChatMode";
import { openListedLiveChat } from "./openSession";
import { findTerminal } from "./terminalLookup";
import { createCloudTerminalInScene } from "./terminalSceneActions";

/**
 * Opens the Cloud session a handoff was made for. The terminal it came from
 * is only read here: it keeps its chat, its process and its folder.
 */

export interface CapsuleDraft {
  goal: string;
  summary: string;
  nextStep: string;
}

const GOAL_CHARS = 600;
const SUMMARY_CHARS = 2000;

const clip = (text: string, limit: number) => {
  const clean = text.trim();
  return clean.length <= limit ? clean : `${clean.slice(0, limit - 3).trimEnd()}...`;
};

const INJECTED_PREFIXES = [
  "[Feynest]",
  "[From ",
  "[Answer from ",
  "[Reply from ",
  "[Canvas]",
  "[System]",
  "Tacit task ",
];

const INJECTED_SNIPPETS = [
  "You've been assigned the workdesk manager role",
  "You've been assigned the workspace manager role",
  "Delegate only bounded independent work that justifies another agent session",
  "Your tools come from the `feynest` MCP server",
];

/** True when a chat message or initial prompt is Feynest's own injected role/system briefing, not human input. */
export function isInjectedHandoffText(text: string | null | undefined): boolean {
  if (typeof text !== "string") return false;
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (isWorkspaceManagerBriefing(trimmed)) return true;
  if (INJECTED_PREFIXES.some((prefix) => trimmed.startsWith(prefix))) return true;
  if (INJECTED_SNIPPETS.some((snippet) => trimmed.includes(snippet))) return true;
  return false;
}

/** A clean single-line preview of what a thread was actually doing, skipping Feynest boilerplate. */
export function cleanThreadPreview(
  transcript: ChatTranscript | undefined,
  initialPrompt?: string,
  max = 110,
): string | null {
  for (let i = (transcript?.messages?.length ?? 0) - 1; i >= 0; i--) {
    const message = transcript!.messages[i];
    let raw = "";
    if (message.role === "user") {
      if (isInjectedHandoffText(message.text)) continue;
      raw = message.text;
    } else if (message.role === "assistant") {
      raw = message.parts
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join(" ");
    }
    const clean = raw.replace(/\*\*|__/g, "").replace(/`/g, "").replace(/\s+/g, " ").trim();
    if (clean && !isInjectedHandoffText(clean)) {
      return clean.length <= max ? clean : `${clean.slice(0, max - 3).trimEnd()}...`;
    }
  }
  if (initialPrompt && !isInjectedHandoffText(initialPrompt)) {
    const clean = initialPrompt.replace(/\*\*|__/g, "").replace(/`/g, "").replace(/\s+/g, " ").trim();
    if (clean) return clean.length <= max ? clean : `${clean.slice(0, max - 3).trimEnd()}...`;
  }
  return null;
}

/** A first draft of what moves, in the chat's own words. Strips Feynest role briefings so only real human goals prefill. */
export function draftCapsule(transcript: ChatTranscript | undefined, initialPrompt?: string): CapsuleDraft {
  let first = "";
  let lastAsk = "";
  let lastReply = "";
  let endedOnAsk = false;
  for (const message of transcript?.messages ?? []) {
    if (message.role === "user" && message.text.trim()) {
      if (isInjectedHandoffText(message.text)) continue;
      first ||= message.text;
      lastAsk = message.text;
      endedOnAsk = true;
    } else if (message.role === "assistant") {
      const said = message.parts.flatMap((part) => (part.type === "text" ? [part.text.trim()] : [])).filter(Boolean);
      if (said.length > 0) {
        lastReply = said.join("\n\n");
        endedOnAsk = false;
      }
    }
  }
  const safeInitial = initialPrompt && !isInjectedHandoffText(initialPrompt) ? initialPrompt : "";
  return {
    goal: clip(first || safeInitial, GOAL_CHARS),
    summary: clip(lastReply, SUMMARY_CHARS),
    nextStep: endedOnAsk && lastAsk !== first ? clip(lastAsk, GOAL_CHARS) : "",
  };
}

export function capsuleFor(terminalId: string): CapsuleDraft {
  return draftCapsule(
    useManagerChatStore.getState().transcripts[terminalId],
    findTerminal(terminalId)?.terminal.initialPrompt,
  );
}

/** The Cloud session's first message: what the work is, and where its code is. */
export function buildCloudPrompt(request: MoveToCloudRequest, record: HandoffRecordV1): string {
  const commit = record.snapshotCommitOid ? ` at commit ${record.snapshotCommitOid}` : "";
  const code = record.remoteBranch
    ? `The code is on the remote branch ${record.remoteBranch}${commit}. Fetch it and check it out before you start.`
    : request.useLocalBundle
      ? "The code is the repository copy uploaded with this session."
      : "The newest local edits were not sent, so the code here may be older than this summary.";
  return [
    "You are continuing work that started on a Mac. Only the code and this summary moved.",
    `Goal:\n${request.goal.trim()}`,
    `Summary so far:\n${request.summary.trim()}`,
    request.nextStep?.trim() ? `Next step:\n${request.nextStep.trim()}` : "",
    `Code:\n${code}`,
    "When you finish a piece of work, commit it and push it to its own branch so it can be brought back. Do not merge it into the default branch.",
    'Put any deliverable in .feynest/outbox/<slug>/ with its entry file (such as index.html) and a manifest.feynest.json matching {"schema":"feynest/outbox/v1","slug":"<slug>","files":[{"path":"index.html","bytes":0,"sha256":"<64-hex>","mode":"100644"}]}, and commit it.',
  ]
    .filter(Boolean)
    .join("\n\n");
}

export type LaunchOutcome =
  /** `promptWaiting`: the session is open, with its first message still in the message box. */
  { ok: true; terminalId: string; promptWaiting: boolean } | { ok: false; error: string };

/** Opens the Cloud session beside the original, once its snapshot is committed. */
export async function openCloudSession(request: MoveToCloudRequest, record: HandoffRecordV1): Promise<LaunchOutcome> {
  const made = record.targetTerminalId;
  if (made && findTerminal(made)) return { ok: true, terminalId: made, promptWaiting: false };
  const source = findTerminal(request.terminalId);
  if (!source) return { ok: false, error: "The original chat is no longer on the workdesk." };
  const api = cloudApi();
  // Without main to record it, it would run on this Mac.
  if (!api) return { ok: false, error: "Cloud sessions are unavailable in this window." };

  const prompt = buildCloudPrompt(request, record);
  let terminalId: string;
  try {
    const created = await createCloudTerminalInScene({
      projectId: source.project.id,
      worktreeId: source.worktree.id,
      cloud: { ...buildCloudRequest(request.provider, source.worktree.path, request, source.project.id), prompt },
      ...(source.terminal.accountId ? { accountId: source.terminal.accountId } : {}),
      position: visibleCanvasCenter(),
    });
    terminalId = created.id;
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }

  if (record.remoteBranch) {
    try {
      await api.updateExecution(terminalId, { handoffBranch: record.remoteBranch });
    } catch (error) {
      // The session runs either way; it only won't know its branch by itself.
      console.warn("[handoff] could not record the branch:", error);
    }
  }
  if (!cloudOpensInChat(request.provider)) return { ok: true, terminalId, promptWaiting: false };

  // A chat's first message is sent by us; the others start with theirs.
  let sent = false;
  try {
    sent = (await startTerminalChat(terminalId)) && (await sendToManagerChat(terminalId, prompt));
  } catch (error) {
    console.warn("[handoff] could not send the first message:", error);
  }
  if (!sent) useChatDraftStore.getState().setText(terminalId, prompt);
  return { ok: true, terminalId, promptWaiting: !sent };
}

export type MoveOutcome =
  | { kind: "opened"; terminalId: string; promptWaiting: boolean }
  /** The snapshot is safe, but no Cloud session opened: opening it can be tried again. */
  | { kind: "not_opened"; record: HandoffRecordV1; error: string }
  | { kind: "rolled_back" }
  | { kind: "refused"; error?: string; blockers: HandoffBlocker[] };

/** One whole move: the snapshot, then the session. `wasRolledBack` is asked before anything opens. */
export async function moveToCloud(request: MoveToCloudRequest, wasRolledBack: () => boolean = () => false): Promise<MoveOutcome> {
  const result = await useHandoffStore.getState().startMoveToCloud(request);
  const { record } = result;
  if (wasRolledBack() || record?.status === "rolled_back") return { kind: "rolled_back" };
  if (!result.ok || !record || record.status === "failed" || record.status === "blocked") {
    return {
      kind: "refused",
      error: result.error ?? record?.error,
      blockers: result.blockers ?? record?.blockers ?? [],
    };
  }
  const opened = await openCloudSession(request, record);
  return opened.ok
    ? { kind: "opened", terminalId: opened.terminalId, promptWaiting: opened.promptWaiting }
    : { kind: "not_opened", record, error: opened.error };
}

export function showCloudSession(terminalId: string): void {
  openListedLiveChat(terminalId);
}

/** Opens Move to Cloud for a terminal, from wherever it's shown. */
export function openMoveToCloud(terminalId: string, title: string): void {
  const found = findTerminal(terminalId);
  if (!found) return;
  useHandoffStore.getState().openMove({
    terminalId,
    provider: found.terminal.type as CloudVendor,
    cwd: found.worktree.path,
    title,
  });
}

export function openBringToMac(terminalId: string): boolean {
  const found = findTerminal(terminalId);
  const execution = useCloudExecutionStore.getState().getForTerminal(terminalId) ?? found?.terminal.execution;
  if (!found || execution?.location.kind !== "vendor_cloud") return false;
  useHandoffStore.getState().openBring({
    terminalId,
    provider: execution.location.provider,
    cwd: found.worktree.path,
    title: found.terminal.customTitle || found.terminal.title,
  });
  return true;
}

/** Shows a new worktree in the workdesk's folders. */
export async function showNewWorktree(terminalId: string): Promise<void> {
  const project = findTerminal(terminalId)?.project;
  if (!project) return;
  try {
    const worktrees = await window.feynest.project.rescanWorktrees(project.path);
    useProjectStore.getState().syncWorktrees(project.path, worktrees);
  } catch (error) {
    console.warn("[handoff] could not refresh the folders:", error);
  }
}

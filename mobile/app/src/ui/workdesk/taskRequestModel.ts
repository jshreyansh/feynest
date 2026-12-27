import {
  parseTaskAskId,
  type MobileApprovalAsk,
  type MobileAsk,
  type MobileQuestionAsk,
  type MobileTaskDetail,
  type MobileThread,
} from "../../../../../shared/mobile-protocol";

export type TaskRequestItem = MobileTaskDetail["requests"][number];

export type ResolvedTaskRequest =
  | {
      mode: "live_approval";
      req: TaskRequestItem;
      approval: MobileApprovalAsk;
      terminalId: string;
      thread: MobileThread | null;
      needsFaceId: boolean;
    }
  | {
      mode: "live_question";
      req: TaskRequestItem;
      question: MobileQuestionAsk;
      terminalId: string;
      thread: MobileThread | null;
    }
  | {
      mode: "terminal_permission";
      req: TaskRequestItem;
      terminalId: string | null;
      thread: MobileThread | null;
      isChatThread: boolean;
      canOpenThread: boolean;
      canSwitchToChat: boolean;
    }
  | {
      mode: "stuck";
      req: TaskRequestItem;
      terminalId: string | null;
      thread: MobileThread | null;
      isChatThread: boolean;
      canOpenThread: boolean;
      canSwitchToChat: boolean;
    }
  | { mode: "check"; req: TaskRequestItem }
  | { mode: "approve"; req: TaskRequestItem }
  | { mode: "decide"; req: TaskRequestItem }
  | { mode: "info"; req: TaskRequestItem; terminalId: string | null; thread: MobileThread | null };

/** True when a chat tray ask originated from a board task (`taskreq:`), which cannot be skipped away on the Mac. */
export function isTaskBoardAsk(ask: Pick<MobileAsk, "kind" | "requestId">): boolean {
  return ask.kind === "question" && parseTaskAskId(ask.requestId) !== null;
}

/** Resolves the thread terminal ID behind a task request, preserving compatibility with older Macs lacking `req.terminalId`. */
export function terminalIdForTaskRequest(
  req: Pick<TaskRequestItem, "terminalId" | "byName">,
  task: Pick<MobileTaskDetail, "ownerTerminalId">,
  threads: readonly MobileThread[],
): string | null {
  if (req.terminalId) return req.terminalId;
  const name = req.byName?.trim();
  if (name) {
    const workerMatch = threads.find((t) => !t.isManager && t.name === name);
    if (workerMatch) return workerMatch.terminalId;
    const anyMatch = threads.find((t) => t.name === name);
    if (anyMatch) return anyMatch.terminalId;
  }
  return task.ownerTerminalId ?? null;
}

/**
 * Determines how Mobile should render and handle a task request, matching Desktop
 * `src/tasks/TaskAsks.tsx` parity:
 * - `allow` routes to the real live chat approval (with Face ID policy) when available,
 *   otherwise renders honest terminal/Mac permission guidance — never fake Go ahead/Don't
 *   buttons that fail with "That isn't a question".
 * - `stuck` renders honest stuck status + recovery actions — never a question form.
 * - `decide`, `approve`, and `check` remain interactive task answers.
 */
export function resolveTaskRequest(
  req: TaskRequestItem,
  ctx: {
    task: Pick<MobileTaskDetail, "id" | "workdeskId" | "ownerTerminalId">;
    asks: readonly MobileAsk[];
    threads: readonly MobileThread[];
  },
): ResolvedTaskRequest {
  const terminalId = terminalIdForTaskRequest(req, ctx.task, ctx.threads);
  const thread = terminalId ? ctx.threads.find((t) => t.terminalId === terminalId) ?? null : null;
  const isChatThread = thread?.chat === true;
  const canOpenThread = !!terminalId;
  const canSwitchToChat = !!terminalId && !!thread && !thread.chat && thread.canChat === true;

  switch (req.kind) {
    case "allow": {
      if (terminalId) {
        const liveForThread = ctx.asks.filter(
          (a) => a.terminalId === terminalId && parseTaskAskId(a.requestId) === null,
        );
        const liveApproval = liveForThread.find((a): a is MobileApprovalAsk => a.kind === "approval");
        if (liveApproval) {
          return {
            mode: "live_approval",
            req,
            approval: liveApproval,
            terminalId,
            thread,
            needsFaceId: liveApproval.risk !== null || !liveApproval.allowVia.includes("tap"),
          };
        }
        const liveQuestion = liveForThread.find((a): a is MobileQuestionAsk => a.kind === "question");
        if (liveQuestion) {
          return {
            mode: "live_question",
            req,
            question: liveQuestion,
            terminalId,
            thread,
          };
        }
      }
      return {
        mode: "terminal_permission",
        req,
        terminalId,
        thread,
        isChatThread,
        canOpenThread,
        canSwitchToChat,
      };
    }
    case "stuck":
      return {
        mode: "stuck",
        req,
        terminalId,
        thread,
        isChatThread,
        canOpenThread,
        canSwitchToChat,
      };
    case "check":
      return { mode: "check", req };
    case "approve":
      return { mode: "approve", req };
    case "decide":
      return { mode: "decide", req };
    default:
      return { mode: "info", req, terminalId, thread };
  }
}

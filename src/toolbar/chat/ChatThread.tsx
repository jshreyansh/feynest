import { agentNameOf } from "../../tasks/agentNames";
import { createContext, memo, useContext, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState, type FC, type PropsWithChildren } from "react";
import { retainChat } from "../../stores/managerChatStore";
import { useMemoryNoteStatus } from "./memoryNoteStatusStore";
import {
  AssistantRuntimeProvider,
  MessagePrimitive,
  ThreadPrimitive,
  useAuiState,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { estimatePlan } from "../../../shared/plan-estimate";
import type { ChatTranscript, PendingApproval } from "../../../shared/chat-transcript";
import type { ApprovalDecision } from "../../../shared/chat-events";
import type { ChatFailureKind } from "../../../shared/chat-failure";
import { failureHeadlineText } from "./FailureCard";
import { useT } from "../../i18n/useT";
import { markdownClassName, renderChatMarkdown } from "../../utils/markdownClass";
import { handleChatLinkClick } from "./chatLinks";
import { toolVerb } from "../../components/transcriptModel";
import type { AskProblem } from "../../stores/askStore";
import { AskProblemLine } from "./AskProblemLine";
import { agentIcon } from "../agentIcons";
import { findAgentAdapter } from "../../../shared/agent-adapters";
import { showTerminalInGrid, showTerminalOnCanvas } from "../../utils/panToTerminal";
import { DrawCard } from "./DrawCard";
import { hostWakeView, type HostWake } from "../../../shared/wake-message-format";
import { canvasTool, createdTaskId, memoryTool, noteKind, spawnedTerminalId, taskTool, toolRunSummary, isAwaitingReply, toThreadMessages, workerSpawn, type MemoryToolView, type TaskToolView } from "./threadMessages";
import { currentFolderPath, openFolderTool, workdeskMemoryTool } from "../../actions/folderTools";
import { useCanvasRegistryStore } from "../../stores/canvasRegistryStore";
import { askedView, isAskedTool, withoutAnswerEchoes, type AskedView } from "./askedModel";
import { AskHead, AskReply, AskWords, askButtonClass, askButtonStyle } from "../../components/ask/AskCard";
import { openTask } from "../../tasks/taskActions";
import { useTaskStore } from "../../tasks/taskStore";
import { parseAnswerMessage } from "../../tasks/taskWords";
import { findTerminal } from "../../actions/terminalLookup";
import { linkNodeIds, NODE_CHIP_HREF, type NodeDescription } from "../sessionReaderModel";
import { todoPlan } from "../../../shared/chat-stream-claude";
import { CompactedDivider, PlanSteps } from "./LongRunning";
import { formatElapsed, playfulWord, turnSeed, turnStartedAt, waitsOnYou } from "./workingModel";
import { activeStep, currentPhase, isPlayful, phaseKey, toolPhase, PLAYFUL_AFTER_MS, PLAYFUL_EVERY_MS, type Phase } from "./workingPhase";
import { LazyMessages, LazyMessagesContext, RECENT } from "./lazyMessages";
import { patchHtml } from "./patchHtml";
import { runRows, stepFailed, summarizeWork, workRowLabel, workRuns, type WorkPart } from "./workRowModel";
import { WorkerResultsInline } from "./WorkerResultsInline";
import { InspectorKeyContext, SubagentBatch } from "./SubagentRow";
import { SubagentInspector } from "./SubagentInspector";
import { useSubagentInspector } from "./subagentInspectorStore";
import { useKeepReadingPlace } from "./useKeepReadingPlace";
import { indexKey, indexSubagents, isSubagentPart, isTopLevel, NO_SUBAGENTS, placeSubagents, runsOfParts, tallyOf, unplacedRuns, type SubagentIndex, type SubagentRuns } from "./subagentModel";
import { AgentOrbit } from "../../components/AgentOrbit";
import { SentAttachments } from "./Attachments";
import { AgentReaction, ReactionBar } from "./Reactions";
import { MessageActionsContext, SelectionActionPill } from "./MessageActions";
import { buildTurnIndexMap, effectiveForkCapability, lastFinishedAssistantId } from "./messageActionsModel";
import { parseQuotedReply, type ChatReplyQuote } from "../../../shared/chat-reply";
import { useChatDraftStore } from "../../stores/chatDraftStore";
import { COMPOSER_FOCUS_EVENT } from "./Composer";
import { QueuedBubbles } from "./QueuedBubbles";
import { ChatIdContext, useChatId, ViewedImageCard } from "./ViewedImageCard";
import { viewedImagePath } from "../../../shared/viewed-image";
import { usePreferencesStore } from "../../stores/preferencesStore";
import { chatFontStyle, ChatTextSizeToast } from "./ChatTextSize";

/**
 * The docked chat's conversation with a manager in chat mode (T6), drawn by
 * assistant-ui's thread primitives over our own store (its external-store
 * runtime): the library handles the scrolling thread and message parts, and
 * these components give them Feynest's look. Text renders as markdown, tool
 * calls as cards (a Feynest worker it started as a worker card with Show on
 * canvas), thinking as a quiet line.
 */

type Dict = ReturnType<typeof useT>;

function Chevron({ open }: { open: boolean }) {
  return (
    <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={`shrink-0 transition-transform duration-quick ${open ? "rotate-90" : ""}`}>
      <path d="M6 4l4 4-4 4" />
    </svg>
  );
}

/** A terminal named in the text, by its name, and whether it's still on the canvas. */
function describeTerminal(id: string, closedLabel: string): NodeDescription {
  const found = findTerminal(id);
  if (!found) return { label: closedLabel, open: false };
  return { label: agentNameOf(found.terminal), open: true };
}

/** Text this quick to draw (ms) is drawn as it comes. */
const QUICK_TEXT_MS = 3;
/** Slower text waits this many times what it took, so a very long reply never takes the window over. */
const TEXT_REST = 15;

/** The text to draw now: the latest, or for a reply long enough to be slow, the latest every so often. It always ends on the latest. */
function useSteadyText(latest: string, cost: { readonly current: number }): string {
  const [tries, drawAgain] = useReducer((n: number) => n + 1, 0);
  const drawn = useRef({ text: latest, at: 0 });
  const rest = cost.current < QUICK_TEXT_MS ? 0 : cost.current * TEXT_REST;
  if (drawn.current.text !== latest && performance.now() - drawn.current.at >= rest) drawn.current = { text: latest, at: performance.now() };
  const text = drawn.current.text;
  useEffect(() => {
    if (text === latest) return;
    const timer = setTimeout(drawAgain, Math.max(0, drawn.current.at + rest - performance.now()) + 1);
    return () => clearTimeout(timer);
  }, [text, latest, rest, tries]);
  return text;
}

/** What was last on screen, by its Markdown: a chat you come back to doesn't make it all again. */
const lastShown = new Map<string, string>();
let lastShownBytes = 0;
export const MOST_SHOWN = 80;
export const LONGEST_SHOWN = 8_000;
export const MAX_SHOWN_BYTES = 2 * 1024 * 1024;

function shownEntryBytes(markdown: string, html: string): number {
  return (markdown.length + html.length) * 2;
}

function readShownHtml(markdown: string): string | undefined {
  const cached = lastShown.get(markdown);
  if (cached === undefined) return undefined;
  lastShown.delete(markdown);
  lastShown.set(markdown, cached);
  return cached;
}

function rememberShownHtml(markdown: string, html: string): void {
  if (markdown.length > LONGEST_SHOWN) return;
  const entryBytes = shownEntryBytes(markdown, html);
  if (entryBytes > MAX_SHOWN_BYTES) return;
  const existing = lastShown.get(markdown);
  if (existing !== undefined) {
    lastShownBytes -= shownEntryBytes(markdown, existing);
    lastShown.delete(markdown);
  }
  lastShown.set(markdown, html);
  lastShownBytes += entryBytes;
  while (lastShown.size > MOST_SHOWN || lastShownBytes > MAX_SHOWN_BYTES) {
    const oldestKey = lastShown.keys().next().value;
    if (oldestKey === undefined) break;
    const oldestVal = lastShown.get(oldestKey)!;
    lastShown.delete(oldestKey);
    lastShownBytes -= shownEntryBytes(oldestKey, oldestVal);
  }
}

/** Read-only snapshot of the module-global rendered HTML cache for diagnostics and tests. */
export function getLastShownCacheStats(): { size: number; bytes: number } {
  return { size: lastShown.size, bytes: lastShownBytes };
}

/**
 * Markdown, with terminal ids drawn as chips that read as the terminal's
 * name; clicking one shows it on the canvas.
 */
const TextPart: FC<{ text: string }> = memo(function TextPart({ text: latest }) {
  const t = useT();
  const cost = useRef(0);
  const text = useSteadyText(latest, cost);
  const { markdown, html } = useMemo(() => {
    const from = performance.now();
    const markdown = linkNodeIds(text, (id) => describeTerminal(id, t.chat_node_closed));
    const html = readShownHtml(markdown) ?? renderChatMarkdown(markdown);
    cost.current = performance.now() - from;
    return { markdown, html };
  }, [text, t]);
  // Manage inner DOM directly so React never resets nodes/selections on re-render (T-157)
  // and we never pin a stale `first.__html` copy alongside the latest rendered HTML.
  const box = useRef<HTMLDivElement>(null);
  const holds = useRef<string | null>(null);
  const lastMarkdown = useRef(markdown);
  useLayoutEffect(() => {
    lastMarkdown.current = markdown;
    const el = box.current;
    if (!el || holds.current === html) return;
    if (holds.current === null && el.childNodes.length === 0) el.innerHTML = html;
    else patchHtml(el, html);
    holds.current = html;
  }, [markdown, html]);
  useEffect(() => () => {
    const rendered = holds.current;
    holds.current = null;
    if (rendered !== null) rememberShownHtml(lastMarkdown.current, rendered);
  }, []);
  return (
    <div
      ref={box}
      className={`${markdownClassName} tc-chat-md tc-node-chips`}
      style={{ fontSize: "var(--text-md)", lineHeight: 1.65 }}
      onClick={(e) => {
        if (handleChatLinkClick(e)) return;
        const link = (e.target as HTMLElement).closest<HTMLAnchorElement>(`a[href^="${NODE_CHIP_HREF}"]`);
        if (!link) return;
        e.preventDefault();
        const id = link.getAttribute("href")!.slice(NODE_CHIP_HREF.length);
        showTerminalOnCanvas(id);
      }}
    />
  );
});

const ReasoningPart: FC<{ text: string; status?: { type: string } }> = ({ text, status }) => {
  const t = useT();
  const [open, setOpen] = useState(false);
  const running = status?.type === "running";
  return (
    <div className="py-0.5">
      <button
        type="button"
        className="flex items-center gap-1.5 text-[length:var(--text-sm)] italic text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
        onClick={() => setOpen((v) => !v)}
        disabled={!text}
      >
        {text && <Chevron open={open} />}
        <span className={running ? "tc-live-pip" : undefined}>{running ? t.chat_thinking_now : t.chat_thought}</span>
      </button>
      {open && text && <div className="mt-1 whitespace-pre-wrap pl-4 text-[length:var(--text-sm)] italic text-[var(--text-muted)]">{text}</div>}
    </div>
  );
};

interface ToolCardProps {
  toolName: string;
  toolCallId: string;
  args: Record<string, unknown>;
  argsText?: string;
  result?: unknown;
  isError?: boolean;
  artifact?: { status: "running" | "done" | "error"; subagentSteps: number };
}

function statusOf(props: ToolCardProps): "running" | "done" | "error" {
  return props.artifact?.status ?? (props.isError ? "error" : props.result !== undefined ? "done" : "running");
}

/** The one line that says what a tool call is about. */
function subjectOf(args: Record<string, unknown>): string {
  for (const key of ["file_path", "path", "command", "pattern", "url", "query", "description", "prompt", "id", "type"]) {
    const value = args[key];
    if (typeof value === "string" && value.trim()) {
      const line = value.split("\n", 1)[0].trim();
      return key.endsWith("path") ? (line.split(/[\\/]/).filter(Boolean).pop() ?? line) : line.length > 90 ? `${line.slice(0, 90)}…` : line;
    }
  }
  return "";
}

function StatusMark({ status }: { status: "running" | "done" | "error" }) {
  if (status === "running") return <span className="tc-live-pip inline-block h-1.5 w-1.5 rounded-full" style={{ background: "var(--cyan)" }} aria-hidden="true" />;
  if (status === "error") return <span className="text-[11px]" style={{ color: "var(--red)" }} aria-hidden="true">✕</span>;
  return <span className="text-[11px]" style={{ color: "var(--green)" }} aria-hidden="true">✓</span>;
}

function WorkerCard({ props, spawn, t }: { props: ToolCardProps; spawn: { agent: string | null; title: string }; t: Dict }) {
  const status = statusOf(props);
  const icon = agentIcon(spawn.agent);
  const id = spawnedTerminalId(typeof props.result === "string" ? props.result : undefined);
  const agentName = spawn.agent ? (findAgentAdapter(spawn.agent)?.displayName ?? spawn.agent) : t.chat_worker;
  return (
    <div className="my-1 flex flex-wrap items-center gap-x-2.5 gap-y-2 tc-sq-card border border-[var(--border)] bg-[color-mix(in_srgb,var(--bg)_55%,transparent)] px-3 py-2.5">
      <div className="flex min-w-[150px] flex-1 items-center gap-2.5">
        <span className="tc-icon-shell shrink-0" style={{ width: 26, height: 26 }}>
          {icon && <img src={icon} alt="" className="h-[18px] w-[18px] object-contain" draggable={false} />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] text-[var(--text-primary)]">
            {t.chat_started_worker} · <span className="tc-mono text-[var(--text-secondary)]">{agentName}</span>
          </span>
          {spawn.title && <span className="mt-0.5 block truncate text-[12px] text-[var(--text-muted)]">“{spawn.title}”</span>}
          {status === "error" && typeof props.result === "string" && (
            <span className="mt-0.5 block truncate text-[12px]" style={{ color: "var(--red)" }}>{props.result}</span>
          )}
        </span>
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        <StatusMark status={status} />
        {id && (
          <>
            <button
              type="button"
              className="tc-rail-btn shrink-0 border border-[var(--border)] px-2 py-1 text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              onClick={() => showTerminalInGrid(id)}
            >
              {t.chat_show_as_tile}
            </button>
            <button
              type="button"
              className="tc-rail-btn shrink-0 border border-[var(--border)] px-2 py-1 text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              onClick={() => showTerminalOnCanvas(id)}
            >
              {t.chat_show_on_canvas}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * The agent's questions, kept in the thread once answered (as Claude Code
 * and Codex keep them): each question and what was said to it, and what
 * it offered behind Show options.
 */
function AskedCard({ props, view, t }: { props: ToolCardProps; view: AskedView; t: Dict }) {
  const [showOptions, setShowOptions] = useState(false);
  const status = statusOf(props);
  const total = view.questions.length;
  const state = view.settled
    ? view.answered === 0
      ? t.chat_question_skipped
      : t.chat_question_answered_count(view.answered, total)
    : status === "running"
      ? t.chat_question_waiting_short
      : t.chat_question_not_answered;
  const hasOptions = view.questions.some((q) => q.options.length > 0);
  return (
    <div className="my-1 flex flex-col gap-2 tc-sq-card border border-[var(--border)] bg-[color-mix(in_srgb,var(--bg)_55%,transparent)] px-3 py-2.5">
      <span className="flex items-center gap-2 text-[13px] text-[var(--text-primary)]">
        {t.chat_question_asked}
        <span className="text-[12px] text-[var(--text-muted)]">· {state}</span>
        {view.settled && view.answered > 0 && (
          <span className="ml-auto">
            <StatusMark status="done" />
          </span>
        )}
      </span>
      {view.questions.map((q) => (
        <span key={q.id} className="flex flex-col gap-1 text-[12px] leading-snug">
          <span className="text-[var(--text-secondary)]">{q.question}</span>
          {q.answer.length > 0 ? (
            <span className="text-[var(--text-primary)]">→ {q.secret ? "••••••" : q.answer.join(", ")}</span>
          ) : (
            view.settled && <span className="text-[12px] text-[var(--text-muted)]">{t.chat_question_skipped}</span>
          )}
          {showOptions && q.options.length > 0 && (
            <span className="ml-1 flex flex-col gap-0.5 border-l border-[var(--border)] pl-2.5">
              {q.options.map((o) => {
                const picked = q.answer.includes(o.label);
                return (
                  <span key={o.label} className={picked ? "text-[var(--text-primary)]" : "text-[var(--text-muted)]"}>
                    {picked ? "✓ " : ""}
                    {o.label}
                    {o.description && <span className="text-[var(--text-muted)]"> · {o.description}</span>}
                  </span>
                );
              })}
            </span>
          )}
        </span>
      ))}
      {hasOptions && (
        <button
          type="button"
          className="self-start text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          onClick={() => setShowOptions((v) => !v)}
          aria-expanded={showOptions}
        >
          {showOptions ? t.chat_question_hide_options : t.chat_question_show_options}
        </button>
      )}
    </div>
  );
}

/** A task by id, or as agents name it (T-12) on the open workdesk. */
function findTaskById(tasks: ReturnType<typeof useTaskStore.getState>["tasks"], id: string) {
  const n = /^t-?(\d+)$/i.exec(id);
  return tasks[id] ?? (n ? Object.values(tasks).find((t) => t.workdesk === useCanvasRegistryStore.getState().activeCanvasId && t.n === Number(n[1])) : undefined);
}

/** Opens a task by id, wherever it is. */
function openTaskById(id: string): void {
  const task = findTaskById(useTaskStore.getState().tasks, id);
  if (task) openTask(task.id);
}

/** What the person answered to a question asked on a task: the latest decision on those words. */
function useAnswerTo(taskId: string | null, question: string | null): string | null {
  return useTaskStore((s) => {
    if (!taskId || !question) return null;
    const decisions = findTaskById(s.tasks, taskId)?.decisions ?? [];
    for (let i = decisions.length - 1; i >= 0; i--) if (decisions[i].text === question) return decisions[i].answer;
    return null;
  });
}

/**
 * The task tools read as what they did: a task made, a question asked
 * (kept in view, with its choices), the task moved on, the list read.
 */
function TaskToolCard({ props, view, t }: { props: ToolCardProps; view: TaskToolView; t: Dict }) {
  const status = statusOf(props);
  const taskIcon = (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.5 4l1.2 1.2L6 3M2.5 8l1.2 1.2L6 7M2.5 12h0.01M8 4h5.5M8 8h5.5M8 12h5.5" />
    </svg>
  );
  const asked = view.kind === "ask" ? view : null;
  const answer = useAnswerTo(asked?.taskId ?? null, asked?.question ?? null);
  if (view.kind === "create" || view.kind === "ask") {
    const id = view.kind === "create" ? createdTaskId(typeof props.result === "string" ? props.result : undefined) : view.taskId;
    const ask = view.kind === "ask";
    // A refused ask never reached you: say so, rather than draw it as a question (T-35).
    if (ask && status === "error") {
      const why = typeof props.result === "string" ? props.result.split("\n", 1)[0].slice(0, 160) : "";
      return (
        <div className="my-0.5 flex flex-col gap-0.5 py-0.5 text-[12px]">
          <span className="flex items-center gap-1.5">
            <span className="text-[var(--text-muted)]">{taskIcon}</span>
            <span className="text-[var(--text-secondary)]">{t.chat_task_ask_failed}</span>
            {view.question && <span className="min-w-0 truncate text-[var(--text-muted)]">{view.question}</span>}
            <span className="ml-auto shrink-0 pl-2"><StatusMark status={status} /></span>
          </span>
          {why && <span className="pl-[22px] text-[var(--text-muted)]">{why}</span>}
        </div>
      );
    }
    return (
      <div
        className="my-1 flex flex-col gap-1.5 tc-sq-card border px-3 py-2.5"
        style={{ borderColor: "var(--border)", background: "color-mix(in srgb, var(--bg) 55%, transparent)" }}
      >
        <span className="flex items-center gap-2 text-[13px]">
          <span className="text-[var(--text-muted)]">{taskIcon}</span>
          <span className="min-w-0 flex-1 text-[var(--text-primary)]">
            {ask ? t.chat_task_asked : t.chat_task_made}
            {view.kind === "create" && view.title && <span className="text-[var(--text-secondary)]"> · {view.title}</span>}
          </span>
          {view.kind === "create" && view.steps > 0 && <span className="text-[12px] text-[var(--text-muted)]">{t.chat_task_steps(view.steps)}</span>}
          <StatusMark status={status} />
          {id && (
            <button
              type="button"
              className="tc-rail-btn shrink-0 border border-[var(--border)] px-2 py-0.5 text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              onClick={() => openTaskById(id)}
            >
              {t.chat_task_open}
            </button>
          )}
        </span>
        {ask && view.question && <span className="pl-[22px] text-[13px] leading-snug" style={{ color: "var(--amber)" }}>{view.question}</span>}
        {ask && view.choices.length > 0 && (
          <span className="flex flex-wrap gap-1 pl-[22px]">
            {view.choices.map((c) => {
              const picked = answer?.trim() === c.trim();
              return (
                <span
                  key={c}
                  className={`rounded-full border px-2 text-[11px] ${picked ? "border-[var(--text-secondary)] text-[var(--text-primary)]" : "border-[var(--border)] text-[var(--text-muted)]"}`}
                >
                  {picked ? "✓ " : ""}
                  {c}
                </span>
              );
            })}
          </span>
        )}
        {ask && answer && !view.choices.some((c) => c.trim() === answer.trim()) && (
          <span className="pl-[22px] text-[12.5px] text-[var(--text-primary)]">→ {answer}</span>
        )}
      </div>
    );
  }
  const words = { list: t.chat_task_read, read: t.chat_task_read, update: t.chat_task_updated, take: t.tb.chatTook, finish: t.tb.chatFinished, suggest: t.tb.chatSuggested, hand: t.tb.chatHanded }[view.kind];
  const detail = "text" in view ? view.text : null;
  return (
    <div className="my-0.5 flex items-center gap-1.5 py-0.5 text-[12px]">
      <span className="text-[var(--text-muted)]">{taskIcon}</span>
      <span className="text-[var(--text-secondary)]">{words}</span>
      {detail && <span className="min-w-0 truncate text-[var(--text-muted)]">{detail}</span>}
      <span className="ml-auto shrink-0 pl-2"><StatusMark status={status} /></span>
    </div>
  );
}

const memoryIcon = (color?: string) => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke={color ?? "currentColor"} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M8 2.5 13.5 8 8 13.5 2.5 8z" />
  </svg>
);

/** Opens Memory where a note of this scope lives. */
function openMemoryFor(scope: string): void {
  if (scope === "folder" || scope === "worktree") {
    const folder = currentFolderPath();
    if (folder) {
      openFolderTool({ kind: "memory", path: folder });
      return;
    }
  }
  const workdesk = useCanvasRegistryStore.getState().activeCanvasId;
  if (workdesk) openFolderTool(workdeskMemoryTool(workdesk));
}

/**
 * A note an agent saved, as its own line: what it says and where it went,
 * with Undo for a new one and Approve / Discard for one that waits for you.
 */
function MemoryToolCard({ props, view, t }: { props: ToolCardProps; view: MemoryToolView; t: Dict }) {
  const status = statusOf(props);
  const [done, setDone] = useState<null | "undone" | "approved" | "discarded">(null);
  const [busy, setBusy] = useState(false);
  // The note as it is now (undefined until asked): undone, approved or
  // marked outdated since, here or in Memory, even before a restart.
  // Subscribed via one shared IPC listener in `memoryNoteStatusStore`.
  const filePath = view.kind === "remember" ? view.filePath : null;
  const now = useMemoryNoteStatus(filePath);
  const act = (action: "approve" | "delete", outcome: "undone" | "approved" | "discarded") => {
    if (view.kind !== "remember" || !view.filePath || !window.feynest?.memory?.act) return;
    setBusy(true);
    void window.feynest.memory
      .act({ action, filePath: view.filePath })
      .then((res) => {
        if (res.ok) setDone(outcome);
        else console.error("[chat] memory action refused", res.reason);
      })
      .catch((err: unknown) => console.error("[chat] memory action failed", err))
      .finally(() => setBusy(false));
  };
  if (view.kind !== "remember" || status !== "done" || view.action === null) {
    const label =
      view.kind === "forget" ? t.mem_chat_forgot : view.kind === "handover" ? t.mem_chat_handover : view.kind === "recall" ? t.mem_chat_recall : t.mem_chat_saved(view.scope);
    const detail = view.kind === "forget" ? view.name : view.kind === "recall" ? view.query : view.kind === "remember" ? view.description : "";
    return (
      <div className="my-0.5 flex items-center gap-1.5 py-0.5 text-[12px]">
        <span className="text-[var(--text-muted)]">{memoryIcon()}</span>
        <span className="text-[var(--text-secondary)]">{label}</span>
        {detail && <span className="min-w-0 truncate text-[var(--text-muted)]">· {detail}</span>}
        {view.kind === "handover" && status === "done" && (
          <button type="button" className="text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)]" onClick={() => openMemoryFor("workdesk")}>
            {t.mem_edit}
          </button>
        )}
        <span className="ml-auto shrink-0 pl-2"><StatusMark status={status} /></span>
      </div>
    );
  }
  if (view.action === "skip") {
    return (
      <div className="my-0.5 flex items-center gap-1.5 py-0.5 text-[12px]">
        <span className="text-[var(--text-muted)]">{memoryIcon()}</span>
        <span className="text-[var(--text-secondary)]">{t.mem_chat_repeat}</span>
        <span className="min-w-0 truncate text-[var(--text-muted)]">· {view.description}</span>
      </div>
    );
  }
  const gone = done === null && now === null;
  const outdatedNow = done === null && now === "outdated";
  const waiting = (now ?? view.status) === "pending" && done === null;
  const btn = "tc-rail-btn shrink-0 border border-[var(--border)] px-2 py-0.5 text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-50";
  return (
    <div
      className="my-1 flex flex-col gap-1 tc-sq-card border px-3 py-2.5"
      style={{ borderColor: waiting ? "color-mix(in srgb, var(--amber) 40%, transparent)" : "var(--border)", background: "color-mix(in srgb, var(--bg) 55%, transparent)" }}
    >
      <span className="flex items-center gap-2 text-[13px]">
        <span className="text-[var(--text-muted)]">{memoryIcon(waiting ? "var(--amber)" : undefined)}</span>
        <span className="min-w-0 flex-1 truncate text-[var(--text-primary)]">
          {waiting ? t.mem_chat_waiting : view.action === "update" ? t.mem_chat_updated(view.scope) : t.mem_chat_saved(view.scope)}
          <span className="text-[var(--text-secondary)]"> · {view.description}</span>
        </span>
        {done ? (
          <span className="shrink-0 text-[12px] text-[var(--text-muted)]">{done === "undone" ? t.mem_chat_undone : done === "approved" ? t.mem_chat_approved : t.mem_chat_discarded}</span>
        ) : gone || outdatedNow ? (
          <span className="shrink-0 text-[12px] text-[var(--text-muted)]">{gone ? t.mem_chat_gone : t.mem_chat_outdated}</span>
        ) : waiting ? (
          <>
            <button type="button" disabled={busy} className={btn} onClick={() => act("approve", "approved")}>{t.mem_approve}</button>
            <button type="button" disabled={busy} className={btn} onClick={() => act("delete", "discarded")}>{t.mem_discard}</button>
          </>
        ) : (
          <>
            <button type="button" className={btn} onClick={() => openMemoryFor(view.scope)}>{t.mem_edit}</button>
            {view.action === "add" && (
              <button type="button" disabled={busy} className={btn} onClick={() => act("delete", "undone")}>{t.mem_chat_undo}</button>
            )}
          </>
        )}
      </span>
      {waiting && <span className="pl-[22px] text-[12px] leading-snug text-[var(--text-muted)]">{view.scope === "you" ? t.mem_chat_waiting_you : t.mem_chat_waiting_web}</span>}
      {!waiting && view.replaces && done === null && <span className="pl-[22px] text-[12px] leading-snug text-[var(--text-muted)]">{t.mem_chat_replaces(view.replaces)}</span>}
    </div>
  );
}

const TOOL_CARD_PROPS = ["toolName", "toolCallId", "args", "argsText", "result", "isError", "artifact"] as const satisfies readonly (keyof ToolCardProps)[];
const sameToolCall = (a: ToolCardProps, b: ToolCardProps) => TOOL_CARD_PROPS.every((key) => a[key] === b[key]);

/** Drawn again only when its own call changes, not with every piece of the reply around it. */
const ToolCard: FC<ToolCardProps> = memo(function ToolCard(props) {
  const t = useT();
  const chatId = useChatId();
  // A picture the agent looked at shows as the picture; a failed view stays a row, with its error.
  const imagePath = chatId && statusOf(props) !== "error" ? viewedImagePath(props.toolName, props.args) : null;
  if (imagePath) return <ViewedImageCard toolCallId={props.toolCallId} path={imagePath} running={statusOf(props) === "running"} fallback={<PlainToolRow props={props} t={t} />} />;
  const spawn = workerSpawn(props.toolName, props.args);
  if (spawn) return <WorkerCard props={props} spawn={spawn} t={t} />;
  const taskView = taskTool(props.toolName, props.args);
  if (taskView) return <TaskToolCard props={props} view={taskView} t={t} />;
  const memoryView = memoryTool(props.toolName, props.args, props.result);
  if (memoryView) return <MemoryToolCard props={props} view={memoryView} t={t} />;
  const drawn = canvasTool(props.toolName, props.args, props.result);
  // A refused one is a plain row: what it tried, and why not.
  if (drawn && statusOf(props) !== "error") return <DrawCard view={drawn} running={statusOf(props) === "running"} />;
  const asked = askedView(props.toolName, props.args, props.result);
  if (asked) return <AskedCard props={props} view={asked} t={t} />;
  // Claude's todo list reads as its plan, as it does live.
  const plan = props.toolName === "TodoWrite" ? todoPlan(props.args) : null;
  if (plan) {
    return (
      <div className="my-1 tc-sq-card border border-[var(--border)] px-3 py-2">
        <div className="tc-eyebrow mb-1.5">{t.chat_plan}</div>
        <PlanSteps steps={plan} />
      </div>
    );
  }
  return <PlainToolRow props={props} t={t} />;
}, sameToolCall);

/** A call that started a subagent shows the subagent; any other shows as itself. */
function ToolCall(props: ToolCardProps) {
  const index = useContext(SubagentIndexContext);
  return isSubagentPart({ ...props, type: "tool-call" }, index) ? <SubagentPlaceCard callId={props.toolCallId} /> : <ToolCard {...props} />;
}

/** Any other tool call: what it did and what it's about, opening to its input and output. */
function PlainToolRow({ props, t }: { props: ToolCardProps; t: Dict }) {
  const [open, setOpen] = useState(false);
  const status = statusOf(props);
  const subject = subjectOf(props.args);
  const steps = props.artifact?.subagentSteps ?? 0;
  // A failed call opens by itself: folding away the one worth reading is
  // what this treatment exists to avoid.
  const expanded = open !== (status === "error");
  // Format input JSON and output lazily only when this row is expanded.
  const argsDisplay = useMemo(() => {
    if (!expanded) return "";
    if (props.argsText) return prettyJson(props.argsText);
    if (props.args && Object.keys(props.args).length > 0) return JSON.stringify(props.args, null, 2);
    return "";
  }, [expanded, props.argsText, props.args]);
  const output = useMemo(() => {
    if (!expanded) return "";
    return typeof props.result === "string" ? props.result : props.result !== undefined ? JSON.stringify(props.result, null, 2) : "";
  }, [expanded, props.result]);
  return (
    <div className="my-0.5">
      <button type="button" className="flex w-full items-center gap-1.5 py-0.5 text-left" onClick={() => setOpen((v) => !v)} aria-expanded={expanded}>
        <span className="text-[var(--text-muted)]"><Chevron open={expanded} /></span>
        <span className="tc-mono shrink-0 text-[12px]" style={{ color: status === "error" ? "var(--red)" : "var(--text-secondary)" }}>
          {toolVerb(props.toolName)}
        </span>
        {subject && <span className="tc-mono min-w-0 truncate text-[12px] text-[var(--text-muted)]">{subject}</span>}
        {steps > 0 && <span className="tc-mono shrink-0 text-[11px] text-[var(--text-muted)]">· {t.chat_subagent_steps(steps)}</span>}
        <span className="ml-auto shrink-0 pl-2"><StatusMark status={status} /></span>
      </button>
      {expanded && (
        <div className="mb-1 ml-4 mt-1 overflow-hidden tc-sq-card bg-[var(--surface-inset)]">
          {argsDisplay && (
            <pre className="tc-mono max-h-40 overflow-auto whitespace-pre-wrap break-all px-2.5 py-2 text-[11px] text-[var(--text-muted)]">
              {argsDisplay}
            </pre>
          )}
          {output && (
            <pre
              className="tc-mono max-h-56 overflow-auto whitespace-pre-wrap break-all border-t border-[var(--divider)] px-2.5 py-2 text-[11px]"
              style={{ color: status === "error" ? "var(--red)" : "var(--text-secondary)" }}
            >
              {output.length > 8000 ? `${output.slice(0, 8000)}\n…` : output}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

/** How long each finished turn took, by message id, where the agent said. */
const TurnTimesContext = createContext<ReadonlyMap<string, number>>(new Map());

/** Which calls started subagents: the same until one starts. */
const SubagentIndexContext = createContext<SubagentIndex>(NO_SUBAGENTS);
/** The runs themselves, for the places that draw them. */
const SubagentRunsContext = createContext<SubagentRuns | undefined>(undefined);

/** The subagents a run of calls started, in the first one's place. The other calls draw nothing. */
function SubagentPlaceCard({ callId }: { callId: string }) {
  const chatId = useChatId();
  const index = useContext(SubagentIndexContext);
  const runs = useContext(SubagentRunsContext);
  const parts = useAuiState((s) => s.message.parts) as readonly WorkPart[];
  const place = useMemo(() => placeSubagents(parts, index).get(parts.findIndex((p) => p.toolCallId === callId)), [parts, index, callId]);
  if (!place?.leads) return null;
  return <SubagentBatch runs={runsOfParts(place.parts.map((n) => parts[n]), index, runs, chatId)} />;
}

/** Whether the steps around a part are folded into their line, or there's no line to fold into. */
const WorkFoldContext = createContext<"none" | "folded" | "open">("none");

/** Tool calls, with the thinking between them, are one run of work. */
const WORK_GROUP = ["group-work"] as const;
const NO_GROUP: readonly [] = [];
const groupWork = (part: { type: string }) => (part.type === "tool-call" || part.type === "reasoning" ? WORK_GROUP : NO_GROUP);

/**
 * Kept in view while its run is folded: subagents and workers started, a task made, a
 * question asked, a drawing, a memory saved, and pictures the agent looked at.
 */
function keptInView(p: WorkPart, chatId: string | null, subagents: SubagentIndex): boolean {
  if (isSubagentPart(p, subagents)) return true;
  if (!p.toolName) return false;
  const args = p.args ?? {};
  if (workerSpawn(p.toolName, args) !== null || isAskedTool(p.toolName)) return true;
  if (canvasTool(p.toolName, args)?.kind === "draw") return true;
  if (chatId && !stepFailed(p) && viewedImagePath(p.toolName, args) !== null) return true;
  if (memoryTool(p.toolName, args)?.kind === "remember") return true;
  const view = taskTool(p.toolName, args);
  return view?.kind === "create" || view?.kind === "ask";
}

const staysInView = (part: WorkPart, chatId: string | null, subagents: SubagentIndex) => part.type === "tool-call" && (stepFailed(part) || keptInView(part, chatId, subagents));

/** A row of a run. It follows its own part by itself, so the rest of the reply growing doesn't draw it again. */
const RunRow = memo(function RunRow({ children }: PropsWithChildren<{ index: number }>) {
  return <>{children}</>;
}, (a, b) => a.index === b.index);

/**
 * A run of tool calls on one line: what it's doing while it goes ("Editing
 * api-server.ts…"), then what it came to ("Worked for 42s · 5 steps"). It
 * opens to every step. Worker cards and failed calls stay in view while it's
 * folded.
 */
function WorkRow({ indices, children }: PropsWithChildren<{ indices: readonly number[] }>) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const chatId = useChatId();
  const parts = useAuiState((s) => s.message.parts) as readonly WorkPart[];
  const messageId = useAuiState((s) => s.message.id);
  const turnMs = useContext(TurnTimesContext).get(messageId);
  const subagents = useContext(SubagentIndexContext);
  const work = summarizeWork(indices.map((i) => parts[i]).filter((p) => p !== undefined), (p) => keptInView(p, chatId, subagents));
  // Folded, only the rows that stay in view are made: a turn can hold hundreds.
  const rows = runRows(children, indices.length);
  const shown = rows?.flatMap((row, n) => {
    const part = parts[indices[n]];
    return !work.folds || open || (part && staysInView(part, chatId, subagents)) ? [<RunRow key={row.key ?? n} index={indices[n]}>{row}</RunRow>] : [];
  });
  const label = workRowLabel(t.work, {
    steps: work.steps.length,
    doing: work.live?.toolName ? phaseWords(t, toolPhase(work.live.toolName, work.live.args ?? {})) : null,
    // A turn's time is this run's only when it's all the work the turn did.
    durationMs: turnMs !== undefined && workRuns(parts) === 1 ? turnMs : null,
  });
  return (
    // The steps' element is the same folded or not, so an opened one stays open when the run folds around it.
    <div className="flex flex-col gap-1">
      {work.folds && (
        <button
          type="button"
          className="tc-sq-ctl -mx-2 flex min-h-7 min-w-0 items-center gap-2 px-2 py-1 text-left hover:bg-[var(--fill-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
        >
          <span className="text-[var(--text-muted)]"><Chevron open={open} /></span>
          <span className="max-w-full shrink-0 truncate text-[length:var(--text-sm)] text-[var(--text-secondary)]">{label}</span>
          {!work.running && (
            <span className="tc-mono min-w-0 truncate text-[length:var(--text-xs)] text-[var(--text-muted)]">
              {toolRunSummary(work.steps.map((p) => toolVerb(p.toolName)))}
            </span>
          )}
          <span className="ml-auto shrink-0 pl-2"><StatusMark status={work.running ? "running" : work.failed ? "error" : "done"} /></span>
        </button>
      )}
      <WorkFoldContext.Provider value={!work.folds ? "none" : open ? "open" : "folded"}>
        <div className={work.folds && open ? "ml-1 border-l border-[var(--divider)] pl-3" : undefined}>{shown ?? children}</div>
      </WorkFoldContext.Provider>
    </div>
  );
}

/** One step of a run: hidden while the run is folded, unless it's one that stays in view. */
function WorkStep({ part, children }: PropsWithChildren<{ part: WorkPart }>) {
  const fold = useContext(WorkFoldContext);
  const chatId = useChatId();
  const subagents = useContext(SubagentIndexContext);
  const stays = staysInView(part, chatId, subagents);
  if (fold === "folded" && !stays) return null;
  return (
    <div className={fold === "open" && !stays ? "tc-work-step" : undefined}>
      <div>{children}</div>
    </div>
  );
}

function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

/** Each message carries its id and role, so a reader can jump to it or select text cleanly. */
function MessageAnchor({ children, className }: PropsWithChildren<{ className: string }>) {
  const lazy = useContext(LazyMessagesContext);
  const id = useAuiState((s) => s.message.id);
  const role = useAuiState((s) => s.message.role);
  const index = useAuiState((s) => s.message.index);
  const past = useAuiState((s) => s.message.index < s.thread.messages.length - RECENT);
  const [drawn, setDrawn] = useState(() => !lazy || lazy.drawsAtOnce(index));
  // `auto`: the height it last had here comes before the one it started with.
  const [style] = useState(() => (lazy ? { containIntrinsicBlockSize: `auto ${lazy.heightOf(id, index)}px` } : undefined));
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!drawn && lazy && box.current) return lazy.wait(id, box.current, () => setDrawn(true));
  }, [drawn, lazy, id]);
  useLayoutEffect(() => {
    if (lazy && box.current) return lazy.watch(id, box.current);
  }, [lazy, id]);
  return (
    <MessagePrimitive.Root ref={box} className={className} style={style} data-msg-id={id} data-msg-role={role} data-past={past || !drawn}>
      {drawn ? children : null}
    </MessagePrimitive.Root>
  );
}

/** What the person wrote; an answer sent from a task reads as just the answer, and a quoted reply shows a quiet reference strip. */
const UserText: FC<{ text: string }> = ({ text }) => {
  const t = useT();
  const answer = parseAnswerMessage(text);
  if (answer) {
    return (
      <span className="flex flex-col gap-0.5">
        <span className="text-[11px] text-[var(--text-muted)]">{answer.question ? t.chat_task_answer_to(answer.question) : t.chat_task_answer_on(answer.title)}</span>
        <span>{answer.answer}</span>
      </span>
    );
  }
  const quoted = parseQuotedReply(text);
  if (quoted) {
    return (
      <span className="flex flex-col gap-1.5">
        <span className="tc-quoted-reply">
          {quoted.author && <span className="tc-quoted-reply-author">{quoted.author}</span>}
          <span className="tc-quoted-reply-text">{quoted.quote}</span>
        </span>
        <span>{quoted.body}</span>
      </span>
    );
  }
  return <>{text}</>;
};

/** Sent while a turn ran: said above the message, since it changed that turn. */
function SteeredLabel() {
  const t = useT();
  const steered = useAuiState((s) => (s.message.metadata as { custom?: { steered?: boolean } } | undefined)?.custom?.steered === true);
  return steered ? <div className="mb-1 w-full text-right text-[11px] text-[var(--text-muted)]">{t.chat_steered}</div> : null;
}

/** The text, when there is any: a message can be only files. */
function UserBubble() {
  const hasText = useAuiState((s) => s.message.content.length > 0);
  if (!hasText) return null;
  return (
    <div
      className="max-w-[86%] whitespace-pre-wrap break-words border border-[var(--border)] bg-[var(--surface-hover)] px-3.5 py-2.5 text-[var(--text-primary)]"
      style={{ fontSize: "var(--text-md)", borderRadius: "16px 16px 6px 16px", cornerShape: "squircle", lineHeight: 1.65 } as React.CSSProperties}
    >
      <MessagePrimitive.Parts components={{ Text: UserText }} />
    </div>
  );
}

const UserMessage: FC = () => (
  <MessageAnchor className="mb-[18px] flex flex-col items-end">
    <SteeredLabel />
    <SentAttachments />
    <UserBubble />
    <AgentReaction />
  </MessageAnchor>
);

/**
 * The foot of the chat while its agent works, under whatever it is writing
 * or doing: its icon with Feynest's tiles orbiting it, a word for what it's up
 * to, and how long this turn has run.
 */
function WorkingLine({ agent, transcript }: { agent: string; transcript: ChatTranscript }) {
  const waiting = waitsOnYou(transcript);
  return (
    <div className="tc-enter-fade-up -mt-1 mb-4 flex items-center gap-2 pl-[1px] text-[12.5px] text-[var(--text-muted)]">
      <AgentOrbit icon={agentIcon(agent) ?? null} still={waiting} />
      <WorkingStatus transcript={transcript} waiting={waiting} />
    </div>
  );
}

/** A phase in the person's words. */
function phaseWords(t: ReturnType<typeof useT>, p: Phase): string {
  const w = t.chat_phase;
  switch (p.kind) {
    case "reading": return w.reading(p.name);
    case "editing": return w.editing(p.name);
    case "web_page": return w.web_page(p.host);
    case "browsing": return w.browsing(p.host);
    case "tool": return w.tool(p.tool);
    case "starting": return w.thinking;
    default: return w[p.kind];
  }
}

/**
 * What the agent is doing right now (Reading Composer.tsx, Running tests,
 * Browsing google.com…), with a light passing through it, and how long this
 * turn has run. Before anything comes back, and after long thought, a
 * playful word instead, a new one every few seconds. The plan step it's on,
 * when it keeps a plan.
 */
function WorkingStatus({ transcript, waiting }: { transcript: ChatTranscript; waiting: boolean }) {
  const t = useT();
  const startedAt = turnStartedAt(transcript);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  // Subagents at work say how many, steadily, rather than flicker through each one's steps.
  const subagents = tallyOf(Object.values(transcript.subagentRuns ?? {}).filter(isTopLevel)).running;
  const phase = currentPhase(transcript);
  // How long this phase has lasted: since its key last changed.
  const key = phaseKey(phase);
  const since = useRef({ key, at: Date.now() });
  if (since.current.key !== key) since.current = { key, at: Date.now() };
  const phaseMs = Math.max(0, now - since.current.at);
  const playful = isPlayful(phase, phaseMs);
  const stretch = Math.floor(Math.max(0, phaseMs - (phase.kind === "starting" ? 0 : PLAYFUL_AFTER_MS)) / PLAYFUL_EVERY_MS);
  const label = subagents > 0 && !waiting && (phase.kind === "helper" || phase.kind === "thinking" || phase.kind === "starting") ? t.subagents.working(subagents) : playful ? playfulWord(`${turnSeed(transcript)}:${phase.kind}`, stretch, t.chat_working_words) : phaseWords(t, phase);
  const step = waiting ? null : activeStep(transcript);
  return (
    <>
      <span role="status" className={waiting ? "shrink-0 text-[var(--amber)]" : "tc-working-word shrink-0"}>
        {label}…
      </span>
      {startedAt !== null && (
        <span className="tc-mono shrink-0 text-[11px] text-[var(--text-muted)]" aria-hidden="true">
          {formatElapsed(now - startedAt)}
        </span>
      )}
      {step && (
        <span className="min-w-0 truncate text-[var(--text-muted)]" title={step.text}>
          · {t.chat_phase.step(step.n, step.of)}: {step.text}
        </span>
      )}
    </>
  );
}

/** A line between messages, not a reply: earlier turns summarized, the briefing, a background job's report. */
function NoteMessage() {
  const t = useT();
  const part = useAuiState((s) => s.message.parts[0] as { type?: string; name?: string; data?: { preTokens?: number; text?: string } } | undefined);
  const kind = noteKind(part);
  return (
    <MessageAnchor className="flex flex-col">
      {kind === "briefing" ? (
        <BriefingLine text={part?.data?.text ?? ""} />
      ) : kind === "background" ? (
        <BackgroundReportLine text={part?.data?.text} />
      ) : kind === "wake" ? (
        <WakeLine wake={part?.data as HostWake | undefined} />
      ) : kind === "allowed" ? (
        <AllowedLine text={part?.data?.text} />
      ) : kind === "notice" ? (
        <NoticeLine data={part?.data as NoticeData | undefined} />
      ) : (
        <CompactedDivider preTokens={part?.data?.preTokens} t={t} />
      )}
    </MessageAnchor>
  );
}

/** Which agent the thread is with, for lines that name it. */
const ChatAgentContext = createContext<string>("");

type NoticeData = { text?: string; tone?: "info" | "warn"; code?: "stale_model" | "fallback_model"; model?: string; from?: string; auto?: boolean };

/** Feynest telling the person about the chat itself (T-107): a model it dropped, on one line. */
function NoticeLine({ data }: { data?: NoticeData }) {
  const t = useT();
  const agent = useContext(ChatAgentContext);
  const name = findAgentAdapter(agent)?.displayName ?? agent;
  const line =
    data?.code === "stale_model" && data.model
      ? t.chat_notice_stale_model(data.model, name)
      : data?.code === "fallback_model" && data.model
        ? t.chat_notice_fallback_model(data.model, data.from ?? null, name, data.auto)
        : (data?.text ?? "");
  if (!line) return null;
  return (
    <div className="mb-2 flex min-w-0 items-start gap-1.5 text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
      <span className="mt-[0.5em] h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: data?.tone === "info" ? "var(--text-muted)" : "var(--amber)" }} aria-hidden="true" />
      <span className="min-w-0">{line}</span>
    </div>
  );
}

/** An ask Feynest answered because Full access is on: what it allowed, on one quiet line. */
function AllowedLine({ text }: { text?: string }) {
  const t = useT();
  const line = text ? `${t.chat_auto_allowed} · ${text}` : t.chat_auto_allowed;
  return (
    <div className="mb-2 flex min-w-0 items-center gap-1.5 text-[11px] text-[var(--text-muted)]" title={line}>
      <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="var(--green)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0">
        <path d="M3.5 8.5l3 3 6-7" />
      </svg>
      <span className="min-w-0 truncate">{line}</span>
    </div>
  );
}

/** Before a turn the agent took on its own: what a background job reported, on one quiet line. */
function BackgroundReportLine({ text }: { text?: string }) {
  const t = useT();
  const line = text ? `${t.chat_background_report} · ${text}` : t.chat_background_report;
  return (
    <div className="mb-2 flex min-w-0 items-center gap-1.5 text-[11px] text-[var(--text-muted)]" title={line}>
      <span className="h-1 w-1 shrink-0 rounded-full bg-[var(--text-muted)]" aria-hidden="true" />
      <span className="min-w-0 truncate">{line}</span>
    </div>
  );
}

/** Feynest woke the agent: what happened, on quiet lines, opened for what the agents said. */
function WakeLine({ wake }: { wake?: HostWake }) {
  const t = useT();
  if (!wake) return null;
  const { lines, count, details } = hostWakeView(wake);
  const shown = lines.length ? lines : [wake.kind === "compaction" ? t.chat_wake_reminded(count) : t.chat_wake_updates(count)];
  const said = (
    <span className="min-w-0 break-words">
      {shown.map((line, i) => (
        <span key={i} className="block">
          {line}
        </span>
      ))}
    </span>
  );
  const row = "flex min-w-0 items-start gap-1.5 text-[length:var(--text-xs)] leading-relaxed";
  if (!details) {
    return (
      <div className={`mb-2 ${row} text-[var(--text-muted)]`}>
        <span className="mt-[0.7em] h-1 w-1 shrink-0 rounded-full bg-[var(--text-muted)]" aria-hidden="true" />
        {said}
      </div>
    );
  }
  return (
    <details className="group mb-2 text-[var(--text-muted)]">
      <summary className={`${row} cursor-pointer list-none hover:text-[var(--text-secondary)]`}>
        <svg width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.4" className="mt-[0.4em] shrink-0 transition-transform group-open:rotate-90" aria-hidden="true">
          <path d="M6 4l4 4-4 4" />
        </svg>
        {said}
      </summary>
      <div className="mt-1.5 max-h-[240px] overflow-auto whitespace-pre-wrap break-words tc-sq-ctl border border-[var(--divider)] px-2.5 py-2 text-[length:var(--text-sm)] leading-relaxed text-[var(--text-secondary)]">
        {details}
      </div>
    </details>
  );
}

/** The role briefing Feynest sent when the agent took the seat: a line, opened to read it. */
function BriefingLine({ text }: { text: string }) {
  const t = useT();
  return (
    <details className="group mb-4 text-[12px] text-[var(--text-muted)]">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 hover:text-[var(--text-secondary)]">
        <svg width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.4" className="transition-transform group-open:rotate-90" aria-hidden="true">
          <path d="M6 4l4 4-4 4" />
        </svg>
        {t.chat_briefing_sent}
      </summary>
      <div className="mt-1.5 max-h-[240px] overflow-auto whitespace-pre-wrap tc-sq-ctl border border-[var(--border)] px-2.5 py-2 text-[12px] leading-relaxed text-[var(--text-secondary)]">
        {text}
      </div>
    </details>
  );
}

/**
 * An agent's reply: no header, like your own messages. While the turn runs,
 * the working line under it shows whose it is.
 */
function makeAssistantMessage(): FC {
  return function AssistantMessage() {
    const note = useAuiState((s) => (s.message.metadata as { custom?: { note?: boolean } } | undefined)?.custom?.note === true);
    if (note) return <NoteMessage />;
    return (
      <MessageAnchor className="group/msg relative mb-[18px] flex flex-col gap-1.5">
        <MessagePrimitive.GroupedParts groupBy={groupWork} indicator="never">
          {({ part, children }) => {
            switch (part.type) {
              case "group-work":
                return <WorkRow indices={(part as { indices: readonly number[] }).indices}>{children}</WorkRow>;
              case "text":
                return <TextPart text={part.text} />;
              case "reasoning":
                return (
                  <WorkStep part={part}>
                    <ReasoningPart text={part.text} status={part.status} />
                  </WorkStep>
                );
              case "tool-call":
                return (
                  <WorkStep part={part as unknown as WorkPart}>
                    <ToolCall {...(part as unknown as ToolCardProps)} />
                  </WorkStep>
                );
              case "data":
                return <TurnNote data={part.data} />;
              default:
                return <></>;
            }
          }}
        </MessagePrimitive.GroupedParts>
        <ReactionBar />
      </MessageAnchor>
    );
  };
}

/** The failed turn the card under the thread already speaks for, by message id. */
const RepeatedNoteContext = createContext<string | null>(null);

/** The closing line of a turn that was stopped or failed. */
const TurnNote: FC<{ data: unknown }> = ({ data }) => {
  const t = useT();
  const agent = useContext(ChatAgentContext);
  const repeated = useContext(RepeatedNoteContext);
  const messageId = useAuiState((s) => s.message.id);
  const note = (data ?? {}) as { kind?: string; error?: string; failure?: ChatFailureKind; exited?: boolean };
  if (note.kind === "interrupted") {
    return <div className="mt-0.5 text-[12px] text-[var(--text-muted)]">{t.chat_interrupted}</div>;
  }
  if (messageId === repeated) return null;
  // Its kind in plain words first; the agent's own, under it.
  const headline = note.failure ? failureHeadlineText(t, { kind: note.failure, actions: [], ...(note.exited ? { exited: true } : {}) }, findAgentAdapter(agent)?.displayName ?? agent) : null;
  return (
    <div className="mt-1 tc-sq-card border px-2.5 py-1.5 text-[12px]" style={{ borderColor: "color-mix(in srgb, var(--red) 45%, transparent)", color: "var(--red)" }}>
      {headline && <div className="font-medium">{headline}</div>}
      {(note.error || !headline) && <div className={headline ? "mt-0.5 line-clamp-3 text-[var(--text-secondary)]" : undefined}>{note.error ?? t.chat_turn_failed}</div>}
    </div>
  );
};

/**
 * How a plan goes on, in each agent's own modes: making changes, or asking
 * first. OpenCode has the one mode to work in (Build; what it asks is its
 * settings'), so its plan has the one way to start.
 */
const PLAN_GO_MODES: Record<string, { go: string; ask?: string }> = {
  claude: { go: "acceptEdits", ask: "default" },
  codex: { go: "auto", ask: "read-only" },
  opencode: { go: "build" },
  // agy 1.5.25's modes: default (asks per its settings), accept-edits, auto, plan.
  antigravity: { go: "accept-edits", ask: "default" },
};

/**
 * The frame both cards share: behind the message box when docked, or a
 * glass card above the pill when floating over the canvas.
 */
function CardFrame({ floating, glass, label, inline, children }: PropsWithChildren<{ floating: boolean; glass: string; label: string; inline?: boolean }>) {
  // Inside something else, as on a task: no frame of its own.
  if (inline)
    return (
      <div role="alertdialog" aria-label={label}>
        {children}
      </div>
    );
  return floating ? (
    <div role="alertdialog" aria-label={label} className={`tc-enter-fade-up tc-sq-card border px-0 pb-0 pt-0 ${glass}`} style={{ borderColor: "var(--border-hover)", borderRadius: 16 }}>
      {children}
    </div>
  ) : (
    <div role="alertdialog" aria-label={label} className="tc-behind">
      {children}
    </div>
  );
}

/**
 * A plan the agent is ready to start on. Keep planning opens a box for
 * what should change: the agent stays in plan mode and revises with it,
 * or, left empty, asks what to change. Enter sends; Esc goes back.
 */
function PlanCard({
  plan,
  floating,
  glass,
  onGo,
  canAsk,
  inline,
  busy,
  problem,
  onKeepPlanning,
}: {
  plan: string;
  inline?: boolean;
  busy: boolean;
  problem: AskProblem | null;
  floating: boolean;
  glass: string;
  onGo: (how: "go" | "ask") => void;
  /** Whether there's a mode that asks before edits to start in; without one there's a single Yes. */
  canAsk: boolean;
  onKeepPlanning: (note: string | undefined) => void;
}) {
  const t = useT();
  const [keeping, setKeeping] = useState(false);
  const [note, setNote] = useState("");
  const send = () => onKeepPlanning(note.trim() || undefined);
  const estimate = useMemo(() => estimatePlan(plan), [plan]);
  return (
    <CardFrame floating={floating} glass={glass} inline={inline} label={t.chat_plan_ready}>
      <AskHead kind="plan" label={t.chat_card_plan} title={t.chat_plan_ready} />
      {plan && (
        <div
          className={`${markdownClassName} tc-chat-md tc-sheet-content tc-sq-ctl mx-3 max-h-64 overflow-y-auto bg-[color-mix(in_srgb,var(--bg)_55%,transparent)] px-3 py-2`}
          style={{ fontSize: "var(--text-sm)", boxShadow: "inset 0 0 0 1px var(--border)" }}
          onClick={(e) => handleChatLinkClick(e)}
          dangerouslySetInnerHTML={{ __html: renderChatMarkdown(plan) }}
        />
      )}
      {estimate && (
        <p className="mx-3 mt-2 text-[length:var(--text-sm)] leading-snug text-[var(--text-secondary)]" title={t.chat_plan_workers_hint(estimate.workers)}>
          {[
            t.chat_plan_workers(estimate.workers),
            ...(estimate.agents.length > 0 ? [new Intl.ListFormat(t.chat_plan_list_locale, { type: "conjunction", style: "short" }).format(estimate.agents)] : []),
            estimate.use === "heavy" ? t.chat_plan_use_heavy : t.chat_plan_use_moderate,
          ].join(" · ")}
        </p>
      )}
      {keeping ? (
        <div className="px-3 pb-3 pt-2.5">
          <textarea
            autoFocus
            rows={2}
            value={note}
            placeholder={t.chat_plan_change_placeholder}
            aria-label={t.chat_plan_change_placeholder}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              // The canvas listens globally for single-key shortcuts.
              e.stopPropagation();
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              } else if (e.key === "Escape") {
                e.preventDefault();
                setKeeping(false);
              }
            }}
            className="tc-sq-ctl block max-h-32 w-full resize-none bg-[color-mix(in_srgb,var(--bg)_70%,transparent)] px-2.5 py-1.5 text-[13px] leading-relaxed text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
            style={{ boxShadow: "inset 0 0 0 1px var(--border-hover)" }}
          />
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            <AskProblemLine problem={problem} />
            <button type="button" disabled={busy} className={askButtonClass("primary")} style={askButtonStyle("primary")} onClick={send}>
              {t.chat_plan_keep}
            </button>
            <button type="button" className={askButtonClass("quiet")} onClick={() => setKeeping(false)}>
              {t.chat_plan_back}
            </button>
          </div>
        </div>
      ) : (
        <div className="tc-ask-actions mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-[var(--border)] px-3 py-2.5">
          <AskProblemLine problem={problem} />
          <button type="button" disabled={busy} className={askButtonClass("primary")} style={askButtonStyle("primary")} onClick={() => onGo("go")}>
            {canAsk ? t.chat_plan_go_accept : t.chat_plan_go}
          </button>
          {canAsk && (
            <button type="button" disabled={busy} className={askButtonClass("secondary")} style={askButtonStyle("secondary")} onClick={() => onGo("ask")}>
              {t.chat_plan_go_ask}
            </button>
          )}
          <span className="flex-1" />
          <button type="button" disabled={busy} className={askButtonClass("quiet")} onClick={() => setKeeping(true)}>
            {t.chat_plan_keep}
          </button>
        </div>
      )}
    </CardFrame>
  );
}

/**
 * One approval: what it would run, Allow, Always… (always allow it, or
 * switch to Auto), and Deny… with a line for what to do instead.
 */
function ApprovalCard({
  approval,
  more,
  floating,
  glass,
  inline,
  busy,
  problem,
  onAnswer,
  onSwitchToAuto,
  onFollowUp,
}: {
  approval: PendingApproval;
  inline?: boolean;
  busy: boolean;
  problem: AskProblem | null;
  /** How many more wait behind this one. */
  more: number;
  floating: boolean;
  glass: string;
  onAnswer: OnApproval;
  onSwitchToAuto?: () => void;
  onFollowUp?: (text: string) => void;
}) {
  const t = useT();
  const [alwaysOpen, setAlwaysOpen] = useState(false);
  const [denying, setDenying] = useState(false);
  const menuRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!alwaysOpen) return;
    const close = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setAlwaysOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [alwaysOpen]);
  const input = (typeof approval.input === "object" && approval.input !== null ? approval.input : {}) as Record<string, unknown>;
  const what = approvalSubject(approval.input);
  const title = approvalTitle(t, approval.toolName);
  // Why the agent asks (Codex: network, outside its folder) and where it runs.
  const reason = typeof input.reason === "string" && input.reason.trim() && input.summary === undefined ? input.reason.trim() : "";
  const folder = typeof input.cwd === "string" && input.cwd ? input.cwd.replace(/^file:\/\//, "") : "";
  const why = [reason, folder ? t.chat_approval_in_folder(folder) : ""].filter(Boolean).join(" · ");
  // What "always" does here: Codex keeps a rule it proposed, or allows for the session only.
  const rule = Array.isArray(input.rule) && input.rule.every((w) => typeof w === "string") ? (input.rule as string[]).join(" ") : "";
  const always =
    input.alwaysScope === "rule" && rule
      ? { label: t.chat_approval_allow_rule, hint: t.chat_approval_allow_rule_hint(rule) }
      : input.alwaysScope === "session"
        ? { label: t.chat_approval_allow_session, hint: t.chat_approval_allow_session_hint }
        : { label: t.chat_approval_allow_always, hint: t.chat_approval_allow_always_hint };
  const deny = async (said: string) => {
    // What to do instead only goes once the denial has.
    if ((await onAnswer(approval.requestId, "deny", said || undefined)) && said) onFollowUp?.(said);
  };
  return (
    <CardFrame floating={floating} glass={glass} inline={inline} label={title}>
      <AskHead kind="approval" label={t.chat_card_approval} title={title} meta={more > 0 ? t.chat_approval_more(more) : undefined} />
      <AskWords>{what}</AskWords>
      {why && <p className="mx-3 mt-1 text-[length:var(--text-sm)] leading-snug text-[var(--text-secondary)] [overflow-wrap:anywhere]">{why}</p>}
      {denying ? (
        <AskReply placeholder={t.chat_approval_deny_placeholder} action={t.chat_approval_deny} onSend={(words) => void (busy || deny(words))} onBack={() => setDenying(false)}>
          <AskProblemLine problem={problem} />
        </AskReply>
      ) : (
        <div className="tc-ask-actions mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-[var(--border)] px-3 py-2.5">
          <AskProblemLine problem={problem} />
          <button type="button" disabled={busy} className={askButtonClass("primary")} style={askButtonStyle("primary")} onClick={() => void onAnswer(approval.requestId, "allow_once")}>
            {t.chat_approval_allow_once}
          </button>
          <span ref={menuRef} className="relative">
            <button type="button" disabled={busy} className={askButtonClass("secondary")} style={askButtonStyle("secondary")} aria-haspopup="menu" aria-expanded={alwaysOpen} onClick={() => setAlwaysOpen((v) => !v)}>
              {t.chat_approval_always_menu}
              <svg width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" className="opacity-60">
                <path d="M4 6l4 4 4-4" />
              </svg>
            </button>
            {alwaysOpen && (
              <div role="menu" className="tc-menu-pop !absolute bottom-10 left-0 w-[260px]">
                <button
                  type="button"
                  role="menuitem"
                  className="tc-menu-option !items-start"
                  onClick={() => {
                    setAlwaysOpen(false);
                    void onAnswer(approval.requestId, "allow_always");
                  }}
                >
                  <span className="flex min-w-0 flex-col items-start gap-0.5">
                    <span className="text-[13px] text-[var(--text-primary)]">{always.label}</span>
                    <span className="tc-menu-option-detail [overflow-wrap:anywhere]">{always.hint}</span>
                  </span>
                </button>
                {onSwitchToAuto && (
                  <button
                    type="button"
                    role="menuitem"
                    className="tc-menu-option !items-start"
                    onClick={() => {
                      setAlwaysOpen(false);
                      // The mode first, so what the agent does after this is in Auto.
                      onSwitchToAuto();
                      void onAnswer(approval.requestId, "allow_once");
                    }}
                  >
                    <span className="flex min-w-0 flex-col items-start gap-0.5">
                      <span className="text-[13px] text-[var(--text-primary)]">{t.chat_approval_switch_auto}</span>
                      <span className="tc-menu-option-detail">{t.chat_approval_switch_auto_hint}</span>
                    </span>
                  </button>
                )}
              </div>
            )}
          </span>
          <span className="flex-1" />
          <button type="button" disabled={busy} className={askButtonClass("quiet")} onClick={() => setDenying(true)}>
            {t.chat_approval_deny_more}
          </button>
        </div>
      )}
    </CardFrame>
  );
}

/** Sends a decision. True once it has reached the agent. */
export type OnApproval = (requestId: string, decision: ApprovalDecision, note?: string) => Promise<boolean>;

/** What an approval is for, in a line. */
export function approvalTitle(t: ReturnType<typeof useT>, toolName: string): string {
  return toolName === "ExitPlanMode" ? t.chat_plan_ready : toolName === "Permissions" ? t.chat_approval_permissions : t.chat_approval_title(toolVerb(toolName));
}

/** A command as it will run; access asked for as its summary; else the subject. */
export function approvalSubject(from: unknown): string {
  const input = (typeof from === "object" && from !== null ? from : {}) as Record<string, unknown>;
  return typeof input.command === "string" ? input.command : typeof input.summary === "string" ? input.summary : subjectOf(input) || (JSON.stringify(from) ?? "").slice(0, 200);
}

/** Approvals the agent waits on: behind the message box, or floating over the canvas. */
export function ApprovalCards({
  approvals,
  onAnswer,
  floating = false,
  glass = "",
  inline = false,
  busy = false,
  problem = null,
  onPlanMode,
  onSwitchToAuto,
  onFollowUp,
  agent = "claude",
}: {
  approvals: readonly PendingApproval[];
  /** `note`: keeping on planning, what the person would change; denying, what to do instead. */
  onAnswer: OnApproval;
  /** Being sent: the buttons wait until it's known whether it went. */
  busy?: boolean;
  /** Why it couldn't be sent. */
  problem?: AskProblem | null;
  /** Above the pill, over the canvas: the first request only, on glass. */
  floating?: boolean;
  glass?: string;
  /** Inside something else, as on a task. */
  inline?: boolean;
  /** A plan accepted with how to go on: the mode to work in from here. */
  onPlanMode?: (mode: string) => void;
  /**
   * Allows this and puts the chat in Auto, where the agent decides what's
   * safe without asking. Only when the agent has Auto and isn't in it.
   */
  onSwitchToAuto?: () => void;
  /**
   * What the person said with a denial, for agents that don't hear it with
   * the denial itself (Claude does): sent as their next message.
   */
  onFollowUp?: (text: string) => void;
  /** Whose modes a plan goes on in: Claude's accept-edits or ask, Codex's auto or read-only. */
  agent?: string;
}) {
  if (approvals.length === 0) return null;
  // One at a time: the oldest in front, the count of the rest on it.
  const a = approvals[0];
  const input = (typeof a.input === "object" && a.input !== null ? a.input : {}) as Record<string, unknown>;
  // A plan, done in plan mode: start on it, and how, or keep planning.
  if (a.toolName === "ExitPlanMode") {
    return (
      <PlanCard
        key={a.requestId}
        plan={typeof input.plan === "string" ? input.plan : ""}
        floating={floating}
        glass={glass}
        inline={inline}
        busy={busy}
        problem={problem}
        canAsk={PLAN_GO_MODES[agent]?.ask !== undefined}
        onGo={async (how) => {
          if (!(await onAnswer(a.requestId, "allow_once"))) return;
          const modes = PLAN_GO_MODES[agent];
          onPlanMode?.((how === "ask" ? modes?.ask : modes?.go) ?? (how === "go" ? "acceptEdits" : "default"));
        }}
        onKeepPlanning={(note) => void onAnswer(a.requestId, "deny", note)}
      />
    );
  }
  return (
    <ApprovalCard
      key={a.requestId}
      approval={a}
      inline={inline}
      busy={busy}
      problem={problem}
      more={approvals.length - 1}
      floating={floating}
      glass={glass}
      onAnswer={onAnswer}
      onSwitchToAuto={onSwitchToAuto}
      onFollowUp={agent === "claude" ? undefined : onFollowUp}
    />
  );
}

/** How many of the latest messages a thread draws at first, and how many more each "Show earlier" adds. */
const THREAD_PAGE = 40;

export function ChatThread({
  chatId = null,
  transcript,
  agent,
  onSend,
  onCancel,
  reveal,
  emptyText,
  onScrolledUp,
  repeatedNote = null,
}: {
  /** The live chat this is (its terminal's id): what pictures an agent looked at are fetched by. Null for a past session. */
  chatId?: string | null;
  transcript: ChatTranscript;
  agent: string;
  onSend: (text: string) => Promise<void>;
  onCancel: () => Promise<void>;
  /** What an empty chat says; the manager's own words by default. */
  emptyText?: string;
  /** A message to scroll to, drawing the earlier ones down to it first; `seq` asks again for the same one. */
  reveal?: { id: string; seq: number } | null;
  /** Reports whether the person is scrolled up reading earlier messages (used to fold incoming asks). */
  onScrolledUp?: (scrolledUp: boolean) => void;
  /** The failed turn (its message id) a card right under the thread already speaks for: its note isn't drawn. */
  repeatedNote?: string | null;
}) {
  const t = useT();
  const chatFontScale = usePreferencesStore((s) => s.chatFontScale);
  // Protect the visible chat from inactive LRU eviction while mounted.
  useEffect(() => (chatId ? retainChat(chatId) : undefined), [chatId]);
  // An answer sent as a message is already in its question's card (T-114).
  // Slice to the visible page BEFORE mapping through `toThreadMessages` so hidden
  // history never allocates ThreadPart/WeakMap duplicates.
  const visible = useMemo(() => withoutAnswerEchoes(transcript.messages), [transcript.messages]);
  // A long session runs to a thousand messages and more: drawing them all
  // at once holds the app up, so the thread starts from the latest.
  const [shown, setShown] = useState(THREAD_PAGE);
  const start = Math.max(0, visible.length - shown);
  const page = useMemo(() => (start > 0 ? visible.slice(start) : visible), [visible, start]);
  const messages = useMemo(() => toThreadMessages(page), [page]);
  const viewportRef = useRef<HTMLDivElement>(null);
  const pastKey = useId();
  const inspectorKey = chatId ?? pastKey;
  // The index changes when a subagent starts, not as one works, so its progress redraws only its own row.
  const { subagentRuns } = transcript;
  const startedKey = indexKey(subagentRuns);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const subagentIndex = useMemo(() => indexSubagents(subagentRuns), [startedKey]);
  const strays = useMemo(() => unplacedRuns({ messages: transcript.messages, subagentRuns }), [transcript.messages, subagentRuns]);
  const stillWorking = useMemo(() => tallyOf(Object.values(subagentRuns ?? {}).filter(isTopLevel)).running, [subagentRuns]);
  const splitRef = useRef<HTMLDivElement>(null);
  const inspecting = useSubagentInspector((s) => inspectorKey in s.chats);
  const sheet = useKeepReadingPlace(splitRef, viewportRef, inspectorKey, inspecting);
  const lazy = useMemo(() => new LazyMessages(chatId), [chatId]);
  useMemo(() => lazy.show(messages, start), [lazy, messages, start]);
  useLayoutEffect(() => (viewportRef.current ? lazy.attach(viewportRef.current) : undefined), [lazy]);
  const earlierObserverRef = useRef<{ disconnect: () => void } | null>(null);
  useEffect(() => () => {
    earlierObserverRef.current?.disconnect();
    earlierObserverRef.current = null;
  }, []);
  const showEarlier = () => {
    // What you were reading keeps its place. The earlier messages appear a
    // moment after this component draws, so it's put back as they do.
    earlierObserverRef.current?.disconnect();
    earlierObserverRef.current = null;
    const viewport = viewportRef.current;
    const first = viewport?.querySelector("[data-msg-id]");
    if (viewport && first) {
      const from = first.getBoundingClientRect().top;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const cleanup = () => {
        added.disconnect();
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        if (earlierObserverRef.current === handle) earlierObserverRef.current = null;
      };
      const added = new MutationObserver(() => {
        if (viewport.querySelector("[data-msg-id]") === first) return;
        cleanup();
        if (first.isConnected) viewport.scrollTop += first.getBoundingClientRect().top - from;
      });
      const handle = { disconnect: cleanup };
      earlierObserverRef.current = handle;
      timer = setTimeout(cleanup, 2_000);
      added.observe(viewport, { childList: true, subtree: true });
    }
    setShown((n) => n + THREAD_PAGE);
  };
  useEffect(() => {
    if (!reveal) return;
    const revealBaseId = reveal.id.replace(/:wake-\d+$/, "");
    const index = visible.findIndex((m) => m.id === reveal.id || m.id === revealBaseId);
    if (index < 0) return;
    if (index < start) setShown(visible.length - index);
    const viewport = viewportRef.current;
    const message = () => viewport?.querySelector(`[data-msg-id="${CSS.escape(reveal.id)}"]`);
    // Messages passed on the way may turn out taller or shorter: land on it,
    // unless you scrolled somewhere yourself meanwhile.
    const land = () => {
      stay();
      message()?.scrollIntoView({ block: "start" });
    };
    const stay = () => {
      viewport?.removeEventListener("scrollend", land);
      for (const by of ["wheel", "pointerdown", "keydown"]) window.removeEventListener(by, stay, true);
    };
    // After the frame that draws it.
    const frame = requestAnimationFrame(() => {
      lazy.drawNow(reveal.id);
      viewport?.addEventListener("scrollend", land);
      for (const by of ["wheel", "pointerdown", "keydown"]) window.addEventListener(by, stay, { capture: true, passive: true });
      message()?.scrollIntoView({ block: "start", behavior: "smooth" });
    });
    return () => {
      cancelAnimationFrame(frame);
      stay();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal?.id, reveal?.seq, start]);
  // Sent (or briefed), and nothing back yet: the agent's first event makes
  // the reply. Until then the waiting row is ours alone; the runtime isn't
  // told it's running, or it would draw a second empty reply of its own.
  const awaitingReply = isAwaitingReply(transcript);
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: messages as unknown as ThreadMessageLike[],
    convertMessage: (m) => m,
    isRunning: transcript.running && !awaitingReply,
    onNew: async (message) => {
      const text = message.content
        .map((part) => (part.type === "text" ? part.text : ""))
        .join("")
        .trim();
      if (text) await onSend(text);
    },
    onCancel,
  });
  const AssistantMessage = useMemo(() => makeAssistantMessage(), []);
  const lastTimes = useRef<ReadonlyMap<string, number>>(new Map());
  const turnTimes = useMemo(() => {
    const times = new Map<string, number>();
    for (const m of page) if (m.role === "assistant" && m.done && m.durationMs !== undefined) times.set(m.id, m.durationMs);
    // The same map until a turn ends: every run of work in the chat reads it.
    const was = lastTimes.current;
    if (times.size !== was.size || [...times].some(([id, ms]) => was.get(id) !== ms)) lastTimes.current = times;
    return lastTimes.current;
  }, [page]);

  const agentName = useMemo(() => findAgentAdapter(agent)?.displayName ?? agent, [agent]);
  const forkCapability = useMemo(
    () => effectiveForkCapability(agent, transcript),
    [agent, transcript.sessionId, transcript.capabilities?.fork],
  );
  const latestAssistantId = useMemo(() => lastFinishedAssistantId(transcript.messages), [transcript.messages]);
  const turnIndexById = useMemo(() => buildTurnIndexMap(transcript.messages), [transcript.messages]);
  const handleReply = useMemo(() => {
    if (!chatId) return null;
    return (quote: ChatReplyQuote) => {
      useChatDraftStore.getState().setReplyTo(chatId, quote);
      window.dispatchEvent(new CustomEvent<string>(COMPOSER_FOCUS_EVENT, { detail: chatId }));
    };
  }, [chatId]);
  const messageActionsCtx = useMemo(
    () => ({
      chatId,
      agent,
      agentName,
      forkCapability,
      hasTranscript: transcript.messages.length > 0,
      latestFinishedAssistantId: latestAssistantId,
      turnIndexById,
      onReply: handleReply,
    }),
    [chatId, agent, agentName, forkCapability, transcript.messages.length, latestAssistantId, turnIndexById, handleReply],
  );

  return (
    <ChatAgentContext.Provider value={agent}>
    <ChatIdContext.Provider value={chatId}>
    <MessageActionsContext.Provider value={messageActionsCtx}>
    <InspectorKeyContext.Provider value={inspectorKey}>
    <SubagentIndexContext.Provider value={subagentIndex}>
    <SubagentRunsContext.Provider value={subagentRuns}>
    <TurnTimesContext.Provider value={turnTimes}>
    <RepeatedNoteContext.Provider value={repeatedNote}>
    <LazyMessagesContext.Provider value={lazy}>
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root
        data-chat-surface=""
        className="relative flex min-h-0 flex-1 flex-col"
        style={chatFontStyle(chatFontScale)}
      >
        <ChatTextSizeToast />
        <div ref={splitRef} className="tc-sub-split">
        <ThreadPrimitive.Viewport
          ref={viewportRef}
          className="tc-conversation-scroll relative min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4"
          onScroll={
            onScrolledUp
              ? (e) => {
                  const el = e.currentTarget;
                  onScrolledUp(el.scrollHeight - el.scrollTop - el.clientHeight > 60);
                }
              : undefined
          }
        >
          {start > 0 && (
            <div className="flex justify-center pb-3">
              <button
                type="button"
                className="tc-rail-btn h-7 border border-[var(--border)] px-2.5 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                onClick={showEarlier}
              >
                {t.chat_show_earlier(start)}
              </button>
            </div>
          )}
          <ThreadPrimitive.Empty>
            <div hidden={transcript.queue.items.length > 0} className="py-8 text-center text-[length:var(--text-base)] text-[var(--text-muted)]">{emptyText ?? t.chat_empty}</div>
          </ThreadPrimitive.Empty>
          <ThreadPrimitive.Messages components={{ UserMessage, AssistantMessage }} />
          {strays.length > 0 && <SubagentBatch runs={strays} />}
          {!transcript.running && stillWorking > 0 && (
            <div role="status" className="tc-sub-still tc-enter-fade">
              <span className="tc-sub-dot tc-live-pip" data-phase="working" aria-hidden="true" />
              {t.subagents.stillWorking(stillWorking)}
            </div>
          )}
          {transcript.running && !transcript.failure && !transcript.retry && <WorkingLine agent={agent} transcript={transcript} />}
          {/* Under the working line: said, saved, and not read yet. */}
          <QueuedBubbles transcript={transcript} />
          {/* Finished work shows here at once, before the agent has a turn to say so. */}
          {chatId && <WorkerResultsInline terminalId={chatId} />}
          <SelectionActionPill viewportRef={viewportRef} agentName={agentName} onReply={handleReply} />
        </ThreadPrimitive.Viewport>
        <SubagentInspector chatKey={inspectorKey} chatId={chatId} runs={subagentRuns} sheet={sheet} />
        </div>
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
    </LazyMessagesContext.Provider>
    </RepeatedNoteContext.Provider>
    </TurnTimesContext.Provider>
    </SubagentRunsContext.Provider>
    </SubagentIndexContext.Provider>
    </InspectorKeyContext.Provider>
    </MessageActionsContext.Provider>
    </ChatIdContext.Provider>
    </ChatAgentContext.Provider>
  );
}

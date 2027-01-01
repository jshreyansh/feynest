import { useMemo, type MouseEvent, type ReactNode } from "react";
import { findAgentAdapter, isAgentTerminalType } from "../../shared/agent-adapters";
import { currentTries, isLive, type Task } from "../../shared/task";
import { useCanvasRequestStore, wantsTo } from "../board/canvasRequests";
import { useSecretAskStore } from "../stores/secretAskStore";
import { CloudMark } from "../components/CloudGlyph";
import { isPlainTitle, type CanvasTerminalItem } from "../components/sessionPanelModel";
import { useT } from "../i18n/useT";
import { useAskStore } from "../stores/askStore";
import { useCustomAgentsStore } from "../stores/customAgentsStore";
import { aboutChats, useChatAsks, useManagerChatStore } from "../stores/managerChatStore";
import { useProjectStore } from "../stores/projectStore";
import { agentNames, agentsIn } from "../tasks/agentNames";
import { useTaskStore } from "../tasks/taskStore";
import { agentIcon } from "./agentIcons";
import { approvalSubject, approvalTitle } from "./chat/ChatThread";
import { chatTree, dockAsks, frontAsk, openAsksOf, type DockAsk } from "./chat/dockModel";
import { belongsTo } from "./chat/taskTrayModel";
import { turnSeed, workingWord } from "./chat/workingModel";
import { liveStatus, threadAge, threadLastActivityAt, threadLastSnippet, threadModelLabel } from "./chatListModel";
import { NavRow, StarGlyph, TerminalGlyph } from "./NavParts";
import { commandName, numberNames, type RowMark } from "./navListModel";

/**
 * A live chat or terminal as a row, the same in the index panel and in the
 * rail's list of what's open: who it is, what it's about, and one thing about
 * how it's going. Live chats keep their model and last reply on a second line.
 */

type Dict = ReturnType<typeof useT>;

function askText(ask: DockAsk, t: Dict): string {
  if (ask.kind === "task") return ask.requests[0]?.text || t.chat_sessions_needs_you_heading;
  if (ask.kind === "canvas") return [t.dock.wantsChange[wantsTo(ask.request)], ask.request.titles[0]].filter(Boolean).join(" · ");
  if (ask.kind === "secret") return t.secret_ask.short[ask.ask.operation];
  if (ask.kind === "browser") return ask.ask.what || t.chat_sessions_needs_you_heading;
  if (ask.kind === "report") return ask.report.title || t.chat_sessions_needs_you_heading;
  if (ask.ask.kind === "question") return ask.ask.question.questions[0]?.question || t.chat_sessions_needs_you_heading;
  return [approvalTitle(t, ask.ask.approval.toolName), approvalSubject(ask.ask.approval.input)].filter(Boolean).join(": ");
}

/** What a chat's row shows of it: a chat that only goes on writing redraws nothing here. */
const chatRowsOf = aboutChats((chat) => ({
  seed: turnSeed(chat),
  snippet: threadLastSnippet(chat),
  at: threadLastActivityAt(undefined, chat),
  capabilities: chat.capabilities,
  settings: chat.settings,
  model: chat.model,
}));

/** An agent's own mark: its logo, a registry agent's icon, or its first letter. */
export function AgentMark({ type, customAgentId, label }: { type: string; customAgentId?: string; label?: string }) {
  const custom = useCustomAgentsStore((s) => (customAgentId ? s.agents.find((a) => a.id === customAgentId) : undefined));
  const builtIn = agentIcon(type);
  if (builtIn) return <img src={builtIn} alt="" className="h-4 w-4 object-contain" />;
  if (custom?.iconUrl) return <img src={custom.iconUrl} alt="" className="h-4 w-4 rounded-[3px] bg-white/90 object-contain p-[1px]" />;
  const letter = (custom?.name ?? label ?? type).trim()[0]?.toUpperCase() ?? "A";
  return (
    <span className="inline-flex h-4 w-4 items-center justify-center rounded-[3px] border border-[var(--border)] bg-[var(--surface)] text-[9.5px] font-semibold text-[var(--text-secondary)]">
      {letter}
    </span>
  );
}

export interface ChatRowInfo {
  type: string;
  customAgentId?: string;
  /** Its name, as on its tile. */
  name: string;
  /** What it's asking you, when it is. */
  ask: string | null;
  /** While it works: the word that shimmers, then its tool and task. */
  word: string;
  doing: string;
  /** The last thing it said or finished. */
  snippet: string | null;
  at: string | undefined;
  model: string;
}

/** What every live row on the workdesk says, by one set of rules for wherever it's listed. */
export function useChatRowInfo(): (item: CanvasTerminalItem) => ChatRowInfo {
  const t = useT();
  const projects = useProjectStore((s) => s.projects);
  const chats = useManagerChatStore(chatRowsOf);
  const chatAsks = useChatAsks();
  const earlyAsks = useManagerChatStore((s) => s.earlyAsks);
  const readingAsks = useAskStore((s) => s.reading);
  const canvasRequests = useCanvasRequestStore((s) => s.requests);
  const secrets = useSecretAskStore((s) => s.asks);
  const tasks = useTaskStore((s) => s.tasks);
  const customAgents = useCustomAgentsStore((s) => s.agents);
  const names = useMemo(() => agentNames(agentsIn(projects)), [projects]);
  const terminals = useMemo(() => projects.flatMap((p) => p.worktrees.flatMap((w) => w.terminals)), [projects]);
  const byId = useMemo(() => new Map(terminals.map((terminal) => [terminal.id, terminal])), [terminals]);
  const details = useMemo(() => {
    const all: Task[] = Object.values(tasks);
    return new Map(terminals.map((terminal) => {
      const tree = chatTree(terminal.id, terminals);
      const related = all.filter((task) => belongsTo(task, { chat: terminal.id, workers: tree }));
      const ask = frontAsk(
        dockAsks({ chat: terminal.id, tree, tasks: related, asksOf: (id) => openAsksOf(id, chatAsks[id], earlyAsks[id]), canvas: canvasRequests, secrets }),
        readingAsks[terminal.id],
      );
      const owned = all
        .flatMap((task) => currentTries(task).filter((attempt) => attempt.terminal === terminal.id).map((attempt) => ({ task, attempt })))
        .sort((a, b) => Number(isLive(b.attempt.state)) - Number(isLive(a.attempt.state)) || b.attempt.at.localeCompare(a.attempt.at))[0];
      return [terminal.id, { ask, task: owned?.task, part: owned?.task.parts.find((part) => part.id === owned.attempt.part) }];
    }));
  }, [terminals, tasks, chatAsks, earlyAsks, readingAsks, canvasRequests, secrets]);

  return (item) => {
    const terminal = byId.get(item.terminalId);
    const type = terminal?.type ?? "";
    const chat = chats[item.terminalId];
    const detail = details.get(item.terminalId);
    const custom = terminal?.customAgentId ? customAgents.find((a) => a.id === terminal.customAgentId) : undefined;
    const task = detail?.task;
    return {
      type,
      customAgentId: terminal?.customAgentId,
      name: isPlainTitle(item.title, type) ? (names.get(item.terminalId) ?? item.title) : item.title,
      ask: item.state !== "attention" ? null : detail?.ask ? askText(detail.ask, t) : t.chat_sessions_needs_you_heading,
      word: workingWord(chat ? chat.seed : (item.turnStartedAt ?? item.terminalId), t.chat_working_words),
      doing: [item.currentTool, task && `T-${task.n} · ${detail?.part?.text ?? task.title}`].filter(Boolean).join(" · "),
      snippet: task?.report?.summary || task?.title || chat?.snippet || null,
      at: item.activityAt || chat?.at,
      model: threadModelLabel({ transcript: chat, fallbackAgent: custom?.name ?? findAgentAdapter(type)?.displayName ?? type }),
    };
  };
}

/** A chat's mark, from its state and when you last opened it. */
export function chatMark(item: Pick<CanvasTerminalItem, "state" | "activityAt">, openedAt: number | undefined): RowMark | null {
  const status = liveStatus(item, openedAt);
  return status === "done" ? null : status;
}

export function ChatRow({
  item,
  info,
  mark,
  now,
  selected,
  archived = false,
  menuItem,
  actions,
  onClick,
  onContextMenu,
}: {
  item: CanvasTerminalItem;
  info: ChatRowInfo;
  mark: RowMark | null;
  now: number;
  selected?: boolean;
  /** Put away: always one quiet line. */
  archived?: boolean;
  menuItem?: boolean;
  actions?: ReactNode;
  onClick: () => void;
  onContextMenu?: (e: MouseEvent<HTMLElement>) => void;
}) {
  const t = useT();
  const line: ReactNode = archived
    ? null
    : mark === "need"
      ? info.ask
      : mark === "run"
        ? <><span className="tc-working-shimmer">{info.word}</span>{info.doing && ` · ${info.doing}`}</>
        : info.snippet;
  const detail = archived ? null : (
    <span className="tc-nl-thread-meta">
      {info.model && <span className="tc-nl-model">{info.model}</span>}
      {item.state === "done" && <span className="tc-nl-done">{t.status_done}</span>}
      {line && <span className="tc-nl-snippet">{line}</span>}
    </span>
  );
  // While it waits or works, how long ago it spoke says nothing.
  const age = mark === "need" || mark === "run" ? "" : threadAge(info.at, now);
  return (
    <NavRow
      icon={<AgentMark type={info.type} customAgentId={info.customAgentId} label={info.name} />}
      name={info.name}
      mark={mark}
      line={detail}
      ask={mark === "need"}
      right={<><CloudMark terminalId={item.terminalId} />{item.starred && <StarGlyph label={t.nav_starred} />}{age && <span>{age}</span>}</>}
      lead={mark !== null && !archived}
      dim={archived}
      selected={selected}
      title={[info.name, item.locationLabel, info.model, info.at ? new Date(info.at).toLocaleString() : ""].filter(Boolean).join(" · ")}
      menuItem={menuItem}
      actions={actions}
      onClick={onClick}
      onContextMenu={onContextMenu}
    />
  );
}

/** Every open terminal's name on the workdesk, numbered within its folder. */
export function useTerminalNames(items: readonly CanvasTerminalItem[]): ReadonlyMap<string, string> {
  const projects = useProjectStore((s) => s.projects);
  return useMemo(() => {
    const titles = new Map(items.map((item) => [item.terminalId, item.title]));
    const out = new Map<string, string>();
    for (const project of projects) {
      const shells = project.worktrees.flatMap((w) => w.terminals).filter((term) => titles.has(term.id) && !isAgentTerminalType(term.type));
      const names = numberNames(shells.map((term) => titles.get(term.id) ?? term.title));
      shells.forEach((term, at) => out.set(term.id, names[at]));
    }
    return out;
  }, [projects, items]);
}

/** A terminal is running something when a program other than its shell holds it. */
export const terminalMark = (item: Pick<CanvasTerminalItem, "currentTool">): RowMark | null => (item.currentTool?.trim() ? "run" : null);

export function TerminalRow({
  item,
  name,
  place,
  selected,
  menuItem,
  onClick,
}: {
  item: CanvasTerminalItem;
  name: string;
  /** Its folder, where the list spans several. */
  place?: string;
  selected?: boolean;
  menuItem?: boolean;
  onClick: () => void;
}) {
  const command = commandName(item.currentTool);
  return (
    <NavRow
      icon={<TerminalGlyph />}
      name={name}
      mark={terminalMark(item)}
      right={command ? <span className="tc-nl-diff tc-nl-cmd" title={item.currentTool}>{command}</span> : place ? <span>{place}</span> : null}
      selected={selected}
      title={[name, item.locationLabel].join(" · ")}
      menuItem={menuItem}
      onClick={onClick}
    />
  );
}

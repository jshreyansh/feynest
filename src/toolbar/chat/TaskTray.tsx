import { useMemo, useState } from "react";
import { create } from "zustand";
import { ArrowUpRight, Bot, ChevronDown, ChevronRight } from "lucide-react";
import { useT } from "../../i18n/useT";
import { canResume, isActive, tryOf, type Task, type TaskRequest } from "../../../shared/task";
import { AgentOrbit } from "../../components/AgentOrbit";
import { findTerminal } from "../../actions/terminalLookup";
import { useProjectStore } from "../../stores/projectStore";
import { useTaskStore } from "../../tasks/taskStore";
import { agentNames, agentsIn } from "../../tasks/agentNames";
import { TaskAsks } from "../../tasks/TaskAsks";
import { changeTask, goToTerminal, openTask, sayOnTask } from "../../tasks/taskActions";
import { ago } from "../../tasks/taskWords";
import { useNow } from "../../tasks/useNow";
import { agentIcon } from "../agentIcons";
import { JobBar } from "./JobBar";
import { useTerminalStates } from "./useJobBar";
import { ROWS_SHOWN, buildTray, since, type TrayAgent, type TrayPart, type TrayRow, type TrayView } from "./taskTrayModel";
import { AgentLabel, useAgentLabel } from "../../tasks/ManagerMark";
import "../../tasks/tasks.css";
import "./taskTray.css";

/**
 * The tray above a chat's message box (T-22): the tasks the chat is running,
 * one row each, and under them one line for its shells, monitors and
 * workers (the job bar, folded in). A row opens to its parts with the agent
 * on each, once; what it needs from you sits under the part it's about, one
 * line with the likely answer and the rest under More. With no task it's the
 * job bar alone, as before.
 */

type Dict = ReturnType<typeof useT>;

interface TrayUi {
  open: Record<string, boolean>;
  all: Record<string, boolean>;
  toggle: (key: string) => void;
  setAll: (chat: string, all: boolean) => void;
}

/** Which rows are open, per chat; for this run of Feynest only. */
const useTrayUi = create<TrayUi>((set) => ({
  open: {},
  all: {},
  toggle: (key) => set((s) => ({ open: { ...s.open, [key]: !s.open[key] } })),
  setAll: (chat, all) => set((s) => ({ all: { ...s.all, [chat]: all } })),
}));

/** The tray's rows for one chat, from the board and the canvas. */
export function useTaskTray(chat: string): TrayView {
  const tasks = useTaskStore((s) => s.tasks);
  const projects = useProjectStore((s) => s.projects);
  const stateOf = useTerminalStates();
  return useMemo(() => {
    const names = new Map(agentNames(agentsIn(projects)));
    const types = new Map<string, string>();
    const workers = new Set<string>();
    for (const p of projects)
      for (const w of p.worktrees)
        for (const t of w.terminals) {
          types.set(t.id, t.type);
          if (!names.has(t.id)) names.set(t.id, t.customTitle?.trim() || t.title);
          if (t.parentTerminalId === chat && t.origin === "agent") workers.add(t.id);
        }
    return buildTray({
      tasks: Object.values(tasks),
      chat,
      workers,
      names,
      types,
      busy: (id) => {
        const state = stateOf(id);
        return state === "active" ? true : state === "attention" || state === "idle" || state === "done" ? false : undefined;
      },
    });
  }, [tasks, projects, stateOf, chat]);
}

export function TaskTray({ terminalId, agent, holder }: { terminalId: string; agent: string; /** What the chat's agent is called here, e.g. "Manager". */ holder?: string }) {
  const t = useT();
  const view = useTaskTray(terminalId);
  const all = useTrayUi((s) => !!s.all[terminalId]);
  if (view.rows.length === 0) return <JobBar terminalId={terminalId} agent={agent} />;
  const shown = all ? view.rows : view.rows.slice(0, ROWS_SHOWN);
  const hidden = view.rows.length - shown.length;
  return (
    <div className="tc-behind tc-tray" role="region" aria-label={t.tb.tray.label}>
      {shown.map((row) => (
        <Row key={row.task.id} row={row} chat={terminalId} holder={holder} t={t} />
      ))}
      {(hidden > 0 || (all && view.rows.length > ROWS_SHOWN)) && (
        <button type="button" className="tc-tray-more" onClick={() => useTrayUi.getState().setAll(terminalId, !all)}>
          {hidden > 0 ? t.tb.tray.more(hidden) : t.tb.tray.fewer}
        </button>
      )}
      <JobBar terminalId={terminalId} agent={agent} embedded skipWorkers={view.shown} />
    </div>
  );
}

/** Done parts filled, the one being worked on half, the rest empty. */
function Segments({ row }: { row: TrayRow }) {
  if (row.partsTotal === 0) return null;
  return (
    <span className="tc-tray-segs" aria-hidden="true">
      {row.parts.map((p) => (
        <span key={p.id} data-state={p.state} />
      ))}
    </span>
  );
}

function RowMeta({ row, open, t }: { row: TrayRow; open: boolean; t: Dict }) {
  const w = t.tb.tray;
  const count = row.partsTotal > 0 ? `${row.partsDone}/${row.partsTotal}` : null;
  if (row.tone === "needs")
    return <span className="tc-tray-meta" data-tone="needs">{open || !row.first ? w.needsYouShort : w.needsYou(row.first.byName)}</span>;
  if (row.tone === "check")
    return (
      <span className="tc-tray-meta">
        <Segments row={row} />
        <span>{w.done}</span>
        <span className="tc-tray-sep">·</span>
        <span className="tc-tray-check">{w.checkIt}</span>
      </span>
    );
  if (row.tone === "queued") return <span className="tc-tray-meta">{row.queuedFor ? w.queuedFor(row.queuedFor) : t.tb.runs.queued}</span>;
  return (
    <span className="tc-tray-meta">
      <Segments row={row} />
      {count && <span className="tabular-nums">{count}</span>}
      {!open && row.working > 0 && (
        <>
          {count && <span className="tc-tray-sep tc-tray-wide">·</span>}
          <span className="tc-tray-wide">{w.working(row.working)}</span>
        </>
      )}
    </span>
  );
}

function Row({ row, chat, holder, t }: { row: TrayRow; chat: string; holder?: string; t: Dict }) {
  const key = `${chat}:${row.task.id}`;
  const open = useTrayUi((s) => !!s.open[key]);
  const Chev = open ? ChevronDown : ChevronRight;
  return (
    <div className="tc-tray-task" data-tone={row.tone} data-open={open || undefined}>
      <button type="button" className="tc-tray-row" aria-expanded={open} title={open ? t.tb.tray.collapse : t.tb.tray.expand} onClick={() => useTrayUi.getState().toggle(key)}>
        <span className="tc-tray-dot" data-tone={row.tone} aria-hidden="true" />
        <span className="tc-tray-id">{`T-${row.task.n}`}</span>
        <span className="tc-tray-title">{row.task.title || t.tb.untitled}</span>
        <RowMeta row={row} open={open} t={t} />
        <Chev size={14} className="tc-tray-chev" aria-hidden="true" />
      </button>
      {open && <Body row={row} holder={holder} t={t} />}
    </div>
  );
}

function Body({ row, holder, t }: { row: TrayRow; holder?: string; t: Dict }) {
  const { task } = row;
  const w = t.tb.tray;
  const foot = row.first && row.first.kind !== "check" && row.carries > 0 ? t.tb.carriesOn(row.carries) : row.coordinating && holder ? w.coordinating(holder) : null;
  return (
    <div className="tc-tray-body">
      {row.parts.map((p) => (
        <PartLine key={p.id} part={p} task={task} t={t} />
      ))}
      {row.agents.length > 0 && (
        <div className="tc-tray-part">
          <span className="tc-tray-dot" data-state="doing" aria-hidden="true" />
          <span className="tc-tray-ptext">{w.wholeTask}</span>
          <span className="tc-tray-agents">
            {row.agents.map((a) => (
              <AgentChip key={a.tryId} agent={a} t={t} />
            ))}
          </span>
        </div>
      )}
      {row.asks.map((r) => (
        <TrayAsk key={r.id} task={task} request={r} t={t} />
      ))}
      <div className="tc-tray-foot">
        <span className="min-w-0 truncate">{foot}</span>
        <button type="button" className="tc-tray-link" onClick={() => openTask(task.id)}>
          {w.openTask}
          <ArrowUpRight size={12} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

function PartLine({ part, task, t }: { part: TrayPart; task: Task; t: Dict }) {
  const w = t.tb.tray;
  const asking = part.asks.some((r) => r.kind !== "check");
  return (
    <>
      <div className="tc-tray-part" data-state={part.state}>
        <span className="tc-tray-dot" data-state={part.state} data-tone={asking ? "needs" : undefined} aria-hidden="true" />
        <span className="tc-tray-ptext" title={part.text}>
          {part.text}
        </span>
        {part.agent ? (
          <AgentChip agent={part.agent} t={t} />
        ) : (
          <span className="tc-tray-unassigned">{part.meantFor ? w.meantFor(part.meantFor) : part.state === "done" ? w.done : w.unassigned}</span>
        )}
      </div>
      {part.asks.map((r) => (
        <TrayAsk key={r.id} task={task} request={r} t={t} />
      ))}
    </>
  );
}

/** A part's words, short enough for a chip. */
const clip = (text: string) => (text.length > 28 ? `${text.slice(0, 27).trimEnd()}…` : text);

/**
 * Who's on it: its own logo, with Feynest's tiles revolving around it while it
 * works (as at the foot of the manager chat), held still while it waits.
 * Takes you to its tile.
 */
function AgentChip({ agent, t }: { agent: TrayAgent; t: Dict }) {
  const now = useNow();
  const icon = agentIcon(agent.type) ?? null;
  const ring = agent.tone === "working" || agent.tone === "waiting" || agent.tone === "quiet";
  const took = agent.tone === "working" ? since(agent.since, now) : null;
  // Queued says what it runs after, so it doesn't read as stuck beside the same agent's working row.
  const word = agent.tone === "queued" && agent.after ? t.tb.tray.after(clip(agent.after)) : t.tb.tray.tones[agent.tone];
  return (
    <button
      type="button"
      className="tc-tray-agent"
      data-tone={agent.tone}
      disabled={!agent.here}
      title={[agent.here ? t.tb.tray.goToAgent(agent.name) : t.tb.tray.gone, agent.tone === "queued" && agent.after ? t.tb.tray.after(agent.after) : null].filter(Boolean).join("\n")}
      onClick={() => goToTerminal(agent.terminal)}
    >
      <span className="tc-tray-logo" data-spinning={agent.spinning || undefined}>
        {ring ? (
          <AgentOrbit icon={icon} still={!agent.spinning} />
        ) : icon ? (
          <img src={icon} alt="" width={14} height={14} />
        ) : (
          <Bot size={13} aria-hidden="true" />
        )}
      </span>
      <span className="tc-tray-agent-name"><AgentLabel terminal={agent.terminal} name={agent.name} /></span>
      <span className="tc-tray-agent-st">{took ? `${word} · ${took}` : word}</span>
    </button>
  );
}

/**
 * What it needs from you, in one line: what happened, the likely answer, and
 * the whole card (the board's own, TaskAsks) under More.
 */
function TrayAsk({ task, request, t }: { task: Task; request: TaskRequest; t: Dict }) {
  const now = useNow();
  const [more, setMore] = useState(false);
  const nameAs = useAgentLabel();
  const w = t.tb.tray;
  const at = tryOf(task, request.try);
  const terminal = at && findTerminal(at.terminal) ? at.terminal : null;
  // One agent's questions are answered together, as on the board.
  const group = request.kind === "decide" ? task.requests.filter((r) => r.kind === "decide" && r.by === request.by && (!r.answer || r.answer.failed)) : [request];
  if (more)
    return (
      <div className="tc-tray-ask" data-more="true">
        <TaskAsks task={task} requests={group} />
        <button type="button" className="tc-tray-ask-less" onClick={() => setMore(false)}>
          {w.lessActions}
        </button>
      </div>
    );
  const by = nameAs(tryOf(task, request.try)?.terminal, request.byName);
  const label = request.answer?.failed ? t.tb.notDelivered(request.answer.failed) : request.kind === "stuck" ? t.tb.stuckWith(by) : request.kind === "check" ? t.tb.checkFrom(by) : t.tb.reasons[request.kind];
  const primary = ((): { label: string; run: () => void } | null => {
    if (request.answer?.failed) return { label: w.review, run: () => setMore(true) };
    switch (request.kind) {
      case "check":
        return { label: t.tb.looksGood, run: () => void changeTask(task, { op: "accept" }) };
      case "stuck":
        if (at && isActive(at.state)) return { label: t.tb.giveTime, run: () => void changeTask(task, { op: "dismiss", request: request.id }) };
        if (at && terminal && canResume(at.state) && at.state !== "quiet") return { label: t.tb.carryOn, run: () => void sayOnTask(task, t.tb.carryOnText, at.id) };
        return null;
      case "decide":
        return { label: w.answer, run: () => setMore(true) };
      default:
        // Before something that can't be undone, the very words: never one press from a line cut short.
        return { label: w.review, run: () => setMore(true) };
    }
  })();
  return (
    <div className="tc-tray-ask" data-kind={request.kind}>
      <div className="tc-tray-ask-what">
        <b>{label}</b>
        <span className="tc-tray-ask-text" title={request.text}>
          {request.text}
        </span>
        <span className="tc-tray-ask-when">{t.tb.waited(ago(request.at, now))}</span>
      </div>
      <div className="tc-tray-ask-acts">
        {primary && (
          <button type="button" className="tc-tray-btn" data-tone="primary" onClick={primary.run}>
            {primary.label}
          </button>
        )}
        {terminal && (
          <button type="button" className="tc-tray-btn" onClick={() => goToTerminal(terminal)}>
            {w.openTile}
          </button>
        )}
        <button type="button" className="tc-tray-btn" data-tone="ghost" onClick={() => setMore(true)}>
          {w.moreActions}
          <ChevronDown size={11} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

import { useMemo, useState, type ReactNode } from "react";
import { create } from "zustand";
import { ArrowUpRight, Bot, ChevronDown, ChevronRight } from "lucide-react";
import { useT } from "../../i18n/useT";
import { tryOf, type Task, type TaskRequest } from "../../../shared/task";
import { AgentOrbit } from "../../components/AgentOrbit";
import { useProjectStore } from "../../stores/projectStore";
import { useTaskStore } from "../../tasks/taskStore";
import { agentNames, agentsIn } from "../../tasks/agentNames";
import { TaskAsks } from "../../tasks/TaskAsks";
import { changeTask, goToTerminal, openTask } from "../../tasks/taskActions";
import { ago } from "../../tasks/taskWords";
import { useNow } from "../../tasks/useNow";
import { agentIcon } from "../agentIcons";
import { asksOnTask, chatTree, type DockAsk } from "./dockModel";
import type { AgentWork } from "./chatWorkModel";
import { useTerminalStates } from "./useJobBar";
import { ROWS_SHOWN, buildTray, since, type TrayAgent, type TrayPart, type TrayRow, type TrayView } from "./taskTrayModel";
import { AgentLabel, useAgentLabel } from "../../tasks/ManagerMark";
import "../../tasks/tasks.css";
import "./taskTray.css";

/**
 * The task rows inside Activity (T-114 / T-22): the tasks this chat is running,
 * one row each, opening to their parts and the agent on each, once. Open asks
 * live in NeedsYou above the composer; a task row only shows a jump badge
 * ("2 asks") that focuses NeedsYou on that task's first ask. Finished tasks
 * waiting for a look ("check") keep their lightweight Looks good / More row.
 */

type Dict = ReturnType<typeof useT>;

interface TrayUi {
  open: Record<string, boolean>;
  all: Record<string, boolean>;
  setOpen: (key: string, open: boolean) => void;
  setAll: (chat: string, all: boolean) => void;
}

/** Which rows are open, per chat; for this run of Feynest only. */
const useTrayUi = create<TrayUi>((set) => ({
  open: {},
  all: {},
  setOpen: (key, open) => set((s) => ({ open: { ...s.open, [key]: open } })),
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
    const allTerminals = projects.flatMap((p) => p.worktrees.flatMap((w) => w.terminals));
    const workers = chatTree(chat, allTerminals);
    for (const t of allTerminals) {
      types.set(t.id, t.type);
      if (!names.has(t.id)) names.set(t.id, t.customTitle?.trim() || t.title);
    }
    return buildTray({
      tasks: Object.values(tasks),
      chat,
      workers,
      names,
      types,
      // Only a turn that is on counts as busy; not knowing isn't working.
      busy: (id) => stateOf(id) === "working",
    });
  }, [tasks, projects, stateOf, chat]);
}

/** What the chat knows of the agents on its tasks, and how to show what can be done about each. */
interface TaskWork {
  of: ReadonlyMap<string, AgentWork>;
  /** The one try each agent's work is shown under: it can be on several. */
  under: ReadonlyMap<string, string>;
  render: (work: AgentWork) => ReactNode;
}

const NO_WORK: ReadonlyMap<string, AgentWork> = new Map();

const agentsOf = (row: TrayRow): TrayAgent[] => [...row.parts.flatMap((p) => (p.agent ? [p.agent] : [])), ...row.agents];

/** Something under this task failed or waits to be delivered: it isn't left out or closed. */
const pressing = (row: TrayRow, work: TaskWork) => agentsOf(row).some((a) => work.under.get(a.terminal) === a.tryId && work.of.get(a.terminal)?.section === "attention");

/** Task rows rendered inside expanded Activity. */
export function TaskRows({
  terminalId,
  view,
  asks,
  holder,
  work = NO_WORK,
  renderWork,
  onJumpToAsk,
}: {
  terminalId: string;
  view: TrayView;
  asks: readonly DockAsk[];
  holder?: string;
  /** The chat's agents on these tasks, by terminal (chatWorkModel). */
  work?: ReadonlyMap<string, AgentWork>;
  renderWork?: (work: AgentWork) => ReactNode;
  onJumpToAsk: (askKey: string) => void;
}) {
  const t = useT();
  const all = useTrayUi((s) => !!s.all[terminalId]);
  if (view.rows.length === 0) return null;
  const under = new Map<string, string>();
  for (const a of view.rows.flatMap(agentsOf)) if (!under.has(a.terminal)) under.set(a.terminal, a.tryId);
  const known: TaskWork = { of: work, under, render: renderWork ?? (() => null) };
  const shown = all ? view.rows : view.rows.filter((r, i) => i < ROWS_SHOWN || pressing(r, known));
  const hidden = view.rows.length - shown.length;
  return (
    <div className="tc-tray" role="region" aria-label={t.tb.tray.label}>
      {shown.map((row) => (
        <Row
          key={row.task.id}
          row={row}
          chat={terminalId}
          taskAsks={asksOnTask(asks, row.task.id)}
          holder={holder}
          work={known}
          onJumpToAsk={onJumpToAsk}
          t={t}
        />
      ))}
      {(hidden > 0 || (all && view.rows.length > ROWS_SHOWN)) && (
        <button type="button" className="tc-tray-more" onClick={() => useTrayUi.getState().setAll(terminalId, !all)}>
          {hidden > 0 ? t.tb.tray.more(hidden) : t.tb.tray.fewer}
        </button>
      )}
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
  const working = new Set(agentsOf(row).filter((a) => a.spinning).map((a) => a.terminal)).size;
  const count = row.partsTotal > 0 ? `${row.partsDone}/${row.partsTotal}` : null;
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
      {!open && working > 0 && (
        <>
          {count && <span className="tc-tray-sep tc-tray-wide">·</span>}
          <span className="tc-tray-wide">{w.working(working)}</span>
        </>
      )}
    </span>
  );
}

function Row({
  row,
  chat,
  taskAsks,
  holder,
  work,
  onJumpToAsk,
  t,
}: {
  row: TrayRow;
  chat: string;
  taskAsks: readonly DockAsk[];
  holder?: string;
  work: TaskWork;
  onJumpToAsk: (askKey: string) => void;
  t: Dict;
}) {
  const key = `${chat}:${row.task.id}`;
  const chosen = useTrayUi((s) => s.open[key]);
  const open = chosen ?? pressing(row, work);
  const Chev = open ? ChevronDown : ChevronRight;
  const hasAsks = taskAsks.length > 0;
  return (
    <div className="tc-tray-task" data-tone={hasAsks ? "needs" : row.tone} data-open={open || undefined}>
      <div className="tc-tray-row-wrap">
        <button type="button" className="tc-tray-row" aria-expanded={open} title={open ? t.tb.tray.collapse : t.tb.tray.expand} onClick={() => useTrayUi.getState().setOpen(key, !open)}>
          <span className="tc-tray-dot" data-tone={hasAsks ? "needs" : row.tone} aria-hidden="true" />
          <span className="tc-tray-id">{`T-${row.task.n}`}</span>
          <span className="tc-tray-title">{row.task.title || t.tb.untitled}</span>
          {!hasAsks && <RowMeta row={row} open={open} t={t} />}
          <Chev size={14} strokeWidth={1.75} className="tc-tray-chev" aria-hidden="true" />
        </button>
        {hasAsks && (
          <button
            type="button"
            className="tc-tray-ask-pill"
            title={t.dock.goToAsks}
            onClick={() => onJumpToAsk(taskAsks[0].key)}
          >
            {t.dock.asks(taskAsks.length)}
          </button>
        )}
      </div>
      {open && <Body row={row} holder={holder} work={work} t={t} />}
    </div>
  );
}

/** What can be done about an agent's work, under the first try of its that's listed. */
function WorkUnder({ agent, work }: { agent: TrayAgent; work: TaskWork }) {
  const its = work.of.get(agent.terminal);
  return its && work.under.get(agent.terminal) === agent.tryId ? <>{work.render(its)}</> : null;
}

function Body({ row, holder, work, t }: { row: TrayRow; holder?: string; work: TaskWork; t: Dict }) {
  const { task } = row;
  const w = t.tb.tray;
  const checks = row.asks.filter((r) => r.kind === "check");
  const foot = row.first && row.first.kind !== "check" && row.carries > 0 ? t.tb.carriesOn(row.carries) : row.coordinating && holder ? w.coordinating(holder) : null;
  return (
    <div className="tc-tray-body">
      {row.parts.map((p) => (
        <PartLine key={p.id} part={p} task={task} work={work} t={t} />
      ))}
      {row.agents.length > 0 && (
        <div className="tc-tray-part">
          <span className="tc-tray-dot" data-state="doing" aria-hidden="true" />
          <span className="tc-tray-ptext">{w.wholeTask}</span>
          <div className="tc-tray-agents">
            {row.agents.map((a) => (
              <div className="tc-tray-worker" key={a.tryId}>
                <AgentChip agent={a} work={work.of.get(a.terminal)} t={t} />
                <WorkUnder agent={a} work={work} />
              </div>
            ))}
          </div>
        </div>
      )}
      {checks.map((r) => (
        <CheckRow key={r.id} task={task} request={r} t={t} />
      ))}
      <div className="tc-tray-foot">
        <span className="min-w-0 truncate">{foot}</span>
        <button type="button" className="tc-tray-link" onClick={() => openTask(task.id)}>
          {w.openTask}
          <ArrowUpRight size={12} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

function PartLine({ part, task, work, t }: { part: TrayPart; task: Task; work: TaskWork; t: Dict }) {
  const w = t.tb.tray;
  const asking = part.asks.some((r) => r.kind !== "check");
  const checks = part.asks.filter((r) => r.kind === "check");
  return (
    <>
      <div className="tc-tray-part" data-state={part.state} data-worker={!!part.agent || undefined}>
        <span className="tc-tray-dot" data-state={part.state} data-tone={asking ? "needs" : undefined} aria-hidden="true" />
        <span className="tc-tray-ptext" title={part.text}>
          {part.text}
        </span>
        {part.agent ? (
          <div className="tc-tray-worker">
            <AgentChip agent={part.agent} work={work.of.get(part.agent.terminal)} t={t} />
            <WorkUnder agent={part.agent} work={work} />
          </div>
        ) : (
          <span className="tc-tray-unassigned">{part.meantFor ? w.meantFor(part.meantFor) : part.state === "done" ? w.done : w.unassigned}</span>
        )}
      </div>
      {checks.map((r) => (
        <CheckRow key={r.id} task={task} request={r} t={t} />
      ))}
    </>
  );
}

/** A finished task waiting for a look (not an ask; stays on its Activity row). */
function CheckRow({ task, request, t }: { task: Task; request: TaskRequest; t: Dict }) {
  const now = useNow();
  const [more, setMore] = useState(false);
  const nameAs = useAgentLabel();
  const w = t.tb.tray;
  if (more) {
    return (
      <div className="tc-tray-ask" data-kind="check" data-more="true">
        <TaskAsks task={task} requests={[request]} />
        <button type="button" className="tc-tray-ask-less" onClick={() => setMore(false)}>
          {w.lessActions}
        </button>
      </div>
    );
  }
  const by = nameAs(tryOf(task, request.try)?.terminal, request.byName);
  // Check requests store a 200-character preview. Read the matching report so
  // a sentence never ends halfway through a word (older requests still stand).
  const report = task.report;
  const summary = report && report.try === request.try && report.summary.startsWith(request.text) ? report.summary : request.text;
  return (
    <div className="tc-tray-ask" data-kind="check">
      <div className="tc-tray-ask-what">
        <b>{t.tb.checkFrom(by)}</b>
        <span className="tc-tray-ask-text" title={summary} tabIndex={summary.length > 300 ? 0 : undefined}>
          {summary}
        </span>
        <span className="tc-tray-ask-when">{t.tb.waited(ago(request.at, now))}</span>
      </div>
      <div className="tc-tray-ask-acts">
        <button type="button" className="tc-tray-btn" data-tone="primary" onClick={() => void changeTask(task, { op: "accept" })}>
          {t.tb.looksGood}
        </button>
        <button type="button" className="tc-tray-btn" data-tone="ghost" onClick={() => setMore(true)}>
          {w.moreActions}
          <ChevronDown size={12} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

/** A part's words, short enough for a chip. */
const clip = (text: string) => (text.length > 28 ? `${text.slice(0, 28).replace(/\s+\S*$/, "").trimEnd() || text.slice(0, 27)}…` : text);

/**
 * Who's on it: its own logo, with Feynest's tiles revolving around it while it
 * works (as at the foot of the manager chat), held still while it waits.
 * Takes you to its tile.
 */
function AgentChip({ agent, work, t }: { agent: TrayAgent; work?: AgentWork; t: Dict }) {
  const now = useNow();
  const icon = agentIcon(agent.type) ?? null;
  const ring = agent.tone === "working" || agent.tone === "waiting" || agent.tone === "quiet";
  // On the task, but its turn isn't on: say what it's doing instead.
  const notNow = agent.tone === "working" && !agent.spinning;
  const took = agent.tone === "working" && !notNow ? since(agent.since, now) : null;
  const word = agent.tone === "queued" && agent.after ? t.tb.tray.after(clip(agent.after)) : notNow ? t.orch.state[work?.state ?? "unknown"].toLowerCase() : t.tb.tray.tones[agent.tone];
  return (
    <button
      type="button"
      className="tc-tray-agent"
      data-tone={notNow ? "quiet" : agent.tone}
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

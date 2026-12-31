import { createContext, memo, useContext, useEffect, useId, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import type { SubagentRun } from "../../../shared/chat-subagents";
import { Button } from "../../components/ui/parts";
import { useT } from "../../i18n/useT";
import { agentIcon } from "../agentIcons";
import { shortAge } from "./chatWorkModel";
import { reviewSubagentAsk, useSubagentInspector } from "./subagentInspectorStore";
import {
  activityOf,
  clock,
  elapsedOf,
  elapsedOfGroup,
  firstLine,
  isLivePhase,
  phaseOf,
  staysInSight,
  tallyOf,
  type SubagentTally,
} from "./subagentModel";
import "./subagents.css";

/**
 * A conversation's own subagents, in the thread where they were started. One
 * is a quiet row; several started together are one card with a line each.
 * What failed or needs you never folds away.
 */

type Dict = ReturnType<typeof useT>;

/** Which chat's inspector the rows open. A past session has one too, under a key of its own. */
export const InspectorKeyContext = createContext<string>("");

/** How many of a group's rows show before "Show all". */
export const GROUP_SHOWN = 3;

/** The time, each second while something is live. */
export function useSecond(live: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [live]);
  return now;
}

/** Its own component, so a second passing redraws four digits and not the card. */
export function Elapsed({ runs }: { runs: readonly SubagentRun[] }) {
  const now = useSecond(runs.some((r) => isLivePhase(phaseOf(r))));
  const ms = runs.length === 1 ? elapsedOf(runs[0], now) : elapsedOfGroup(runs, now);
  return ms === null ? null : <span className="tc-sub-time">{clock(ms)}</span>;
}

/** Colour only where something is wrong or waits on you: healthy work is a neutral pulse. */
export function SubagentDot({ run }: { run: SubagentRun }) {
  const phase = phaseOf(run);
  return <span className={`tc-sub-dot${phase === "working" ? " tc-live-pip" : ""}`} data-phase={phase} aria-hidden="true" />;
}

export const nameOf = (run: SubagentRun, t: Dict): string => run.title.trim() || run.role || t.subagents.count(1);

/** "5 subagents · 3 running · 2 finished"; "5 subagents finished" once that's all there is to say. */
export function tallyWords(tally: SubagentTally, t: Dict): string {
  const w = t.subagents;
  if (tally.finished === tally.total) return w.finished(tally.total);
  const parts = [
    tally.needsYou > 0 && w.n.needsYou(tally.needsYou),
    tally.running > 0 && w.n.running(tally.running),
    tally.finished > 0 && w.n.finished(tally.finished),
    tally.failed > 0 && w.n.failed(tally.failed),
    tally.stopped > 0 && w.n.stopped(tally.stopped),
    tally.lost > 0 && w.n.lost(tally.lost),
  ].filter(Boolean);
  const head = tally.needsYou + tally.running === 0 && tally.lost === 0 ? w.settled(tally.total) : w.count(tally.total);
  return [head, ...parts].join(" · ");
}

export function InspectButton({ run, chat }: { run: SubagentRun; chat: string }) {
  const t = useT();
  return (
    <Button
      size="sm"
      tone="quiet"
      className="tc-sub-inspect"
      data-sub-inspect={run.id}
      aria-label={t.subagents.inspectNamed(nameOf(run, t))}
      onClick={(e) => useSubagentInspector.getState().open(chat, run, e.currentTarget)}
    >
      {t.subagents.inspect}
    </Button>
  );
}

/** The brief, the latest thing seen, and what came back: enough to decide whether to inspect. */
function Peek({ run, id }: { run: SubagentRun; id: string }) {
  const t = useT();
  const w = t.subagents;
  const phase = phaseOf(run);
  const calls = run.usage?.toolCalls;
  const facts = [run.role, run.model, run.background === true ? w.background : null, calls ? w.toolCalls(calls) : null].filter(Boolean).join(" · ");
  const latest = isLivePhase(phase) || phase === "lost" ? run.headline?.trim() : null;
  const age = phase === "lost" ? shortAge(Date.now() - Date.parse(run.observedAt)) : null;
  return (
    <div id={id} className="tc-sub-peek">
      {run.brief && (
        <PeekLine label={w.brief}>
          <span className="tc-sub-clamp">{run.brief}</span>
        </PeekLine>
      )}
      {latest && <PeekLine label={w.latest}>{latest}</PeekLine>}
      {run.error && (
        <PeekLine label={w.error}>
          <span className="tc-sub-clamp" data-tone="err">{run.error}</span>
        </PeekLine>
      )}
      {run.result?.text && (
        <PeekLine label={w.result}>
          <span className="tc-sub-clamp">{firstLine(run.result.text, 400)}</span>
        </PeekLine>
      )}
      {(facts || age) && <p className="tc-sub-facts">{[facts, age && w.lastSeen(age)].filter(Boolean).join(" · ")}</p>}
      {!run.brief && !latest && !run.error && !run.result?.text && !facts && <p className="tc-sub-facts">{w.noActivity}</p>}
    </div>
  );
}

const PeekLine = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="tc-sub-peek-line">
    <span className="tc-sub-label">{label}</span>
    <span className="tc-sub-said">{children}</span>
  </div>
);

/** One subagent. Drawn again only when its own run changes. */
export const SubagentRow = memo(function SubagentRow({ run, lone = false }: { run: SubagentRun; lone?: boolean }) {
  const t = useT();
  const chat = useContext(InspectorKeyContext);
  const [open, setOpen] = useState(false);
  const peekId = useId();
  const selected = useSubagentInspector((s) => s.chats[chat]?.runId === run.id);
  const phase = phaseOf(run);
  const name = nameOf(run, t);
  const activity = activityOf(run, t.subagents.activity);
  const icon = lone ? agentIcon(run.provider, run.customAgentId) : undefined;
  return (
    <div className={lone ? "tc-sub-card" : "tc-sub-item"} data-sub-run={run.id} data-phase={phase} data-selected={selected || undefined}>
      <div className="tc-sub-head">
        <button
          type="button"
          className="tc-sub-main"
          aria-expanded={open}
          aria-controls={open ? peekId : undefined}
          aria-label={`${t.subagents.peek(name)}. ${activity}`}
          onClick={() => setOpen((v) => !v)}
        >
          <ChevronRight size={12} strokeWidth={2} className="tc-sub-chev" data-open={open || undefined} aria-hidden="true" />
          <SubagentDot run={run} />
          {icon && <img src={icon} alt="" className="tc-sub-icon" draggable={false} />}
          <span className="tc-sub-title">{name}</span>
          <span className="tc-sub-activity" title={activity}>{activity}</span>
          <Elapsed runs={[run]} />
        </button>
        {phase === "needs_you" && (
          <Button size="sm" onClick={() => reviewSubagentAsk(run.chatId, run)}>
            {run.attention?.kind === "question" ? t.subagents.answer : t.subagents.review}
          </Button>
        )}
        <InspectButton run={run} chat={chat} />
      </div>
      {open && <Peek run={run} id={peekId} />}
    </div>
  );
});

/** Which of a group's rows show. Open: the first few, or all. Closed: only what can't be folded away. */
export function groupRows(runs: readonly SubagentRun[], open: boolean, all: boolean): readonly SubagentRun[] {
  if (open && all) return runs;
  return runs.filter((run, n) => staysInSight(run) || (open && n < GROUP_SHOWN));
}

function SubagentGroup({ runs }: { runs: readonly SubagentRun[] }) {
  const t = useT();
  const w = t.subagents;
  const [chosen, setChosen] = useState<boolean | null>(null);
  const [all, setAll] = useState(false);
  const listId = useId();
  const tally = tallyOf(runs);
  const live = tally.running + tally.needsYou > 0;
  // Folds by itself once they're all done, unless you opened it.
  const open = chosen ?? live;
  const rows = groupRows(runs, open, all || !live);
  const icon = agentIcon(runs[0].provider, runs[0].customAgentId);
  const words = tallyWords(tally, t);
  const tone = tally.needsYou > 0 ? "needs_you" : tally.failed > 0 ? "failed" : live ? "working" : tally.finished === tally.total ? "done" : "stopped";
  return (
    <div className="tc-sub-card" data-group="" data-phase={tone}>
      <div className="tc-sub-head">
        <button type="button" className="tc-sub-main" aria-expanded={open} aria-controls={rows.length > 0 ? listId : undefined} onClick={() => setChosen(!open)}>
          <ChevronRight size={12} strokeWidth={2} className="tc-sub-chev" data-open={open || undefined} aria-hidden="true" />
          <span className={`tc-sub-dot${tone === "working" ? " tc-live-pip" : ""}`} data-phase={tone} aria-hidden="true" />
          {icon && <img src={icon} alt="" className="tc-sub-icon" draggable={false} />}
          <span className="tc-sub-tally">{words}</span>
          <Elapsed runs={runs} />
        </button>
        {open && live && runs.length > GROUP_SHOWN && (
          <Button size="sm" tone="quiet" aria-expanded={all} onClick={() => setAll((v) => !v)}>
            {all ? w.showFewer : w.showAll(runs.length)}
          </Button>
        )}
      </div>
      {rows.length > 0 && (
        <div id={listId} className="tc-sub-list">
          {rows.map((run) => (
            <SubagentRow key={run.id} run={run} />
          ))}
        </div>
      )}
    </div>
  );
}

/** What one place in the thread shows: a row for one, a card for several. */
export function SubagentBatch({ runs }: { runs: readonly SubagentRun[] }) {
  if (runs.length === 0) return null;
  return runs.length === 1 ? <SubagentRow run={runs[0]} lone /> : <SubagentGroup runs={runs} />;
}

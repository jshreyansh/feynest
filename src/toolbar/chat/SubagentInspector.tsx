import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Activity as Pulse, ArrowLeft, Brain, ChevronRight, CircleAlert, CornerDownLeft, FileText, Globe, MessageSquare, Pencil, Search, SquareTerminal, Wrench, X, type LucideIcon } from "lucide-react";
import type { SubagentFileRef, SubagentRun, SubagentTraceEntry, SubagentTracePage } from "../../../shared/chat-subagents";
import { findAgentAdapter } from "../../../shared/agent-adapters";
import { toolVerb } from "../../components/transcriptModel";
import { useDismissLayer } from "../../components/ui/dismissStack";
import { Button, IconButton, StatusChip, type ChipTone } from "../../components/ui/parts";
import { useT } from "../../i18n/useT";
import { markdownClassName, renderChatMarkdown } from "../../utils/markdownClass";
import { agentIcon } from "../agentIcons";
import { COMPOSER_INSERT_EVENT } from "./Composer";
import { handleChatLinkClick } from "./chatLinks";
import { shortAge } from "./chatWorkModel";
import { Elapsed, nameOf, SubagentDot } from "./SubagentRow";
import { reviewSubagentAsk, useSubagentInspector } from "./subagentInspectorStore";
import { activityOf, inSpawnOrder, isLivePhase, phaseOf, type SubagentPhase, type SubagentRuns } from "./subagentModel";
import { toolPhase } from "./workingPhase";
import "./subagents.css";

/**
 * One subagent, in full, beside the conversation: what it was asked, what it
 * was seen doing, the files, what came back, and how much of that is known.
 * Opaque, because it's for reading. The chat under it keeps its place and
 * the message box keeps what you typed.
 */

const TRACE_LIMIT = 100;
/** How many of the latest steps show before "Show all". */
const STEPS_SHOWN = 40;
/** A run that reports often is read again at most this often. */
const REFRESH_MS = 1_200;
/** A longer brief opens on demand. */
const LONG_BRIEF = 420;

export const PHASE_TONE: Record<SubagentPhase, ChipTone> = {
  queued: "neutral",
  working: "neutral",
  waiting: "neutral",
  needs_you: "ask",
  done: "ok",
  failed: "err",
  stopped: "neutral",
  lost: "neutral",
};

interface Trace {
  entries: readonly SubagentTraceEntry[];
  files: readonly SubagentFileRef[] | null;
  /** Null until the first page is in, or when nothing can be asked. */
  completeness: SubagentTracePage["completeness"] | null;
  reason: string | null;
  more: string | null;
  loading: boolean;
  failed: boolean;
}

const NO_TRACE: Trace = { entries: [], files: null, completeness: null, reason: null, more: null, loading: false, failed: false };

/** Later copies of a step replace the earlier ones where they stood. */
export function mergeEntries(have: readonly SubagentTraceEntry[], next: readonly SubagentTraceEntry[]): readonly SubagentTraceEntry[] {
  const at = new Map(have.map((e, n) => [e.id, n]));
  const out = [...have];
  for (const e of next) {
    const n = at.get(e.id);
    if (n === undefined) at.set(e.id, out.push(e) - 1);
    else out[n] = e;
  }
  return out;
}

/** A run's steps, page by page; a live one's last page is read again as it reports. */
function useTrace(chatId: string | null, run: SubagentRun): Trace & { next: () => void; retry: () => void } {
  const [trace, setTrace] = useState<Trace>(NO_TRACE);
  // Where the last page read began: a live run adds to it.
  const page = useRef<string | null>(null);
  const seq = useRef(0);
  const hasReader = typeof window !== "undefined" && typeof window.feynest?.chat?.subagentTrace === "function";
  const asks = hasReader && !!chatId && !run.id.startsWith("call:");

  const load = useCallback(
    (cursor: string | null) => {
      const read = typeof window !== "undefined" ? window.feynest?.chat?.subagentTrace : undefined;
      if (!read || !chatId) return;
      const mine = ++seq.current;
      setTrace((was) => (was.loading && !was.failed ? was : { ...was, loading: true, failed: false }));
      read({ terminalId: chatId, runId: run.id, cursor, limit: TRACE_LIMIT })
        .then((got) => {
          if (seq.current !== mine) return;
          // Thrown here it is caught below; thrown while drawing it would take the chat down.
          if (!Array.isArray(got?.entries)) throw new Error("The trace reply had no entries");
          page.current = cursor;
          setTrace((was) => ({
            entries: mergeEntries(was.entries, got.entries),
            files: got.files ?? was.files,
            completeness: got.ok ? got.completeness : "unavailable",
            reason: got.reason ?? null,
            more: got.nextCursor ?? null,
            loading: false,
            failed: false,
          }));
        })
        .catch((err: unknown) => {
          if (seq.current !== mine) return;
          console.error("[subagents] trace failed", err);
          setTrace((was) => ({ ...was, loading: false, failed: true }));
        });
    },
    [chatId, run.id],
  );

  useEffect(() => {
    page.current = null;
    setTrace((was) => (was === NO_TRACE ? was : NO_TRACE));
    if (asks) load(null);
    return () => {
      seq.current++;
    };
  }, [asks, load]);

  // Something new was seen: read the last page again, not more often than it helps.
  const seen = useRef(run.observedAt);
  const lastRead = useRef(0);
  useEffect(() => {
    if (!asks || seen.current === run.observedAt) return;
    const timer = window.setTimeout(() => {
      seen.current = run.observedAt;
      lastRead.current = Date.now();
      load(page.current);
    }, Math.max(0, lastRead.current + REFRESH_MS - Date.now()));
    return () => window.clearTimeout(timer);
  }, [asks, load, run.observedAt]);

  return { ...trace, next: () => load(trace.more), retry: () => load(page.current) };
}

const STEP_ICON: Record<string, LucideIcon> = {
  reading: FileText,
  editing: Pencil,
  searching: Search,
  web_search: Search,
  web_page: Globe,
  browsing: Globe,
  command: SquareTerminal,
  tests: SquareTerminal,
  building: SquareTerminal,
  installing: SquareTerminal,
  git: SquareTerminal,
};

function iconOf(entry: SubagentTraceEntry): LucideIcon {
  switch (entry.kind) {
    case "message": return MessageSquare;
    case "thinking_summary": return Brain;
    case "error": return CircleAlert;
    case "status": return Pulse;
    default: return STEP_ICON[toolPhase(entry.toolName ?? "", {}).kind] ?? Wrench;
  }
}

/** One step: what it did and to what, opening to what went in and came out. */
function Step({ entry }: { entry: SubagentTraceEntry }) {
  const t = useT();
  const w = t.subagents;
  const [open, setOpen] = useState(false);
  const Icon = iconOf(entry);
  const tool = entry.kind === "tool";
  const words = entry.text?.trim() ?? "";
  const line = tool ? (entry.subject ?? "") : words.split("\n", 1)[0];
  const opens = tool ? !!(entry.inputPreview || entry.outputPreview) : words.length > 70 || words.includes("\n");
  const status = entry.status ?? (entry.kind === "error" ? "error" : "done");
  const body = (
    <>
      <Icon size={13} strokeWidth={1.75} aria-hidden="true" className={status === "running" ? "tc-live-pip" : undefined} />
      {tool && <span className="tc-sub-step-verb">{toolVerb(entry.toolName)}</span>}
      {entry.kind === "thinking_summary" && <span className="tc-sub-step-verb">{w.thought}</span>}
      <span className="tc-sub-step-what" data-mono={tool || undefined} title={line}>{line}</span>
      {opens && <ChevronRight size={12} strokeWidth={2} className="tc-sub-chev" data-open={open || undefined} aria-hidden="true" />}
    </>
  );
  return (
    <li>
      {opens ? (
        <button type="button" className="tc-sub-step-row" data-status={status} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {body}
        </button>
      ) : (
        <div className="tc-sub-step-row" data-status={status}>{body}</div>
      )}
      {open && (
        <div className="tc-sub-step-more">
          {tool ? (
            <>
              {entry.inputPreview && (
                <>
                  <span className="tc-sub-label">{w.input}</span>
                  <pre className="tc-sub-io">{entry.inputPreview}</pre>
                </>
              )}
              {entry.outputPreview && (
                <>
                  <span className="tc-sub-label">{w.output}</span>
                  <pre className="tc-sub-io">{entry.outputPreview}</pre>
                </>
              )}
            </>
          ) : (
            <pre className="tc-sub-io" data-words="">{words}</pre>
          )}
        </div>
      )}
    </li>
  );
}

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="tc-sub-sec" aria-label={title}>
      <h3 className="tc-sub-sec-head">
        <span>{title}</span>
        {aside && <span>{aside}</span>}
      </h3>
      {children}
    </section>
  );
}

const compact = (n: number): string => (n < 1000 ? String(n) : n < 1_000_000 ? `${+(n / 1000).toFixed(1)}k` : `${+(n / 1_000_000).toFixed(1)}M`);

/** Each file once per thing done to it. */
export function distinctFiles(files: readonly SubagentFileRef[]): SubagentFileRef[] {
  const seen = new Set<string>();
  return files.filter((f) => {
    const key = `${f.action}:${f.path}`;
    return seen.has(key) ? false : (seen.add(key), true);
  });
}

function Result({ text }: { text: string }) {
  const html = useMemo(() => renderChatMarkdown(text), [text]);
  return <div className={`tc-sub-box ${markdownClassName} tc-chat-md`} onClick={(e) => handleChatLinkClick(e)} dangerouslySetInnerHTML={{ __html: html }} />;
}

/** Asks for one to stop. It's "stopping" until its run says it ended, or the ask is refused. */
export function useStopSubagent(chatId: string | null, run: SubagentRun): { stopping: boolean; refused: string | null; stop: () => void } {
  const t = useT();
  const [stopping, setStopping] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const live = isLivePhase(phaseOf(run));
  useEffect(() => {
    if (!live && stopping) setStopping(false);
  }, [live, stopping]);
  const stop = () => {
    const ask = window.feynest?.chat?.stopSubagent;
    if (!ask || !chatId) return;
    setStopping(true);
    setRefused(null);
    const no = (reason?: string) => {
      setStopping(false);
      setRefused(`${t.subagents.stopFailed} ${reason ?? ""}`.trim());
    };
    ask({ terminalId: chatId, runId: run.id })
      .then((res) => {
        if (!res.ok) no(res.reason);
      })
      .catch((err: unknown) => {
        console.error("[subagents] stop failed", err);
        no();
      });
  };
  return { stopping, refused, stop };
}

/** Stop shows only where the provider can do it and Feynest can ask it to. */
export const canStop = (run: SubagentRun): boolean => run.capabilities.stop && isLivePhase(phaseOf(run)) && !!window.feynest?.chat?.stopSubagent;

/** The message box of the chat an element is in, if it has one. */
function composerNear(el: HTMLElement | null): HTMLElement | null {
  for (let up = el?.parentElement ?? null; up; up = up.parentElement) {
    const box = up.querySelector<HTMLElement>("[data-composer]");
    if (box) return box;
    if (up.matches("[data-chat-body], .tc-manager-panel")) return null;
  }
  return null;
}

export function SubagentInspector({ chatKey, chatId, runs, sheet }: { chatKey: string; chatId: string | null; runs: SubagentRuns | undefined; sheet: boolean }) {
  const inspecting = useSubagentInspector((s) => s.chats[chatKey]);
  const run = inspecting ? (runs?.[inspecting.runId] ?? (inspecting.known?.id === inspecting.runId ? inspecting.known : null)) : null;
  const gone = !!inspecting && !run;
  useEffect(() => {
    if (gone) useSubagentInspector.getState().close(chatKey);
  }, [gone, chatKey]);
  if (!inspecting || !run) return null;
  return <Pane key={run.id} chatKey={chatKey} chatId={chatId} run={run} runs={runs} sheet={sheet} trail={inspecting.trail} />;
}

function Pane({ chatKey, chatId, run, runs, sheet, trail }: { chatKey: string; chatId: string | null; run: SubagentRun; runs: SubagentRuns | undefined; sheet: boolean; trail: readonly string[] }) {
  const t = useT();
  const w = t.subagents;
  const pane = useRef<HTMLElement>(null);
  const [wholeBrief, setWholeBrief] = useState(false);
  const [allSteps, setAllSteps] = useState(false);
  const [canAsk, setCanAsk] = useState(false);
  const trace = useTrace(chatId, run);
  const { stopping, refused, stop } = useStopSubagent(chatId, run);
  const close = () => useSubagentInspector.getState().close(chatKey);
  useDismissLayer({ open: true, onDismiss: close, containerRef: pane });
  useEffect(() => {
    pane.current?.focus({ preventScroll: true });
    setCanAsk(composerNear(pane.current) !== null);
  }, []);

  const phase = phaseOf(run);
  const live = isLivePhase(phase);
  const name = nameOf(run, t);
  const icon = agentIcon(run.provider, run.customAgentId);
  const known = !run.id.startsWith("call:");
  const provider = known ? (run.providerName ?? findAgentAdapter(run.provider)?.displayName ?? run.provider) : null;
  const meta = [run.model ?? provider, run.role, run.background === true ? w.background : null].filter(Boolean).join(" · ");
  const files = distinctFiles(trace.files ?? run.files ?? []);
  const { usage } = run;
  const used = usage
    ? [usage.tokens !== undefined ? w.tokens(compact(usage.tokens)) : null, usage.toolCalls !== undefined ? w.toolCalls(usage.toolCalls) : null].filter(Boolean).join(" · ")
    : "";
  const completeness = trace.completeness ?? run.observation.trace;
  const why = trace.reason ?? run.observation.reason;
  const nested = inSpawnOrder(runs).filter((r) => r.parent.subagentRunId === run.id);
  const earlier = allSteps ? 0 : Math.max(0, trace.entries.length - STEPS_SHOWN);
  const seenAge = phase === "lost" ? shortAge(Date.now() - Date.parse(run.observedAt)) : null;
  const upTo = trail.at(-1);

  const followUp = () => {
    const box = composerNear(pane.current);
    box?.dispatchEvent(new CustomEvent(COMPOSER_INSERT_EVENT, { detail: w.followUpText(name) }));
  };

  return (
    <aside ref={pane} className={`tc-pane tc-sub-pane ${sheet ? "tc-enter-fade-up" : "tc-enter-fade"}`} data-sheet={sheet || undefined} data-sub-inspector={run.id} tabIndex={-1} aria-label={w.region(name)}>
      <header className="tc-sub-pane-head">
        {upTo && (
          <IconButton size="sm" label={w.back(runs?.[upTo] ? nameOf(runs[upTo], t) : "")} onClick={() => useSubagentInspector.getState().back(chatKey)}>
            <ArrowLeft size={14} strokeWidth={1.75} aria-hidden="true" />
          </IconButton>
        )}
        {icon && known && <img src={icon} alt="" className="tc-sub-icon" draggable={false} />}
        <div className="tc-sub-pane-who">
          <h2 className="tc-sub-pane-name" title={name}>{name}</h2>
          <div className="tc-sub-pane-meta">
            {meta && <span>{meta}</span>}
            <Elapsed runs={[run]} />
          </div>
        </div>
        <StatusChip tone={PHASE_TONE[phase]}>{w.phase[phase]}</StatusChip>
        {chatId && canStop(run) && (
          <Button size="sm" busy={stopping} disabled={stopping} aria-label={w.stopNamed(name)} onClick={stop}>
            {stopping ? w.stopping : w.stop}
          </Button>
        )}
        <IconButton size="sm" label={w.close} onClick={close}>
          <X size={14} strokeWidth={1.75} aria-hidden="true" />
        </IconButton>
      </header>

      <div className="tc-sub-pane-body">
        {refused && live && <p role="alert" className="tc-sub-sec tc-sub-box" data-tone="err">{refused}</p>}
        {phase === "needs_you" && chatId && (
          <section className="tc-sub-sec">
            <div className="tc-sub-box" data-tone="warn">
              <span>{activityOf(run, w.activity)}</span>
              <Button size="sm" onClick={() => reviewSubagentAsk(chatId, run)}>{run.attention?.kind === "question" ? w.answer : w.review}</Button>
            </div>
          </section>
        )}
        {run.error && (
          <Section title={w.error}>
            <div className="tc-sub-box" data-tone="err">{run.error}</div>
          </Section>
        )}
        <Section title={w.brief}>
          {run.brief ? (
            <>
              <div className="tc-sub-box" data-plain="">
                <div className={run.brief.length > LONG_BRIEF && !wholeBrief ? "tc-sub-clamp" : undefined}>{run.brief}</div>
              </div>
              {run.brief.length > LONG_BRIEF && (
                <Button size="sm" tone="quiet" aria-expanded={wholeBrief} onClick={() => setWholeBrief((v) => !v)}>
                  {wholeBrief ? w.showLess : w.showMore}
                </Button>
              )}
            </>
          ) : (
            <p className="tc-sub-note">{w.noBrief}</p>
          )}
        </Section>

        <Section title={w.activityTitle} aside={seenAge ? w.lastSeen(seenAge) : undefined}>
          {trace.entries.length > 0 ? (
            <>
              {earlier > 0 && (
                <Button size="sm" tone="quiet" onClick={() => setAllSteps(true)}>{w.showAll(trace.entries.length)}</Button>
              )}
              <ol className="tc-sub-steps">
                {trace.entries.slice(earlier).map((e) => (
                  <Step key={e.id} entry={e} />
                ))}
              </ol>
              {trace.more && (
                <Button size="sm" tone="quiet" busy={trace.loading} onClick={trace.next}>{w.loadMore}</Button>
              )}
            </>
          ) : run.headline?.trim() || live ? (
            <ol className="tc-sub-steps">
              <li>
                <div className="tc-sub-step-row">
                  <SubagentDot run={run} />
                  <span className="tc-sub-step-what">{run.headline?.trim() || activityOf(run, w.activity)}</span>
                </div>
              </li>
            </ol>
          ) : (
            !trace.failed && <p className="tc-sub-note">{trace.loading ? w.loading : completeness === "unavailable" ? w.trace.unavailable : w.noActivity}</p>
          )}
          {trace.failed && (
            <p className="tc-sub-note" role="alert">
              {w.loadFailed} <Button size="sm" tone="quiet" onClick={trace.retry}>{w.retry}</Button>
            </p>
          )}
        </Section>

        {nested.length > 0 && (
          <Section title={w.nested} aside={nested.length}>
            <ul className="tc-sub-steps">
              {nested.map((r) => (
                <li key={r.id}>
                  <button type="button" className="tc-sub-step-row" onClick={() => useSubagentInspector.getState().into(chatKey, r.id)}>
                    <SubagentDot run={r} />
                    <span className="tc-sub-step-verb">{nameOf(r, t)}</span>
                    <span className="tc-sub-step-what">{activityOf(r, w.activity)}</span>
                    <Elapsed runs={[r]} />
                  </button>
                </li>
              ))}
            </ul>
          </Section>
        )}

        {files.length > 0 && (
          <Section title={w.files} aside={files.length}>
            <ul className="tc-sub-files">
              {files.map((f) => (
                <li key={`${f.action}:${f.path}`}>
                  <span className="tc-sub-label">{w.action[f.action]}</span>
                  <bdi title={f.path}>{f.label ?? f.path}</bdi>
                </li>
              ))}
            </ul>
          </Section>
        )}

        {run.result?.text && (
          <Section title={w.result}>
            <Result text={run.result.text} />
            {!run.result.complete && <p className="tc-sub-note">{w.partialResult}</p>}
          </Section>
        )}

        {used && usage && (
          <Section title={w.usage} aside={w.scope[usage.scope]}>
            <div className="tc-sub-facts tabular-nums">{used}</div>
          </Section>
        )}
      </div>

      <footer className="tc-sub-pane-foot">
        <span className="tc-sub-trace" title={why ?? undefined}>{live && completeness === "complete" ? null : w.trace[completeness]}</span>
        {canAsk && (
          <Button size="sm" leading={<CornerDownLeft size={13} strokeWidth={1.75} aria-hidden="true" />} onClick={followUp}>
            {w.followUp}
          </Button>
        )}
      </footer>
    </aside>
  );
}

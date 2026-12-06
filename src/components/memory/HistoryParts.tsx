import type { ReactNode } from "react";
import { AlertTriangle, Check, CircleDashed, Folder, GitBranch, Hourglass, Monitor, Sparkles, User } from "lucide-react";
import type { HistoryItem, HistoryParticipant, HistoryStep } from "../../../shared/history";
import { findAgentAdapter } from "../../../shared/agent-adapters";
import { terminalName } from "../../actions/terminalLookup";
import { agentIcon } from "../../toolbar/agentIcons";
import { KIND_COLOR, KindGlyph, kindLabel, NodeChip, sentence, withChips } from "../RightPanel/ActivityRow";
import { historyTime } from "./historyModel";
import { usePanel } from "./panelContext";
import { cliName } from "./parts";
import { duration, learnState, locate, STATUS_TONE, type FolderInfo, type Place } from "./placesModel";

/** A participant's name: what the record called them, a terminal still open, or their CLI. */
export function participantName(p: HistoryParticipant, you: string, feynest: string, someone: string): string {
  if (p.kind === "you") return you;
  if (p.kind === "feynest") return feynest;
  return p.name ?? (p.ref?.startsWith("terminal:") ? terminalName(p.ref.slice(9)) : null) ?? (p.cli ? cliName(p.cli) : someone);
}

/** An agent's logo from its CLI, a shell's glyph, you, or Feynest. */
export function Avatar({ p, size = 16 }: { p: HistoryParticipant; size?: number }) {
  const style = { width: size, height: size };
  if (p.kind === "you") return <span className="mh-av" data-who="you" style={style}><User size={size - 5} strokeWidth={2} /></span>;
  if (p.kind === "feynest") return <span className="mh-av" data-who="feynest" style={style}><Monitor size={size - 6} strokeWidth={2} /></span>;
  const agent = p.cli && findAgentAdapter(p.cli) ? p.cli : null;
  return <span className="mh-av" data-who="agent" style={style}>{agent ? <img src={agentIcon(agent)} alt="" draggable={false} /> : <span className="mh-av-shell">$</span>}</span>;
}

export function Avatars({ people, max = 4 }: { people: readonly HistoryParticipant[]; max?: number }) {
  if (!people.length) return null;
  return <span className="mh-avs" aria-hidden="true">{people.slice(0, max).map((p, i) => <Avatar key={`${p.ref ?? p.kind}:${i}`} p={p} />)}</span>;
}

/** "Claude 8 and Codex 4 +1 with you", from those the record shows. */
export function WhoLine({ item }: { item: HistoryItem }) {
  const { w } = usePanel();
  const agents = item.participants.filter((p) => p.kind === "agent");
  const names = agents.map((p) => participantName(p, w.learned.you, w.pl.feynest, w.learned.someone));
  const withYou = item.participants.some((p) => p.kind === "you");
  if (!names.length && !withYou) return <span className="mh-who-text">{w.pl.nobodyRecorded}</span>;
  return <span className="mh-who-text">{w.pl.who(names, withYou)}</span>;
}

/**
 * Where it ran, as buttons that pick that place: folder › worktree on the
 * workdesk, the worktree in a folder, nothing in a worktree. Work with no
 * recorded place says so.
 */
export function WhereChip({ item, at, folders, fallback, onPick, workdeskName }: { item: HistoryItem; at: Place; folders: readonly FolderInfo[]; fallback?: { folder: string; worktree: string | null } | null; onPick: (p: Place) => void; workdeskName?: string }) {
  const { w } = usePanel();
  if (at.kind === "worktree") return null;
  const here = locate(item, folders, fallback);
  const desk = at.kind === "you" && workdeskName ? <span className="mh-where-desk">{workdeskName}</span> : null;
  if (!here) {
    const raw = item.place ?? fallback;
    return <span className="mh-where">{desk}{desk && raw && <span className="mh-where-sep">›</span>}{raw ? <span className="mh-where-off" title={raw.worktree ?? raw.folder}><Folder size={11} />{(raw.worktree ?? raw.folder).split(/[\\/]/).filter(Boolean).pop()}</span> : !desk && <span className="mh-where-off">{w.pl.noPlace}</span>}</span>;
  }
  const folderBtn = at.kind !== "folder" && (
    <button type="button" className="mh-where-btn" data-pick="folder" onClick={(e) => { e.stopPropagation(); onPick({ kind: "folder", folder: here.folder.path }); }} title={w.pl.goTo(here.folder.name)}>
      <Folder size={11} strokeWidth={1.8} aria-hidden="true" />{here.folder.name}
    </button>
  );
  const treeBtn = here.worktree ? (
    <button type="button" className="mh-where-btn" data-pick="worktree" data-scope="worktree" onClick={(e) => { e.stopPropagation(); onPick({ kind: "worktree", folder: here.folder.path, worktree: here.worktree!.path }); }} title={w.pl.goTo(here.worktree.name)}>
      <GitBranch size={11} strokeWidth={1.8} aria-hidden="true" />{here.worktree.name}
    </button>
  ) : at.kind === "folder" ? <span className="mh-where-off">{w.pl.mainCheckout}</span> : null;
  return <span className="mh-where">{desk}{desk && <span className="mh-where-sep">›</span>}{folderBtn}{folderBtn && treeBtn && <span className="mh-where-sep">›</span>}{treeBtn}</span>;
}

export function StatusPill({ item }: { item: HistoryItem }) {
  const { w } = usePanel();
  const tone = STATUS_TONE[item.status];
  const icon = tone === "live" ? <span className="mh-dot" /> : tone === "ok" ? <Check size={11} strokeWidth={2.2} /> : tone === "bad" ? <AlertTriangle size={11} strokeWidth={2} /> : tone === "need" ? <Hourglass size={11} strokeWidth={2} /> : null;
  const live = item.status === "live" ? duration(item.startedAt, null, Date.now()) : "";
  return <span className="mh-pill" data-tone={tone}>{icon}{w.pl.status[item.status]}{live && ` · ${live}`}</span>;
}

/** What Memory made of it, only from the curator and the notes' own provenance. */
export function LearnChip({ item }: { item: HistoryItem }) {
  const { w } = usePanel();
  const state = learnState(item);
  const scopes = item.learnedScopes.map((s) => w.layer[s]).join(", ");
  const text = state === "waiting" ? w.hv.suggestions(item.learning.waiting) : state === "saved" ? `${w.hv.saved(item.learning.saved)}${scopes ? ` · ${scopes}` : ""}` : w.pl.learn[state];
  const icon = state === "waiting" ? <Sparkles size={11} /> : state === "saved" ? <Check size={11} strokeWidth={2.2} /> : state === "gap" ? <AlertTriangle size={11} /> : <CircleDashed size={11} />;
  return <span className="mh-learn" data-state={state}>{icon}{text}</span>;
}

/** Who a step is by: the agent a worker update is about, you, Feynest, or the agent that acted. */
export function stepActor(step: HistoryStep, item: Pick<HistoryItem, "participants">, words: { you: string; feynest: string; someone: string }): { name: string; who: HistoryParticipant | null } {
  const ref = step.actorKind === "system" && step.nodes[0]?.startsWith("terminal:") ? step.nodes[0] : step.actor;
  if (!ref || ref === "user" || ref === "you" || step.actorKind === "user") return { name: words.you, who: { kind: "you", ref: null, name: null, cli: null, acted: 0, asked: false } };
  if (ref === "system") return { name: words.feynest, who: { kind: "feynest", ref: null, name: null, cli: null, acted: 0, asked: false } };
  const known = item.participants.find((p) => p.ref === ref) ?? null;
  const who: HistoryParticipant = known ?? { kind: "agent", ref, name: null, cli: step.harness, acted: 0, asked: false };
  return { name: participantName(who, words.you, words.feynest, words.someone), who };
}

/** One step as Activity shows it: its kind's glyph, then who and what, with nodes as chips. */
export function StepLine({ step, item, full = false, cited = false }: { step: HistoryStep; item: Pick<HistoryItem, "participants">; full?: boolean; cited?: boolean }) {
  const { t, w } = usePanel();
  const color = KIND_COLOR[step.kind] ?? "var(--text-muted)";
  const { name } = stepActor(step, item, { you: w.learned.you, feynest: w.pl.feynest, someone: w.learned.someone });
  const isPrompt = step.kind === "prompt";
  // "terminal:x turn finished" reads "Claude 3 turn finished": the subject is named once, in bold.
  const subject = step.actorKind === "system" && step.nodes[0]?.startsWith("terminal:") ? step.nodes[0] : step.actor;
  const text = subject && step.text.startsWith(`${subject} `) ? step.text.slice(subject.length + 1) : step.text;
  let body: ReactNode;
  if (isPrompt) body = <>{step.nodes[0] && <>{t.activity_prompt_to} <NodeChip nodeRef={step.nodes[0]} /></>}{full ? <blockquote className="mh-quote">{step.text}</blockquote> : <span className="mh-said">“{step.text}”</span>}</>;
  else body = withChips(sentence({ kind: step.kind as never, summary: text }));
  return (
    <li className="mh-step" data-ref={step.id} data-source={cited || undefined} data-kind={step.kind}>
      <span className="mh-glyph" style={{ color, background: `color-mix(in srgb, ${color} ${step.intent === "decision" || step.intent === "correction" ? 18 : 10}%, var(--surface))` }} title={kindLabel(step.kind, t)}>
        <KindGlyph kind={step.kind} />
      </span>
      <div className="mh-step-body">
        {full && <span className="mh-step-kind" style={{ color }}>{kindLabel(step.kind, t)}</span>}
        <span className="mh-step-text"><b>{name}</b> {body}</span>
      </div>
      <time dateTime={step.at}>{historyTime(step.at)}</time>
    </li>
  );
}

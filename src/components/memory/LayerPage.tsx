import { useState, type KeyboardEvent, type ReactNode } from "react";
import { Eye, FolderOpen, GitBranch, History, Inbox, Plus, Search, Sparkles } from "lucide-react";
import type { LaunchBrief, MemoryKind, MemoryNote, MemoryScope } from "../../../shared/memory";
import { confirmAsync } from "../ui/confirmAsync";
import {
  eyeSummary,
  LAYERS,
  noteMatches,
  notesOfLayer,
  parseHandover,
  preview,
  procedureSteps,
  proposalsFor,
  replacedBy,
  shelvesOf,
  splitByStatus,
  type HandoverColumn,
} from "./memoryModel";
import { usePanel } from "./panelContext";
import { Btn, Empty, KindChip, LearnedLine, Mark, NoteEditor, ScopeDot } from "./parts";
import { CuratorSuggestion, PendingNote } from "./SuggestionCard";

export interface PickedAgent {
  id: string;
  name: string;
  cli: string;
  brief: LaunchBrief | null;
}

export interface PlaceChoice {
  value: string;
  label: string;
}

const ADD_KINDS: Record<MemoryScope, readonly MemoryKind[]> = {
  you: ["preference"],
  workdesk: ["decision", "fact", "howto"],
  folder: ["fact", "howto", "decision"],
  worktree: ["fact", "howto"],
};

/** A note as a selectable thing: click or Enter/Space opens it in the reader. */
function selectable(select: (f: string | null) => void, note: MemoryNote) {
  return {
    role: "button" as const,
    tabIndex: 0,
    onClick: () => select(note.filePath ?? null),
    onKeyDown: (e: KeyboardEvent) => {
      if (e.target !== e.currentTarget) return;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        select(note.filePath ?? null);
      }
    },
  };
}

function ShelfHead({ title, n, what, right }: { title: string; n?: number; what?: string; right?: ReactNode }) {
  return (
    <div className="mp-shelf-h">
      <h3>{title}</h3>
      {n !== undefined && <span className="mp-n">{n}</span>}
      {what && <span className="mp-what">{what}</span>}
      {right && <span className="mp-shelf-right">{right}</span>}
    </div>
  );
}

function KeepButton({ old }: { old: MemoryNote }) {
  const { w, act } = usePanel();
  return (
    <Btn
      size="sm"
      onClick={(e) => {
        e.stopPropagation();
        if (old.filePath) void act({ action: "keep", filePath: old.filePath, version: old.version }, w.toast.kept(old.description));
      }}
    >
      {w.keepIt}
    </Btn>
  );
}

function WasLine({ olds }: { olds: MemoryNote[] | undefined }) {
  const { w } = usePanel();
  if (!olds?.length) return null;
  return (
    <>
      {olds.map((old) => (
        <div key={old.filePath} className="mp-was">
          <History size={13} strokeWidth={1.7} aria-hidden="true" />
          <span>{w.replaced}</span>
          <s>{old.description}</s>
          <KeepButton old={old} />
        </div>
      ))}
    </>
  );
}

function GivenSpan({ note, short }: { note: MemoryNote; short?: boolean }) {
  const { w, given } = usePanel();
  const g = given(note);
  if (g.of === 0) return null;
  return <span>{short ? w.nOf(g.n, g.of) : w.givenTo(g.n, g.of)}</span>;
}

function RuleCard({ note, olds }: { note: MemoryNote; olds?: MemoryNote[] }) {
  const { w, select, selected, markFor } = usePanel();
  const mark = markFor(note);
  return (
    <div className="mp-card" data-scope={note.scope} data-sel={selected === note.filePath || undefined} data-dim={mark === "none" || undefined} {...selectable(select, note)}>
      <span className="mp-card-mark">
        <Mark mark={mark} />
      </span>
      <div className="mp-card-t">{note.description}</div>
      <div className="mp-card-r">{preview(note.body)}</div>
      <div className="mp-card-f">
        <span className="mp-src">
          <LearnedLine note={note} />
        </span>
        <GivenSpan note={note} />
        {note.version > 1 && <span>{w.version(note.version)}</span>}
        {note.status === "recheck" && <span className="mp-need">{w.ev.recheck}</span>}
      </div>
      <WasLine olds={olds} />
    </div>
  );
}

function ProcCard({ note }: { note: MemoryNote }) {
  const { w, select, selected, markFor, usage } = usePanel();
  const mark = markFor(note);
  const steps = procedureSteps(note.body);
  const u = usage(note);
  const verified = u?.verified ?? 0;
  const proven = note.strength === "proven";
  return (
    <div className="mp-proc" data-scope={note.scope} data-sel={selected === note.filePath || undefined} data-dim={mark === "none" || undefined} {...selectable(select, note)}>
      <span className="mp-card-mark">
        <Mark mark={mark} />
      </span>
      <div className="mp-card-t">{note.description}</div>
      {steps.length > 0 && (
        <ol className="mp-steps">
          {steps.slice(0, 4).map((s, i) => (
            <li key={i}>{s}</li>
          ))}
          {steps.length > 4 && <li className="mp-more">{w.more(steps.length - 4)}</li>}
        </ol>
      )}
      <div className="mp-proof">
        <span className="mp-strength" data-strength={proven ? "proven" : "provisional"}>
          {proven ? w.proven : w.provisional}
        </span>
        <span className="mp-pips" title={w.pipsTitle} aria-hidden="true">
          {[0, 1].map((i) => (
            <i key={i} data-ok={i < Math.min(verified, 2) || undefined} />
          ))}
        </span>
        <span>
          {w.verifiedUses(verified)}
          {proven ? w.workedN(u?.worked ?? 0, verified) : w.needsTwo}
        </span>
      </div>
    </div>
  );
}

function FactTable({ notes, olds, outdated }: { notes: MemoryNote[]; olds?: Map<string, MemoryNote[]>; outdated?: boolean }) {
  const { w, select, selected, markFor, picked, when, titleOf } = usePanel();
  return (
    <table className="mp-facts">
      <thead>
        <tr>
          <th style={{ width: "50%" }}>{w.col.note}</th>
          <th>{w.col.from}</th>
          {!outdated && <th>{w.col.given}</th>}
          <th>{w.col.updated}</th>
          {picked && !outdated && (
            <th>
              <span className="mp-sr">{w.markFull}</span>
            </th>
          )}
        </tr>
      </thead>
      <tbody>
        {notes.map((n) => {
          const mark = outdated ? null : markFor(n);
          const replaced = olds?.get(n.name);
          return (
            <tr key={n.filePath} data-sel={selected === n.filePath || undefined} data-dim={mark === "none" || undefined} {...selectable(select, n)}>
              <td>
                <div className="mp-tt">{n.description}</div>
                <div className="mp-sub">{w.kinds.one[n.kind]}</div>
                {outdated && n.replacedBy && (
                  <div className="mp-was">
                    <History size={13} strokeWidth={1.7} aria-hidden="true" />
                    <span>{w.replacedBy}</span>
                    <span className="mp-was-new">{titleOf(n.scope, n.replacedBy)}</span>
                    <KeepButton old={n} />
                  </div>
                )}
                <WasLine olds={replaced} />
              </td>
              <td className="mp-src">
                <LearnedLine note={n} />
              </td>
              {!outdated && (
                <td className="mp-num">
                  <GivenSpan note={n} short />
                </td>
              )}
              <td className="mp-num">{when(n.updated)}</td>
              {picked && !outdated && (
                <td>
                  <Mark mark={mark} />
                </td>
              )}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function HandoverStrip({ columns, compact }: { columns: HandoverColumn[]; compact?: boolean }) {
  const shown = compact ? columns.slice(0, 4) : columns;
  return (
    <div className="mp-handover" style={{ gridTemplateColumns: compact ? `repeat(${Math.max(1, shown.length)}, minmax(0, 1fr))` : "1fr 1fr" }}>
      {shown.map((c, i) => (
        <div key={i}>
          {c.title && (
            <h4>
              <span className="mp-hdot" data-tone={c.tone} />
              {c.title}
            </h4>
          )}
          {c.tone === "dont" ? (
            <ul>
              {c.lines.slice(0, compact ? 5 : undefined).map((l, j) => (
                <li key={j}>{l}</li>
              ))}
            </ul>
          ) : (
            c.lines.slice(0, compact ? 4 : undefined).map((l, j) => (
              <div key={j} className="mp-hit">
                {l}
              </div>
            ))
          )}
        </div>
      ))}
    </div>
  );
}
export { HandoverStrip };

/** A layer's live notes on its shelves. */
function Shelves({ scope, live, all }: { scope: MemoryScope; live: MemoryNote[]; all: MemoryNote[] }) {
  const { w, when, select, markFor } = usePanel();
  const s = shelvesOf(live);
  const olds = replacedBy(all);
  return (
    <>
      {s.handover && (
        <section className="mp-shelf">
          <ShelfHead title={w.handover} what={w.handoverWhat(when(s.handover.updated))} right={<Mark mark={markFor(s.handover)} />} />
          <div className="mp-handover-wrap" {...selectable(select, s.handover)} data-dim={markFor(s.handover) === "none" || undefined}>
            <HandoverStrip columns={parseHandover(s.handover.body)} compact />
          </div>
        </section>
      )}
      {s.rules.length > 0 && (
        <section className="mp-shelf">
          <ShelfHead title={scope === "you" ? w.prefs : w.rules} n={s.rules.length} what={w.rulesWhat} />
          <div className="mp-cards">
            {s.rules.map((n) => (
              <RuleCard key={n.filePath} note={n} olds={olds.get(n.name)} />
            ))}
          </div>
        </section>
      )}
      {s.procedures.length > 0 && (
        <section className="mp-shelf">
          <ShelfHead title={w.procedures} n={s.procedures.length} what={w.proceduresWhat} />
          <div className="mp-procs">
            {s.procedures.map((n) => (
              <ProcCard key={n.filePath} note={n} />
            ))}
          </div>
        </section>
      )}
      {s.facts.length > 0 && (
        <section className="mp-shelf">
          <ShelfHead title={w.facts} n={s.facts.length} />
          <FactTable notes={s.facts} olds={olds} />
        </section>
      )}
      {s.events.length > 0 && (
        <section className="mp-shelf">
          <ShelfHead title={w.events} n={s.events.length} what={w.eventsWhat} />
          <ul className="mp-events">
            {s.events.slice(0, 8).map((n) => (
              <li key={n.filePath} {...selectable(select, n)}>
                <span>{n.description}</span>
                <time>{when(n.updated)}</time>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function EyeBanner({ agent, all }: { agent: PickedAgent; all: MemoryNote[] }) {
  const { w, when } = usePanel();
  const brief = agent.brief;
  const s = brief ? eyeSummary(brief, all) : null;
  return (
    <div className="mp-eyebanner">
      <Eye size={15} strokeWidth={1.7} aria-hidden="true" />
      <span>
        {brief && s ? (
          <>
            {w.eye(agent.name, agent.cli, when(brief.at), s.full, s.title, brief.words.toLocaleString())}
            {s.goneOutdated > 0 && <span className="mp-need"> {w.eyeGone(s.goneOutdated)}</span>}
            {brief.omitted > 0 && <> {w.eyeOmitted(brief.omitted)}</>}
          </>
        ) : (
          w.eyeNoBrief(agent.name)
        )}
      </span>
      <span className="mp-legend" aria-hidden="true">
        <span>
          <i className="mp-mark" data-mark="full" />
          {w.markFull}
        </span>
        <span>
          <i className="mp-mark" data-mark="title" />
          {w.markTitle}
        </span>
        <span>
          <i className="mp-mark" data-mark="none" />
          {w.markNone}
        </span>
      </span>
    </div>
  );
}

function WaitingShelf({ scope, pending }: { scope: MemoryScope; pending: MemoryNote[] }) {
  const { w, reviews, place, curator, openCurator } = usePanel();
  const proposals = reviews ? proposalsFor(reviews.items, scope, place) : [];
  const n = pending.length + proposals.length;
  if (n === 0) {
    const none = !curator || curator.choice.runner === "none";
    return (
      <div className="mp-nowait">
        <Inbox size={14} strokeWidth={1.7} aria-hidden="true" />
        <span>
          {w.nothingWaiting} {none ? w.nothingWaitingNoCurator : w.nothingWaitingCurator}
        </span>
        {none && (
          <button type="button" className="mp-link" onClick={openCurator}>
            {w.assignCurator}
          </button>
        )}
      </div>
    );
  }
  return (
    <section className="mp-shelf mp-joining" aria-label={w.waitingTitle}>
      <ShelfHead title={w.waitingTitle} n={n} what={w.waitingWhat} />
      <div className="mp-joining-list">
        {proposals.map((p) => (
          <CuratorSuggestion key={p.item} item={p} />
        ))}
        {pending.map((note) => (
          <PendingNote key={note.filePath} note={note} />
        ))}
      </div>
    </section>
  );
}

function Forgotten({ notes }: { notes: MemoryNote[] }) {
  const { w, t, act, select, when } = usePanel();
  const [open, setOpen] = useState(false);
  if (notes.length === 0) return null;
  return (
    <section className="mp-shelf">
      <ShelfHead
        title={w.forgotten}
        n={notes.length}
        what={w.forgottenWhat}
        right={
          <button type="button" className="mp-link" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            {open ? w.hide : w.show}
          </button>
        }
      />
      {open && (
        <ul className="mp-forgotten">
          {notes.map((n) => (
            <li key={n.filePath}>
              <button type="button" className="mp-forgotten-t" onClick={() => select(n.filePath ?? null)}>
                {n.description}
                <small>{when(n.updated)}</small>
              </button>
              <Btn size="sm" onClick={() => n.filePath && void act({ action: "restore", filePath: n.filePath, version: n.version }, w.toast.broughtBack)}>
                {w.bringBack}
              </Btn>
              <Btn
                size="sm"
                tone="quiet"
                onClick={async () => {
                  if (!n.filePath) return;
                  const sure = await confirmAsync({ title: t.mem_delete_confirm_title, body: t.mem_delete_confirm_body(n.description), confirmLabel: t.mem_delete, confirmTone: "danger", focusCancel: true });
                  if (sure) await act({ action: "delete", filePath: n.filePath, version: n.version });
                }}
              >
                {w.deleteForGood}
              </Btn>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const LayerIcon = ({ scope }: { scope: MemoryScope }) =>
  scope === "folder" ? <FolderOpen size={22} strokeWidth={1.5} /> : scope === "worktree" ? <GitBranch size={22} strokeWidth={1.5} /> : <Sparkles size={22} strokeWidth={1.5} />;

export function LayerPage({
  layer,
  agent,
  folders,
  folderValue,
  onFolder,
  branches,
  branchValue,
  onBranch,
}: {
  layer: MemoryScope;
  agent: PickedAgent | null;
  folders: PlaceChoice[];
  folderValue: string | null;
  onFolder: (value: string) => void;
  branches: PlaceChoice[];
  branchValue: string | null;
  onBranch: (value: string) => void;
}) {
  const { w, data, place, placeName, act } = usePanel();
  const [adding, setAdding] = useState(false);
  const all = notesOfLayer(data, layer, place.worktree);
  const split = splitByStatus(all);
  const everything = LAYERS.flatMap((s) => notesOfLayer(data, s, place.worktree));
  const missing = layer === "folder" ? !place.folder : layer === "worktree" ? !place.worktree : layer === "workdesk" ? !place.workdeskId : false;

  const add = async (description: string, body: string, kind: MemoryKind | null) => {
    const r = await act(
      {
        action: "add",
        scope: layer,
        workdeskId: place.workdeskId,
        folder: layer === "worktree" ? place.worktree : layer === "folder" ? place.folder : null,
        kind: kind ?? ADD_KINDS[layer][0],
        name: description,
        description,
        body,
      },
      w.toast.added(w.layer[layer]),
    );
    if (r.ok) setAdding(false);
  };

  return (
    <>
      <div className="mp-lhead">
        <div className="mp-lhead-text">
          <div className="mp-crumb">
            <ScopeDot scope={layer} />
            {w.layerOf(w.layer[layer])}
          </div>
          <h2>{placeName[layer]}</h2>
          <p>{w.hint[layer]}</p>
        </div>
        <span className="mp-spacer" />
        <div className="mp-lhead-acts">
          {(layer === "folder" || layer === "worktree") && folders.length > 1 && (
            <label className="mp-pick">
              <span className="mp-sr">{w.folderPick}</span>
              <FolderOpen size={13} strokeWidth={1.7} aria-hidden="true" />
              <select value={folderValue ?? ""} onChange={(e) => onFolder(e.target.value)} aria-label={w.folderPick}>
                {folders.map((f) => (
                  <option key={f.value} value={f.value}>
                    {f.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {layer === "worktree" && branches.length > 1 && (
            <label className="mp-pick">
              <GitBranch size={13} strokeWidth={1.7} aria-hidden="true" />
              <select value={branchValue ?? ""} onChange={(e) => onBranch(e.target.value)} aria-label={w.branchPick}>
                {branches.map((b) => (
                  <option key={b.value} value={b.value}>
                    {b.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {/* An empty layer offers Add a note in its own empty state. */}
          {!missing && !adding && split.live.length > 0 && (
            <Btn onClick={() => setAdding(true)}>
              <Plus size={14} strokeWidth={1.8} aria-hidden="true" />
              {w.addNote}
            </Btn>
          )}
        </div>
      </div>
      {agent && <EyeBanner agent={agent} all={everything} />}
      {adding && (
        <div className="mp-adding">
          <NoteEditor kinds={ADD_KINDS[layer]} onCancel={() => setAdding(false)} onSave={add} />
        </div>
      )}
      {missing ? (
        <Empty icon={<LayerIcon scope={layer} />} title={layer === "folder" ? w.noFolder.title : w.noBranch.title} body={layer === "folder" ? w.noFolder.body : w.noBranch.body} />
      ) : (
        <>
          <WaitingShelf scope={layer} pending={split.pending} />
          {split.live.length === 0 && !adding ? (
            <Empty icon={<LayerIcon scope={layer} />} title={w.emptyLayer[layer].title} body={w.emptyLayer[layer].body}>
              <Btn onClick={() => setAdding(true)}>
                <Plus size={14} strokeWidth={1.8} aria-hidden="true" />
                {w.addNote}
              </Btn>
            </Empty>
          ) : (
            <Shelves scope={layer} live={split.live} all={all} />
          )}
          {split.outdated.length > 0 && (
            <section className="mp-shelf">
              <ShelfHead title={w.outdated} n={split.outdated.length} what={w.outdatedWhat} />
              <FactTable notes={split.outdated} outdated />
            </section>
          )}
          <Forgotten notes={split.archived} />
        </>
      )}
    </>
  );
}

/** Search: every layer's matching notes, grouped by layer. */
export function SearchResults({ query, agent }: { query: string; agent: PickedAgent | null }) {
  const { w, data, place, placeName } = usePanel();
  const groups = LAYERS.map((scope) => {
    const all = notesOfLayer(data, scope, place.worktree);
    return { scope, all, live: splitByStatus(all).live.filter((n) => noteMatches(n, query)) };
  }).filter((g) => g.live.length > 0);
  const total = groups.reduce((n, g) => n + g.live.length, 0);
  const everything = LAYERS.flatMap((s) => notesOfLayer(data, s, place.worktree));
  return (
    <>
      <div className="mp-lhead">
        <div className="mp-lhead-text">
          <div className="mp-crumb">
            <Search size={12} strokeWidth={1.8} aria-hidden="true" />
            {w.everyLayer}
          </div>
          <h2>{w.matchTitle(total, query)}</h2>
        </div>
      </div>
      {agent && <EyeBanner agent={agent} all={everything} />}
      {groups.length === 0 ? (
        <Empty icon={<Search size={22} strokeWidth={1.5} />} title={w.matchTitle(0, query)} body={w.noMatch} />
      ) : (
        groups.map((g) => (
          <div key={g.scope} className="mp-results-layer">
            <div className="mp-results-h">
              <ScopeDot scope={g.scope} />
              {w.layer[g.scope]}
              <span>{placeName[g.scope]}</span>
            </div>
            <Shelves scope={g.scope} live={g.live} all={g.all} />
          </div>
        ))
      )}
    </>
  );
}

export { KindChip };

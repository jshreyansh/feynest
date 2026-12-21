import { Checkbox } from "../ui/parts";
import { useState, type ReactNode } from "react";
import { Check, Layers, Pencil, Quote } from "lucide-react";
import type { CuratorReviewItem } from "../../../shared/curator";
import type { MemoryKind, MemoryNote, MemoryScope } from "../../../shared/memory";
import { isLive, notesOfLayer, procedureSteps, runPosition } from "./memoryModel";
import { usePanel } from "./panelContext";
import { Btn, KindChip, LearnedLine, NoteEditor, runnerName, ScopeDot } from "./parts";

/**
 * B's proposal card, on the shelf of the layer it would join: what it says,
 * why the curator thinks so (your own words, quoted), and what saving it
 * changes. Save and Reject go through the curator's confirm path; an agent's
 * note that waits for you goes through the store's approve and reject.
 */

function Lanes({ scope, kind, replaces }: { scope: MemoryScope; kind: MemoryKind; replaces: string | null }) {
  const { w, data, place, placeName, titleOf } = usePanel();
  const same = notesOfLayer(data, scope, place.worktree).filter((n) => isLive(n) && n.kind === kind).length;
  const who =
    scope === "you" ? w.whoGets.you : scope === "workdesk" ? w.whoGets.workdesk : scope === "folder" ? w.whoGets.folder(placeName.folder) : w.whoGets.worktree(placeName.worktree);
  return (
    <div className="mp-lanes">
      <div className="mp-lane">
        <span>{w.lane.joins}</span>
        <span>
          <b>{w.layer[scope]}</b>
          {w.joinsPlace(placeName[scope])}
          {same > 0 && w.sitsWith(same, w.kinds.many[kind])}
        </span>
      </div>
      <div className="mp-lane">
        <span>{w.lane.who}</span>
        <span>{who}</span>
      </div>
      <div className="mp-lane">
        <span>{w.lane.replaces}</span>
        <span>{replaces ? <s>{titleOf(scope, replaces)}</s> : w.replacesNothing}</span>
      </div>
      {kind === "procedure" && (
        <div className="mp-lane">
          <span>{w.lane.strength}</span>
          <span>{w.strengthProvisional}</span>
        </div>
      )}
    </div>
  );
}

function Shell({
  scope,
  kind,
  chips,
  title,
  body,
  why,
  whyTitle,
  replaces,
  bar,
  foot,
  busy,
}: {
  scope: MemoryScope;
  kind: MemoryKind;
  chips: ReactNode;
  title: string;
  body: string;
  why: ReactNode;
  whyTitle: string;
  replaces: string | null;
  bar: ReactNode;
  foot: ReactNode;
  busy?: boolean;
}) {
  const { w, placeName } = usePanel();
  const steps = kind === "procedure" ? procedureSteps(body) : [];
  return (
    <article className="mp-sug" data-scope={scope} aria-busy={busy || undefined}>
      <div className="mp-sug-head">
        <div className="mp-sug-kind">
          <KindChip kind={kind} extra={kind === "procedure" ? w.provisional : null} />
          <span className="mp-sug-scope">
            <ScopeDot scope={scope} />
            {w.layer[scope]}, {placeName[scope]}
          </span>
          {chips}
        </div>
        <h4>{title}</h4>
        {steps.length > 0 ? (
          <ol className="mp-steps">
            {steps.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ol>
        ) : (
          <p className="mp-sug-rule">{body}</p>
        )}
      </div>
      <div className="mp-sug-cols">
        <div>
          <h5>
            <Quote size={13} strokeWidth={1.8} aria-hidden="true" />
            {whyTitle}
          </h5>
          {why}
        </div>
        <div>
          <h5>
            <Layers size={13} strokeWidth={1.8} aria-hidden="true" />
            {w.changesTitle}
          </h5>
          <Lanes scope={scope} kind={kind} replaces={replaces} />
        </div>
      </div>
      <div className="mp-sug-foot">{foot}</div>
      <div className="mp-sug-bar">{bar}</div>
    </article>
  );
}

function AutoHint({ kind, scope }: { kind: MemoryKind; scope: MemoryScope }) {
  const { w } = usePanel();
  if (scope === "you") return <span className="mp-hint">{w.youAlwaysAsks}</span>;
  if (kind === "procedure") return <span className="mp-hint">{w.procWaits}</span>;
  return (
    <div className="mp-auto" title={w.autoKindOff} data-off>
      <Checkbox disabled checked={false} onChange={() => {}} label={w.autoKind(w.kinds.many[kind])} />
    </div>
  );
}

export function CuratorSuggestion({ item }: { item: CuratorReviewItem }) {
  const { w, when, toast, reviews, reload, taskLabel } = usePanel();
  const [busy, setBusy] = useState(false);
  const pos = reviews ? runPosition(reviews.items, item) : { index: 1, of: 1 };
  const working = busy || item.state === "applying" || item.state === "undoing";
  const run = async (act: "approve" | "reject") => {
    const api = window.feynest?.curator;
    if (!api?.review) return;
    setBusy(true);
    try {
      const result = await api.review({ batch: item.batch, item: item.item, act, ...(act === "approve" && item.tainted ? { taintedReviewed: true } : {}) });
      if (!result.ok) {
        toast(w.failed(result.reason ?? "unknown"));
        return;
      }
      if (act === "approve") {
        toast(w.toast.saved(w.layer[item.scope]), async () => {
          const undone = await api.review({ batch: item.batch, item: item.item, act: "undo" });
          if (undone.ok) toast(w.toast.undone);
          else toast(w.failed(undone.reason ?? "unknown"));
        });
      } else toast(w.toast.rejected);
    } finally {
      setBusy(false);
      reload();
    }
  };
  const quote = item.quotes[0] ?? null;
  const tasks = item.tasks.map((t) => taskLabel(t.id) ?? w.task(t.n)).filter(Boolean);
  const by = w.learned.curator(runnerName(item.runner));
  return (
    <Shell
      scope={item.scope}
      kind={item.kind}
      busy={working}
      chips={
        <>
          {item.scope === "you" && <span className="mp-chip mp-chip-need">{w.everyWorkdeskChip}</span>}
          {item.tainted && <span className="mp-chip mp-chip-need">{w.webChip}</span>}
        </>
      }
      title={item.description}
      body={item.body}
      whyTitle={w.whyTitle}
      why={
        <>
          {quote ? (
            <blockquote className="mp-quote">
              “{quote.text}”<cite>{w.youSaid(when(quote.at))}</cite>
            </blockquote>
          ) : (
            <p className="mp-hint">{w.noQuote}</p>
          )}
          <div className="mp-proofline">
            <Check size={13} strokeWidth={2} aria-hidden="true" />
            <span>{item.why}</span>
          </div>
        </>
      }
      replaces={item.replaces}
      foot={
        <>
          <span>{w.curatorFrom(by, tasks.join(", "), when(item.at))}</span>
          {pos.of > 1 && <span>{w.ofRun(pos.index, pos.of)}</span>}
          {item.state === "applying" && <span>{w.itemState.applying}</span>}
          {item.state === "undoing" && <span>{w.itemState.undoing}</span>}
          {item.state === "conflict" && <span className="mp-need">{w.itemState.conflict}</span>}
          {item.error && <span className="mp-bad">{w.failed(item.error)}</span>}
        </>
      }
      bar={
        <>
          <Btn tone="primary" disabled={working || item.state === "conflict"} onClick={() => void run("approve")}>
            <Check size={14} strokeWidth={2} aria-hidden="true" />
            {item.tainted ? w.saveAnyway(w.layer[item.scope]) : w.saveTo(w.layer[item.scope])}
          </Btn>
          <Btn disabled title={w.editThenSaveOff} aria-describedby={undefined}>
            <Pencil size={13} strokeWidth={1.8} aria-hidden="true" />
            {w.editThenSave}
          </Btn>
          <Btn tone="quiet" disabled={working} onClick={() => void run("reject")}>
            {w.reject}
          </Btn>
          <span className="mp-spacer" />
          <AutoHint kind={item.kind} scope={item.scope} />
        </>
      }
    />
  );
}

/** An agent's note that waits for you: about you, or shaped by web pages. */
export function PendingNote({ note }: { note: MemoryNote }) {
  const { w, when, act, nameOf } = usePanel();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const run = async (action: "approve" | "reject") => {
    if (!note.filePath) return;
    setBusy(true);
    await act({ action, filePath: note.filePath, version: note.version }, action === "approve" ? w.toast.saved(w.layer[note.scope]) : w.toast.rejected);
    setBusy(false);
  };
  if (editing && note.filePath) {
    return (
      <div className="mp-sug mp-sug-editing" data-scope={note.scope}>
        <NoteEditor
          initial={{ description: note.description, body: note.body }}
          onCancel={() => setEditing(false)}
          onSave={async (description, body) => {
            const r = await act({ action: "edit", filePath: note.filePath!, description, body, version: note.version }, w.toast.saved(w.layer[note.scope]));
            if (r.ok) setEditing(false);
          }}
        />
      </div>
    );
  }
  return (
    <Shell
      scope={note.scope}
      kind={note.kind}
      busy={busy}
      chips={
        <>
          {note.pendingReason === "you-scope" && <span className="mp-chip mp-chip-need">{w.everyWorkdeskChip}</span>}
          {note.tainted && <span className="mp-chip mp-chip-need">{w.webChip}</span>}
        </>
      }
      title={note.description}
      body={note.body}
      whyTitle={w.whyWaitingTitle}
      why={
        <>
          <p className="mp-sug-why">{note.pendingReason === "web" ? w.waitingWeb : w.waitingYou}</p>
          <div className="mp-proofline">
            <Check size={13} strokeWidth={2} aria-hidden="true" />
            <LearnedLine note={note} />
          </div>
        </>
      }
      replaces={note.supersedes}
      foot={<span>{w.savedBy(note.author === "you" ? w.learned.you : nameOf(note.author), when(note.created))}</span>}
      bar={
        <>
          <Btn tone="primary" disabled={busy} onClick={() => void run("approve")}>
            <Check size={14} strokeWidth={2} aria-hidden="true" />
            {w.saveTo(w.layer[note.scope])}
          </Btn>
          <Btn disabled={busy} onClick={() => setEditing(true)}>
            <Pencil size={13} strokeWidth={1.8} aria-hidden="true" />
            {w.editThenSave}
          </Btn>
          <Btn tone="quiet" disabled={busy} onClick={() => void run("reject")}>
            {w.reject}
          </Btn>
          <span className="mp-spacer" />
          <AutoHint kind={note.kind} scope={note.scope} />
        </>
      }
    />
  );
}

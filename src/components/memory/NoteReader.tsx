import { useEffect, useState } from "react";
import { BookOpen, ChevronRight, Check, History, Lock, Pencil, X } from "lucide-react";
import type { MemoryNote, MemoryNoteDetail } from "../../../shared/memory";
import { eventLine, eventTone, LAYERS, parseHandover, procedureSteps } from "./memoryModel";
import { usePanel } from "./panelContext";
import { Btn, Empty, KindChip, LearnedLine, Mark, NoteEditor, runnerName, ScopeDot } from "./parts";
import { HandoverStrip } from "./LayerPage";

/** Finds a note anywhere in the panel's data by its file. */
export function findNote(all: readonly MemoryNote[], filePath: string | null): MemoryNote | null {
  if (!filePath) return null;
  return all.find((n) => n.filePath === filePath) ?? null;
}

function useDetail(note: MemoryNote | null): MemoryNoteDetail | null {
  const [detail, setDetail] = useState<MemoryNoteDetail | null>(null);
  const file = note?.filePath ?? null;
  const version = note?.version ?? 0;
  const status = note?.status ?? null;
  useEffect(() => {
    let live = true;
    setDetail((d) => (d && d.note.filePath === file ? d : null));
    if (!file || note?.native) return;
    void window.feynest?.memory
      ?.detail?.(file)
      .then((d) => {
        if (live) setDetail(d ?? null);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
    // The note's version and status change when it is edited, kept, forgotten or restored.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, version, status]);
  return detail;
}

function Body({ note }: { note: MemoryNote }) {
  if (note.kind === "handover") {
    const cols = parseHandover(note.body);
    if (cols.some((c) => c.title)) return <HandoverStrip columns={cols} />;
  }
  if (note.kind === "procedure") {
    const steps = procedureSteps(note.body);
    if (steps.length > 0)
      return (
        <ol className="mp-steps mp-steps-read">
          {steps.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ol>
      );
  }
  return <div className="mp-rule">{note.body}</div>;
}

export function NoteReader({ note, onClose }: { note: MemoryNote | null; onClose?: () => void }) {
  const { w, when, act, toast, markFor, titleOf, select, data, place, placeName, nameOf, given } = usePanel();
  const detail = useDetail(note);
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState(false);

  useEffect(() => {
    setEditing(false);
    setAsking(false);
  }, [note?.filePath]);

  if (!note) {
    return (
      <aside className="mp-reader" aria-label={w.reader}>
        <Empty icon={<BookOpen size={22} strokeWidth={1.5} />} title={w.readerEmpty} body={w.readerEmptyHint} />
      </aside>
    );
  }

  const file = note.filePath ?? "";
  const mark = markFor(note);
  const native = !!note.native;
  const outdated = note.status === "outdated";
  const forgotten = note.status === "archived";
  const pending = note.status === "pending";
  const events = detail?.events ?? [];
  const supersededAt = [...events].reverse().find((e) => e.type === "superseded" || e.type === "superseded_inferred")?.at ?? null;
  const newer = note.replacedBy ? findByName(data, note.scope, note.replacedBy, place.worktree) : null;
  const g = given(note);

  const restoreVersion = async (from: number) => {
    const before = note.version;
    const r = await act({ action: "restore-version", filePath: file, from, version: note.version });
    if (r.ok)
      toast(w.toast.restored(from, r.version ?? before + 1), async () => {
        await act({ action: "restore-version", filePath: file, from: before, version: r.version });
      });
  };

  return (
    <aside className="mp-reader" aria-label={w.reader} data-scope={note.scope}>
      <div className="mp-where" aria-label={w.layersLabel}>
        {LAYERS.filter((s) => placeName[s]).map((s, i) => (
          <span key={s} className="mp-where-step">
            {i > 0 && <ChevronRight size={11} strokeWidth={1.8} aria-hidden="true" />}
            <span className="mp-where-name" data-on={s === note.scope || undefined} title={w.layer[s]}>
              {s === note.scope && <ScopeDot scope={s} />}
              {placeName[s]}
            </span>
          </span>
        ))}
        {onClose && (
          <button type="button" className="mp-x" aria-label={w.closeNote} title={w.closeNote} onClick={onClose}>
            <X size={15} strokeWidth={1.8} aria-hidden="true" />
          </button>
        )}
      </div>

      {outdated && (
        <div className="mp-outbox">
          <History size={15} strokeWidth={1.7} aria-hidden="true" />
          <div>
            <b>{supersededAt ? w.outdatedSince(when(supersededAt)) : w.outdatedMarked}</b>
            {note.replacedBy && <span> {w.ev.superseded(titleOf(note.scope, note.replacedBy))}</span>}
            <div className="mp-outbox-acts">
              {note.replacedBy ? (
                <Btn size="sm" tone="primary" onClick={() => void act({ action: "keep", filePath: file, version: note.version }, w.toast.kept(note.description))}>
                  {w.keepCurrent}
                </Btn>
              ) : (
                <Btn size="sm" tone="primary" onClick={() => void act({ action: "restore", filePath: file, version: note.version }, w.toast.broughtBack)}>
                  {w.makeCurrent}
                </Btn>
              )}
              {newer?.filePath && (
                <Btn size="sm" tone="quiet" onClick={() => select(newer.filePath!)}>
                  {w.readNewer}
                </Btn>
              )}
            </div>
          </div>
        </div>
      )}

      <div className="mp-reader-head">
        <div className="mp-state">
          <KindChip kind={note.kind} extra={note.kind === "procedure" ? (note.strength === "proven" ? w.proven : w.provisional) : null} />
          {pending && <span className="mp-chip mp-chip-need">{w.pendingChip}</span>}
          {outdated && <span className="mp-chip">{w.outdatedChip}</span>}
          {forgotten && <span className="mp-chip">{w.forgottenChip}</span>}
          {native && (
            <span className="mp-chip">
              <Lock size={11} strokeWidth={1.8} aria-hidden="true" /> {note.native}
            </span>
          )}
          {mark && <Mark mark={mark} />}
          <span className="mp-spacer" />
          <span className="mp-meta">{w.updated(when(note.updated))}</span>
        </div>
        {editing ? null : <h2>{note.description}</h2>}
      </div>

      {editing ? (
        <NoteEditor
          initial={{ description: note.description, body: note.body }}
          onCancel={() => setEditing(false)}
          onSave={async (description, body) => {
            const r = await act({ action: "edit", filePath: file, description, body, version: note.version }, w.toast.edited);
            if (r.ok) setEditing(false);
          }}
        />
      ) : (
        <Body note={note} />
      )}

      {native ? (
        <p className="mp-hint mp-readonly">
          <Lock size={13} strokeWidth={1.7} aria-hidden="true" />
          {w.readOnly}
        </p>
      ) : (
        <>
          <section className="mp-why">
            <h5>{w.why}</h5>
            {detail?.curator ? (
              <>
                <p className="mp-who">
                  {/* A note the curator saved already names it in its learned line. */}
                  {note.author !== "curator" && (
                    <>
                      {w.learnedBy(w.learned.curator(runnerName(detail.curator.runner)))}
                      {", "}
                    </>
                  )}
                  <LearnedLine note={note} />
                </p>
                {detail.curator.quotes.slice(0, 2).map((q, i) => (
                  <blockquote key={i}>
                    “{q.text}”<cite>{w.youSaid(when(q.at))}</cite>
                  </blockquote>
                ))}
                <p>{detail.curator.why}</p>
              </>
            ) : note.author === "you" && !note.learnedBy ? (
              <p className="mp-who">{w.whoWhen(w.youWrote, when(note.created))}</p>
            ) : (
              <>
                <p className="mp-who">
                  <LearnedLine note={note} withWhen />
                </p>
                {!note.evidence.length && !note.sources.length && <p className="mp-hint">{w.noWhy}</p>}
              </>
            )}
            {g.of > 0 && <p className="mp-hint">{w.givenToAgents(g.n, g.of)}</p>}
          </section>

          <section className="mp-life">
            <h5>{w.history}</h5>
            {events.length === 0 ? (
              <p className="mp-hint">{detail ? w.historyEmpty : w.loading}</p>
            ) : (
              <ol>
                {[...events]
                  .reverse()
                  .slice(0, 12)
                  .map((e, i) => (
                    <li key={i} data-tone={eventTone(e.type)}>
                      <span>{eventLine(e, w.ev, nameOf, (name) => titleOf(note.scope, name))}</span>
                      <time>{when(e.at)}</time>
                    </li>
                  ))}
              </ol>
            )}
          </section>

          {detail && detail.versions.length > 0 && (
            <section className="mp-vers">
              <h5>{w.versions}</h5>
              <ul>
                <li data-current>
                  <span className="mp-v">v{note.version}</span>
                  <span className="mp-vt">{note.description}</span>
                  <span className="mp-vchip">{w.current}</span>
                </li>
                {detail.versions.map((v) => (
                  <li key={v.version}>
                    <span className="mp-v">v{v.version}</span>
                    <span className="mp-vt">
                      {v.description}
                      <small>{w.versionBy(v.author === "you" ? w.learned.you : nameOf(v.author), when(v.updated))}</small>
                    </span>
                    {!outdated && !forgotten && (
                      <Btn size="sm" tone="quiet" onClick={() => void restoreVersion(v.version)}>
                        {w.restore}
                      </Btn>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {pending ? (
            <div className="mp-reader-acts">
              <Btn tone="primary" onClick={() => void act({ action: "approve", filePath: file, version: note.version }, w.toast.saved(w.layer[note.scope]))}>
                <Check size={14} strokeWidth={2} aria-hidden="true" />
                {w.saveTo(w.layer[note.scope])}
              </Btn>
              <Btn tone="quiet" onClick={() => void act({ action: "reject", filePath: file, version: note.version }, w.toast.rejected)}>
                {w.reject}
              </Btn>
            </div>
          ) : forgotten ? (
            <div className="mp-reader-acts">
              <Btn tone="primary" onClick={() => void act({ action: "restore", filePath: file, version: note.version }, w.toast.broughtBack)}>
                {w.bringBack}
              </Btn>
            </div>
          ) : (
            !editing && (
              <>
                <div className="mp-reader-acts">
                  <Btn onClick={() => setEditing(true)}>
                    <Pencil size={13} strokeWidth={1.8} aria-hidden="true" />
                    {w.edit}
                  </Btn>
                  <Btn disabled title={w.moveOff}>
                    {w.move}
                  </Btn>
                  <span className="mp-spacer" />
                  {!asking && (
                    <Btn tone="danger" onClick={() => setAsking(true)}>
                      {w.forget}
                    </Btn>
                  )}
                </div>
                {asking && (
                  <div className="mp-confirm" role="alertdialog" aria-label={w.forgetAsk(note.description)}>
                    <b>{w.forgetAsk(note.description)}</b>
                    <p>{w.forgetBody}</p>
                    <div className="mp-confirm-acts">
                      <Btn size="sm" tone="quiet" onClick={() => setAsking(false)} autoFocus>
                        {w.cancel}
                      </Btn>
                      <Btn
                        size="sm"
                        tone="solid-danger"
                        onClick={async () => {
                          setAsking(false);
                          const r = await act({ action: "forget", filePath: file, version: note.version });
                          if (r.ok)
                            toast(w.toast.forgotten, async () => {
                              await act({ action: "restore", filePath: file, version: r.version });
                            });
                        }}
                      >
                        {w.forgetYes}
                      </Btn>
                    </div>
                  </div>
                )}
              </>
            )
          )}
        </>
      )}
    </aside>
  );
}

function findByName(data: ReturnType<typeof usePanel>["data"], scope: MemoryNote["scope"], name: string, worktree: string | null): MemoryNote | null {
  if (!data) return null;
  const list = scope === "you" ? data.you : scope === "workdesk" ? data.workdesk : scope === "folder" ? data.folder : (data.worktrees.find((t) => t.path === worktree)?.notes ?? []);
  return list.find((n) => n.name === name) ?? null;
}

import { useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import type { MemoryKind, MemoryNote, MemoryScope } from "../../../shared/memory";
import { learnedFrom, type BriefMark } from "./memoryModel";
import { usePanel } from "./panelContext";

/** A memory panel button: plain, primary (the one thing to do), quiet, or danger. */
export function Btn({
  tone = "plain",
  size = "md",
  children,
  className = "",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: "plain" | "primary" | "quiet" | "danger" | "solid-danger"; size?: "sm" | "md" }) {
  return (
    <button type="button" {...rest} className={`mp-btn ${className}`} data-tone={tone} data-size={size}>
      {children}
    </button>
  );
}

/** The scope's colour, as a dot. */
export const ScopeDot = ({ scope }: { scope: MemoryScope }) => <span className="mp-dot" data-scope={scope} aria-hidden="true" />;

/** In full, title only, not given: what the picked agent got. */
export function Mark({ mark }: { mark: BriefMark | null }) {
  const { w } = usePanel();
  if (!mark) return null;
  const label = mark === "full" ? w.markFull : mark === "title" ? w.markTitle : w.markNone;
  return <i className="mp-mark" data-mark={mark} role="img" aria-label={label} title={label} />;
}

export function KindChip({ kind, extra }: { kind: MemoryKind; extra?: string | null }) {
  const { w } = usePanel();
  return (
    <span className="mp-kchip">
      {w.kinds.one[kind]}
      {extra ? `, ${extra.toLowerCase()}` : ""}
    </span>
  );
}

/** "Claude 7 from T-55": who learned a note and on which task, the task a link to it. */
export function LearnedLine({ note, withWhen }: { note: MemoryNote; withWhen?: boolean }) {
  const { w, nameOf, taskLabel, openHistory, when } = usePanel();
  const from = learnedFrom(note);
  const who =
    from.who.kind === "you"
      ? w.learned.you
      : from.who.kind === "agent"
        ? nameOf(`agent:${from.who.terminal}`)
        : from.who.kind === "curator"
          ? w.learned.curator(runnerName(from.who.runner))
          : from.who.kind === "cli"
            ? w.learned.cli(cliName(from.who.cli))
            : note.author === "you"
              ? w.learned.you
              : nameOf(note.author);
  const label = from.task ? taskLabel(from.task.id) : null;
  return (
    <span className="mp-learned">
      {who}
      {label && (
        <>
          {" "}
          {w.fromWord}{" "}
          <button
            type="button"
            className="mp-link"
            onClick={(e) => {
              e.stopPropagation();
              openHistory(`task:${from.task!.id}`, [...note.evidence, ...note.sources].find(ref => ref.startsWith("record:")));
            }}
          >
            {label}
          </button>
        </>
      )}
      {withWhen && `, ${when(note.created)}`}
    </span>
  );
}

export const runnerName = (runner: string) => ({ claude: "Claude", codex: "Codex", opencode: "OpenCode", local: "Qwen" })[runner] ?? runner;
export const cliName = (cli: string) => ({ claude: "Claude", codex: "Codex", opencode: "OpenCode", antigravity: "Antigravity", gemini: "Gemini", "claude-memory": "Claude", "codex-memory": "Codex" })[cli] ?? cli;

/** A designed empty state: a title, one line of direction, and what to do. */
export function Empty({ title, body, children, icon }: { title: string; body: string; children?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="mp-empty">
      {icon && <span className="mp-empty-icon">{icon}</span>}
      <b>{title}</b>
      <p>{body}</p>
      {children && <div className="mp-empty-acts">{children}</div>}
    </div>
  );
}

/** Title and text, for adding a note or editing one. */
export function NoteEditor({
  initial,
  kinds,
  onSave,
  onCancel,
}: {
  initial?: { description: string; body: string };
  /** When adding: the kinds to pick from, the first picked. */
  kinds?: readonly MemoryKind[];
  onSave: (description: string, body: string, kind: MemoryKind | null) => Promise<void>;
  onCancel: () => void;
}) {
  const { w } = usePanel();
  const [description, setDescription] = useState(initial?.description ?? "");
  const [body, setBody] = useState(initial?.body ?? "");
  const [kind, setKind] = useState<MemoryKind | null>(kinds?.[0] ?? null);
  const [saving, setSaving] = useState(false);
  const can = description.trim().length > 0 && body.trim().length > 0 && !saving;
  const save = () => {
    if (!can) return;
    setSaving(true);
    void onSave(description.trim(), body.trim(), kind).finally(() => setSaving(false));
  };
  return (
    <div
      className="mp-editor"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onCancel();
        }
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) save();
      }}
    >
      {kinds && kinds.length > 1 && (
        <div className="mp-seg" role="radiogroup" aria-label={w.addKind}>
          {kinds.map((k) => (
            <button key={k} type="button" role="radio" aria-checked={kind === k} onClick={() => setKind(k)}>
              {w.kinds.one[k]}
            </button>
          ))}
        </div>
      )}
      <label className="mp-field">
        <span>{w.addTitle}</span>
        <input autoFocus value={description} onChange={(e) => setDescription(e.target.value)} placeholder={w.addTitlePlaceholder} />
      </label>
      <label className="mp-field">
        <span>{w.addBody}</span>
        <textarea value={body} onChange={(e) => setBody(e.target.value)} placeholder={w.addBodyPlaceholder} rows={5} />
      </label>
      <div className="mp-editor-acts">
        <Btn tone="quiet" size="sm" onClick={onCancel}>
          {w.cancel}
        </Btn>
        <Btn tone="primary" size="sm" disabled={!can} onClick={save}>
          {w.save}
        </Btn>
      </div>
    </div>
  );
}

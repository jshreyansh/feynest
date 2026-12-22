import { useId, useState } from "react";
import type { CuratorTidyDiff } from "../../../shared/curator";
import { Button, StatusChip } from "../ui/parts";
import { usePanel } from "./panelContext";
import { ScopeDot } from "./parts";
import { errorText, useNightlyTidy } from "./useNightlyTidy";

/** How long a kept cleanup stays here, so it can still be undone. */
const RECENT_MS = 7 * 24 * 60 * 60 * 1000;

function keptRecently(diff: CuratorTidyDiff): boolean {
  if (diff.status !== "kept") return false;
  const at = Date.parse(diff.resolvedAt ?? diff.createdAt);
  return Number.isFinite(at) && Date.now() - at < RECENT_MS;
}

/**
 * What the curator's nightly tidy suggests, at the top of a place's notes: one
 * quiet row until opened, then each cleanup with its before and after. Nothing
 * at all when there is nothing to keep or undo.
 */
export function CuratorTidyBar({ workdeskId }: { workdeskId: string | null }) {
  const { w } = usePanel();
  const { state, reload } = useNightlyTidy(workdeskId);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<{ id: string; act: "keep" | "undo" } | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const listId = useId();

  const pending = state?.diffs.filter((d) => d.status === "pending") ?? [];
  const kept = state?.diffs.filter(keptRecently) ?? [];
  if (pending.length === 0 && kept.length === 0) return null;

  const resolve = async (id: string, act: "keep" | "undo") => {
    const api = window.feynest?.curator?.resolveTidyDiff;
    if (!api || busy) return;
    setBusy({ id, act });
    setErrors(({ [id]: _cleared, ...rest }) => rest);
    let reason: string | null = null;
    try {
      const r = await api(id, act);
      if (!r.ok) reason = r.reason ?? w.tidy.unknown;
    } catch (e) {
      reason = errorText(e);
    }
    if (reason !== null) {
      const message = w.tidy.failed(reason);
      setErrors((prev) => ({ ...prev, [id]: message }));
    }
    await reload();
    setBusy(null);
  };

  return (
    <section className="mp-tidy" aria-label={w.tidy.name}>
      <div className="mp-tidy-bar">
        <span className="mp-tidy-dot" data-pending={pending.length > 0 || undefined} aria-hidden="true" />
        <span className="mp-tidy-sum">{pending.length > 0 ? w.tidy.suggested(pending.length) : w.tidy.applied(kept.length)}</span>
        <Button tone="quiet" aria-expanded={open} aria-controls={open ? listId : undefined} onClick={() => setOpen(!open)}>
          {open ? w.tidy.hide : w.tidy.review}
        </Button>
      </div>
      {open && (
        <ul id={listId} className="mp-tidy-list">
          {[...pending, ...kept].map((d) => (
            <li key={d.id} className="mp-tidy-item">
              <div className="mp-tidy-h">
                <span className="mp-kchip mp-tidy-scope">
                  <ScopeDot scope={d.scope} />
                  {w.layer[d.scope]}
                </span>
                <span className="mp-meta">{w.tidy.kinds[d.kind]}</span>
                <b>{d.title}</b>
                {d.status === "kept" && <StatusChip tone="ok">{w.tidy.kept}</StatusChip>}
              </div>
              <p className="mp-tidy-why">{d.why}</p>
              <div className="mp-tidy-cols">
                <Side label={w.tidy.before} text={d.before} empty={w.tidy.empty} />
                <Side label={w.tidy.after} text={d.after} empty={w.tidy.empty} />
              </div>
              {errors[d.id] && (
                <p className="mp-tidy-err" role="alert">
                  {errors[d.id]}
                </p>
              )}
              <div className="mp-tidy-acts">
                {d.status === "pending" && (
                  <Button tone="primary" busy={busy?.id === d.id && busy.act === "keep"} disabled={!!busy} onClick={() => void resolve(d.id, "keep")}>
                    {w.tidy.keep}
                  </Button>
                )}
                <Button tone="quiet" busy={busy?.id === d.id && busy.act === "undo"} disabled={!!busy} onClick={() => void resolve(d.id, "undo")}>
                  {d.status === "pending" ? w.tidy.dismiss : w.tidy.undo}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** One side of a cleanup. Focusable, so a long one scrolls from the keyboard. */
function Side({ label, text, empty }: { label: string; text: string; empty: string }) {
  return (
    <div className="mp-tidy-side">
      <span>{label}</span>
      <div className="mp-tidy-text" role="group" aria-label={label} tabIndex={0}>
        {text.trim() ? text : <span className="mp-meta">{empty}</span>}
      </div>
    </div>
  );
}

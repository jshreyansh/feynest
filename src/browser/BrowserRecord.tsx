import { useEffect, useState } from "react";
import { create } from "zustand";
import type { BrowserActionEntry } from "../../shared/browser-action-log";
import { useT } from "../i18n/useT";
import { askHost, askerName } from "./BrowserAsk";

/**
 * A browser tile's record of what agents did on it (T-8 part 4): each change,
 * who made it, its steps, and the page before and after; and the person's
 * answers to agents' asks. Kept in main (electron/browser-action-log.ts); this
 * only shows it, opened from the tile's ⋯ menu.
 */
interface RecordState {
  /** Tiles whose record is open. */
  open: Record<string, true>;
}
export const useBrowserRecordStore = create<RecordState>(() => ({ open: {} }));

export function openBrowserRecord(cardId: string, open = true): void {
  useBrowserRecordStore.setState((s) => {
    const { [cardId]: _was, ...rest } = s.open;
    return { open: open ? { ...rest, [cardId]: true } : rest };
  });
}

/** The tile's entries, newest first, kept current while the record is open. */
function useEntries(cardId: string): [BrowserActionEntry[], () => void] {
  const [entries, setEntries] = useState<BrowserActionEntry[]>([]);
  useEffect(() => {
    let live = true;
    // Taken before the first list arrives, so nothing between the two is missed.
    const early: BrowserActionEntry[] = [];
    let loaded = false;
    const upsert = (list: BrowserActionEntry[], e: BrowserActionEntry) => {
      const i = list.findIndex((x) => x.id === e.id);
      if (i < 0) return [e, ...list];
      const next = [...list];
      next[i] = e;
      return next;
    };
    const off = window.feynest.browser.onAction((e) => {
      if (e.cardId !== cardId || !live) return;
      if (!loaded) early.push(e);
      else setEntries((list) => upsert(list, e));
    });
    void window.feynest.browser.actions(cardId).then((list) => {
      if (!live) return;
      loaded = true;
      setEntries(early.reduce(upsert, list));
    });
    return () => {
      live = false;
      off();
    };
  }, [cardId]);
  return [entries, () => setEntries([])];
}

export function BrowserRecord({ cardId }: { cardId: string }) {
  const open = useBrowserRecordStore((s) => !!s.open[cardId]);
  if (!open) return null;
  return <RecordPanel cardId={cardId} />;
}

function RecordPanel({ cardId }: { cardId: string }) {
  const t = useT();
  const [entries, cleared] = useEntries(cardId);
  const [big, setBig] = useState<{ url: string; label: string } | null>(null);
  const close = () => openBrowserRecord(cardId, false);
  return (
    <div
      className="tc-br-record"
      role="dialog"
      aria-label={t.browser_actions_title}
      data-browser-record={cardId}
      onMouseDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        if (big) setBig(null);
        else close();
      }}
    >
      <div className="tc-br-record-head">
        <span className="min-w-0 flex-1 truncate font-medium text-[var(--text-primary)]">{t.browser_actions_title}</span>
        {entries.length > 0 && (
          <button
            type="button"
            className="tc-br-driven-btn"
            onClick={() => {
              void window.feynest.browser.clearActions(cardId);
              cleared();
            }}
          >
            {t.browser_actions_clear}
          </button>
        )}
        <button type="button" className="tc-br-btn" aria-label={t.browser_actions_close} title={t.browser_actions_close} onClick={close} autoFocus>
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </div>
      {big ? (
        <button type="button" className="tc-br-record-big" onClick={() => setBig(null)} aria-label={t.browser_actions_close}>
          <img src={big.url} alt={big.label} />
        </button>
      ) : entries.length === 0 ? (
        <p className="px-3 py-6 text-center text-[12.5px] text-[var(--text-muted)]">{t.browser_actions_empty}</p>
      ) : (
        <>
          <ol className="tc-br-record-list">
            {entries.map((e) => (
              <Entry key={e.id} entry={e} onBig={setBig} />
            ))}
          </ol>
          <p className="px-3 pb-2 pt-1 text-[11px] text-[var(--text-metadata)]">{t.browser_actions_note}</p>
        </>
      )}
    </div>
  );
}

function Entry({ entry: e, onBig }: { entry: BrowserActionEntry; onBig: (b: { url: string; label: string }) => void }) {
  const t = useT();
  const time = new Date(e.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const status =
    e.kind === "ask"
      ? e.answer === "deny" ? t.browser_actions_denied : t.browser_actions_allowed
      : e.state === "running" ? t.browser_actions_running : e.state === "done" ? t.browser_actions_done : t.browser_actions_failed;
  const where = e.urlAfter && e.urlAfter !== e.urlBefore ? e.urlAfter : e.urlBefore;
  return (
    <li className="tc-br-record-entry" data-state={e.state} data-kind={e.kind} data-action-entry={e.id}>
      <div className="flex items-center gap-2 text-[11.5px] text-[var(--text-metadata)]">
        <span className="tc-br-record-dot" data-state={e.state} aria-hidden="true" />
        <span className="tabular-nums">{time}</span>
        <span className="min-w-0 truncate text-[var(--text-secondary)]">{askerName(e.actor, t)}</span>
        <span className="ml-auto shrink-0">{status}</span>
      </div>
      <ul className="tc-br-record-what">
        {e.what.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
      {where && <div className="truncate text-[11px] text-[var(--text-muted)]" title={where}>{askHost(where)}{pathOf(where)}</div>}
      {e.error && e.state === "failed" && <div className="tc-br-record-error">{e.error}</div>}
      {e.kind === "change" && (e.pictures.before || e.pictures.after || e.picturesDropped) && (
        <div className="tc-br-record-shots">
          <Shot cardId={e.cardId} id={e.id} which="before" has={e.pictures.before} dropped={!!e.picturesDropped} label={t.browser_actions_before} onBig={onBig} />
          <Shot cardId={e.cardId} id={e.id} which="after" has={e.pictures.after} dropped={!!e.picturesDropped} label={t.browser_actions_after} onBig={onBig} />
        </div>
      )}
    </li>
  );
}

function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname === "/" ? "" : u.pathname;
  } catch {
    return "";
  }
}

function Shot({ cardId, id, which, has, dropped, label, onBig }: { cardId: string; id: string; which: "before" | "after"; has: boolean; dropped: boolean; label: string; onBig: (b: { url: string; label: string }) => void }) {
  const t = useT();
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!has) {
      setUrl(null);
      return;
    }
    let live = true;
    void window.feynest.browser.actionPicture(cardId, id, which).then((p) => {
      if (live) setUrl(p?.url ?? null);
    });
    return () => {
      live = false;
    };
  }, [cardId, id, which, has]);
  return (
    <figure className="tc-br-record-shot">
      {url ? (
        <button type="button" onClick={() => onBig({ url, label: `${label}` })} aria-label={label}>
          <img src={url} alt={label} draggable={false} />
        </button>
      ) : (
        <div className="tc-br-record-noshot">{dropped ? t.browser_actions_dropped : t.browser_actions_no_picture}</div>
      )}
      <figcaption>{label}</figcaption>
    </figure>
  );
}

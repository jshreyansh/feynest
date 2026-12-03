import { useRef, useState, type KeyboardEvent } from "react";
import { History, Lock } from "lucide-react";
import type { MemoryScope } from "../../../shared/memory";
import { kindBar, LAYERS, noteMatches, notesOfLayer, proposalsFor, splitByStatus } from "./memoryModel";
import { usePanel } from "./panelContext";
import { cliName } from "./parts";

/**
 * The stack: the four layers every agent starts with, broadest at the top.
 * Each shows its place, how many notes it holds, a bar of its kinds, and
 * what needs a look (waiting to join, outdated), or with an agent picked,
 * how much of it that agent was given in full.
 */
export function LayerStack({ layer, searching, query, onPick, history = false, onHistory }: { layer: MemoryScope; searching: boolean; query: string; onPick: (layer: MemoryScope) => void; history?: boolean; onHistory: () => void }) {
  const { w, data, place, placeName, markFor, picked, reviews, select, selected } = usePanel();
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const [nativeOpen, setNativeOpen] = useState(false);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const i = refs.current.findIndex((b) => b === document.activeElement);
    if (i < 0) return;
    e.preventDefault();
    const next = Math.max(0, Math.min(LAYERS.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)));
    refs.current[next]?.focus();
  };

  const native = data?.native.find((n) => n.notes.length > 0) ?? null;
  const folderName = placeName.folder;

  return (
    <aside className="mp-stack" aria-label={w.layersLabel}>
      <p className="mp-stack-cap">{w.stackCaption}</p>
      <div className="mp-layers" onKeyDown={onKey}>
        {LAYERS.map((scope, i) => {
          const split = splitByStatus(notesOfLayer(data, scope, place.worktree));
          const hits = searching ? split.live.filter((n) => noteMatches(n, query)).length : null;
          const waiting = split.pending.length + (reviews ? proposalsFor(reviews.items, scope, place).length : 0);
          const outdated = split.outdated.length;
          const full = picked ? split.live.filter((n) => markFor(n) === "full").length : 0;
          const bar = kindBar(split.live);
          const missing = (scope === "folder" && !place.folder) || (scope === "worktree" && !place.worktree);
          const on = layer === scope && !searching && !history;
          return (
            <button
              key={scope}
              ref={(el) => {
                refs.current[i] = el;
              }}
              type="button"
              className="mp-layer"
              data-scope={scope}
              data-on={on || undefined}
              data-missing={missing || undefined}
              aria-pressed={on}
              onClick={() => onPick(scope)}
            >
              <span className="mp-layer-row">
                <span className="mp-layer-name">{w.layer[scope]}</span>
                <span className="mp-layer-place">{placeName[scope]}</span>
                <span className="mp-layer-count">{hits !== null ? w.found(hits) : w.count(split.live.length)}</span>
              </span>
              <span className="mp-kbar" aria-hidden="true">
                {bar.length === 0 ? (
                  <span className="mp-kbar-empty" />
                ) : (
                  bar.map((s, j) => <span key={s.kind} style={{ flex: s.count, ["--o" as string]: `${85 - j * 11}%` }} title={w.kindCount(s.count, w.kinds.one[s.kind], w.kinds.many[s.kind])} />)
                )}
              </span>
              <span className="mp-layer-meta">
                {waiting > 0 && <span className="mp-need">{w.waitingToJoin(waiting)}</span>}
                {outdated > 0 && <span>{w.outdatedCount(outdated)}</span>}
                {picked && split.live.length > 0 && <span className="mp-eye">{w.givenOf(full, split.live.length)}</span>}
                {!waiting && !outdated && !picked && (
                  <span>
                    {bar.length === 0
                      ? w.emptyLayerMeta
                      : bar
                          .slice(0, 3)
                          .map((s) => w.kindCount(s.count, w.kinds.one[s.kind], w.kinds.many[s.kind]))
                          .join(", ")}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>
      <p className="mp-stack-foot">{w.stackFoot}</p>
      <div className="mp-history-base">
        <p>{w.hv.foundation}</p>
        <button type="button" className="mp-history-pick" aria-pressed={history} onClick={onHistory}>
          <History size={17} strokeWidth={1.7} aria-hidden="true" />
          <span><b>{w.hv.title}</b><small>{w.hv.subtitle}</small></span>
        </button>
      </div>
      {native && (
        <div className="mp-native">
          <Lock size={14} strokeWidth={1.7} aria-hidden="true" />
          <div>
            <b>{w.nativeTitle(cliName(native.cli), folderName)}</b>
            {w.nativeBody(native.notes.length, cliName(native.cli))}
            <button type="button" className="mp-link mp-native-toggle" aria-expanded={nativeOpen} onClick={() => setNativeOpen((v) => !v)}>
              {nativeOpen ? w.nativeHide : w.nativeOpen}
            </button>
            {nativeOpen && (
              <ul className="mp-native-list">
                {native.notes.map((n) => (
                  <li key={n.filePath}>
                    <button type="button" data-sel={selected === n.filePath || undefined} onClick={() => select(n.filePath ?? null)}>
                      {n.description}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
      <p className="mp-stack-note">{w.stackFind}</p>
    </aside>
  );
}

import { Map as MapIcon } from "lucide-react";
import { mapRows } from "../../../shared/architecture-map";
import type { MemoryNote } from "../../../shared/memory";
import { useFolderMapStore } from "../../stores/folderMapStore";
import { usePanel } from "./panelContext";
import { Btn, Mark } from "./parts";
import { useNightlyTidy } from "./useNightlyTidy";

const SHOWN = 8;

/** The folder's architecture map on its own shelf, or the one action that makes it. */
export function FolderMap({ note }: { note: MemoryNote | null }) {
  const { w, place, curator, openCurator, select, selected, markFor, when } = usePanel();
  const folder = place.folder ?? "";
  const running = useFolderMapStore((s) => !!s.running[folder]);
  const problem = useFolderMapStore((s) => s.problems[folder]);
  const made = useFolderMapStore((s) => s.made[folder]);
  const { state: tidy } = useNightlyTidy(place.workdeskId);
  const waiting = !!note && !!tidy?.diffs.some((d) => d.status === "pending" && d.kind === "architecture_map" && d.targetFilePath === note.filePath);
  if (!place.folder || !place.workdeskId) return null;
  const { workdeskId } = place;
  const none = !curator || curator.choice.runner === "none";
  const make = () => void useFolderMapStore.getState().map(workdeskId, folder);
  const said = running
    ? w.map.running
    : problem
      ? problem.reason === "no_curator"
        ? w.map.noCurator
        : problem.reason === "not_read_only"
          ? w.map.notReadOnly(problem.error ?? "")
          : w.map.failed(problem.error ?? w.tidy.unknown)
      : note && made === "same"
        ? w.map.same
        : waiting
          ? w.map.proposed
          : null;

  if (!note) {
    return (
      <div className="mp-nowait">
        <MapIcon size={14} strokeWidth={1.75} aria-hidden="true" />
        <span role="status">{said ?? (none ? w.map.noCurator : w.map.none)}</span>
        {none || problem?.reason === "not_read_only" ? (
          <button type="button" className="mp-link" onClick={openCurator}>
            {none ? w.assignCurator : w.map.changeCurator}
          </button>
        ) : (
          <Btn size="sm" disabled={running} onClick={make}>
            {running ? w.map.making : w.map.make}
          </Btn>
        )}
      </div>
    );
  }

  const rows = mapRows(note.body);
  const mark = markFor(note);
  const open = () => select(note.filePath ?? null);
  return (
    <section className="mp-shelf" aria-label={w.map.title}>
      <div className="mp-shelf-h">
        <h3>{w.map.title}</h3>
        <span className="mp-what">{w.map.what(when(note.updated))}</span>
        <span className="mp-shelf-right">
          <Mark mark={mark} />
          {!none && (
            <Btn size="sm" tone="quiet" disabled={running} onClick={make}>
              {running ? w.map.making : w.map.again}
            </Btn>
          )}
        </span>
      </div>
      <button type="button" className="mp-map" data-sel={selected === note.filePath || undefined} data-dim={mark === "none" || undefined} onClick={open}>
        {rows.slice(0, SHOWN).map((r, i) => (
          <span key={i} className="mp-map-row">
            <code>{r.path}</code>
            <span>{r.what}</span>
          </span>
        ))}
        {rows.length === 0 && <span className="mp-what">{note.description}</span>}
        {rows.length > SHOWN && <span className="mp-what">{w.more(rows.length - SHOWN)}</span>}
      </button>
      {said && (
        <p className="mp-map-said" role="status">
          {said}
        </p>
      )}
    </section>
  );
}

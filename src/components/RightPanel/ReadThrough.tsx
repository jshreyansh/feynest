import { useEffect } from "react";
import { useT } from "../../i18n/useT";
import { useLeftPanelRepoStore } from "../../stores/leftPanelRepoStore";
import { useReadThroughStore } from "../../stores/readThroughStore";
import { Button, EmptyState } from "../ui/parts";

/** Swaps a folder's list of changes for the read-through, and back. Nothing to read: no button. */
export function ReadThroughButton({ folder }: { folder: string }) {
  const t = useT();
  const files = useLeftPanelRepoStore((s) => s.diffByPath[folder]?.fileDiffs.length ?? 0);
  const open = useReadThroughStore((s) => s.byFolder[folder]?.open ?? false);
  if (files === 0) return null;
  return (
    <Button tone="quiet" onClick={() => useReadThroughStore.getState().show(folder, !open)}>
      {open ? t.read_through_all_files : t.read_through}
    </Button>
  );
}

/** The change in a few steps. What no step covers is always listed too. */
export function ReadThrough({ folder, version, onOpenFile }: { folder: string; /** Changes whenever the diff is read again. */ version: number | null; onOpenFile: (name: string) => void }) {
  const t = useT();
  const state = useReadThroughStore((s) => s.byFolder[folder]);
  const { read, recheck } = useReadThroughStore.getState();
  useEffect(() => {
    void recheck(folder);
  }, [folder, version, recheck]);

  if (!state) return null;
  const { walk, reading, stale, problem } = state;
  const again = (
    <Button busy={reading} onClick={() => void read(folder)}>
      {reading ? t.read_through_reading : t.read_through_again}
    </Button>
  );
  const wrong = problem && (problem.reason === "failed" ? t.read_through_failed(problem.error ?? "") : t.read_through_problems[problem.reason]);

  if (!walk) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center" aria-live="polite">
        {reading ? <span className="tc-label">{t.read_through_wait}</span> : <EmptyState title={wrong ?? t.read_through} action={again} />}
      </div>
    );
  }
  const names = (files: string[]) => (
    <ul className="flex min-w-0 flex-col">
      {files.map((name) => (
        <li key={name} className="min-w-0">
          <button
            type="button"
            className="tc-mono block max-w-full truncate rounded-[var(--radius-ctrl)] px-1.5 py-1 text-left text-[12px] text-[var(--text-secondary)] hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary)]"
            title={name}
            onClick={() => onOpenFile(name)}
          >
            {name}
          </button>
        </li>
      ))}
    </ul>
  );
  return (
    <div className="min-h-0 flex-1 overflow-auto" data-testid="read-through">
      {(stale || wrong) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--divider)] px-4 py-2" role="status">
          <span className="text-[12px] text-[var(--text-secondary)]">{wrong ?? t.read_through_stale}</span>
          {again}
        </div>
      )}
      <ol className="flex flex-col gap-5 px-4 py-4">
        {walk.steps.map((step, i) => (
          <li key={i} className="flex min-w-0 gap-3">
            <span className="tc-num w-4 shrink-0 text-right text-[13px] leading-5 text-[var(--text-metadata)]">{i + 1}</span>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <h3 className="text-[13px] font-medium leading-5 text-[var(--text-primary)]">{step.title}</h3>
              <p className="max-w-[68ch] text-[13px] leading-5 text-[var(--text-secondary)]">{step.why}</p>
              <div className="-ml-1.5">{names(step.files)}</div>
            </div>
          </li>
        ))}
      </ol>
      {walk.unexplained.length > 0 && (
        <section className="border-t border-[var(--divider)] px-4 py-4 pl-11">
          <h3 className="text-[13px] font-medium leading-5 text-[var(--text-primary)]">{t.read_through_unexplained}</h3>
          <p className="text-[12px] text-[var(--text-metadata)]">{t.read_through_unexplained_hint}</p>
          <div className="-ml-1.5 mt-1">{names(walk.unexplained)}</div>
        </section>
      )}
      <p className="px-4 pb-4 pl-11 text-[12px] text-[var(--text-metadata)]">{t.read_through_by(walk.by)}</p>
    </div>
  );
}

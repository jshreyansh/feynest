import { useEffect, useState } from "react";
import { CircleCheck } from "lucide-react";
import type { FolderCheck, FolderFix, InstructionFileChange } from "../../shared/folder-checkup";
import type { EffectiveFolderConfig } from "../../shared/folder-config";
import { useT } from "../i18n/useT";
import { Block, Item, List, Note } from "./settings/settingsKit";
import { Button } from "./ui/parts";

/**
 * What this folder is missing for agents to work well in it. Read as the
 * window opens and again when its settings change. A fix is shown whole
 * before anything is written, and only what was shown is written.
 */
export function FolderCheckup({
  folderPath,
  config,
  beforeScripts,
  onFixed,
  onAddAction,
}: {
  folderPath: string;
  config: EffectiveFolderConfig;
  /** Commands from the project need the person's trust before they're saved as their own. */
  beforeScripts: () => Promise<boolean>;
  onFixed: (fix: FolderFix, config: EffectiveFolderConfig) => void;
  onAddAction: () => void;
}) {
  const t = useT();
  const [checks, setChecks] = useState<FolderCheck[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    window.feynest?.folderConfig?.check(folderPath).then(
      (found) => current && setChecks(found),
      (error: unknown) => current && setProblem(t.folder_check_failed(error instanceof Error ? error.message : String(error))),
    );
    return () => {
      current = false;
    };
  }, [folderPath, config, t]);

  const apply = async (check: FolderCheck) => {
    const api = window.feynest?.folderConfig;
    if (!api || !check.token || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      if (check.fix?.kind === "scripts" && !(await beforeScripts())) return;
      const result = await api.fix(folderPath, check.id, check.token);
      if (result.ok) {
        setChecks(result.checks);
        setOpen(null);
        onFixed(result.fix, result.config);
      } else if (result.changed) {
        setChecks(result.checks);
        setProblem(t.folder_check_moved);
      } else {
        setProblem(t.folder_check_failed(result.error));
      }
    } catch (error) {
      setProblem(t.folder_check_failed(error instanceof Error ? error.message : String(error)));
    } finally {
      setBusy(false);
    }
  };

  if (!checks && !problem) return null;
  if (checks?.length === 0 && !problem) {
    return (
      <p className="tc-meta flex items-center gap-1.5 px-1" data-folder-checkup="ready">
        <CircleCheck size={14} strokeWidth={1.75} className="shrink-0 text-[var(--status-ok-ink)]" aria-hidden="true" />
        {t.folder_check_ready}
      </p>
    );
  }
  return (
    <Block title={t.folder_check_title} count={checks?.length} hint={t.folder_check_hint} data-folder-checkup="">
      {problem && <Note tone="warn" role="status">{problem}</Note>}
      {checks && checks.length > 0 && (
        <List label={t.folder_check_title}>
          {checks.map((check) => {
            const names = check.files?.join(", ") ?? "";
            const [title, meta] = t.folder_check_rows[check.id](names, !!check.fix);
            const shown = open === check.id && check.fix;
            return (
              <Item
                key={check.id}
                title={title}
                meta={meta}
                actions={
                  check.fix ? (
                    !shown && <Button aria-label={t.folder_check_fix_named(title)} onClick={() => { setProblem(null); setOpen(check.id); }}>{t.folder_check_fix}</Button>
                  ) : (
                    (check.id === "test" || check.id === "build") && <Button tone="quiet" onClick={onAddAction}>{t.folder_check_add}</Button>
                  )
                }
              >
                {shown && (
                  <div className="flex min-w-0 flex-col gap-2 pb-1">
                    <FixPreview fix={shown} />
                    <div className="flex items-center justify-end gap-2">
                      <Button tone="quiet" disabled={busy} onClick={() => setOpen(null)}>{t.folder_check_cancel}</Button>
                      <Button tone="primary" autoFocus busy={busy} onClick={() => void apply(check)}>{t.folder_check_apply}</Button>
                    </div>
                  </div>
                )}
              </Item>
            );
          })}
        </List>
      )}
    </Block>
  );
}

/** The change itself: nothing else is written. */
function FixPreview({ fix }: { fix: FolderFix }) {
  const t = useT();
  if (fix.kind === "instructions") return <>{fix.files.map((file) => <FileChange key={file.name} file={file} />)}</>;
  return (
    <div className="st-codebox !p-0">
      <p className="tc-meta">{fix.kind === "scripts" ? t.folder_check_adds_actions : t.folder_check_adds_copy}</p>
      <pre className="max-h-[220px]" tabIndex={0}>{fix.kind === "scripts" ? fix.scripts.map((s) => `${s.name}: ${s.command}`).join("\n") : fix.files.join("\n")}</pre>
    </div>
  );
}

function FileChange({ file }: { file: InstructionFileChange }) {
  const t = useT();
  const kept = file.before?.trimEnd() ?? "";
  const appended = kept !== "" && file.after.startsWith(kept);
  const label = !kept ? t.folder_check_new_file(file.name) : appended ? t.folder_check_appends(file.name) : t.folder_check_rewrites(file.name);
  return (
    <div className="st-codebox !p-0">
      <p className="tc-meta">{label}</p>
      <pre className="max-h-[220px]" tabIndex={0} aria-label={label}>{(appended ? file.after.slice(kept.length) : file.after).trim()}</pre>
    </div>
  );
}

import type { ReactNode } from "react";
import type { HandoffBlocker, HandoffWarning } from "../../../shared/handoff-contract";
import { Checkbox, SectionHeader } from "../../components/ui/parts";
import { useT } from "../../i18n/useT";

/** The parts the three handoff dialogs share: what's in the way, what to know, and files to opt in. */

export function BlockerList({ blockers }: { blockers: readonly HandoffBlocker[] }) {
  const t = useT();
  if (blockers.length === 0) return null;
  return (
    <section
      role="alert"
      data-handoff-blockers=""
      className="flex flex-col gap-1.5 rounded-[var(--radius-ctrl)] border border-[var(--status-err)] bg-[var(--surface-inset)] px-3 py-2.5"
    >
      <h3 className="text-[12px] font-medium text-[var(--status-err-ink)]">{t.handoff_blockers}</h3>
      <ul className="flex flex-col gap-1.5">
        {blockers.map((blocker, i) => (
          <li key={`${blocker.code}:${blocker.path ?? ""}:${i}`} className="text-[12px] leading-snug text-[var(--text-primary)]">
            {blocker.message}
            {(blocker.category || blocker.path) && (
              <span className="tc-mono block break-all text-[11px] text-[var(--text-secondary)]">
                {[blocker.category, blocker.path].filter(Boolean).join(" · ")}
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function WarningList({ warnings }: { warnings: readonly HandoffWarning[] }) {
  const t = useT();
  if (warnings.length === 0) return null;
  return (
    <section data-handoff-warnings="">
      <SectionHeader className="!px-0 !pt-0" label={t.handoff_warnings} />
      <ul className="flex flex-col gap-1">
        {warnings.map((warning, i) => (
          <li key={`${warning.code}:${i}`} className="text-[12px] leading-snug text-[var(--status-warn-ink)]">
            {warning.message}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** More than this can't be read through one by one. */
const FILES_SHOWN = 200;

/** Files that stay here unless each is ticked. */
export function FileOptIn({
  label,
  note,
  files,
  allowed,
  onChange,
  disabled,
}: {
  label: string;
  note: string;
  files: readonly string[];
  allowed: readonly string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
}) {
  const t = useT();
  // One already ticked stays listed, so it can be unticked.
  const all = [...new Set([...files, ...allowed])];
  if (all.length === 0) return null;
  const hidden = all.length - FILES_SHOWN;
  return (
    <section>
      <SectionHeader className="!px-0 !pt-0" label={label} count={all.length} />
      <Note>{note}</Note>
      <div className="mt-1.5 flex max-h-40 flex-col gap-1.5 overflow-y-auto">
        {all.slice(0, FILES_SHOWN).map((path) => (
          <Checkbox
            key={path}
            checked={allowed.includes(path)}
            disabled={disabled}
            onChange={(on) => onChange(on ? [...allowed, path] : allowed.filter((p) => p !== path))}
            label={<span className="tc-mono break-all text-[12px]">{path}</span>}
          />
        ))}
      </div>
      {hidden > 0 && <Note>{t.handoff_files_hidden(hidden)}</Note>}
    </section>
  );
}

export function Note({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "error" | "plain" }) {
  const ink = {
    muted: "text-[var(--text-muted)]",
    plain: "text-[var(--text-primary)]",
    error: "text-[var(--status-err-ink)]",
  }[tone];
  return (
    <p role={tone === "error" ? "alert" : undefined} className={`text-[12px] leading-snug ${ink}`}>
      {children}
    </p>
  );
}

/** A label and its value, on one line. */
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 gap-3 text-[12px] leading-relaxed">
      <dt className="w-28 shrink-0 text-[var(--text-muted)]">{label}</dt>
      <dd className="min-w-0 break-words text-[var(--text-primary)]">{children}</dd>
    </div>
  );
}

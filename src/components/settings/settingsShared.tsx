import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { Check, ChevronLeft, ChevronRight, X } from "lucide-react";
import { useT } from "../../i18n/useT";
import { checkForUpdates, useUpdaterStore } from "../../stores/updaterStore";
import { Button, Switch } from "../ui/parts";
import feynestMark from "../../assets/feynest-mark.png";
import "./settings.css";
import { Art } from "./settingsKit";

export const isMac =
  typeof window !== "undefined"
    ? (window.feynest?.app.platform ?? "darwin") === "darwin"
    : true;

export const MONO_STYLE = { fontFamily: "var(--font-mono)" } as const;

export { Art, MarkTile, OptionCards, type OptionCard } from "./settingsKit";

export function SettingsPageHeader({
  title,
  subtitle,
  backLabel,
  onBack,
  actions,
  onClose,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  backLabel?: ReactNode;
  onBack?: () => void;
  actions?: ReactNode;
  onClose: () => void;
}) {
  const t = useT();
  return (
    <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--divider)] px-6 pb-3.5 pt-4">
      <div className="flex min-w-0 items-center gap-2.5">
        {onBack && (
          <Button
            size="sm"
            tone="quiet"
            leading={<ChevronLeft size={14} strokeWidth={1.75} aria-hidden="true" />}
            onClick={onBack}
            className="-ml-2"
          >
            {backLabel ?? t.back}
          </Button>
        )}
        <div className="flex min-w-0 flex-col">
          <h1 className="truncate text-[length:var(--text-xl)] font-semibold leading-tight tracking-[-0.02em] text-[var(--text-primary)]">
            {title}
          </h1>
          {subtitle && (
            <p className="tc-meta mt-0.5 truncate">{subtitle}</p>
          )}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {actions}
        <button
          type="button"
          className="tc-modal-close"
          onClick={onClose}
          aria-label={t.close_settings}
          title={`${t.close_settings} (Esc)`}
        >
          <X size={15} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

export function SettingsSection({
  title,
  subtitle,
  action,
  children,
  sectionId,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  sectionId?: string;
}) {
  return (
    <section
      className="flex flex-col gap-2"
      data-settings-section={sectionId}
    >
      {(title || action) && (
        <div className="flex items-center justify-between gap-3 px-1">
          {title && (
            <h2 className="text-[length:var(--text-base)] font-medium leading-snug text-[var(--text-secondary)]">
              {title}
            </h2>
          )}
          {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
        </div>
      )}
      {subtitle && <p className="tc-meta -mt-1 max-w-[60ch] px-1 pb-0.5">{subtitle}</p>}
      {children}
    </section>
  );
}

export function SettingsGroup({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`overflow-hidden rounded-[var(--radius-card)] border border-[var(--divider)] bg-[var(--surface-card)] divide-y divide-[var(--divider)] ${className}`.trim()}
    >
      {children}
    </div>
  );
}

export function SettingsRow({
  label,
  description,
  children,
  align = "center",
  stacked = false,
  indent = false,
  settingId,
  highlighted = false,
}: {
  label: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  align?: "center" | "start";
  stacked?: boolean;
  indent?: boolean;
  settingId?: string;
  highlighted?: boolean;
}) {
  return (
    <div
      data-setting-id={settingId}
      className={`flex min-h-[48px] justify-between px-4 py-2.5 transition-colors duration-quick ${
        indent ? "pl-8" : ""
      } ${stacked ? "flex-col gap-3" : "gap-6"} ${
        stacked || align === "start" ? "items-start" : "items-center"
      } ${highlighted ? "bg-[var(--fill-selected)]" : ""}`}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="tc-body-sm text-[var(--text-primary)]">{label}</span>
        {description && <span className="tc-meta max-w-[56ch] text-pretty">{description}</span>}
      </div>
      <div className={stacked ? "w-full" : "shrink-0"}>{children}</div>
    </div>
  );
}

export function SettingsDrillInRow({
  label,
  description,
  trailing,
  leading,
  onClick,
  settingId,
}: {
  label: ReactNode;
  description?: ReactNode;
  trailing?: ReactNode;
  leading?: ReactNode;
  onClick: () => void;
  settingId?: string;
}) {
  return (
    <button
      type="button"
      data-setting-id={settingId}
      onClick={onClick}
      className="flex w-full items-center justify-between gap-4 px-4 py-2.5 text-left transition-colors duration-quick hover:bg-[var(--fill-hover)] focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)] focus-visible:-outline-offset-2"
    >
      {leading}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="tc-body-sm text-[var(--text-primary)]">{label}</span>
        {description && <span className="tc-meta">{description}</span>}
      </div>
      <div className="flex shrink-0 items-center gap-2 text-[var(--text-muted)]">
        {trailing}
        <ChevronRight size={15} strokeWidth={1.75} aria-hidden="true" />
      </div>
    </button>
  );
}

/** A setting you turn on or off, under a picture of what it does. */
export function ToggleCard({
  art,
  label,
  description,
  children,
  settingId,
}: {
  art: ReactNode;
  label: ReactNode;
  description?: ReactNode;
  /** The switch. */
  children: ReactNode;
  settingId?: string;
}) {
  return (
    <div className="st-card" data-setting-id={settingId}>
      <Art>{art}</Art>
      <div className="st-card-body">
        <div className="st-card-head">
          <span className="st-card-title">{label}</span>
          {children}
        </div>
        {description && <span className="tc-meta text-pretty">{description}</span>}
      </div>
    </div>
  );
}

/** Feynest's own mark is white, so it always sits on a dark tile. */
export function FeynestTile({ size = 44 }: { size?: number }) {
  return (
    <span
      data-theme="dark"
      aria-hidden="true"
      className="grid shrink-0 place-items-center border border-[var(--divider-strong)] bg-[var(--bg)]"
      style={{ width: size, height: size, borderRadius: size * 0.24 }}
    >
      <img src={feynestMark} alt="" style={{ width: size * 0.6, height: size * 0.6 }} />
    </span>
  );
}

const CAP_WORDS: Record<string, string> = { escape: "Esc", enter: "↩", tab: "⇥", backspace: "⌫", " ": "Space", arrowup: "↑", arrowdown: "↓", arrowleft: "←", arrowright: "→" };

/** A stored shortcut ("mod+shift+s") as the caps to draw. */
export function shortcutCaps(value: string): string[] {
  if (!value) return [];
  return value.split("+").map((part) =>
    part === "mod" ? (isMac ? "⌘" : "Ctrl")
    : part === "shift" ? (isMac ? "⇧" : "Shift")
    : part === "alt" ? (isMac ? "⌥" : "Alt")
    : CAP_WORDS[part] ?? part.toUpperCase(),
  );
}

export function Keycaps({ value }: { value: string }) {
  return (
    <span className="st-caps">
      {shortcutCaps(value).map((cap, i) => (
        <kbd key={i} className="st-cap">{cap}</kbd>
      ))}
    </span>
  );
}

export function OnOffSwitch({
  value,
  onChange,
  label,
  disabled,
}: {
  value: boolean;
  onChange: (next: boolean) => void;
  label?: string;
  disabled?: { on?: boolean; off?: boolean } | boolean;
}) {
  const t = useT();
  const locked =
    typeof disabled === "boolean"
      ? disabled
      : value
        ? disabled?.off
        : disabled?.on;
  return (
    <Switch
      checked={value}
      onChange={onChange}
      disabled={locked}
      label={label ?? (value ? t.setting_on : t.setting_off)}
    />
  );
}

export function SliderControl({
  min,
  max,
  step,
  value,
  onChange,
  format,
  ariaLabel,
  fill = false,
}: {
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (next: number) => void;
  format: (v: number) => string;
  ariaLabel?: string;
  /** Take the row's whole width. */
  fill?: boolean;
}) {
  return (
    <div className="flex items-center gap-3">
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={ariaLabel}
        onChange={(e) => onChange(Number(e.target.value))}
        className={`st-range ${fill ? "min-w-0 flex-1" : ""}`}
        style={{ "--st-at": `${((value - min) / (max - min)) * 100}%` } as CSSProperties}
      />
      <span
        className="min-w-12 whitespace-nowrap text-right text-[length:var(--text-sm)] tabular-nums text-[var(--text-secondary)]"
      >
        {format(value)}
      </span>
    </div>
  );
}

export function UpdateStatusLine({ appVersion }: { appVersion: string | null }) {
  const t = useT();
  const { status, downloadPercent, errorMessage, checked } = useUpdaterStore();
  const upToDate = status === "idle" && checked === "up-to-date";
  const [restarting, setRestarting] = useState(false);

  useEffect(() => {
    if (status !== "ready") setRestarting(false);
  }, [status]);

  const handleCheck = useCallback(() => {
    void checkForUpdates();
  }, []);

  const handleInstall = useCallback(() => {
    if (restarting) return;
    setRestarting(true);
    window.feynest.updater.install();
  }, [restarting]);

  let statusEl: ReactNode = (
    <button
      type="button"
      className="text-[11px] text-[var(--text-metadata)] hover:text-[var(--text-primary)] transition-colors duration-quick"
      onClick={handleCheck}
    >
      {t.update_check}
    </button>
  );
  if (upToDate) {
    statusEl = (
      <span className="text-[11px] text-[var(--text-muted)]" aria-live="polite">
        {t.update_up_to_date}
      </span>
    );
  } else if (status === "idle" && (checked === "failed" || checked === "misplaced")) {
    statusEl = (
      <button
        type="button"
        className="text-[11px] text-[var(--status-warn-ink)] hover:text-[var(--text-primary)] transition-colors duration-quick"
        onClick={handleCheck}
        title={
          checked === "misplaced"
            ? t.update_modal_misplaced_hint
            : t.update_modal_check_failed_hint
        }
      >
        {checked === "misplaced" ? t.update_misplaced_short : t.update_check_failed_short}
      </button>
    );
  } else if (status === "checking") {
    statusEl = (
      <span className="text-[11px] text-[var(--text-muted)]" aria-live="polite">
        {t.update_checking_short}
      </span>
    );
  } else if (status === "downloading") {
    statusEl = (
      <span className="text-[11px] text-[var(--text-muted)]" aria-live="polite">
        {t.update_downloading_short(downloadPercent)}
      </span>
    );
  } else if (status === "ready") {
    statusEl = (
      <Button
        size="sm"
        tone="primary"
        disabled={restarting}
        onClick={handleInstall}
      >
        {t.update_restart_short}
      </Button>
    );
  } else if (status === "error") {
    statusEl = (
      <button
        type="button"
        className="text-[11px] text-[var(--status-warn-ink)] hover:text-[var(--text-primary)] transition-colors duration-quick"
        onClick={handleCheck}
        title={errorMessage ?? t.update_error}
      >
        {t.update_error}
      </button>
    );
  }

  return (
    <div className="flex items-center justify-between gap-2 px-2.5 pt-2">
      <span className="shrink-0 whitespace-nowrap text-[11px] tabular-nums text-[var(--text-secondary)]">
        Feynest {appVersion ?? "?"}
      </span>
      <div className="min-w-0 whitespace-nowrap text-right text-[11px]">{statusEl}</div>
    </div>
  );
}

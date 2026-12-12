import { useEffect, useRef, useState, type CSSProperties } from "react";
import {
  CHAT_FONT_SCALE_DEFAULT,
  CHAT_FONT_SCALE_MAX,
  CHAT_FONT_SCALE_MIN,
  usePreferencesStore,
} from "../../stores/preferencesStore";

const isMac = (typeof window !== "undefined" ? window.feynest?.app.platform ?? "darwin" : "darwin") === "darwin";
const MOD = isMac ? "⌘" : "Ctrl+";

/**
 * Scales the typography custom properties inside any chat surface without
 * applying CSS `zoom` (which distorts scrollbars and popover geometry).
 */
export function chatFontStyle(scalePercent: number): CSSProperties {
  const factor = scalePercent / 100;
  return {
    "--chat-scale": String(factor),
    "--text-xs": `${+(11 * factor).toFixed(2)}px`,
    "--text-sm": `${+(12 * factor).toFixed(2)}px`,
    "--text-base": `${+(13 * factor).toFixed(2)}px`,
    "--text-md": `${+(14 * factor).toFixed(2)}px`,
  } as CSSProperties;
}

/**
 * Compact inline stepper (`Text size  −  100%  +`) for chat `⋮` menus and
 * Manager Settings. Clicking the percentage resets to 100%.
 */
export function ChatTextSizeControl({
  variant = "menu",
}: {
  variant?: "menu" | "modal";
}) {
  const scale = usePreferencesStore((s) => s.chatFontScale);
  const step = usePreferencesStore((s) => s.stepChatFontScale);
  const reset = usePreferencesStore((s) => s.resetChatFontScale);
  const atMin = scale <= CHAT_FONT_SCALE_MIN;
  const atMax = scale >= CHAT_FONT_SCALE_MAX;
  const atDefault = scale === CHAT_FONT_SCALE_DEFAULT;

  const stepper = (
    <div
      className="inline-flex items-center gap-0.5 rounded-[8px] border border-[var(--border)] bg-[color-mix(in_srgb,var(--bg)_60%,transparent)] p-0.5"
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        disabled={atMin}
        onClick={() => step("out")}
        title={`Decrease chat text size (${MOD}−)`}
        aria-label="Decrease chat text size"
        className="inline-flex h-6 w-6 items-center justify-center rounded-[6px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-35"
      >
        <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
          <path d="M3.5 8h9" />
        </svg>
      </button>
      <button
        type="button"
        disabled={atDefault}
        onClick={reset}
        title={atDefault ? `Default text size (${MOD}0)` : `Reset text size to 100% (${MOD}0)`}
        aria-label={`Chat text size ${scale}%${atDefault ? "" : ", click to reset"}`}
        className="tc-mono min-w-[44px] rounded-[6px] px-1.5 py-0.5 text-center text-[11.5px] font-medium tabular-nums text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] disabled:cursor-default disabled:hover:bg-transparent"
      >
        {scale}%
      </button>
      <button
        type="button"
        disabled={atMax}
        onClick={() => step("in")}
        title={`Increase chat text size (${MOD}+)`}
        aria-label="Increase chat text size"
        className="inline-flex h-6 w-6 items-center justify-center rounded-[6px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-35"
      >
        <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
          <path d="M8 3.5v9M3.5 8h9" />
        </svg>
      </button>
    </div>
  );

  if (variant === "modal") {
    return stepper;
  }

  return (
    <div
      className="flex h-8 w-full items-center gap-2.5 px-2.5 text-[13px] text-[var(--text-primary)]"
      role="group"
      aria-label="Chat text size"
    >
      <span className="flex w-4 shrink-0 justify-center text-[var(--text-muted)]" aria-hidden="true">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round">
          <path d="M2.5 12.5L5.75 4l3.25 8.5M3.6 9.8h4.3M11.2 12.5V8.3a1.5 1.5 0 0 1 2.6-1M13.8 10.2c-.8-.3-2.6-.1-2.6 1.15 0 .85.75 1.15 1.5 1.15.65 0 1.1-.35 1.1-.85" />
        </svg>
      </span>
      <span className="flex-1 whitespace-nowrap">Text size</span>
      {stepper}
    </div>
  );
}

/**
 * Transient Chrome-style zoom badge shown briefly inside the active chat
 * viewport when text size changes via ⌘+ / ⌘− / ⌘0.
 */
export function ChatTextSizeToast() {
  const scale = usePreferencesStore((s) => s.chatFontScale);
  const prevRef = useRef(scale);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (prevRef.current === scale) return;
    prevRef.current = scale;
    setVisible(true);
    const id = window.setTimeout(() => setVisible(false), 1150);
    return () => window.clearTimeout(id);
  }, [scale]);

  if (!visible) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="tc-enter-fade-quick pointer-events-none absolute right-3 top-2.5 z-20 inline-flex items-center gap-1.5 rounded-full border border-[var(--border-hover)] bg-[color-mix(in_srgb,var(--surface)_92%,transparent)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] shadow-[0_6px_18px_rgba(0,0,0,0.3)] backdrop-blur-md"
    >
      <span className="text-[var(--text-muted)]">Text</span>
      <span className="tc-mono tabular-nums">{scale}%</span>
    </div>
  );
}

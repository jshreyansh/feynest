import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";

export type IconButtonTone = "neutral" | "danger";
export type IconButtonSize = "sm" | "md";

interface Props extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "title" | "aria-label" | "children"
> {
  /**
   * Required accessible label. Becomes both `title` (tooltip) and
   * `aria-label`. P6: icon-only buttons must always be labeled.
   */
  label: string;
  /**
   * Visual tone, gates color treatment.
   * - `neutral`: additive / navigation actions (new, expand, add)
   * - `danger`: destructive actions (remove, close, delete) — red foreground
   *   even at rest so the user can recognize destructiveness without
   *   hovering.
   */
  tone?: IconButtonTone;
  /**
   * Padding / hit-target size. `sm` ≈ 20px hit area for very dense rows,
   * `md` ≈ 24px (default) which satisfies the touch-target floor.
   */
  size?: IconButtonSize;
  /**
   * In-flight async state. Disables the button and dims it to communicate
   * that the click landed and is still resolving. P7.
   */
  busy?: boolean;
  /** The icon (typically an inline svg). */
  children: ReactNode;
}

const sizeClass: Record<IconButtonSize, string> = {
  sm: "p-1 rounded-[var(--radius-ctrl)]",
  md: "p-1.5 rounded-[var(--radius-ctrl)]",
};

const toneClass: Record<IconButtonTone, string> = {
  neutral:
    "text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--fill-hover)]",
  danger:
    "text-[var(--status-err-ink)]/80 hover:text-[var(--status-err-ink)] hover:bg-[var(--status-err-soft)]",
};

/**
 * Standardized icon-only button used across the right panel. Encodes the
 * design principles: semantic <button>, ≥24px hit area at md, tone-coded
 * severity, required accessible label, async busy affordance.
 */
export const IconButton = forwardRef<HTMLButtonElement, Props>(
  function IconButton(
    {
      label,
      tone = "neutral",
      size = "md",
      busy = false,
      disabled,
      className,
      children,
      ...rest
    },
    ref,
  ) {
    const isDisabled = disabled || busy;
    return (
      <button
        ref={ref}
        type="button"
        title={label}
        aria-label={label}
        aria-busy={busy || undefined}
        disabled={isDisabled}
        {...rest}
        className={[
          "shrink-0 inline-flex items-center justify-center transition-colors",
          // P1 follow-through: keyboard users need to see where focus is.
          // outline-none + a tinted ring matches the rest of the surface and
          // doesn't fight with the row's background hover.
          "outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]",
          sizeClass[size],
          toneClass[tone],
          busy ? "opacity-60 cursor-progress" : "",
          isDisabled && !busy ? "opacity-40 cursor-not-allowed" : "",
          className ?? "",
        ]
          .filter(Boolean)
          .join(" ")}
      >
        {children}
      </button>
    );
  },
);

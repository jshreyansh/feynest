import { createContext, useContext } from "react";
import { Minus } from "lucide-react";
import { useT } from "../../i18n/useT";
import { grid } from "./gridMotion";

/** The panel a node's own bar is in; null in a tab, on the canvas, and anywhere else. */
export const PanelContext = createContext<string | null>(null);

/** Puts a panel back as a tab (T-111). In a node's own bar, beside its close; shows only while it's a panel. */
export function PanelMinimise({ panel, className, size = 15 }: { panel?: string | null; className?: string; size?: number }) {
  const t = useT();
  const inPanel = useContext(PanelContext);
  const key = panel ?? inPanel;
  if (!key) return null;
  return (
    <button
      type="button"
      className={className ?? "tc-rail-btn inline-flex h-7 w-7 shrink-0 items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)]"}
      data-panel-minimise=""
      title={t.panel_put_back}
      aria-label={t.panel_put_back}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={() => grid()?.minimise(key)}
    >
      <Minus size={size} strokeWidth={1.8} aria-hidden="true" />
    </button>
  );
}

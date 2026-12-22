import { useRef } from "react";
import { createPortal } from "react-dom";
import { Image as ImageIcon, SlidersHorizontal, Trash2, X } from "lucide-react";
import { WallpaperLayers } from "../canvas/WallpaperLayers";
import { WALLPAPER_LIMITS, type WallpaperLook } from "../canvas/wallpaper";
import { useT } from "../i18n/useT";
import { useChatDockStore, type ChatPlacement } from "../stores/chatDockStore";
import { useNotificationStore } from "../stores/notificationStore";
import { usePreferencesStore } from "../stores/preferencesStore";
import { ChatTextSizeControl } from "../toolbar/chat/ChatTextSize";
import { LinkedWorkdesksSection } from "./LinkedWorkdesksSection";
import { useDismissLayer } from "./ui/dismissStack";

const isMac = (typeof window !== "undefined" ? window.feynest?.app.platform ?? "darwin" : "darwin") === "darwin";
const MOD = isMac ? "⌘" : "Ctrl+";

function ModalRow({
  label,
  description,
  children,
}: {
  label: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium text-[var(--text-primary)]">{label}</div>
        {description && (
          <div className="mt-0.5 text-[11.5px] leading-snug text-[var(--text-muted)]">
            {description}
          </div>
        )}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function SliderRow({
  label,
  description,
  min,
  max,
  step = 1,
  value,
  onChange,
  format,
}: {
  label: string;
  description?: string;
  min: number;
  max: number;
  step?: number;
  value: number;
  onChange: (next: number) => void;
  format: (v: number) => string;
}) {
  return (
    <ModalRow label={label} description={description}>
      <div className="flex items-center gap-2.5">
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          className="w-28 accent-[var(--accent)]"
        />
        <span className="tc-mono w-10 text-right text-[11.5px] tabular-nums text-[var(--text-muted)]">
          {format(value)}
        </span>
      </div>
    </ModalRow>
  );
}

function Segmented<V extends string>({
  value,
  onChange,
  options,
}: {
  value: V;
  onChange: (next: V) => void;
  options: Array<{ value: V; label: string }>;
}) {
  return (
    <div className="inline-flex items-center rounded-[9px] border border-[var(--border)] bg-[color-mix(in_srgb,var(--bg)_65%,transparent)] p-0.5">
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(opt.value)}
            className={`rounded-[7px] px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
              active
                ? "bg-[var(--surface-hover)] text-[var(--text-primary)] shadow-[0_1px_2px_rgba(0,0,0,0.2)]"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

export function ManagerSettingsModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const managerBackgroundImage = usePreferencesStore((s) => s.managerBackgroundImage);
  const setManagerBackgroundImage = usePreferencesStore((s) => s.setManagerBackgroundImage);
  const managerWallpaperLook = usePreferencesStore((s) => s.managerWallpaperLook);
  const setManagerWallpaperLook = usePreferencesStore((s) => s.setManagerWallpaperLook);
  const chatFontScale = usePreferencesStore((s) => s.chatFontScale);
  const placement = useChatDockStore((s) => s.placement);
  const setPlacement = useChatDockStore((s) => s.setPlacement);
  const pillHidden = useChatDockStore((s) => s.pillHidden);
  const setPillHidden = useChatDockStore((s) => s.setPillHidden);

  // On the shared stack, so Escape on a confirmation above this closes only that.
  const panelRef = useRef<HTMLDivElement>(null);
  useDismissLayer({ open, onDismiss: onClose, containerRef: panelRef });

  if (!open) return null;

  const pickWallpaper = async () => {
    try {
      const url = await window.feynest.canvas.pickBackgroundImage();
      if (url) setManagerBackgroundImage(url);
    } catch (error) {
      useNotificationStore.getState().notify("error", String(error));
    }
  };

  const updateLook = (change: Partial<WallpaperLook>) => {
    setManagerWallpaperLook(change);
  };

  const percent = (v: number) => `${Math.round(v)}%`;
  const previewWidth = 220;
  const sampleFontPx = +(12 * (chatFontScale / 100)).toFixed(2);
  const sampleCodePx = +(11 * (chatFontScale / 100)).toFixed(2);

  return createPortal(
    <div
      className="fixed inset-0 z-[var(--z-modal)] flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Manager settings"
        className="tc-pane tc-enter-pop flex max-h-[min(660px,calc(100vh-48px))] w-full max-w-[500px] flex-col overflow-hidden"
        style={{
          borderRadius: 20,
          background: "var(--bg)",
        }}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border)] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-[9px] border border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)]">
              <SlidersHorizontal size={14} strokeWidth={1.7} aria-hidden="true" />
            </span>
            <div>
              <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
                Manager settings
              </h2>
              <p className="text-[11.5px] text-[var(--text-muted)]">
                Linked workdesks, wallpaper, reading size, and layout
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close manager settings"
            className="tc-rail-btn inline-flex h-7 w-7 items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <X size={14} strokeWidth={1.8} aria-hidden="true" />
          </button>
        </div>

        {/* Scrollable body */}
        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 py-4">
          <LinkedWorkdesksSection />

          <div className="h-px shrink-0 bg-[var(--border)]" />

          {/* Wallpaper section */}
          <section className="flex flex-col gap-3.5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="tc-eyebrow">{t.manager_appearance}</div>
                <p className="mt-0.5 text-[11.5px] text-[var(--text-muted)]">
                  {t.manager_appearance_desc}
                </p>
              </div>
              {managerBackgroundImage && (
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void pickWallpaper()}
                    className="tc-rail-btn inline-flex h-7 items-center gap-1.5 border border-[var(--border)] bg-[var(--surface)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:border-[var(--border-hover)]"
                  >
                    <ImageIcon size={12} strokeWidth={1.7} aria-hidden="true" />
                    {t.canvas_background_image_change}
                  </button>
                  <button
                    type="button"
                    onClick={() => setManagerBackgroundImage(null)}
                    aria-label={t.canvas_background_image_clear}
                    title={t.canvas_background_image_clear}
                    className="tc-rail-btn inline-flex h-7 w-7 items-center justify-center border border-[var(--border)] text-[var(--text-muted)] hover:border-[var(--border-hover)] hover:text-[var(--red)]"
                  >
                    <Trash2 size={12} strokeWidth={1.7} aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>

            {managerBackgroundImage ? (
              <div className="flex flex-col gap-3.5 rounded-[14px] border border-[var(--border)] bg-[color-mix(in_srgb,var(--surface)_45%,transparent)] p-3.5">
                <div className="flex items-center gap-3.5">
                  <div
                    className="relative isolate shrink-0 overflow-hidden rounded-[10px] border border-[var(--border)] bg-[var(--bg)]"
                    style={{ width: previewWidth, aspectRatio: "16 / 10" }}
                    aria-label={t.manager_appearance}
                    role="img"
                  >
                    <WallpaperLayers
                      image={managerBackgroundImage}
                      look={managerWallpaperLook}
                      scale={previewWidth / Math.max(window.innerWidth, 1)}
                    />
                    <div className="absolute bottom-[9%] left-1/2 h-[14%] w-[62%] -translate-x-1/2 rounded-md border border-[var(--border-hover)] bg-[color-mix(in_srgb,var(--surface)_75%,transparent)]" />
                  </div>
                  <div className="min-w-0 flex-1 text-[11.5px] leading-relaxed text-[var(--text-muted)]">
                    Changes preview live behind the Manager chat panel.
                  </div>
                </div>

                <SliderRow
                  label={t.wallpaper_dim}
                  description={t.wallpaper_dim_desc}
                  min={WALLPAPER_LIMITS.dim.min}
                  max={WALLPAPER_LIMITS.dim.max}
                  value={managerWallpaperLook.dim}
                  onChange={(dim) => updateLook({ dim })}
                  format={percent}
                />
                <SliderRow
                  label={t.wallpaper_blur}
                  min={WALLPAPER_LIMITS.blur.min}
                  max={WALLPAPER_LIMITS.blur.max}
                  value={managerWallpaperLook.blur}
                  onChange={(blur) => updateLook({ blur })}
                  format={(v) => (v <= 0 ? t.setting_off : `${Math.round(v)}px`)}
                />
                <SliderRow
                  label={t.wallpaper_fade}
                  description={t.wallpaper_fade_desc}
                  min={WALLPAPER_LIMITS.fadeStrength.min}
                  max={WALLPAPER_LIMITS.fadeStrength.max}
                  value={managerWallpaperLook.fadeStrength}
                  onChange={(fadeStrength) => updateLook({ fadeStrength })}
                  format={(v) => (v <= 0 ? t.setting_off : percent(v))}
                />
                {managerWallpaperLook.fadeStrength > 0 && (
                  <SliderRow
                    label={t.wallpaper_fade_height}
                    description={t.wallpaper_fade_height_desc}
                    min={WALLPAPER_LIMITS.fadeHeight.min}
                    max={WALLPAPER_LIMITS.fadeHeight.max}
                    value={managerWallpaperLook.fadeHeight}
                    onChange={(fadeHeight) => updateLook({ fadeHeight })}
                    format={percent}
                  />
                )}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => void pickWallpaper()}
                className="flex items-center justify-center gap-2 rounded-[14px] border border-dashed border-[var(--border-hover)] bg-[color-mix(in_srgb,var(--surface)_35%,transparent)] px-4 py-5 text-[12px] text-[var(--text-muted)] transition-colors hover:border-[var(--accent)] hover:bg-[color-mix(in_srgb,var(--surface)_60%,transparent)] hover:text-[var(--text-primary)]"
              >
                <ImageIcon size={15} strokeWidth={1.6} aria-hidden="true" />
                <span>Choose a background image for the Manager chat</span>
              </button>
            )}
          </section>

          <div className="h-px bg-[var(--border)]" />

          {/* Chat reading section */}
          <section className="flex flex-col gap-3">
            <div className="tc-eyebrow">Chat reading</div>
            <ModalRow
              label="Text size"
              description={`Applies across Manager and all agent chats (${MOD}+ / ${MOD}− / ${MOD}0)`}
            >
              <ChatTextSizeControl variant="modal" />
            </ModalRow>
            <div
              className="rounded-[12px] border border-[var(--border)] bg-[color-mix(in_srgb,var(--surface)_45%,transparent)] px-3.5 py-2.5 text-[var(--text-primary)]"
              style={{ fontSize: `${sampleFontPx}px`, lineHeight: 1.6 }}
            >
              Agent responses and{" "}
              <code
                className="tc-mono rounded bg-[var(--surface)] px-1 py-0.5 text-[var(--text-primary)]"
                style={{ fontSize: `${sampleCodePx}px` }}
              >
                inline_code
              </code>{" "}
              scale smoothly at {chatFontScale}%.
            </div>
          </section>

          <div className="h-px bg-[var(--border)]" />

          {/* Layout & floating bar section */}
          <section className="flex flex-col gap-3.5">
            <div className="tc-eyebrow">Layout & canvas bar</div>
            <ModalRow
              label="Chat placement"
              description="Where the Manager panel opens"
            >
              <Segmented<ChatPlacement>
                value={placement}
                onChange={setPlacement}
                options={[
                  { value: "dock", label: "Dock" },
                  { value: "float", label: "Pop out" },
                  { value: "full", label: "Full" },
                ]}
              />
            </ModalRow>
            <ModalRow
              label="Floating bar on canvas"
              description="Resting state when Manager chat is collapsed"
            >
              <Segmented<"expanded" | "minimized">
                value={pillHidden ? "minimized" : "expanded"}
                onChange={(next) => setPillHidden(next === "minimized")}
                options={[
                  { value: "expanded", label: "Input bar" },
                  { value: "minimized", label: "Mini chip" },
                ]}
              />
            </ModalRow>
          </section>
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-end border-t border-[var(--border)] px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-8 items-center rounded-[10px] bg-[var(--text-primary)] px-3.5 text-[12.5px] font-medium text-[var(--bg)] transition-opacity hover:opacity-90"
          >
            Done
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

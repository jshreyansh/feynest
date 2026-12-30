import { useEffect, useState } from "react";
import { WALLPAPER_LIMITS, type WallpaperLook } from "../../canvas/wallpaper";
import { WallpaperLayers } from "../../canvas/WallpaperLayers";
import { useT } from "../../i18n/useT";
import { useNotificationStore } from "../../stores/notificationStore";
import { usePreferencesStore } from "../../stores/preferencesStore";
import { useThemeStore, type ThemePreference } from "../../stores/themeStore";
import { loadFont } from "../../terminal/fontLoader";
import { FONT_REGISTRY } from "../../terminal/fontRegistry";
import { Button } from "../ui/parts";
import {
  OnOffSwitch,
  SettingsGroup,
  SettingsPageHeader,
  SettingsRow,
  SettingsSection,
  SliderControl,
} from "./settingsShared";

function ThemeMiniPreview({ mode }: { mode: ThemePreference }) {
  if (mode === "system") {
    return (
      <div
        aria-hidden="true"
        className="grid h-12 w-full grid-cols-2 overflow-hidden rounded-[7px] border border-[var(--divider-strong)]"
      >
        <div
          data-theme="light"
          className="flex gap-1 bg-[var(--bg)] p-1.5"
        >
          <div className="w-[34%] rounded-[3px] bg-[var(--surface-inset)]" />
          <div className="flex-1 rounded-[3px] bg-[var(--surface-card)] border border-[var(--divider)]" />
        </div>
        <div
          data-theme="dark"
          className="flex gap-1 bg-[var(--bg)] p-1.5"
        >
          <div className="w-[34%] rounded-[3px] bg-[var(--surface-inset)]" />
          <div className="flex-1 rounded-[3px] bg-[var(--surface-card)] border border-[var(--divider)]" />
        </div>
      </div>
    );
  }

  return (
    <div
      aria-hidden="true"
      data-theme={mode}
      className="flex h-12 w-full gap-1.5 overflow-hidden rounded-[7px] border border-[var(--divider-strong)] bg-[var(--bg)] p-1.5"
    >
      <div className="w-[26%] rounded-[4px] bg-[var(--surface-inset)]" />
      <div className="flex-1 rounded-[4px] bg-[var(--surface-card)] border border-[var(--divider)]" />
    </div>
  );
}

function WallpaperControls({
  image,
  look,
  onChange,
}: {
  image: string;
  look: WallpaperLook;
  onChange: (change: Partial<WallpaperLook>) => void;
}) {
  const t = useT();
  const previewWidth = 220;
  const percent = (v: number) => `${Math.round(v)}%`;

  return (
    <>
      <div className="px-4 py-3">
        <div
          className="relative isolate overflow-hidden rounded-[var(--radius-ctrl)] border border-[var(--divider-strong)] bg-[var(--bg)]"
          style={{ width: previewWidth, aspectRatio: "16 / 10" }}
          aria-label={t.wallpaper_preview}
          role="img"
        >
          <WallpaperLayers
            image={image}
            look={look}
            scale={previewWidth / Math.max(window.innerWidth, 1)}
          />
          {look.showGrid && (
            <div
              className="absolute inset-0"
              style={{
                backgroundImage:
                  "radial-gradient(color-mix(in srgb, var(--divider-strong) 80%, transparent) 0.45px, transparent 0.55px)",
                backgroundSize: "5px 5px",
              }}
            />
          )}
          <div className="absolute bottom-[8%] left-1/2 h-[10%] w-[52%] -translate-x-1/2 rounded-full border border-[var(--divider-strong)] bg-[color-mix(in_srgb,var(--surface-card)_75%,transparent)]" />
        </div>
      </div>

      <SettingsRow label={t.wallpaper_dim} description={t.wallpaper_dim_desc}>
        <SliderControl
          min={WALLPAPER_LIMITS.dim.min}
          max={WALLPAPER_LIMITS.dim.max}
          step={1}
          value={look.dim}
          ariaLabel={t.wallpaper_dim}
          onChange={(dim) => onChange({ dim })}
          format={percent}
        />
      </SettingsRow>

      <SettingsRow label={t.wallpaper_blur}>
        <SliderControl
          min={WALLPAPER_LIMITS.blur.min}
          max={WALLPAPER_LIMITS.blur.max}
          step={1}
          value={look.blur}
          ariaLabel={t.wallpaper_blur}
          onChange={(blur) => onChange({ blur })}
          format={(v) => (v <= 0 ? t.setting_off : `${Math.round(v)}px`)}
        />
      </SettingsRow>

      <SettingsRow label={t.wallpaper_fade} description={t.wallpaper_fade_desc}>
        <SliderControl
          min={WALLPAPER_LIMITS.fadeStrength.min}
          max={WALLPAPER_LIMITS.fadeStrength.max}
          step={1}
          value={look.fadeStrength}
          ariaLabel={t.wallpaper_fade}
          onChange={(fadeStrength) => onChange({ fadeStrength })}
          format={(v) => (v <= 0 ? t.setting_off : percent(v))}
        />
      </SettingsRow>

      {look.fadeStrength > 0 && (
        <SettingsRow
          label={t.wallpaper_fade_height}
          description={t.wallpaper_fade_height_desc}
          indent
        >
          <SliderControl
            min={WALLPAPER_LIMITS.fadeHeight.min}
            max={WALLPAPER_LIMITS.fadeHeight.max}
            step={1}
            value={look.fadeHeight}
            ariaLabel={t.wallpaper_fade_height}
            onChange={(fadeHeight) => onChange({ fadeHeight })}
            format={percent}
          />
        </SettingsRow>
      )}

      <SettingsRow label={t.wallpaper_grid} description={t.wallpaper_grid_desc}>
        <OnOffSwitch
          value={look.showGrid}
          label={t.wallpaper_grid}
          onChange={(showGrid) => onChange({ showGrid })}
        />
      </SettingsRow>
    </>
  );
}

export function AppearancePage({ onClose }: { onClose: () => void }) {
  const t = useT();
  const preference = useThemeStore((s) => s.preference);
  const setTheme = useThemeStore((s) => s.setTheme);

  const {
    canvasBackgroundImage,
    setCanvasBackgroundImage,
    wallpaperLook,
    setWallpaperLook,
    terminalFontSize,
    setTerminalFontSize,
    terminalFontFamily,
    setTerminalFontFamily,
  } = usePreferencesStore();

  const [fontSizeDraft, setFontSizeDraft] = useState(terminalFontSize);
  const [downloadedFonts, setDownloadedFonts] = useState<Set<string>>(new Set());
  const [downloadingFont, setDownloadingFont] = useState<string | null>(null);

  useEffect(() => {
    setFontSizeDraft(terminalFontSize);
  }, [terminalFontSize]);

  useEffect(() => {
    window.feynest?.fonts?.listDownloaded().then((files) => {
      setDownloadedFonts(new Set(files));
    });
  }, []);

  const themeCards: ReadonlyArray<{ value: ThemePreference; label: string }> = [
    { value: "light", label: t.settings_theme_light },
    { value: "dark", label: t.settings_theme_dark },
    { value: "system", label: t.settings_theme_system },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SettingsPageHeader title={t.settings_appearance} onClose={onClose} />
      <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
        {/* Theme Visual Miniature Cards */}
        <SettingsSection
          title={t.settings_theme}
          subtitle={t.settings_theme_desc}
          sectionId="appearance-theme"
        >
          <div
            role="radiogroup"
            aria-label={t.settings_theme}
            className="grid grid-cols-3 gap-2.5"
          >
            {themeCards.map((opt) => {
              const selected = preference === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => setTheme(opt.value)}
                  className={`flex flex-col items-center gap-2 rounded-[var(--radius-card)] border p-2.5 transition-colors duration-quick focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)] focus-visible:outline-offset-2 ${
                    selected
                      ? "border-[var(--accent)] bg-[var(--surface-card)] shadow-[inset_0_0_0_1px_var(--accent)]"
                      : "border-[var(--divider)] bg-[var(--surface-card)] hover:border-[var(--divider-strong)] hover:bg-[var(--surface-card-hover)]"
                  }`}
                >
                  <ThemeMiniPreview mode={opt.value} />
                  <span
                    className={`text-[12px] ${
                      selected
                        ? "font-semibold text-[var(--text-primary)]"
                        : "text-[var(--text-secondary)]"
                    }`}
                  >
                    {opt.label}
                  </span>
                </button>
              );
            })}
          </div>
        </SettingsSection>

        {/* Canvas Wallpaper + ALL 5 WallpaperControls */}
        <SettingsSection
          title={t.canvas_background_image}
          sectionId="appearance-wallpaper"
        >
          <SettingsGroup>
            <SettingsRow
              label={t.canvas_background_image}
              description={t.canvas_background_image_desc}
              align="start"
            >
              <div className="flex items-center gap-2">
                {canvasBackgroundImage && (
                  <img
                    src={canvasBackgroundImage}
                    alt=""
                    className="h-8 w-8 rounded-[var(--radius-ctrl)] border border-[var(--divider)] object-cover"
                  />
                )}
                <Button
                  size="sm"
                  tone="neutral"
                  onClick={async () => {
                    const url =
                      await window.feynest.canvas.pickBackgroundImage();
                    if (url) setCanvasBackgroundImage(url);
                  }}
                >
                  {canvasBackgroundImage
                    ? t.canvas_background_image_change
                    : t.canvas_background_image_choose}
                </Button>
                {canvasBackgroundImage && (
                  <Button
                    size="sm"
                    tone="quiet"
                    onClick={() => setCanvasBackgroundImage(null)}
                  >
                    {t.canvas_background_image_clear}
                  </Button>
                )}
              </div>
            </SettingsRow>

            {canvasBackgroundImage && (
              <WallpaperControls
                image={canvasBackgroundImage}
                look={wallpaperLook}
                onChange={setWallpaperLook}
              />
            )}
          </SettingsGroup>
        </SettingsSection>

        {/* Terminal Typography & Font Installer */}
        <SettingsSection title={t.terminal_font} sectionId="appearance-font">
          <SettingsGroup>
            <SettingsRow
              settingId="appearance-font-size"
              label={t.terminal_font_size}
            >
              <SliderControl
                min={6}
                max={24}
                step={1}
                value={fontSizeDraft}
                ariaLabel={t.terminal_font_size}
                onChange={(v) => {
                  setFontSizeDraft(v);
                  setTerminalFontSize(v);
                }}
                format={(v) => `${v}px`}
              />
            </SettingsRow>

            <div className="max-h-[280px] overflow-y-auto divide-y divide-[var(--divider)]">
              {FONT_REGISTRY.map((font) => {
                const isBuiltin = font.source === "builtin";
                const isDownloaded = downloadedFonts.has(font.fileName);
                const isAvailable = isBuiltin || isDownloaded;
                const isSelected = terminalFontFamily === font.id;
                const isDownloading = downloadingFont === font.id;

                return (
                  <div
                    key={font.id}
                    className={`flex items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors duration-quick ${
                      isSelected
                        ? "bg-[var(--fill-selected)] text-[var(--text-primary)]"
                        : isAvailable
                          ? "text-[var(--text-secondary)] hover:bg-[var(--fill-hover)] cursor-pointer"
                          : "text-[var(--text-muted)]"
                    }`}
                    onClick={() => {
                      if (isAvailable) setTerminalFontFamily(font.id);
                    }}
                  >
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="text-[13px] font-medium text-[var(--text-primary)]">
                        {font.name}
                      </span>
                      {isAvailable && (
                        <span
                          className="truncate text-[12px] text-[var(--text-muted)]"
                          style={{ fontFamily: `${font.cssFamily}, monospace` }}
                        >
                          {"AaBbCc 0123 →→ {}"}
                        </span>
                      )}
                    </div>
                    <div className="ml-2 flex shrink-0 items-center gap-1.5">
                      {isBuiltin && (
                        <span className="rounded-full bg-[var(--surface-inset)] px-2.5 py-0.5 text-[11px] text-[var(--text-muted)]">
                          {t.font_builtin}
                        </span>
                      )}
                      {!isBuiltin && isDownloaded && (
                        <span className="rounded-full bg-[var(--surface-inset)] px-2.5 py-0.5 text-[11px] text-[var(--text-muted)]">
                          {t.font_downloaded}
                        </span>
                      )}
                      {!isBuiltin && !isDownloaded && !isDownloading && (
                        <Button
                          size="sm"
                          tone="quiet"
                          onClick={async (e) => {
                            e.stopPropagation();
                            setDownloadingFont(font.id);
                            try {
                              const result =
                                await window.feynest.fonts.download(font.fileName);
                              if (result.ok) {
                                await loadFont(font);
                                setDownloadedFonts(
                                  (prev) => new Set([...prev, font.fileName]),
                                );
                              } else {
                                useNotificationStore
                                  .getState()
                                  .notify(
                                    "error",
                                    `${t.font_download_failed}: ${result.error ?? font.name}`,
                                  );
                              }
                            } catch (err) {
                              useNotificationStore
                                .getState()
                                .notify(
                                  "error",
                                  `${t.font_download_failed}: ${err instanceof Error ? err.message : font.name}`,
                                );
                            }
                            setDownloadingFont(null);
                          }}
                        >
                          {t.font_download}
                        </Button>
                      )}
                      {isDownloading && (
                        <span
                          className="flex items-center gap-1.5 rounded-full bg-[var(--surface-inset)] px-2.5 py-0.5 text-[11px] text-[var(--text-muted)]"
                          aria-live="polite"
                        >
                          <svg
                            className="h-3 w-3 animate-spin"
                            viewBox="0 0 16 16"
                            fill="none"
                          >
                            <circle
                              cx="8"
                              cy="8"
                              r="6"
                              stroke="currentColor"
                              strokeWidth="2"
                              opacity="0.3"
                            />
                            <path
                              d="M14 8a6 6 0 0 0-6-6"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeLinecap="round"
                            />
                          </svg>
                          {t.font_downloading}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </SettingsGroup>
        </SettingsSection>
      </div>
    </div>
  );
}

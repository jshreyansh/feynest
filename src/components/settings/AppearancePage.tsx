import { useEffect, useState, type KeyboardEvent } from "react";
import { Check, LoaderCircle } from "lucide-react";
import { WALLPAPER_LIMITS, type WallpaperLook } from "../../canvas/wallpaper";
import { WallpaperLayers } from "../../canvas/WallpaperLayers";
import { useT } from "../../i18n/useT";
import { useNotificationStore } from "../../stores/notificationStore";
import { usePreferencesStore } from "../../stores/preferencesStore";
import { useThemeStore, XTERM_THEMES, type ThemePreference } from "../../stores/themeStore";
import { loadFont } from "../../terminal/fontLoader";
import { buildFontFamily, FONT_REGISTRY } from "../../terminal/fontRegistry";
import { Button } from "../ui/parts";
import { WorkspaceMini } from "./settingsArt";
import {
  OnOffSwitch,
  OptionCards,
  SettingsGroup,
  SettingsPageHeader,
  SettingsRow,
  SettingsSection,
  SliderControl,
} from "./settingsShared";

function ThemeMini({ mode }: { mode: ThemePreference }) {
  if (mode !== "system") return <WorkspaceMini theme={mode} />;
  return (
    <>
      <WorkspaceMini theme="light" clip="polygon(0 0, 54% 0, 46% 100%, 0 100%)" />
      <WorkspaceMini theme="dark" clip="polygon(54% 0, 100% 0, 100% 100%, 46% 100%)" />
    </>
  );
}

const PREVIEW_WIDTH = 268;

/** The canvas with its picture, as the sliders leave it. */
function WallpaperPreview({ image, look }: { image: string | null; look: WallpaperLook }) {
  const t = useT();
  return (
    <div
      className="relative isolate shrink-0 overflow-hidden rounded-[var(--radius-ctrl)] border border-[var(--divider-strong)] bg-[var(--bg)]"
      style={{ width: PREVIEW_WIDTH, aspectRatio: "16 / 10" }}
      aria-label={image ? t.wallpaper_preview : t.sv.wallpaperEmpty}
      role="img"
    >
      {image && <WallpaperLayers image={image} look={look} scale={PREVIEW_WIDTH / Math.max(window.innerWidth, 1)} />}
      {(look.showGrid || !image) && (
        <div
          className="absolute inset-0"
          style={{
            backgroundImage: "radial-gradient(var(--control-border) 0.6px, transparent 0.8px)",
            backgroundSize: "9px 9px",
          }}
        />
      )}
      <div className="st-mini-tile absolute left-[9%] top-[14%] h-[34%] w-[34%]" />
      <div className="st-mini-tile absolute left-[48%] top-[24%] h-[38%] w-[40%]" />
      <div className="absolute bottom-[7%] left-1/2 h-[10%] w-[46%] -translate-x-1/2 rounded-full border border-[var(--divider-strong)] bg-[var(--surface-card)]" />
    </div>
  );
}

function LookSlider({
  label,
  hint,
  limits,
  value,
  format,
  onChange,
}: {
  label: string;
  hint?: string;
  limits: { min: number; max: number };
  value: number;
  format: (v: number) => string;
  onChange: (next: number) => void;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="tc-body-sm">{label}</span>
      <SliderControl fill min={limits.min} max={limits.max} step={1} value={value} ariaLabel={label} onChange={onChange} format={format} />
      {hint && <span className="tc-meta text-pretty">{hint}</span>}
    </div>
  );
}

function WallpaperControls({
  look,
  onChange,
}: {
  look: WallpaperLook;
  onChange: (change: Partial<WallpaperLook>) => void;
}) {
  const t = useT();
  const percent = (v: number) => `${Math.round(v)}%`;
  const orOff = (say: (v: number) => string) => (v: number) => (v <= 0 ? t.setting_off : say(v));

  return (
    <>
      <div className="grid grid-cols-2 gap-x-8 gap-y-4 px-4 py-4">
        <LookSlider label={t.wallpaper_dim} hint={t.wallpaper_dim_desc} limits={WALLPAPER_LIMITS.dim} value={look.dim} format={percent} onChange={(dim) => onChange({ dim })} />
        <LookSlider label={t.wallpaper_blur} limits={WALLPAPER_LIMITS.blur} value={look.blur} format={orOff((v) => `${Math.round(v)}px`)} onChange={(blur) => onChange({ blur })} />
        <LookSlider label={t.wallpaper_fade} hint={t.wallpaper_fade_desc} limits={WALLPAPER_LIMITS.fadeStrength} value={look.fadeStrength} format={orOff(percent)} onChange={(fadeStrength) => onChange({ fadeStrength })} />
        {look.fadeStrength > 0 && (
          <LookSlider label={t.wallpaper_fade_height} hint={t.wallpaper_fade_height_desc} limits={WALLPAPER_LIMITS.fadeHeight} value={look.fadeHeight} format={percent} onChange={(fadeHeight) => onChange({ fadeHeight })} />
        )}
      </div>
      <SettingsRow label={t.wallpaper_grid} description={t.wallpaper_grid_desc}>
        <OnOffSwitch value={look.showGrid} label={t.wallpaper_grid} onChange={(showGrid) => onChange({ showGrid })} />
      </SettingsRow>
    </>
  );
}

/** Real terminal colours, in the chosen font at its real size. */
function TerminalSpecimen({ fontId, size }: { fontId: string; size: number }) {
  const t = useT();
  const c = XTERM_THEMES[useThemeStore((s) => s.theme)];
  const ink = (color: string | undefined, text: string) => <span style={{ color }}>{text}</span>;
  return (
    <div
      role="img"
      aria-label={t.sv.specimenLabel}
      className="h-[164px] overflow-hidden whitespace-pre px-4 py-3.5"
      style={{ background: c.background, color: c.foreground, fontFamily: buildFontFamily(fontId), fontSize: size, lineHeight: 1.35 }}
    >
      <div>{ink(c.green, "~/feynest")} {ink(c.blue, "main")} {ink(c.brightBlack, "$")} {t.sv.specimenRun}</div>
      <div>{ink(c.green, "✓")} {t.sv.specimenPassed}  {ink(c.red, "✗")} {t.sv.specimenFailed}</div>
      <div>{ink(c.magenta, "const")} total = items.{ink(c.blue, "reduce")}(</div>
      <div>{"  "}(sum, i) {ink(c.magenta, "=>")} sum + i.price, {ink(c.yellow, "0")}</div>
      <div>); {ink(c.brightBlack, "// 0O 1lI |{}[]")}</div>
      <div>{ink(c.brightBlack, "$")} <span className="inline-block align-text-bottom" style={{ width: "0.6em", height: "1.2em", background: c.cursor }} /></div>
    </div>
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
          <OptionCards
            label={t.settings_theme}
            value={preference}
            artHeight={112}
            options={themeCards.map((o) => ({ ...o, art: <ThemeMini mode={o.value} /> }))}
            onChange={setTheme}
          />
        </SettingsSection>

        {/* Canvas Wallpaper + ALL 5 WallpaperControls */}
        <SettingsSection
          title={t.canvas_background_image}
          sectionId="appearance-wallpaper"
        >
          <SettingsGroup>
            <div className="flex items-center gap-5 p-4">
              <WallpaperPreview image={canvasBackgroundImage} look={wallpaperLook} />
              <div className="flex min-w-0 flex-1 flex-col items-start gap-3">
                <div className="flex flex-col gap-1">
                  <span className="st-card-title">{t.wallpaper_picture}</span>
                  <span className="tc-meta text-pretty">{t.canvas_background_image_desc}</span>
                </div>
              <div className="flex items-center gap-2">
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
              </div>
            </div>

            {canvasBackgroundImage && (
              <WallpaperControls
                look={wallpaperLook}
                onChange={setWallpaperLook}
              />
            )}
          </SettingsGroup>
        </SettingsSection>

        {/* Terminal Typography & Font Installer */}
        <SettingsSection title={t.terminal_font} subtitle={t.sv.uiFontNote} sectionId="appearance-font">
          <SettingsGroup>
            <TerminalSpecimen fontId={terminalFontFamily} size={fontSizeDraft} />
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

          </SettingsGroup>
          <div role="radiogroup" aria-label={t.terminal_font_family} className="st-grid st-grid-2">
              {FONT_REGISTRY.map((font) => {
                const isBuiltin = font.source === "builtin";
                const isDownloaded = downloadedFonts.has(font.fileName);
                const isAvailable = isBuiltin || isDownloaded;
                const isSelected = terminalFontFamily === font.id;
                const isDownloading = downloadingFont === font.id;

                return (
                  <div
                    key={font.id}
                    {...(isAvailable
                      ? {
                          role: "radio",
                          tabIndex: 0,
                          "aria-checked": isSelected,
                          "aria-label": font.name,
                          onKeyDown: (e: KeyboardEvent) => {
                            if (e.key !== "Enter" && e.key !== " ") return;
                            e.preventDefault();
                            setTerminalFontFamily(font.id);
                          },
                        }
                      : {})}
                    className={`st-card st-option st-option-row ${isAvailable ? "" : "!cursor-default"}`}
                    onClick={() => {
                      if (isAvailable) setTerminalFontFamily(font.id);
                    }}
                  >
                    <span
                      className={`st-tile st-tile-lg !text-[length:var(--text-xl)] !font-normal ${isAvailable ? "" : "opacity-50"}`}
                      style={isAvailable ? { fontFamily: `${font.cssFamily}, monospace` } : undefined}
                      aria-hidden="true"
                    >
                      Ag
                    </span>
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="st-card-title truncate">{font.name}</span>
                      {isAvailable && (
                        <span className="tc-meta truncate">
                          {isSelected ? t.font_in_use : isBuiltin ? t.font_builtin : t.font_downloaded}
                        </span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {isAvailable && (
                        <span className="st-check" aria-hidden="true"><Check size={11} strokeWidth={2.5} /></span>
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
                          className="flex items-center gap-1.5 text-[length:var(--text-xs)] text-[var(--text-muted)]"
                          aria-live="polite"
                        >
                          <LoaderCircle size={12} strokeWidth={1.75} className="motion-safe:animate-spin" aria-hidden="true" />
                          {t.font_downloading}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
          </div>
        </SettingsSection>
      </div>
    </div>
  );
}

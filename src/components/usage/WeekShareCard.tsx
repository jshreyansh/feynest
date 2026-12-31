import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy, Download, RefreshCw } from "lucide-react";
import {
  formatAgentDuration,
  type WeekShareCardData,
  type WorkdeskActivityDay,
} from "../../../shared/workdesk-activity";
import claudeIcon from "../../assets/dock-icons/terminal-claude.png";
import codexIcon from "../../assets/dock-icons/codex.png";
import antigravityIcon from "../../assets/dock-icons/antigravity.png";
import opencodeIcon from "../../assets/dock-icons/opencode.png";
import kimiIcon from "../../assets/dock-icons/kimi.png";
import weekFlutedDark from "../../assets/usage/week-fluted-dark.webp";
import weekFlutedLight from "../../assets/usage/week-fluted-light.webp";
import { useNotificationStore } from "../../stores/notificationStore";
import { useUsageStore } from "../../stores/usageStore";
import { Button, Segmented } from "../ui/parts";
import { fmtTokens } from "../UsagePanel";
import {
  WEEK_CARD_PALETTES,
  WEEK_CARD_SLICE_TEXTURES,
  buildWeekCardDotMatrix,
  collectWeekCardHarnesses,
  dotRadiusForLevel,
  inferWeekSliceHarness,
  type WeekCardHarness,
  type WeekCardPalette,
  type WeekCardSliceTexture,
  type WeekCardTheme,
} from "./usage-ink-model";

const CARD_W = 1200;
const CARD_H = 675;
const EXPORT_SCALE = 2; // 2400×1350 retina PNG

const BACKDROP_URLS: Record<WeekCardTheme, string> = {
  dark: weekFlutedDark,
  light: weekFlutedLight,
};

const HARNESS_ICON_URLS: Record<WeekCardHarness, string> = {
  claude: claudeIcon,
  codex: codexIcon,
  antigravity: antigravityIcon,
  opencode: opencodeIcon,
  kimi: kimiIcon,
};

export interface WeekCardRenderAssets {
  backdrop?: HTMLImageElement | null;
  icons?: Partial<Record<WeekCardHarness, HTMLImageElement>>;
}

const imagePromiseCache = new Map<string, Promise<HTMLImageElement | null>>();

function loadCardImage(src: string): Promise<HTMLImageElement | null> {
  if (typeof Image === "undefined" || !src) return Promise.resolve(null);
  const cached = imagePromiseCache.get(src);
  if (cached) return cached;
  const promise = new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
  imagePromiseCache.set(src, promise);
  return promise;
}

async function loadWeekCardAssets(
  theme: WeekCardTheme,
  harnesses: readonly WeekCardHarness[],
): Promise<WeekCardRenderAssets> {
  const [backdrop, ...loadedIcons] = await Promise.all([
    loadCardImage(BACKDROP_URLS[theme]),
    ...harnesses.map((h) => loadCardImage(HARNESS_ICON_URLS[h])),
  ]);
  const icons: Partial<Record<WeekCardHarness, HTMLImageElement>> = {};
  harnesses.forEach((h, i) => {
    const img = loadedIcons[i];
    if (img) icons[h] = img;
  });
  return { backdrop, icons };
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
) {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (!iw || !ih) return;
  const srcRatio = iw / ih;
  const dstRatio = dw / dh;
  let sx = 0;
  let sy = 0;
  let sw = iw;
  let sh = ih;
  if (srcRatio > dstRatio) {
    sw = ih * dstRatio;
    sx = (iw - sw) / 2;
  } else {
    sh = iw / dstRatio;
    sy = (ih - sh) / 2;
  }
  ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
}

function drawRoundedIcon(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  size: number,
  radius = 5,
) {
  ctx.save();
  drawRoundRect(ctx, x, y, size, size, radius);
  ctx.clip();
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (iw && ih) {
    // object-contain inside the rounded square
    const scale = Math.min(size / iw, size / ih);
    const rw = iw * scale;
    const rh = ih * scale;
    ctx.drawImage(img, x + (size - rw) / 2, y + (size - rh) / 2, rw, rh);
  } else {
    ctx.drawImage(img, x, y, size, size);
  }
  ctx.restore();
}

function drawBackdropAndVeil(
  ctx: CanvasRenderingContext2D,
  theme: WeekCardTheme,
  palette: WeekCardPalette,
  backdrop?: HTMLImageElement | null,
) {
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, CARD_W, CARD_H);

  if (backdrop) {
    ctx.save();
    ctx.globalAlpha = theme === "dark" ? 0.54 : 0.8;
    if ("filter" in ctx) {
      ctx.filter = theme === "dark" ? "contrast(1.04) brightness(0.84)" : "brightness(1.03)";
    }
    drawCoverImage(ctx, backdrop, 0, 0, CARD_W, CARD_H);
    ctx.restore();
  }

  // Layer 1: Elliptical radial cushion behind the 18-week dot matrix so quiet dots
  // stay crisp against the architectural fluted glass ribs.
  ctx.save();
  const radCx = (theme === "dark" ? 0.68 : 0.7) * CARD_W;
  const radCy = (theme === "dark" ? 0.42 : 0.4) * CARD_H;
  const radRx = (theme === "dark" ? 0.6 : 0.58) * CARD_W;
  const radRy = (theme === "dark" ? 0.72 : 0.68) * CARD_H;
  ctx.translate(radCx, radCy);
  ctx.scale(1, radRy / radRx);
  const radial = ctx.createRadialGradient(0, 0, 0, 0, 0, radRx);
  if (theme === "dark") {
    radial.addColorStop(0, "rgba(12, 12, 11, 0.56)");
    radial.addColorStop(0.65, "rgba(12, 12, 11, 0.18)");
    radial.addColorStop(1, "rgba(12, 12, 11, 0)");
  } else {
    radial.addColorStop(0, "rgba(247, 246, 242, 0.38)");
    radial.addColorStop(0.72, "rgba(247, 246, 242, 0)");
    radial.addColorStop(1, "rgba(247, 246, 242, 0)");
  }
  ctx.fillStyle = radial;
  ctx.fillRect(-radCx, -radCy * (radRx / radRy), CARD_W, CARD_H * (radRx / radRy));
  ctx.restore();

  // Layer 2: Directional top-to-bottom scrim for header clarity and bottom stats contrast.
  const linear = ctx.createLinearGradient(0, 0, 0, CARD_H);
  if (theme === "dark") {
    linear.addColorStop(0, "rgba(12, 12, 11, 0.46)");
    linear.addColorStop(0.26, "rgba(12, 12, 11, 0.08)");
    linear.addColorStop(0.58, "rgba(12, 12, 11, 0.18)");
    linear.addColorStop(0.82, "rgba(12, 12, 11, 0.84)");
    linear.addColorStop(1, "rgba(12, 12, 11, 0.94)");
  } else {
    linear.addColorStop(0, "rgba(247, 246, 242, 0.26)");
    linear.addColorStop(0.28, "rgba(247, 246, 242, 0)");
    linear.addColorStop(0.58, "rgba(247, 246, 242, 0.12)");
    linear.addColorStop(0.82, "rgba(247, 246, 242, 0.80)");
    linear.addColorStop(1, "rgba(247, 246, 242, 0.93)");
  }
  ctx.fillStyle = linear;
  ctx.fillRect(0, 0, CARD_W, CARD_H);
}

function drawRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/**
 * Draws the geometric Feynest mark directly in the active theme's primary ink
 * so both Dark and Light share cards stay razor-sharp at 2× retina.
 */
function drawFeynestMark(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  color: string,
) {
  const s = size / 30;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  ctx.fillStyle = color;

  // M4 0H27L3 26H0V4Q0 0 4 0z
  ctx.beginPath();
  ctx.moveTo(4, 0);
  ctx.lineTo(27, 0);
  ctx.lineTo(3, 26);
  ctx.lineTo(0, 26);
  ctx.lineTo(0, 4);
  ctx.quadraticCurveTo(0, 0, 4, 0);
  ctx.closePath();
  ctx.fill();

  // M30 8V26Q30 30 26 30H8z
  ctx.beginPath();
  ctx.moveTo(30, 8);
  ctx.lineTo(30, 26);
  ctx.quadraticCurveTo(30, 30, 26, 30);
  ctx.lineTo(8, 30);
  ctx.closePath();
  ctx.fill();

  ctx.restore();
}

function fillSliceTexture(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  texture: WeekCardSliceTexture,
  palette: WeekCardPalette,
) {
  ctx.save();
  drawRoundRect(ctx, x, y, w, h, 5);
  ctx.clip();

  if (texture === "solid") {
    ctx.fillStyle = palette.inks[4];
    ctx.fillRect(x, y, w, h);
  } else if (texture === "mid") {
    ctx.fillStyle = palette.inks[2];
    ctx.fillRect(x, y, w, h);
  } else if (texture === "dots") {
    const step = 8.1;
    const radius = 2.1;
    ctx.fillStyle = palette.inks[3];
    for (let dx = x + step / 2; dx < x + w + step; dx += step) {
      for (let dy = y + step / 2; dy < y + h + step; dy += step) {
        ctx.beginPath();
        ctx.arc(dx, dy, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else {
    // Diagonal 135° hatch lines
    const pitch = 6.75;
    ctx.strokeStyle = palette.inks[3];
    ctx.lineWidth = 2.25;
    ctx.beginPath();
    for (let offset = -h - pitch; offset < w + h + pitch; offset += pitch) {
      ctx.moveTo(x + offset, y + h + 2);
      ctx.lineTo(x + offset + h + 4, y - 2);
    }
    ctx.stroke();
  }

  ctx.restore();
}

export function renderWeekCardToCanvas(
  canvas: HTMLCanvasElement,
  data: WeekShareCardData,
  options: {
    theme: WeekCardTheme;
    scale: number;
    activityDays?: Record<string, Pick<WorkdeskActivityDay, "levels">>;
    assets?: WeekCardRenderAssets;
  },
) {
  const { theme, scale, activityDays, assets } = options;
  const palette = WEEK_CARD_PALETTES[theme];
  canvas.width = CARD_W * scale;
  canvas.height = CARD_H * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const fontSans =
    '"Geist Sans", -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif';

  ctx.save();
  ctx.scale(scale, scale);

  // 1. Option A Fluted Glass & Light backdrop + directional scrim + subtle border
  drawBackdropAndVeil(ctx, theme, palette, assets?.backdrop);

  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(0.75, 0.75, CARD_W - 1.5, CARD_H - 1.5);

  // 2. Top row: Feynest mark + wordmark on left; unified frosted [logos | date] pill on right
  const topCenterY = 58;
  drawFeynestMark(ctx, 60, topCenterY - 12.5, 25, palette.textPrimary);

  ctx.fillStyle = palette.textPrimary;
  ctx.font = `600 21.25px ${fontSans}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillText("Feynest", 98, topCenterY);

  // Frosted capsule pill (.wmeta)
  const headerHarnesses = collectWeekCardHarnesses(data.slices).filter(
    (h) => Boolean(assets?.icons?.[h]),
  );
  const pillH = 36;
  const pillPadL = headerHarnesses.length > 0 ? 12.5 : 16;
  const pillPadR = 16.25;
  const logoSize = 20;
  const logoGap = 7.5;
  const sepGap = 12.5;
  const logosW =
    headerHarnesses.length > 0
      ? headerHarnesses.length * logoSize + Math.max(0, headerHarnesses.length - 1) * logoGap
      : 0;

  ctx.font = `500 17px ${fontSans}`;
  const dateW = ctx.measureText(data.rangeLabel).width;
  const pillW =
    pillPadL +
    (logosW > 0 ? logosW + sepGap + 1.25 + sepGap : 0) +
    dateW +
    pillPadR;
  const pillX = CARD_W - 60 - pillW;
  const pillY = topCenterY - pillH / 2;

  ctx.save();
  drawRoundRect(ctx, pillX, pillY, pillW, pillH, pillH / 2);
  ctx.clip();
  if (assets?.backdrop) {
    ctx.save();
    ctx.globalAlpha = theme === "dark" ? 0.54 : 0.8;
    if ("filter" in ctx) {
      ctx.filter =
        theme === "dark"
          ? "blur(10px) contrast(1.04) brightness(0.84)"
          : "blur(10px) brightness(1.03)";
    }
    drawCoverImage(ctx, assets.backdrop, 0, 0, CARD_W, CARD_H);
    ctx.restore();
  }
  ctx.fillStyle = palette.badgeBg;
  ctx.fillRect(pillX, pillY, pillW, pillH);
  ctx.restore();

  ctx.save();
  drawRoundRect(ctx, pillX, pillY, pillW, pillH, pillH / 2);
  ctx.strokeStyle = palette.badgeBorder;
  ctx.lineWidth = 1.25;
  ctx.stroke();
  ctx.restore();

  let pillCursorX = pillX + pillPadL;
  if (headerHarnesses.length > 0) {
    headerHarnesses.forEach((harness, i) => {
      const iconImg = assets?.icons?.[harness];
      if (iconImg) {
        drawRoundedIcon(ctx, iconImg, pillCursorX, topCenterY - logoSize / 2, logoSize, 5);
      }
      pillCursorX += logoSize + (i < headerHarnesses.length - 1 ? logoGap : 0);
    });
    pillCursorX += sepGap;
    ctx.fillStyle = palette.badgeSep;
    ctx.fillRect(pillCursorX, topCenterY - 8, 1.25, 16);
    pillCursorX += 1.25 + sepGap;
  }

  ctx.fillStyle = palette.textPrimary;
  ctx.font = `500 17px ${fontSans}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillText(data.rangeLabel, pillCursorX, topCenterY + 0.5);

  // 3. Right side: 18-week Option A growing-dot matrix with solid stepped inks + contrast shadow
  const pitch = 42.5; // 34 * 1.25
  const dotCellSize = 37.5; // 30 * 1.25
  const matrixWeeks = 18;
  const matrixW = matrixWeeks * pitch;
  const matrixX = CARD_W - 60 - matrixW;
  const matrixY = 115;

  const matrix = buildWeekCardDotMatrix({
    endDate: data.endDate,
    activityDays,
    dailyDots: data.dailyDots,
    weeks: matrixWeeks,
  });

  ctx.save();
  ctx.shadowColor = palette.dotShadow;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 1.25;
  ctx.shadowBlur = theme === "dark" ? 5 : 3.75;
  for (const cell of matrix.cells) {
    const cx = matrixX + cell.week * pitch + pitch / 2;
    const cy = matrixY + cell.day * pitch + pitch / 2;
    const r = dotRadiusForLevel(cell.level, dotCellSize);
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = palette.inks[cell.level];
    ctx.fill();
  }
  ctx.restore();

  // 4. Left hero: big streak numeral + label + active days this year
  const hasStreak = data.streaks.current >= 1;
  const heroNum = hasStreak
    ? String(data.streaks.current)
    : String(data.activeDaysInWeek);
  const heroCaption = hasStreak
    ? data.streaks.current === 1
      ? "day in a row"
      : "days in a row"
    : data.activeDaysInWeek === 1
      ? "active day this week"
      : "active days this week";

  const heroFontSize = heroNum.length >= 3 ? 176 : 220;
  ctx.textBaseline = "alphabetic";
  ctx.save();
  if (theme === "dark") {
    ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 7.5;
    ctx.shadowBlur = 32;
  }
  ctx.fillStyle = palette.textPrimary;
  ctx.font = `600 ${heroFontSize}px ${fontSans}`;
  ctx.fillText(heroNum, 55, 316);
  ctx.restore();

  ctx.fillStyle = palette.textPrimary;
  ctx.font = `500 26.25px ${fontSans}`;
  ctx.fillText(heroCaption, 62, 360);

  ctx.fillStyle = palette.textSecondary;
  ctx.font = `400 17.5px ${fontSans}`;
  ctx.fillText(
    `${data.streaks.activeDays} active day${data.streaks.activeDays === 1 ? "" : "s"} this year`,
    62,
    388,
  );

  // 5. Monochrome textured model mix bar with agent logos beside each breakdown label
  const barX = 60;
  const barY = 450;
  const barW = CARD_W - 120;
  const barH = 30;
  const segGap = 6.25;

  if (data.slices.length > 0) {
    const totalPct = data.slices.reduce((acc, s) => acc + Math.max(1, s.percent), 0);
    const totalGaps = segGap * Math.max(0, data.slices.length - 1);
    const usableW = barW - totalGaps;

    // Guarantee each segment is at least 22px wide so its texture reads clearly.
    const rawWidths = data.slices.map((s) =>
      Math.max(22, (usableW * Math.max(1, s.percent)) / totalPct),
    );
    const widthSum = rawWidths.reduce((a, b) => a + b, 0);
    const widths = rawWidths.map((w) => (w / widthSum) * usableW);

    let cursorX = barX;
    let labelCursorX = barX;
    const labelY = barY + barH + 26;
    const sliceIconSize = 20;
    const sliceIconGap = 7.5;
    ctx.textBaseline = "alphabetic";

    data.slices.forEach((slice, idx) => {
      const segW = widths[idx];
      const texture = WEEK_CARD_SLICE_TEXTURES[idx % WEEK_CARD_SLICE_TEXTURES.length];
      fillSliceTexture(ctx, cursorX, barY, segW, barH, texture, palette);

      const harness = inferWeekSliceHarness(slice);
      const iconImg = harness ? assets?.icons?.[harness] : undefined;
      const iconBlockW = iconImg ? sliceIconSize + sliceIconGap : 0;

      const pctText = `${slice.percent}%`;
      const nameText = ` ${slice.label}`;

      ctx.font = `600 17.5px ${fontSans}`;
      const pctW = ctx.measureText(pctText).width;
      ctx.font = `400 17.5px ${fontSans}`;
      const nameW = ctx.measureText(nameText).width;
      const totalLabelW = iconBlockW + pctW + nameW;

      const maxRight = CARD_W - 60;
      const naturalX = Math.max(cursorX, labelCursorX);
      const drawX =
        naturalX + totalLabelW <= maxRight
          ? naturalX
          : Math.max(labelCursorX, maxRight - totalLabelW);

      if (drawX + totalLabelW <= maxRight + 1) {
        let textX = drawX;
        if (iconImg) {
          drawRoundedIcon(ctx, iconImg, drawX, labelY - 15.5, sliceIconSize, 5);
          textX += iconBlockW;
        }
        ctx.fillStyle = palette.textPrimary;
        ctx.font = `600 17.5px ${fontSans}`;
        ctx.fillText(pctText, textX, labelY);

        ctx.fillStyle = palette.textSecondary;
        ctx.font = `400 17.5px ${fontSans}`;
        ctx.fillText(nameText, textX + pctW, labelY);
        labelCursorX = drawX + totalLabelW + 24;
      }

      cursorX += segW + segGap;
    });
  } else {
    drawRoundRect(ctx, barX, barY, barW, barH, 5);
    ctx.fillStyle = palette.inks[0];
    ctx.fill();
  }

  // 6. Top hairline divider + bottom stats row: Sessions, Tasks shipped, Agent time, Most at once, Tokens
  ctx.fillStyle = palette.rule;
  ctx.fillRect(60, CARD_H - 110, CARD_W - 120, 1.25);

  const stats: Array<[string, string]> = [
    ["Sessions", String(data.sessions)],
    ["Tasks shipped", String(data.tasksDone)],
    ["Agent time", formatAgentDuration(data.agentMs)],
    ["Most at once", data.peakAgents > 0 ? String(data.peakAgents) : "—"],
    ["Tokens", fmtTokens(data.tokens)],
  ];

  const statsYLabel = CARD_H - 80;
  const statsYValue = CARD_H - 44;
  const spanX = (CARD_W - 120) / (stats.length - 1);

  stats.forEach(([label, value], idx) => {
    const isLast = idx === stats.length - 1;
    const x = isLast ? CARD_W - 60 : 60 + idx * spanX;
    ctx.textAlign = isLast ? "right" : "left";

    ctx.fillStyle = palette.textMuted;
    ctx.font = `400 16.25px ${fontSans}`;
    ctx.fillText(label, x, statsYLabel);

    ctx.fillStyle = palette.textPrimary;
    ctx.font = `600 31.25px ${fontSans}`;
    ctx.fillText(value, x, statsYValue);
  });
  ctx.textAlign = "left";

  ctx.restore();
}

function detectInitialTheme(): WeekCardTheme {
  if (typeof document !== "undefined" && document.documentElement.dataset.theme === "light") {
    return "light";
  }
  return "dark";
}

export function WeekShareCardPanel({ onDone }: { onDone?: () => void }) {
  const [data, setData] = useState<WeekShareCardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [cardTheme, setCardTheme] = useState<WeekCardTheme>(detectInitialTheme);
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const notify = useNotificationStore((s) => s.notify);
  const workdeskActivity = useUsageStore((s) => s.workdeskActivity);
  const fetchWorkdeskActivity = useUsageStore((s) => s.fetchWorkdeskActivity);

  useEffect(() => {
    if (!workdeskActivity) {
      void fetchWorkdeskActivity();
    }
  }, [workdeskActivity, fetchWorkdeskActivity]);

  const load = useCallback(async () => {
    const api = window.feynest?.usage?.weekShareCard;
    if (!api) {
      setError("Week card API unavailable.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await api(7);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const palette = useMemo(() => WEEK_CARD_PALETTES[cardTheme], [cardTheme]);
  const harnesses = useMemo(
    () => (data ? collectWeekCardHarnesses(data.slices) : []),
    [data],
  );

  useEffect(() => {
    if (!data || !previewCanvasRef.current) return;
    let cancelled = false;
    const canvas = previewCanvasRef.current;

    void loadWeekCardAssets(cardTheme, harnesses).then((assets) => {
      if (cancelled) return;
      const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
      renderWeekCardToCanvas(canvas, data, {
        theme: cardTheme,
        scale: dpr > 1 ? 2 : 1,
        activityDays: workdeskActivity?.days,
        assets,
      });
    });

    return () => {
      cancelled = true;
    };
  }, [data, cardTheme, harnesses, workdeskActivity]);

  const toRetinaBlob = useCallback(async (): Promise<Blob | null> => {
    if (!data) return null;
    const assets = await loadWeekCardAssets(cardTheme, harnesses);
    const offscreen = document.createElement("canvas");
    renderWeekCardToCanvas(offscreen, data, {
      theme: cardTheme,
      scale: EXPORT_SCALE,
      activityDays: workdeskActivity?.days,
      assets,
    });
    return await new Promise((resolve) => offscreen.toBlob(resolve, "image/png"));
  }, [data, cardTheme, harnesses, workdeskActivity]);

  const handleCopyPng = async () => {
    setSaving(true);
    try {
      const blob = await toRetinaBlob();
      if (!blob) throw new Error("Could not render image.");
      if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) {
        throw new Error("Image clipboard not supported here — use Save PNG instead.");
      }
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      setCopied(true);
      notify("info", "Copied week card image to clipboard.");
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSavePng = async () => {
    if (!data) return;
    setSaving(true);
    try {
      const blob = await toRetinaBlob();
      if (!blob) throw new Error("Could not render image.");
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `feynest-week-${data.endDate}-${cardTheme}.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      notify("info", `Saved feynest-week-${data.endDate}-${cardTheme}.png`);
      onDone?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-3" data-week-share-card={cardTheme}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11.5px] text-[var(--text-secondary)]">
          The dots are your last 18 weeks. Pick dark or light.
        </span>
        <Segmented
          as="radio"
          label="Week card theme"
          value={cardTheme}
          options={[
            { value: "dark", label: "Dark" },
            { value: "light", label: "Light" },
          ]}
          onChange={setCardTheme}
        />
      </div>

      <div
        className="relative w-full aspect-[16/9] rounded-[var(--radius-card)] [corner-shape:squircle] overflow-hidden border border-[var(--divider-strong)]"
        style={{ backgroundColor: palette.bg }}
      >
        {loading && !data ? (
          <div className="flex h-full items-center justify-center gap-2 text-[12px] text-[var(--text-muted)]">
            <RefreshCw size={13} className="animate-spin" />
            <span>Rendering your week card…</span>
          </div>
        ) : (
          <canvas
            ref={previewCanvasRef}
            className="h-full w-full block object-contain"
          />
        )}
      </div>

      <p className="text-[11px] text-[var(--text-muted)]">
        Privacy-safe 2400×1350 PNG — contains zero emails, org names, prompts, or local folder paths.
      </p>

      {error && (
        <div className="rounded border border-[var(--status-err-ink)] bg-[var(--status-err-soft)] px-3 py-2 text-[11px] text-[var(--status-err-ink)]">
          {error}
        </div>
      )}

      <div className="flex items-center justify-end gap-2">
        <Button
          type="button"
          disabled={loading || saving || !data}
          onClick={() => void handleCopyPng()}
        >
          {copied ? <Check size={13} /> : <Copy size={13} />}
          <span>{copied ? "Copied PNG" : "Copy image"}</span>
        </Button>
        <Button
          type="button"
          tone="primary"
          disabled={loading || saving || !data}
          onClick={() => void handleSavePng()}
        >
          <Download size={13} />
          <span>{saving ? "Saving…" : "Save PNG"}</span>
        </Button>
      </div>
    </div>
  );
}

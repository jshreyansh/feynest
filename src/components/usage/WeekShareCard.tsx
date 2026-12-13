import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy, Download, RefreshCw } from "lucide-react";
import feynestMarkUrl from "../../assets/feynest-mark.png";
import {
  formatAgentDuration,
  type ActivityLevel,
  type WeekShareCardData,
} from "../../../shared/workdesk-activity";
import { useNotificationStore } from "../../stores/notificationStore";
import { fmtTokens } from "../UsagePanel";

const CARD_W = 1200;
const CARD_H = 675;
const EXPORT_SCALE = 2; // 2400×1350 retina PNG

/**
 * Feynest warm burnished-brass thermal ramp — mirrors --usage-heatmap-1..4 in index.css.
 */
const DOT_FILLS: Record<ActivityLevel, string> = {
  0: "rgba(228, 226, 223, 0.08)",
  1: "#473926",
  2: "#785b2f",
  3: "#b3843c",
  4: "#e8be6b",
};

const WEEKDAY_INITIALS = ["S", "M", "T", "W", "T", "F", "S"];

function weekdayInitial(dateStr: string): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  if (!y || !m || !d) return "";
  return WEEKDAY_INITIALS[new Date(y, m - 1, d).getDay()] ?? "";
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

function drawFallbackMark(ctx: CanvasRenderingContext2D, x: number, y: number, size: number) {
  // Feynest diagonal-split emblem fallback if image hasn't decoded yet
  ctx.save();
  ctx.fillStyle = "#e4e2df";
  ctx.beginPath();
  ctx.moveTo(x + 4, y);
  ctx.lineTo(x + size - 3, y);
  ctx.lineTo(x + 3, y + size - 4);
  ctx.lineTo(x, y + size - 4);
  ctx.lineTo(x, y + 4);
  ctx.quadraticCurveTo(x, y, x + 4, y);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(x + size, y + 8);
  ctx.lineTo(x + size, y + size - 4);
  ctx.quadraticCurveTo(x + size, y + size, x + size - 4, y + size);
  ctx.lineTo(x + 8, y + size);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function renderCardToCanvas(
  canvas: HTMLCanvasElement,
  data: WeekShareCardData,
  scale: number,
  markImg: HTMLImageElement | null,
) {
  canvas.width = CARD_W * scale;
  canvas.height = CARD_H * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  ctx.save();
  ctx.scale(scale, scale);

  // 1. Warm obsidian-stone canvas base (--sidebar #141312)
  ctx.fillStyle = "#141312";
  ctx.fillRect(0, 0, CARD_W, CARD_H);

  // Elevated inner architectural sheet (--bg #1a1918 -> #161514)
  const pad = 22;
  drawRoundRect(ctx, pad, pad, CARD_W - pad * 2, CARD_H - pad * 2, 22);
  const sheetGrad = ctx.createLinearGradient(0, pad, 0, CARD_H - pad);
  sheetGrad.addColorStop(0, "#1f1e1c");
  sheetGrad.addColorStop(0.55, "#1a1918");
  sheetGrad.addColorStop(1, "#161514");
  ctx.fillStyle = sheetGrad;
  ctx.fill();

  // Clip ambient textures inside the rounded architectural card
  ctx.save();
  drawRoundRect(ctx, pad, pad, CARD_W - pad * 2, CARD_H - pad * 2, 22);
  ctx.clip();

  // Subtle Feynest workdesk dot-grid texture across top & right
  const gridStep = 28;
  for (let gx = pad + 24; gx < CARD_W - pad - 16; gx += gridStep) {
    for (let gy = pad + 22; gy < 430; gy += gridStep) {
      const fadeY = Math.max(0, 1 - (gy - pad) / 410);
      const alpha = 0.065 * fadeY;
      if (alpha < 0.008) continue;
      ctx.fillStyle = `rgba(228, 226, 223, ${alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(gx, gy, 1.05, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Warm burnished-brass studio lamp glow (top-right, subtle & warm)
  const brassGlow = ctx.createRadialGradient(960, 110, 20, 960, 110, 560);
  brassGlow.addColorStop(0, "rgba(217, 167, 86, 0.13)");
  brassGlow.addColorStop(0.55, "rgba(217, 167, 86, 0.035)");
  brassGlow.addColorStop(1, "rgba(217, 167, 86, 0)");
  ctx.fillStyle = brassGlow;
  ctx.fillRect(pad, pad, CARD_W - pad * 2, CARD_H - pad * 2);

  // Subtle warm terracotta undertone (bottom-left)
  const clayGlow = ctx.createRadialGradient(210, 560, 20, 210, 560, 460);
  clayGlow.addColorStop(0, "rgba(212, 116, 82, 0.08)");
  clayGlow.addColorStop(1, "rgba(212, 116, 82, 0)");
  ctx.fillStyle = clayGlow;
  ctx.fillRect(pad, pad, CARD_W - pad * 2, CARD_H - pad * 2);

  // Delicate top specular hairline
  const topSheen = ctx.createLinearGradient(pad + 60, pad, CARD_W - pad - 60, pad);
  topSheen.addColorStop(0, "rgba(255, 248, 232, 0)");
  topSheen.addColorStop(0.5, "rgba(255, 248, 232, 0.14)");
  topSheen.addColorStop(1, "rgba(255, 248, 232, 0)");
  ctx.fillStyle = topSheen;
  ctx.fillRect(pad + 40, pad, CARD_W - pad * 2 - 80, 1.5);

  ctx.restore();

  // Crisp warm stone outer frame border
  drawRoundRect(ctx, pad, pad, CARD_W - pad * 2, CARD_H - pad * 2, 22);
  ctx.strokeStyle = "rgba(228, 226, 223, 0.11)";
  ctx.lineWidth = 1.25;
  ctx.stroke();

  const fontSans =
    '"Geist Sans", -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", system-ui, sans-serif';
  const fontMono =
    '"Geist Mono", "SF Mono", "JetBrains Mono", ui-monospace, Menlo, monospace';

  // 2. Top Header: Authentic Feynest Mark + Wordmark + Brass Pill + Date Range
  drawRoundRect(ctx, 64, 58, 32, 32, 8);
  ctx.fillStyle = "#222120";
  ctx.fill();
  ctx.strokeStyle = "rgba(228, 226, 223, 0.14)";
  ctx.lineWidth = 1;
  ctx.stroke();

  if (markImg && markImg.complete && markImg.naturalWidth > 0) {
    ctx.drawImage(markImg, 70, 64, 20, 20);
  } else {
    drawFallbackMark(ctx, 71, 65, 18);
  }

  ctx.fillStyle = "#e4e2df";
  ctx.font = `600 22px ${fontSans}`;
  ctx.textBaseline = "middle";
  ctx.fillText("Feynest", 108, 75);

  // Warm brass architectural tag
  drawRoundRect(ctx, 206, 61, 146, 26, 13);
  ctx.fillStyle = "rgba(217, 167, 86, 0.11)";
  ctx.fill();
  ctx.strokeStyle = "rgba(217, 167, 86, 0.28)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = "#e0b75b";
  ctx.font = `600 11.5px ${fontMono}`;
  ctx.fillText("WORKDESK · 7D", 224, 75);

  // Right: date span
  ctx.fillStyle = "#918e89";
  ctx.font = `500 17px ${fontMono}`;
  ctx.textAlign = "right";
  ctx.fillText(data.rangeLabel, CARD_W - 64, 75);
  ctx.textAlign = "left";

  // 3. Hero Headline (editorial brass accent on streak numeral)
  const hasStreak = data.streaks.current >= 2;
  ctx.textBaseline = "alphabetic";

  if (hasStreak) {
    const accentPart = `${data.streaks.current}-day`;
    const restPart = " building streak";
    ctx.font = `700 54px ${fontSans}`;
    ctx.fillStyle = "#e6bc6a";
    ctx.fillText(accentPart, 64, 198);
    const accentW = ctx.measureText(accentPart).width;
    ctx.fillStyle = "#f0eee9";
    ctx.fillText(restPart, 64 + accentW, 198);
  } else if (data.activeDaysInWeek > 0) {
    const accentPart = `${data.activeDaysInWeek}`;
    const restPart = ` active day${data.activeDaysInWeek === 1 ? "" : "s"} this week`;
    ctx.font = `700 54px ${fontSans}`;
    ctx.fillStyle = "#e6bc6a";
    ctx.fillText(accentPart, 64, 198);
    const accentW = ctx.measureText(accentPart).width;
    ctx.fillStyle = "#f0eee9";
    ctx.fillText(restPart, 64 + accentW, 198);
  } else {
    ctx.font = `700 54px ${fontSans}`;
    ctx.fillStyle = "#f0eee9";
    ctx.fillText("My Feynest Workdesk", 64, 198);
  }

  const subParts: string[] = [];
  if (data.agentMs >= 60_000) {
    subParts.push(`${formatAgentDuration(data.agentMs)} active agent time`);
  }
  if (data.peakAgents > 1) {
    subParts.push(`Peak ${data.peakAgents} agents in parallel`);
  } else if (data.sessions > 0) {
    subParts.push(`${data.sessions} session${data.sessions === 1 ? "" : "s"}`);
  }
  if (data.tasksDone > 0) {
    subParts.push(`${data.tasksDone} task${data.tasksDone === 1 ? "" : "s"} shipped`);
  }
  const line2 =
    subParts.length > 0
      ? subParts.join(" · ")
      : "Multi-agent workdesk · Local-first activity";

  ctx.fillStyle = "#9c9891";
  ctx.font = `500 23px ${fontSans}`;
  ctx.fillText(line2, 64, 242);

  // 4. Stacked Model / Harness Material Bar
  const barX = 64;
  const barY = 300;
  const barW = CARD_W - 128;
  const barH = 66;
  const segGap = 6;

  if (data.slices.length > 0) {
    const totalGaps = segGap * Math.max(0, data.slices.length - 1);
    let cursorX = barX;
    for (const slice of data.slices) {
      const segW = Math.max(10, ((barW - totalGaps) * slice.percent) / 100);
      drawRoundRect(ctx, cursorX, barY, segW, barH, 10);
      ctx.fillStyle = slice.color;
      ctx.fill();

      // Tactile top-edge sheen so segments read like inlaid studio materials
      ctx.save();
      drawRoundRect(ctx, cursorX, barY, segW, barH, 10);
      ctx.clip();
      const bevel = ctx.createLinearGradient(0, barY, 0, barY + barH);
      bevel.addColorStop(0, "rgba(255, 250, 240, 0.16)");
      bevel.addColorStop(0.25, "rgba(255, 250, 240, 0)");
      bevel.addColorStop(1, "rgba(0, 0, 0, 0.14)");
      ctx.fillStyle = bevel;
      ctx.fillRect(cursorX, barY, segW, barH);
      ctx.restore();

      cursorX += segW + segGap;
    }

    // Legend row beneath bar
    let legX = barX;
    const legY = barY + barH + 34;
    ctx.textBaseline = "middle";
    for (const slice of data.slices) {
      ctx.beginPath();
      ctx.arc(legX + 6, legY, 5.5, 0, Math.PI * 2);
      ctx.fillStyle = slice.color;
      ctx.fill();

      ctx.fillStyle = "#e4e2df";
      ctx.font = `600 17.5px ${fontMono}`;
      const pctText = `${slice.percent}%`;
      ctx.fillText(pctText, legX + 19, legY);
      const pctW = ctx.measureText(pctText).width;

      ctx.fillStyle = "#918e89";
      ctx.font = `500 17.5px ${fontSans}`;
      const nameText = ` ${slice.label}`;
      ctx.fillText(nameText, legX + 19 + pctW, legY);
      const nameW = ctx.measureText(nameText).width;

      legX += 19 + pctW + nameW + 30;
      if (legX > CARD_W - 160) break;
    }
  } else {
    drawRoundRect(ctx, barX, barY, barW, barH, 10);
    ctx.fillStyle = "rgba(228, 226, 223, 0.05)";
    ctx.fill();
    ctx.strokeStyle = "rgba(228, 226, 223, 0.09)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = "#7a7773";
    ctx.font = `500 18px ${fontSans}`;
    ctx.textBaseline = "middle";
    ctx.fillText("Start an agent session to populate your model mix", barX + 24, barY + barH / 2);
  }

  // Warm hairline divider
  ctx.strokeStyle = "rgba(228, 226, 223, 0.09)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(64, 456);
  ctx.lineTo(CARD_W - 64, 456);
  ctx.stroke();

  // 5. Bottom Stats Strip + 7-Day Brass Pulse
  const stats: Array<{ label: string; value: string; width: number }> = [
    { label: "SESSIONS", value: String(data.sessions), width: 124 },
    { label: "TASKS SHIPPED", value: String(data.tasksDone), width: 152 },
    { label: "AGENT TIME", value: formatAgentDuration(data.agentMs), width: 186 },
    { label: "PEAK PARALLEL", value: data.peakAgents > 0 ? `${data.peakAgents}×` : "—", width: 154 },
    { label: "TOKENS", value: fmtTokens(data.tokens), width: 158 },
  ];

  let statX = 64;
  for (const st of stats) {
    ctx.fillStyle = "#7a7773";
    ctx.font = `600 11.5px ${fontMono}`;
    ctx.textBaseline = "alphabetic";
    ctx.fillText(st.label, statX, 504);

    ctx.fillStyle = "#edeae4";
    ctx.font = `700 28px ${fontMono}`;
    ctx.fillText(st.value, statX, 544);

    statX += st.width;
  }

  // Right side: 7-day Builder Momentum dot bar in burnished brass + weekday initials
  const dots = data.dailyDots.slice(-7);
  const dotSize = 24;
  const dotGap = 8;
  const dotsTotalW = dots.length * dotSize + Math.max(0, dots.length - 1) * dotGap;
  const dotsStartX = CARD_W - 64 - dotsTotalW;

  ctx.fillStyle = "#7a7773";
  ctx.font = `600 11.5px ${fontMono}`;
  ctx.textAlign = "right";
  ctx.fillText("7-DAY PULSE", CARD_W - 64, 504);
  ctx.textAlign = "left";

  dots.forEach((dot, idx) => {
    const dx = dotsStartX + idx * (dotSize + dotGap);
    const dy = 518;
    drawRoundRect(ctx, dx, dy, dotSize, dotSize, 6);
    ctx.fillStyle = DOT_FILLS[dot.level] ?? DOT_FILLS[0];
    ctx.fill();
    if (dot.level === 4) {
      ctx.strokeStyle = "rgba(255, 245, 215, 0.35)";
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // Tiny weekday tick below each dot
    const initial = weekdayInitial(dot.date);
    if (initial) {
      ctx.fillStyle = "#6c6965";
      ctx.font = `500 10px ${fontMono}`;
      ctx.textAlign = "center";
      ctx.fillText(initial, dx + dotSize / 2, dy + dotSize + 15);
      ctx.textAlign = "left";
    }
  });

  // Footer
  ctx.fillStyle = "#7a7773";
  ctx.font = `500 13.5px ${fontMono}`;
  ctx.textBaseline = "alphabetic";
  ctx.fillText(
    `${data.streaks.activeDays} active days · Best streak ${data.streaks.longest}d · Local-first, zero prompts shared`,
    64,
    622,
  );

  ctx.textAlign = "right";
  ctx.fillStyle = "#918e89";
  ctx.fillText("Feynest Workdesk", CARD_W - 64, 622);

  ctx.restore();
}

export function WeekShareCardPanel({ onDone }: { onDone?: () => void }) {
  const [data, setData] = useState<WeekShareCardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [markImg, setMarkImg] = useState<HTMLImageElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const notify = useNotificationStore((s) => s.notify);

  useEffect(() => {
    const img = new Image();
    img.onload = () => setMarkImg(img);
    img.src = feynestMarkUrl;
  }, []);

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

  useEffect(() => {
    if (!data || !previewCanvasRef.current) return;
    renderCardToCanvas(previewCanvasRef.current, data, 1, markImg);
  }, [data, markImg]);

  const toRetinaBlob = useCallback(async (): Promise<Blob | null> => {
    if (!data) return null;
    const offscreen = document.createElement("canvas");
    renderCardToCanvas(offscreen, data, EXPORT_SCALE, markImg);
    return await new Promise((resolve) => offscreen.toBlob(resolve, "image/png"));
  }, [data, markImg]);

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
      a.download = `feynest-week-${data.endDate}.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      notify("info", `Saved feynest-week-${data.endDate}.png`);
      onDone?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="relative w-full aspect-[16/9] rounded-[12px] overflow-hidden border border-[var(--border)] bg-[#141312]">
        {loading && !data ? (
          <div className="flex h-full items-center justify-center gap-2 text-[12px] text-[var(--text-muted)]">
            <RefreshCw size={13} className="animate-spin" />
            <span>Rendering your 7-day builder card…</span>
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
        <div className="rounded border border-[var(--red)] bg-[color-mix(in_srgb,var(--red)_10%,transparent)] px-3 py-2 text-[11px] text-[var(--red)]">
          {error}
        </div>
      )}

      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          disabled={loading || saving || !data}
          onClick={() => void handleCopyPng()}
          className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-hover)] hover:text-[var(--text-primary)] disabled:opacity-50 cursor-pointer"
        >
          {copied ? <Check size={13} /> : <Copy size={13} />}
          <span>{copied ? "Copied PNG" : "Copy image"}</span>
        </button>
        <button
          type="button"
          disabled={loading || saving || !data}
          onClick={() => void handleSavePng()}
          className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--accent-foreground)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
        >
          <Download size={13} />
          <span>{saving ? "Saving…" : "Save PNG"}</span>
        </button>
      </div>
    </div>
  );
}

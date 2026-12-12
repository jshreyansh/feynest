import React, { useEffect, useMemo, useRef } from "react";
import claudeIcon from "../assets/dock-icons/terminal-claude.png";
import codexIcon from "../assets/dock-icons/codex.png";
import antigravityIcon from "../assets/dock-icons/antigravity.png";
import opencodeIcon from "../assets/dock-icons/opencode.png";
import kimiIcon from "../assets/dock-icons/kimi.png";
import shellIcon from "../assets/dock-icons/terminal-shell.png";
import browserIcon from "../assets/dock-icons/browser.png";
import taskIcon from "../assets/dock-icons/task.svg";
import { renderChatMarkdown } from "../utils/markdownClass";
import { orbitAt, orbitStill, type OrbitFrame } from "../components/agentOrbitModel";

export const DOCK_ART = {
  claude: claudeIcon,
  codex: codexIcon,
  antigravity: antigravityIcon,
  opencode: opencodeIcon,
  kimi: kimiIcon,
  shell: shellIcon,
  browser: browserIcon,
  task: taskIcon,
} as const;

/** Resolves any built-in harness, profile, ACP, or custom CLI id to its official Feynest artwork. */
export function resolveHarnessIcon(harness: string | undefined | null): string {
  const key = (harness ?? "").toLowerCase();
  if (key.includes("claude")) return claudeIcon;
  if (key.includes("codex") || key.includes("openai")) return codexIcon;
  if (key.includes("antigravity") || key.includes("gemini")) return antigravityIcon;
  if (key.includes("opencode")) return opencodeIcon;
  if (key.includes("kimi")) return kimiIcon;
  return shellIcon;
}

/** Subtle warm brand tint behind the squircle shell for each harness. */
export function harnessAccentColor(harness: string | undefined | null): string {
  const key = (harness ?? "").toLowerCase();
  if (key.includes("claude")) return "rgba(217, 119, 87, 0.16)";
  if (key.includes("codex") || key.includes("openai")) return "rgba(108, 196, 176, 0.14)";
  if (key.includes("antigravity") || key.includes("gemini")) return "rgba(155, 122, 216, 0.16)";
  if (key.includes("opencode")) return "rgba(91, 191, 173, 0.15)";
  return "rgba(235, 232, 226, 0.08)";
}

/** Feynest squircle emblem wrapping official agent/browser/task artwork. */
export const BrandBadge: React.FC<{
  src: string;
  size?: number;
  tint?: string;
  alt?: string;
  live?: boolean;
  urgent?: boolean;
}> = ({ src, size = 28, tint, alt = "", live = false, urgent = false }) => {
  const imgSize = Math.round(size * 0.68);
  return (
    <span
      className={`n-brand-shell ${live ? "n-brand-shell--live" : ""} ${urgent ? "n-brand-shell--urgent" : ""}`}
      style={{
        width: size,
        height: size,
        background: tint ?? "rgba(235, 232, 226, 0.07)",
      }}
    >
      <img
        src={src}
        alt={alt}
        width={imgSize}
        height={imgSize}
        className="n-brand-img"
        draggable={false}
      />
    </span>
  );
};

/** Feynest's signature manager crown mark (matches src/toolbar/railIcons.tsx). */
export const IconCrown: React.FC<{ size?: number; className?: string }> = ({
  size = 12,
  className,
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="currentColor"
    aria-hidden="true"
    className={className}
  >
    <path d="M4.2 17.6 3 8.8l5.3 3.6L12 6.2l3.7 6.2 5.3-3.6-1.2 8.8H4.2z" />
  </svg>
);

export const IconFolder: React.FC<{ size?: number }> = ({ size = 11 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.4"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M2 4.2A1.2 1.2 0 0 1 3.2 3h3l1.3 1.4h5.3A1.2 1.2 0 0 1 14 5.6v6.2A1.2 1.2 0 0 1 12.8 13H3.2A1.2 1.2 0 0 1 2 11.8V4.2Z" />
  </svg>
);

export const IconGauge: React.FC<{ size?: number }> = ({ size = 12 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.45"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M3.2 11.8a5.6 5.6 0 1 1 9.6 0" />
    <path d="M8 8.5 11 5.5" />
    <circle cx="8" cy="8.5" r="1" fill="currentColor" />
  </svg>
);

export const IconSendArrow: React.FC<{ size?: number }> = ({ size = 13 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.9"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M8 12.5V3.5" />
    <path d="M4.2 7.3 8 3.5l3.8 3.8" />
  </svg>
);

export const IconOpenExternal: React.FC<{ size?: number }> = ({ size = 12 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M5.5 4.5h6v6" />
    <path d="M11.5 4.5 4.5 11.5" />
  </svg>
);

export const IconChatBubble: React.FC<{ size?: number }> = ({ size = 12 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M2.5 3.8a1.3 1.3 0 0 1 1.3-1.3h8.4a1.3 1.3 0 0 1 1.3 1.3v5.9a1.3 1.3 0 0 1-1.3 1.3H6.3L3.2 13.5V11h-.4a1.3 1.3 0 0 1-1.3-1.3V3.8Z" />
  </svg>
);

export const IconClose: React.FC<{ size?: number }> = ({ size = 12 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    aria-hidden="true"
  >
    <path d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6" />
  </svg>
);

export const IconBack: React.FC<{ size?: number }> = ({ size = 13 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M10 3.5 5.5 8 10 12.5" />
  </svg>
);

export const IconRefresh: React.FC<{ size?: number }> = ({ size = 12 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M13 8a5 5 0 1 1-1.3-3.4L13 6" />
    <path d="M13 2.8V6H9.8" />
  </svg>
);

export const IconChevron: React.FC<{ open?: boolean; size?: number }> = ({
  open = false,
  size = 10,
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    style={{
      transform: open ? "rotate(90deg)" : "rotate(0deg)",
      transition: "transform 150ms ease",
      flexShrink: 0,
    }}
  >
    <path d="M6 4l4 4-4 4" />
  </svg>
);

export const IconShield: React.FC<{ size?: number }> = ({ size = 12 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.45"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M8 2 13 4.2v3.3c0 3-2.2 5-5 5.8-2.8-.8-5-2.8-5-5.8V4.2L8 2Z" />
  </svg>
);

const NOTCH_ORBIT_FPS = 20;

/**
 * Feynest's native 3-tile orbit animation (`agentOrbitModel`), rendered either
 * around an agent logo (`icon`) or standalone without a center logo.
 */
export const NotchOrbit: React.FC<{
  icon?: string | null;
  size?: number;
  still?: boolean;
  color?: string;
}> = ({ icon = null, size = 18, still = false, color = "var(--n-text)" }) => {
  const backRef = useRef<SVGGElement>(null);
  const frontRef = useRef<SVGGElement>(null);
  const centerRef = useRef<SVGGElement>(null);
  const coreRef = useRef<SVGRectElement>(null);

  useEffect(() => {
    const rects = [0, 1, 2].map(() => {
      const r = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      r.setAttribute("fill", "currentColor");
      return r;
    });

    const draw = (f: OrbitFrame) => {
      f.tiles.forEach((s, i) => {
        const rect = rects[i];
        const layer = s.front ? frontRef.current : backRef.current;
        if (!rect || !layer) return;
        if (rect.parentNode !== layer) layer.appendChild(rect);
        const h = s.size / 2;
        rect.setAttribute("x", (s.x - h).toFixed(2));
        rect.setAttribute("y", (s.y - h).toFixed(2));
        rect.setAttribute("width", s.size.toFixed(2));
        rect.setAttribute("height", s.size.toFixed(2));
        rect.setAttribute("rx", (s.size * 0.3).toFixed(2));
        rect.setAttribute(
          "transform",
          `rotate(${s.rotate.toFixed(1)} ${s.x.toFixed(2)} ${s.y.toFixed(2)})`,
        );
        rect.setAttribute("fill-opacity", s.light.toFixed(2));
      });
      centerRef.current?.setAttribute(
        "transform",
        `translate(12 12) scale(${f.icon.toFixed(3)}) translate(-12 -12)`,
      );
      if (coreRef.current) {
        const mergeBoost = Math.min(1, Math.max(0, (f.icon - 1) * 5));
        const coreSize = 2.2 + mergeBoost * 2.4;
        const half = coreSize / 2;
        coreRef.current.setAttribute("x", (12 - half).toFixed(2));
        coreRef.current.setAttribute("y", (12 - half).toFixed(2));
        coreRef.current.setAttribute("width", coreSize.toFixed(2));
        coreRef.current.setAttribute("height", coreSize.toFixed(2));
        coreRef.current.setAttribute("rx", (coreSize * 0.32).toFixed(2));
        coreRef.current.setAttribute(
          "fill-opacity",
          (0.28 + mergeBoost * 0.67).toFixed(2),
        );
      }
    };

    const reduce = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const remove = () => rects.forEach((r) => r.remove());
    if (still || reduce) {
      draw(orbitStill());
      return remove;
    }

    const start = performance.now();
    let frame = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let visible = true;

    const tick = (now: number) => {
      frame = 0;
      draw(orbitAt((now - start) / 1000));
      schedule();
    };
    const schedule = () => {
      if (!visible || timer !== undefined || frame) return;
      timer = setTimeout(() => {
        timer = undefined;
        if (visible) frame = requestAnimationFrame(tick);
      }, 1000 / NOTCH_ORBIT_FPS);
    };

    const host = (backRef.current ?? frontRef.current)?.ownerSVGElement;
    const seen =
      host && typeof IntersectionObserver === "function"
        ? new IntersectionObserver((entries) => {
            visible = entries.some((e) => e.isIntersecting);
            schedule();
          })
        : null;
    if (host && seen) seen.observe(host);
    frame = requestAnimationFrame(tick);
    return () => {
      seen?.disconnect();
      if (timer !== undefined) clearTimeout(timer);
      cancelAnimationFrame(frame);
      remove();
    };
  }, [still]);

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      className="notch-orbit"
      style={{ color }}
    >
      <g ref={backRef} />
      <g ref={centerRef}>
        {icon ? (
          <image
            href={icon}
            x="5.5"
            y="5.5"
            width="13"
            height="13"
            preserveAspectRatio="xMidYMid meet"
          />
        ) : (
          <rect ref={coreRef} x="10.9" y="10.9" width="2.2" height="2.2" rx="0.7" fill="currentColor" fillOpacity="0.28" />
        )}
      </g>
      <g ref={frontRef} />
    </svg>
  );
};

/** Converts raw MCP / harness tool names (`mcp__feynest__list_tasks`) into clean human labels. */
export function humanizeToolName(raw: string | undefined): string {
  if (!raw) return "Tool";
  const cleaned = raw
    .replace(/^mcp__feynest__/i, "")
    .replace(/^mcp__[a-z0-9_-]+__/i, "")
    .trim();

  const MAP: Record<string, string> = {
    list_tasks: "Listed tasks",
    get_task: "Read task",
    create_task: "Created task",
    finish_task: "Finished task",
    list_nodes: "Inspected workdesk",
    get_node_state: "Checked node",
    read_canvas: "Read canvas",
    draw: "Drew on canvas",
    focus_node: "Focused canvas",
    present_tour: "Presented tour",
    arrange_nodes: "Arranged canvas",
    group_in_section: "Grouped section",
    browser_navigate: "Navigated browser",
    browser_snapshot: "Read page",
    browser_click: "Clicked page",
    browser_screenshot: "Captured browser",
    recall: "Recalled memory",
    remember: "Saved memory",
    bash: "Ran shell command",
    run_command: "Ran command",
    read: "Read file",
    read_file: "Read file",
    edit: "Edited file",
    edit_file: "Edited file",
    write: "Wrote file",
    write_file: "Wrote file",
    grep: "Searched code",
    glob: "Listed files",
  };

  const lower = cleaned.toLowerCase();
  if (MAP[lower]) return MAP[lower];
  return cleaned
    .replace(/[_-]+/g, " ")
    .replace(/^\w/, (c) => c.toUpperCase());
}

/** Strips markdown formatting (`**bold**`, `` `code` ``, headings) for clean single-line status previews. */
export function stripMarkdownInline(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " [code] ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/`/g, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^#+\s*/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Sanitized rich Markdown renderer matching Feynest's own ChatThread typography. */
export const NotchMarkdown: React.FC<{ text: string }> = ({ text }) => {
  const html = useMemo(() => renderChatMarkdown(text), [text]);
  return (
    <div
      className="n-md"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
};

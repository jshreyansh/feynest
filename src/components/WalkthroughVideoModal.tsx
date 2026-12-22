import { useEffect, useState } from "react";
import { ExternalLink, Play, X } from "lucide-react";
import { useOnboardingStore } from "../stores/onboardingStore";
import { formatShortcut, useShortcutStore } from "../stores/shortcutStore";
import { Button } from "./ui/parts";

/**
 * Optional 60-second walkthrough video modal (Blueprint v10, P1.2).
 * Streams/lazy-loads from feynest.si so 0 MB is added to the .dmg bundle,
 * with a clean monochrome chapter overview if offline or video not yet published.
 */

const WALKTHROUGH_VIDEO_URL =
  "https://www.feynest.si/media/feynest-walkthrough-60s.mp4";
const WALKTHROUGH_DOCS_URL = "https://www.feynest.si";

function chapters(gridKeys: string) {
  return [
    { time: "0:00", title: "Pick a folder and a Manager", desc: "Claude Code, Codex, Antigravity, OpenCode, or any ACP agent." },
    { time: "0:15", title: "The canvas and its tools", desc: "Select (V), Hand (H), sticky notes (N), sections (S), arrows (A), pen (P)." },
    { time: "0:32", title: "Wire tiles together", desc: "Drag between agents, browsers and notes so work hands off on its own." },
    { time: "0:46", title: "Grid, Tasks, Artifacts and Hub", desc: `Switch to tabbed Grid (${gridKeys}) or jump between workdesks from Hub.` },
  ];
}

export function WalkthroughVideoModal() {
  const open = useOnboardingStore((s) => s.walkthroughOpen);
  const close = useOnboardingStore((s) => s.closeWalkthrough);
  const startTour = useOnboardingStore((s) => s.startTour);
  const [videoError, setVideoError] = useState(false);
  const isMac = (window.feynest?.app.platform ?? "darwin") === "darwin";
  const gridLabel = formatShortcut(useShortcutStore((s) => s.shortcuts.toggleWorkdeskView), isMac);
  const gridKeys = isMac ? gridLabel.replace(/ /g, "") : gridLabel.replace(/ /g, "+");

  useEffect(() => {
    if (!open) return;
    setVideoError(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // Capture phase + stop: Esc closes only this video, never the
        // spotlight tour waiting underneath it.
        e.preventDefault();
        e.stopImmediatePropagation();
        close();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, close]);

  if (!open) return null;

  return (
    <div
      className="tc-onboarding fixed inset-0 z-[var(--z-modal)] grid place-items-center p-8"
      role="dialog"
      aria-modal="true"
      aria-label="Feynest 60-second walkthrough"
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="tc-onboarding-scrim" onClick={close} />
      <div className="tc-walkthrough-card">
        <div className="tc-walkthrough-head">
          <div>
            <h2 className="tc-walkthrough-title">Feynest in 60 seconds</h2>
            <p className="tc-walkthrough-sub">
              Setup, the canvas, wiring and Grid, in four short chapters.
            </p>
          </div>
          <button
            type="button"
            className="tc-tour-close"
            onClick={close}
            aria-label="Close walkthrough"
          >
            <X size={15} />
          </button>
        </div>

        <div className="tc-walkthrough-stage">
          {!videoError ? (
            <video
              className="tc-walkthrough-video"
              src={WALKTHROUGH_VIDEO_URL}
              controls
              playsInline
              preload="metadata"
              onError={() => setVideoError(true)}
            />
          ) : (
            <div className="tc-walkthrough-fallback">
              <div className="tc-walkthrough-fallback-icon">
                <Play size={20} />
              </div>
              <div className="tc-walkthrough-fallback-title">
                The video can’t load right now
              </div>
              <p className="tc-walkthrough-fallback-desc">
                Take the interactive tour inside Feynest instead, or read the guides on feynest.si.
              </p>
              <div className="tc-walkthrough-fallback-acts">
                <Button
                  tone="primary"
                  size="md"
                  onClick={() => {
                    close();
                    startTour(0);
                  }}
                >
                  Take the tour
                </Button>
                <Button
                  tone="neutral"
                  size="md"
                  leading={<ExternalLink size={13} />}
                  onClick={() => window.open(WALKTHROUGH_DOCS_URL, "_blank", "noopener")}
                >
                  Open feynest.si
                </Button>
              </div>
            </div>
          )}
        </div>

        <div className="tc-walkthrough-chapters">
          {chapters(gridKeys).map((ch) => (
            <div key={ch.time} className="tc-walkthrough-chapter">
              <span className="tc-walkthrough-time">{ch.time}</span>
              <div className="tc-walkthrough-ch-copy">
                <span className="tc-walkthrough-ch-title">{ch.title}</span>
                <span className="tc-walkthrough-ch-desc">{ch.desc}</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

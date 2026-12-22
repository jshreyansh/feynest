import { useEffect, useState, type ReactNode } from "react";
import { useT } from "../i18n/useT";
import { TITLE_STRIP_CSS } from "../toolbar/titleStripHeight";
import {
  useCanvasStore,
} from "../stores/canvasStore";
import {
  getLeftPanelInset,
  getRightPanelInset,
} from "../canvas/viewportBounds";
import { useProjectStore } from "../stores/projectStore";
import { usePreferencesStore } from "../stores/preferencesStore";
import { MULTI_FOLDER_CUE_HINT_ID, useOnboardingStore } from "../stores/onboardingStore";
import { promptAndAddProjectToScene } from "../canvas/sceneCommands";
import { openAllTasks } from "../actions/openSession";
import { useTasks } from "../tasks/taskStore";
import { useCanvasPageStore } from "../stores/canvasPageStore";
import { useSearchStore } from "../stores/searchStore";
import { useDockStore } from "../stores/dockStore";
import { useStatusDigestStore } from "../stores/statusDigestStore";
import { useSnapshotHistoryStore } from "../stores/snapshotHistoryStore";
import { useHubStore } from "../stores/hubStore";
import { getRecentActivity } from "../terminal/terminalActivityTracker";

/**
 * Quiet capability discovery — one chip at a time, top-center of the
 * canvas, in the negative space. Each cue declares the conditions under
 * which it should appear; the renderer picks the highest-priority active
 * cue and fades it in. Acting on the cue (or dismissing it) writes a flag
 * to `seenHints`, after which the same cue never reappears for this user.
 *
 * Tone goals:
 *  - Default state is barely there. Hover lifts contrast a notch.
 *  - One cue at a time. Two coincident cues never stack.
 *  - The cue itself is the action. No "learn more" indirection.
 */

interface CueViewModel {
  id: string;
  // Higher wins when multiple cues qualify in the same render. Numbers
  // are spaced so new cues can slot between existing ones without a
  // global renumber.
  priority: number;
  message: ReactNode;
  action: { label: string; onClick: () => void };
}

function useTotalTerminalCount(): number {
  return useProjectStore((s) =>
    s.projects.reduce(
      (sum, p) =>
        sum + p.worktrees.reduce((s2, w) => s2 + w.terminals.length, 0),
      0,
    ),
  );
}

// zustand v5 useStore has no equality argument — a selector that returns a
// new object every call trips useSyncExternalStore's tearing detection and
// loops until React's update-depth limit. Read each field with its own
// primitive selector so subscribers compare by value, then assemble the
// view-model afterwards (cheap, not subscribed).
function useFocusedProjectSnapshot():
  | { id: string; path: string; terminalCount: number }
  | null {
  const focusedId = useProjectStore((s) => s.focusedProjectId);
  const path = useProjectStore((s) => {
    if (!s.focusedProjectId) return null;
    return s.projects.find((p) => p.id === s.focusedProjectId)?.path ?? null;
  });
  const terminalCount = useProjectStore((s) => {
    if (!s.focusedProjectId) return 0;
    const p = s.projects.find((pr) => pr.id === s.focusedProjectId);
    return p?.worktrees.reduce((sum, w) => sum + w.terminals.length, 0) ?? 0;
  });
  if (!focusedId || !path) return null;
  return { id: focusedId, path, terminalCount };
}

const CUE_ID_SEARCH = "discover-search";
const CUE_ID_PINNING = "discover-pinning";
const CUE_ID_PALETTE = "discover-palette";
const CUE_ID_PAN_RECENT = "discover-pan-recent";
const CUE_ID_DIGEST = "discover-digest";
const CUE_ID_HUB = "discover-hub";
const CUE_ID_SNAPSHOT = "discover-snapshot-history";

// Trigger thresholds. Tuned to match each capability's true sweet-spot —
// the moment when the cue would actually save the user a step rather
// than nag them with something they don't yet need.
const SEARCH_TRIGGER_THRESHOLD = 5;
const PINNING_TRIGGER_THRESHOLD = 3;
const PALETTE_TRIGGER_THRESHOLD = 5;
const PAN_RECENT_TRIGGER_THRESHOLD = 3;
const PAN_RECENT_SOURCES_REQUIRED = 2;
const PAN_RECENT_WINDOW_MS = 30_000;
const PAN_RECENT_POLL_MS = 5_000;
const DIGEST_TRIGGER_THRESHOLD = 5;
const DIGEST_ACTIVITY_WINDOW_MS = 5 * 60_000;
const DIGEST_POLL_MS = 15_000;
const HUB_PROJECT_THRESHOLD = 2;
const SNAPSHOT_ENTRY_THRESHOLD = 3;

// Priority bands. Higher = preempts lower when both qualify. Spacing
// leaves room to slot new cues without renumbering existing ones.
const PRIORITY_PAN_RECENT = 90;
const PRIORITY_PINNING = 80;
const PRIORITY_DIGEST = 70;
const PRIORITY_HUB = 60;
const PRIORITY_PALETTE = 50;
const PRIORITY_SEARCH = 45;
const PRIORITY_SNAPSHOT = 40;
const PRIORITY_MULTI_FOLDER = 35;

function useMultiFolderDiscoveryCue(): CueViewModel | null {
  const t = useT();
  const projectCount = useProjectStore((s) => s.projects.length);
  const firstPromptSent = useOnboardingStore((s) => s.firstPromptSent);
  const tourOpen = useOnboardingStore((s) => s.tourOpen);
  const seen = usePreferencesStore(
    (s) => s.seenHints[MULTI_FOLDER_CUE_HINT_ID] === true,
  );
  const markSeen = usePreferencesStore((s) => s.markHintSeen);

  if (seen || tourOpen || !firstPromptSent || projectCount !== 1) return null;
  return {
    id: MULTI_FOLDER_CUE_HINT_ID,
    priority: PRIORITY_MULTI_FOLDER,
    message: "Working on more than one project? Add another folder to this canvas.",
    action: {
      label: "Add folder",
      onClick: () => {
        markSeen(MULTI_FOLDER_CUE_HINT_ID);
        void promptAndAddProjectToScene(t, { notifyAdded: true });
      },
    },
  };
}

function useSearchDiscoveryCue(): CueViewModel | null {
  const t = useT();
  const totalTerminals = useTotalTerminalCount();
  const seen = usePreferencesStore((s) => s.seenHints[CUE_ID_SEARCH] === true);
  const enabled = usePreferencesStore((s) => s.globalSearchEnabled);
  const setEnabled = usePreferencesStore((s) => s.setGlobalSearchEnabled);
  const markSeen = usePreferencesStore((s) => s.markHintSeen);

  if (seen) return null;
  if (enabled) return null;
  if (totalTerminals < SEARCH_TRIGGER_THRESHOLD) return null;

  return {
    id: CUE_ID_SEARCH,
    priority: PRIORITY_SEARCH,
    message: t["discovery.search.message"](totalTerminals),
    action: {
      label: t["discovery.search.action"],
      onClick: () => {
        setEnabled(true);
        useSearchStore.getState().openSearch();
        markSeen(CUE_ID_SEARCH);
      },
    },
  };
}

function usePinningDiscoveryCue(): CueViewModel | null {
  const t = useT();
  const focused = useFocusedProjectSnapshot();
  // Retire the cue once the workdesk has a task: one proves discovery.
  const totalTasks = useTasks().length;
  const boardOpen = useCanvasPageStore((s) => s.page === "tasks");
  const seen = usePreferencesStore((s) => s.seenHints[CUE_ID_PINNING] === true);
  const markSeen = usePreferencesStore((s) => s.markHintSeen);

  if (seen) return null;
  if (!focused) return null;
  if (focused.terminalCount < PINNING_TRIGGER_THRESHOLD) return null;
  if (totalTasks > 0) return null;
  // If the board is already open, the user has discovered it — silence.
  if (boardOpen) return null;

  return {
    id: CUE_ID_PINNING,
    priority: PRIORITY_PINNING,
    message: t["discovery.pinning.message"],
    action: {
      label: t["discovery.pinning.action"],
      onClick: () => {
        openAllTasks();
        markSeen(CUE_ID_PINNING);
      },
    },
  };
}

function usePaletteDiscoveryCue(): CueViewModel | null {
  const t = useT();
  const totalTerminals = useTotalTerminalCount();
  const seen = usePreferencesStore((s) => s.seenHints[CUE_ID_PALETTE] === true);
  // hasOpenedOnce is session-only; if the user has already opened the
  // palette in this session they don't need a cue for it. After dismissal
  // or action, seenHints persists across sessions and gates re-display.
  const hasOpenedOnce = useDockStore((s) => s.trayOpenedOnce);
  const markSeen = usePreferencesStore((s) => s.markHintSeen);

  if (seen) return null;
  if (hasOpenedOnce) return null;
  if (totalTerminals < PALETTE_TRIGGER_THRESHOLD) return null;

  return {
    id: CUE_ID_PALETTE,
    priority: PRIORITY_PALETTE,
    message: t["discovery.palette.message"],
    action: {
      label: t["discovery.palette.action"],
      onClick: () => {
        useDockStore.getState().openTray();
        markSeen(CUE_ID_PALETTE);
      },
    },
  };
}

function usePanToRecentActivityCue(): CueViewModel | null {
  const t = useT();
  const totalTerminals = useTotalTerminalCount();
  const seen = usePreferencesStore(
    (s) => s.seenHints[CUE_ID_PAN_RECENT] === true,
  );
  const markSeen = usePreferencesStore((s) => s.markHintSeen);
  // terminalActivityTracker lives outside zustand on purpose (hot
  // write path), so we sample it on a low-frequency tick. Skip the
  // poll entirely when the cue can't fire.
  const [hasMultipleSources, setHasMultipleSources] = useState(false);

  const eligible = !seen && totalTerminals >= PAN_RECENT_TRIGGER_THRESHOLD;

  useEffect(() => {
    if (!eligible) {
      setHasMultipleSources(false);
      return;
    }
    const check = () => {
      const recent = getRecentActivity({
        windowMs: PAN_RECENT_WINDOW_MS,
        now: Date.now(),
      });
      setHasMultipleSources(recent.length >= PAN_RECENT_SOURCES_REQUIRED);
    };
    check();
    const handle = window.setInterval(check, PAN_RECENT_POLL_MS);
    return () => window.clearInterval(handle);
  }, [eligible]);

  if (!eligible) return null;
  if (!hasMultipleSources) return null;

  return {
    id: CUE_ID_PAN_RECENT,
    priority: PRIORITY_PAN_RECENT,
    message: t["discovery.panRecent.message"],
    action: {
      label: t["discovery.panRecent.action"],
      onClick: () => {
        // Lazy import to avoid a static cycle with the action layer.
        void import("../actions/recentActivityNavigationAction").then(
          ({ panToRecentActivity }) => {
            panToRecentActivity();
          },
        );
        markSeen(CUE_ID_PAN_RECENT);
      },
    },
  };
}

function useDigestDiscoveryCue(): CueViewModel | null {
  const t = useT();
  const totalTerminals = useTotalTerminalCount();
  const seen = usePreferencesStore(
    (s) => s.seenHints[CUE_ID_DIGEST] === true,
  );
  const open = useStatusDigestStore((s) => s.open);
  const markSeen = usePreferencesStore((s) => s.markHintSeen);

  // Only fire when there's *something* for the digest to actually show —
  // a quiet canvas with five idle terminals would be a hollow nudge.
  // Activity within the last 5 min is the cheap proxy for "the digest
  // would compute non-empty signals right now".
  const [hasRecentActivity, setHasRecentActivity] = useState(false);

  const eligible = !seen && !open && totalTerminals >= DIGEST_TRIGGER_THRESHOLD;

  useEffect(() => {
    if (!eligible) {
      setHasRecentActivity(false);
      return;
    }
    const check = () => {
      const recent = getRecentActivity({
        windowMs: DIGEST_ACTIVITY_WINDOW_MS,
        now: Date.now(),
      });
      setHasRecentActivity(recent.length > 0);
    };
    check();
    const handle = window.setInterval(check, DIGEST_POLL_MS);
    return () => window.clearInterval(handle);
  }, [eligible]);

  if (!eligible) return null;
  if (!hasRecentActivity) return null;

  return {
    id: CUE_ID_DIGEST,
    priority: PRIORITY_DIGEST,
    message: t["discovery.digest.message"],
    action: {
      label: t["discovery.digest.action"],
      onClick: () => {
        useStatusDigestStore.getState().openDigest();
        markSeen(CUE_ID_DIGEST);
      },
    },
  };
}

function useHubDiscoveryCue(): CueViewModel | null {
  const t = useT();
  const seen = usePreferencesStore((s) => s.seenHints[CUE_ID_HUB] === true);
  const open = useHubStore((s) => s.open);
  const markSeen = usePreferencesStore((s) => s.markHintSeen);
  // Hub earns its keep once the user is juggling two or more projects on
  // the canvas — that's the moment a cross-project view starts paying off.
  const projectsWithTerminals = useProjectStore(
    (s) =>
      s.projects.filter((p) =>
        p.worktrees.some((w) => w.terminals.length > 0),
      ).length,
  );

  if (seen) return null;
  if (open) return null;
  if (projectsWithTerminals < HUB_PROJECT_THRESHOLD) return null;

  return {
    id: CUE_ID_HUB,
    priority: PRIORITY_HUB,
    message: t["discovery.hub.message"],
    action: {
      label: t["discovery.hub.action"],
      onClick: () => {
        useHubStore.getState().openHub();
        markSeen(CUE_ID_HUB);
      },
    },
  };
}

function useSnapshotHistoryDiscoveryCue(): CueViewModel | null {
  const t = useT();
  const seen = usePreferencesStore(
    (s) => s.seenHints[CUE_ID_SNAPSHOT] === true,
  );
  const open = useSnapshotHistoryStore((s) => s.open);
  const entryCount = useSnapshotHistoryStore((s) => s.entries.length);
  const markSeen = usePreferencesStore((s) => s.markHintSeen);

  if (seen) return null;
  if (open) return null;
  // Snapshot autosave throttles to one every 5 min while the canvas is
  // dirty. Three entries means the user has worked through ~15 min of
  // edits — enough that "roll back" starts being a real lever.
  if (entryCount < SNAPSHOT_ENTRY_THRESHOLD) return null;

  return {
    id: CUE_ID_SNAPSHOT,
    priority: PRIORITY_SNAPSHOT,
    message: t["discovery.snapshot.message"],
    action: {
      label: t["discovery.snapshot.action"],
      onClick: () => {
        useSnapshotHistoryStore.getState().openHistory();
        markSeen(CUE_ID_SNAPSHOT);
      },
    },
  };
}

export function DiscoveryCue() {
  const t = useT();
  // Hooks run unconditionally and in stable order; each returns null
  // when its conditions aren't met. We then pick the highest-priority
  // active cue so two coincident cues never stack.
  const candidates: Array<CueViewModel | null> = [
    usePanToRecentActivityCue(),
    usePinningDiscoveryCue(),
    useDigestDiscoveryCue(),
    useHubDiscoveryCue(),
    usePaletteDiscoveryCue(),
    useSearchDiscoveryCue(),
    useSnapshotHistoryDiscoveryCue(),
    useMultiFolderDiscoveryCue(),
  ];

  let topCue: CueViewModel | null = null;
  for (const c of candidates) {
    if (!c) continue;
    if (topCue === null || c.priority > topCue.priority) topCue = c;
  }

  const rightPanelCollapsed = useCanvasStore((s) => s.rightPanelCollapsed);
  const rightPanelWidth = useCanvasStore((s) => s.rightPanelWidth);
  const markSeen = usePreferencesStore((s) => s.markHintSeen);

  if (!topCue) return null;
  const cue = topCue;

  const leftInset = getLeftPanelInset(rightPanelCollapsed, rightPanelWidth);
  const rightInset = getRightPanelInset(rightPanelCollapsed, rightPanelWidth);

  return (
    <div
      className="fixed pointer-events-none flex justify-center"
      style={{
        top: `calc(${TITLE_STRIP_CSS} + 12px)`,
        left: leftInset,
        right: rightInset,
        zIndex: 30,
      }}
    >
      <div
        key={cue.id}
        role="status"
        className="tc-enter-fade-up tc-discovery-chip pointer-events-auto group flex items-center gap-2.5 rounded-full border px-3 py-1 backdrop-blur-sm"
      >
        <span
          aria-hidden
          className="inline-block w-1 h-1 rounded-full shrink-0"
          style={{ background: "var(--accent)", opacity: 0.65 }}
        />
        <span className="tc-meta whitespace-nowrap">{cue.message}</span>
        <button
          type="button"
          onClick={cue.action.onClick}
          className="tc-eyebrow rounded px-1.5 py-0.5 transition-colors hover:bg-[color-mix(in_srgb,var(--accent)_12%,transparent)]"
          style={{
            color: "var(--accent)",
            transitionDuration: "var(--duration-instant)",
          }}
        >
          {cue.action.label}
        </button>
        <button
          type="button"
          onClick={() => markSeen(cue.id)}
          aria-label={t["discovery.dismiss"]}
          className="text-[var(--text-muted)] hover:text-[var(--text-secondary)] opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity p-0.5 -mr-1"
          style={{ transitionDuration: "var(--duration-quick)" }}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
            <path
              d="M2 2L8 8M8 2L2 8"
              stroke="currentColor"
              strokeWidth="1.2"
              strokeLinecap="round"
            />
          </svg>
        </button>
      </div>
    </div>
  );
}

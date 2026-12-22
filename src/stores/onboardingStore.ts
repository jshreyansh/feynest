import { create } from "zustand";
import { usePreferencesStore } from "./preferencesStore";

export type OnboardingFolderKind = "starter" | "code" | "general";

export interface PendingStarterContext {
  projectId: string;
  folderPath: string;
  folderName: string;
  kind: OnboardingFolderKind;
}

export const SPOTLIGHT_TOUR_HINT_ID = "spotlight-tour-v1";
export const MULTI_FOLDER_CUE_HINT_ID = "discover-multi-folder";

export const SPOTLIGHT_TOUR_STEP_COUNT = 9;

interface OnboardingStore {
  /** Force-open the setup modal on demand (e.g. Command Palette / QA preview). */
  modalReplayOpen: boolean;
  openModalReplay: () => void;
  closeModalReplay: () => void;

  /** 9-stop lightly interactive Spotlight Tour. */
  tourOpen: boolean;
  tourStep: number;
  startTour: (step?: number) => void;
  setTourStep: (step: number) => void;
  closeTour: (options?: { markSeen?: boolean; focusComposer?: boolean }) => void;

  /** Optional 60s streamed walkthrough video modal. */
  walkthroughOpen: boolean;
  openWalkthrough: () => void;
  closeWalkthrough: () => void;

  /** Folder-aware Magic First Prompts shown in fresh Manager Chat before first user message. */
  starterContext: PendingStarterContext | null;
  setStarterContext: (ctx: PendingStarterContext | null) => void;

  /** Set true once the user sends their first real prompt in this session (unlocks P2 multi-folder cue). */
  firstPromptSent: boolean;
  markFirstPromptSent: () => void;
}

export function focusManagerComposerInput(): void {
  window.setTimeout(() => {
    const el = document.querySelector<HTMLTextAreaElement>(
      "[data-manager-composer] textarea, .tc-composer textarea",
    );
    el?.focus();
  }, 60);
}

export const useOnboardingStore = create<OnboardingStore>((set) => ({
  modalReplayOpen: false,
  openModalReplay: () => set({ modalReplayOpen: true, tourOpen: false }),
  closeModalReplay: () => set({ modalReplayOpen: false }),

  tourOpen: false,
  tourStep: 0,
  startTour: (step = 0) =>
    set({
      tourOpen: true,
      tourStep: Math.max(0, Math.min(SPOTLIGHT_TOUR_STEP_COUNT - 1, step)),
      walkthroughOpen: false,
    }),
  setTourStep: (step) =>
    set({
      tourStep: Math.max(0, Math.min(SPOTLIGHT_TOUR_STEP_COUNT - 1, step)),
    }),
  closeTour: (options) => {
    if (options?.markSeen !== false) {
      usePreferencesStore.getState().markHintSeen(SPOTLIGHT_TOUR_HINT_ID);
    }
    set({ tourOpen: false });
    if (options?.focusComposer) {
      focusManagerComposerInput();
    }
  },

  walkthroughOpen: false,
  openWalkthrough: () => set({ walkthroughOpen: true }),
  closeWalkthrough: () => set({ walkthroughOpen: false }),

  starterContext: null,
  setStarterContext: (starterContext) => set({ starterContext }),

  firstPromptSent: false,
  markFirstPromptSent: () => {
    const state = useOnboardingStore.getState();
    if (state.tourOpen) {
      usePreferencesStore.getState().markHintSeen(SPOTLIGHT_TOUR_HINT_ID);
    }
    set({ firstPromptSent: true, tourOpen: false, starterContext: null });
  },
}));

/**
 * Folder-aware Magic First Prompts tailored automatically from Step 2 folder
 * classification — zero upfront persona quiz required.
 */
export function starterPromptsForKind(
  kind: OnboardingFolderKind,
  folderName: string,
): readonly string[] {
  if (kind === "starter") {
    return [
      "Summarize product-brief.md and create 2 starter tasks on my board",
      "Turn notes.md into a clean visual plan artifact I can review",
      "Explain what's in Feynest Starter and suggest where to begin",
    ];
  }
  if (kind === "code") {
    return [
      `Map ${folderName}'s architecture and key entry points in a quick summary`,
      "Check open TODOs or recent changes and add the top 2 as tasks",
      "Explain how setup, build, and tests work here in 5 concise bullets",
    ];
  }
  return [
    `Inspect the files in ${folderName} and give me a crisp overview`,
    "Turn what's in this folder into an organized plan note and 2 next-step tasks",
    "Help me outline the next milestone based on the files here",
  ];
}

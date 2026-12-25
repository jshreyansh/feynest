export type BeatKey = "workdesk" | "chat" | "chief" | "decide" | "devices" | "connect";

export interface OnboardingBeat {
  key: BeatKey;
  kicker: string;
  title: string;
  /** Rendered quieter right after `title`. */
  titleMore: string;
  body: string;
}

/**
 * The six stops. Each headline and each body is written to fit two lines on a
 * 375-point screen: the copy never scrolls.
 */
export const BEATS: readonly OnboardingBeat[] = [
  {
    key: "workdesk",
    kicker: "WORKDESKS",
    title: "Every agent,",
    titleMore: " on one workdesk.",
    body: "Claude, Codex and Antigravity run on your Mac. See what each one is doing from here.",
  },
  {
    key: "chat",
    kicker: "LIVE CHAT",
    title: "Watch them work.",
    titleMore: " Steer from your pocket.",
    body: "Every reply, test run and worker streams in live. Send a message to change course.",
  },
  {
    key: "chief",
    kicker: "CHIEF OF STAFF",
    title: "Just talk.",
    titleMore: " Or let them call you.",
    body: "Rings your iPhone when an agent needs you — or talk anytime on Watch and Glasses.",
  },
  {
    key: "decide",
    kicker: "YOU DECIDE",
    title: "They ask.",
    titleMore: " You unblock in one tap.",
    body: "Answer a question, or confirm a risky step with Face ID. Try it on the card above.",
  },
  {
    key: "devices",
    kicker: "MACHINES & DEVICES",
    title: "Every machine.",
    titleMore: " Every screen you wear.",
    body: "Link Personal, Work, and Cloud VMs. Reach them on iPhone, Watch, and Glasses.",
  },
  {
    key: "connect",
    kicker: "CONNECT",
    title: "Pair in one scan.",
    titleMore: " No account, ever.",
    body: "On your Mac, open Feynest → Settings → Phone, then scan the code it shows.",
  },
];

export const BEAT_COUNT = BEATS.length;
export const LAST_BEAT = BEAT_COUNT - 1;

/** The Live Tour with a Mac already paired: everything but Connect. */
export const TOUR_BEATS: readonly OnboardingBeat[] = BEATS.filter((beat) => beat.key !== "connect");

/** The stops to show. Only a tour with a Mac paired leaves out Connect. */
export function storyBeats(existingCount: number, tour = false): readonly OnboardingBeat[] {
  return tour && existingCount > 0 ? TOUR_BEATS : BEATS;
}

export const CONNECT_EXISTING_COPY: OnboardingBeat = {
  key: "connect",
  kicker: "ADD A MAC",
  title: "Pair another Mac.",
  titleMore: " Your others stay connected.",
  body: "On the other Mac, open Feynest → Settings → Phone, then scan the code it shows.",
};

/** Direct-to-Connect for already-paired users adding a second Mac; from the start for fresh installs and the Live Tour. */
export function initialOnboardingPage(existingCount: number, tour = false): number {
  return existingCount > 0 && !tour ? LAST_BEAT : 0;
}

/** The nearest real stop to any number, however far past an end. */
export function clampStop(index: number, last: number = LAST_BEAT): number {
  return Math.max(0, Math.min(last, Math.round(index)));
}

export type DemoPlan = "Pro" | "Free";

/** The demo task that runs through the Chief of Staff and You Decide stops. */
export interface Demo {
  choice: DemoPlan | null;
  approved: boolean;
}

export const DEMO_START: Demo = { choice: null, approved: false };

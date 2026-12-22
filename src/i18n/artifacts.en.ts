import type { KindGroup } from "../../shared/artifacts";

const s = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What a Design Board comment says when it reaches the chat. */
export interface BoardNote {
  title: string;
  dir: string;
  /** Set when an older version was on screen. */
  version?: number;
  artboard: string;
  file: string;
  x: number;
  y: number;
  tweaks?: string;
  comment: string;
}

/** Artifacts' words: the page, the tile and the full view (docs/architecture/artifacts.md). */
export const artifactWords = {
  title: "Artifacts",
  navRow: "Artifacts",
  railLabel: "Artifacts",
  count: (n: number) => s(n, "artifact", "artifacts"),
  places: "Places",
  all: "All",
  allSub: "Every folder on this workdesk",
  folders: "Folders",
  elsewhere: "Elsewhere",
  none: "Not in a folder",
  noneSub: "Made outside this workdesk's folders",
  placesHint: "Each folder keeps its own artifacts/ folder. Anything made outside Feynest (another agent, a git pull) shows up here too.",
  kinds: {
    all: "All kinds",
    boards: "Design boards",
    pages: "Pages & apps",
    docs: "Docs",
    charts: "Charts & diagrams",
    slides: "Slides",
    media: "Media",
    "3d": "3D",
  } satisfies Record<KindGroup | "all", string>,
  kindBadge: (kind: string) => kind.toUpperCase(),
  search: "Search artifacts…",
  sort: "Sort",
  sorts: { recent: "Recent", name: "Name", size: "Size" },
  open: "Open",
  showOnCanvas: "Show on canvas",
  reveal: "Reveal in Finder",
  trash: "Move to Trash",
  more: "More",
  trashTitle: (title: string) => `Move “${title}” to the Trash?`,
  trashBody: "Its whole folder goes, with every version. You can put it back from the Trash in Finder.",
  trashDone: (title: string) => `“${title}” moved to the Trash`,
  trashFailed: "It couldn't be moved to the Trash.",
  loading: "Loading artifacts…",
  empty: "No artifacts yet",
  emptyHint: "Ask an agent to make a page, a deck, a chart or a gallery. It appears here, and on the canvas next to the agent.",
  noMatch: "Nothing matches",
  noMatchHint: "Try another word, kind or place.",
  edited: (when: string, who?: string) => (who ? `edited ${when} by ${who}` : `edited ${when}`),
  unsaved: "Unsaved changes",
  unsavedHint: "The folder changed since the last version. Save a version to keep it.",
  sandboxOffline: "Sandboxed · offline",
  sandboxOnline: "Sandboxed · internet on",
  sandboxHint: "Runs with no access to your disk or Feynest. The internet stays off unless you allow it for this artifact.",
  missing: "This artifact is gone",
  missingHint: "Its folder was moved or deleted.",
  notOnDesk: "Not on this workdesk",
  notOnDeskHint: "Artifacts open from this workdesk's folders.",
  versions: "Versions",
  versionN: (n: number) => `v${n}`,
  now: "now",
  live: "Live folder",
  liveHint: "What's in the folder now",
  saveVersion: "Save version",
  saving: "Saving…",
  saved: (n: number) => `Saved v${n}`,
  restore: "Restore",
  restoreTitle: (n: number) => `Restore v${n}?`,
  restoreBody: "The folder goes back to that version, saved as a new version. Nothing is lost: the current one stays in the list.",
  restored: (n: number, as: number) => `v${n} restored as v${as}`,
  failed: "That didn't work. Try again.",
  viewing: (n: number) => `Viewing v${n}`,
  backToLive: "Back to live",
  files: (n: number) => s(n, "file", "files"),
  changed: (n: number) => s(n, "changed", "changed"),
  allowInternet: "Allow internet",
  allowInternetHint: "Lets this artifact's page load from and send to the internet. Off by default.",
  internetImported: "Imported artifacts always stay offline.",
  export: "Export",
  exporting: "Exporting…",
  exportHint: "Export what's in the folder now",
  /** A format's name and hint come from shared/artifact-export.ts, in English. */
  exportText: (text: string) => text,
  exported: (name: string, detail?: string) => (detail ? `Exported ${name} (${detail})` : `Exported ${name}`),
  exportFailed: (reason: string) => (reason ? `Export failed: ${reason}` : "Export failed. Try again."),
  draft: "Draft",
  draftHint: "Not verified yet. Click to run check.",
  checking: "Checking…",
  checkPassed: (p1: number) => (p1 ? `Check passed, with ${s(p1, "P1 issue", "P1 issues")} to look at` : "Check passed"),
  checkFoundIssues: (p0: number, p1: number) => `Check found ${s(p0, "P0 issue", "P0 issues")} and ${s(p1, "P1 issue", "P1 issues")}`,
  checkFailed: (reason: string) => (reason ? `The check couldn't run: ${reason}` : "The check couldn't run. Try again."),
  boardCommentSent: "Comment sent to chat. It's in the message box, ready for you to send.",
  boardCommentCopied: "The chat couldn't take the comment, so it's on your clipboard. Paste it into the message box.",
  boardNote: (n: BoardNote) =>
    [
      `Design Board comment on "${n.title}"${n.version ? ` (seen in v${n.version})` : ""}`,
      `Folder: ${n.dir}`,
      `Artboard: ${n.artboard} (${n.file})`,
      `Position: ${n.x}% from the left, ${n.y}% from the top`,
      ...(n.tweaks ? [`Tweaks in use: ${n.tweaks}`] : []),
      "",
      n.comment,
    ].join("\n"),
  close: "Close",
  person: "you",
  ago: {
    justNow: "just now",
    min: (n: number) => `${n} min ago`,
    hours: (n: number) => `${n} h ago`,
    yesterday: "yesterday",
  },
};

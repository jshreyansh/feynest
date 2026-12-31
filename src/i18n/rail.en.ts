/** The left rail's lists: what a right-click on an icon shows. */
export const railWords = {
  open: (n: number) => (n === 0 ? "None open" : `${n} open`),
  startAnother: "Start another",
  startOne: "Start one",
  unpin: "Unpin from the rail",
  keep: "Keep on the rail",
  // Terminals, browsers, notes
  terminals: "Terminals",
  newTerminal: "New terminal",
  browsers: "Browsers",
  newBrowser: "New browser",
  using: (agent: string) => `${agent} is using it`,
  needsOk: "Needs your OK",
  notes: "Notes",
  notesHere: (n: number) => (n === 0 ? "None yet" : `${n} on this workdesk`),
  newNote: "New note",
  // Tasks
  tasks: "Tasks",
  moving: (n: number) => `${n} moving`,
  waitingForYou: "Waiting for your answer",
  onIt: (agent: string) => `${agent} is on it`,
  noTasks: "Nothing is waiting for you or being worked on.",
  newTask: "New task",
  // Memory
  memory: "Memory",
  toApprove: (n: number) => (n === 0 ? "Nothing to approve" : `${n} to approve`),
  scope: { you: "About you", workdesk: "This workdesk", folder: "A folder", worktree: "A worktree" },
  suggestions: (n: number) => (n === 1 ? "1 suggested change" : `${n} suggested changes`),
  noPending: "New notes from your agents wait here for your OK.",
  // Artifacts
  artifacts: "Artifacts",
  latest: "Latest",
  noArtifacts: "What your agents make shows here.",
  // Usage
  usage: "Usage",
  fiveHour: "5-hour limit",
  resets: (time: string) => `resets ${time}`,
  readingLimits: "Reading your limits",
  noLimits: "No limits to show. Open Usage to connect a sign-in.",
};

export type RailWords = typeof railWords;

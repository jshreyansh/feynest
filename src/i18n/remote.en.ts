import type { RemoteHostState } from "../../shared/host-protocol";

/** Workdesks that live on your other Macs and hosts, shown here. */
export const remoteWords = {
  /** The navigator's section. */
  section: "Other hosts",
  state: {
    connecting: "Connecting",
    online: "Awake",
    asleep: "Asleep",
    offline: "Can't reach the relay",
  } as Record<RemoteHostState, string>,
  dev: "Dev",
  noWorkdesks: "No workdesks there yet",
  notShared: "It doesn't share its workdesks with this Mac",
  waiting: (n: number) => (n === 1 ? "1 question waiting" : `${n} questions waiting`),
  on: (host: string) => `on ${host}`,
  away: (host: string) => `${host} is asleep or out of reach. This is what it last said; you can act again once it's back.`,
  lookOnly: (host: string) => `${host} lets this Mac look, not send work.`,
  view: "What to show",
  tabs: { chat: "Chat", agents: "Agents", tasks: "Tasks", artifacts: "Artifacts" },
  loading: "Asking for it…",
  // Chat
  noChat: "No chat here yet. Pick an agent, or start one.",
  noMessages: "Nothing said yet.",
  terminalAgent: (host: string) => `This agent runs in a terminal. Read it on ${host}.`,
  openInChat: "Open in chat",
  working: "Working",
  message: (name: string) => `Message ${name}`,
  send: "Send",
  stop: "Stop",
  step: (name: string, n: number) => (n > 1 ? `${name} and ${n - 1} more` : name),
  thought: "Thought",
  compacted: "Earlier messages were summarized",
  stopped: "Stopped",
  failed: "This turn failed",
  // Agents
  noAgents: "No agents in this workdesk.",
  manager: "Manager",
  closed: "Closed",
  idle: "Idle",
  newAgent: "Start an agent",
  agent: "Agent",
  folder: "Folder",
  start: "Start",
  // Asks
  allowOnce: "Allow once",
  deny: "Deny",
  risky: (host: string) => `Allowing this needs Face ID. Do it on your iPhone, or on ${host}.`,
  secret: (host: string) => `This asks for a secret. Answer it on ${host}.`,
  answer: "Answer",
  yourAnswer: "Your answer",
  // Tasks
  noTasks: "No tasks on its board.",
  back: "Back",
  newTask: "New task",
  addTask: "Add",
  startTask: "Start",
  reply: "Reply",
  markDone: "Mark done",
  reopen: "Reopen",
  doneWhen: "Done when",
  report: "Report",
  parts: (done: number, total: number) => `${done} of ${total} parts`,
  // Artifacts
  noArtifacts: "No artifacts in this workdesk.",
  noPreview: (host: string) => `There is no preview to show. Open it on ${host}.`,
  refusal: (code: string, host: string): string => {
    switch (code) {
      case "unreachable":
        return `${host} didn't answer. Check there before sending it again.`;
      case "unknown_host":
        return `${host} isn't connected to this Mac any more.`;
      case "not_granted":
        return `${host} doesn't let this Mac do that. You can change it in ${host}'s Phone settings.`;
      case "ask_gone":
        return "It was already answered.";
      case "risky_needs_face_id":
        return `Allowing this needs Face ID. Do it on your iPhone, or on ${host}.`;
      case "secret_answer_on_mac":
        return `This asks for a secret. Answer it on ${host}.`;
      case "not_running":
        return "That agent isn't running.";
      case "not_a_chat":
        return `That agent runs in a terminal. Read it on ${host}.`;
      case "unknown_manager":
      case "unknown_workdesk":
      case "unknown_folder":
      case "unknown_task":
      case "unknown_artifact":
        return `That isn't on ${host} any more.`;
      case "too_long":
        return "That message is too long.";
      case "unsupported":
        return `Update Feynest on ${host} to do this.`;
      case "too_old":
        return `The clocks on this Mac and ${host} are too far apart.`;
      default:
        return `${host} couldn't do that.`;
    }
  },
};

export type RemoteWords = typeof remoteWords;

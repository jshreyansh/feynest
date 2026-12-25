import { AVATAR_GESTURES, type AvatarGesture } from "../../modules/feynest-avatar";
import type { MobileAsk, MobileQuestionAsk, MobileSpawnableAgent, MobileTaskSummary, MobileWorkdesk } from "../../../../shared/mobile-protocol";
import type { ChatMessage } from "../../../../shared/chat-transcript";
import type { ChatView, MacLink } from "../link/macLink";
import type { DeviceSummary, MultiLinkState } from "../link/multiHostManager";
import type { GlassesCaptureProfile, GlassesVisionShot } from "./glassesVision";
import { allThreads, buildWorldRadar, CHANNEL_LABEL, channelOf, deviceLabel, snippet, threadNamedIn, type RadarStatus, type RadarThread } from "./signalPool";

/**
 * What a realtime voice model may do in Feynest, and the code on this iPhone
 * that does it. docs/architecture/meta-glasses-mode-plan.md §10.
 *
 * Reading never reaches an agent. Messaging a busy thread is refused until the
 * person has said to go ahead. A permission is never allowed or denied from
 * here: the model can only ask for the read-back and "confirm" that run on
 * this iPhone, and a risky one needs Face ID.
 *
 * Every id a model sends is looked up in what the Macs reported, on whichever
 * Mac has it; an id that matches nothing does nothing. Pure (no React Native).
 */

/** The part of a Mac's link the tools use. `MacLink` has all of it. */
export type VoiceToolLink = Pick<MacLink, "chat" | "openChat" | "say" | "answer" | "createTask" | "loadTasks" | "spawnAgent" | "startTask" | "loadSchedules" | "loadArtifacts">;

/** Where to take the iPhone: a Mac, a workdesk on it and, when there is one, a chat. */
export interface VoiceView {
  macId: string;
  workdeskId?: string;
  terminalId?: string;
}

export interface VoiceToolDeps {
  state: () => MultiLinkState;
  linkFor: (macId: string) => VoiceToolLink | null;
  /** Shows a Mac, workdesk or chat on the iPhone. False when it couldn't. */
  navigate?: (view: VoiceView) => boolean;
  /** Moves the 3D companion. False when there's no 3D companion to move. */
  performGesture?: (gesture: AvatarGesture) => boolean;
  /** Takes a photo with the person's glasses. Throws words for the person when it can't. */
  captureGlassesView?: (profile?: GlassesCaptureProfile) => Promise<GlassesVisionShot>;
  /** The last photo from the glasses, while it's recent enough to be "that one". */
  lastGlassesPhoto?: () => GlassesVisionShot | null;
  /** Every photo that can still be sent, oldest first. */
  glassesPhotos?: () => readonly GlassesVisionShot[];
  /** Shows the voice model a photo, right after the tool's result. False when it can't see one. */
  sendVisionImage?: (base64Jpeg: string, note?: string, id?: string) => boolean;
  /** A photo is on its way to a thread. */
  onPhotoSent?: (id: string, name: string) => void;
  /** The person gave this thread work, or asked to hear about it: they'll want to know when it's done. False stops that. */
  follow?: (macId: string, terminalId: string, on: boolean) => void;
  /** Between looks while a thread or a task list loads. Tests pass their own. */
  wait?: (ms: number) => Promise<void>;
}

export type VoiceToolResult = Record<string, unknown>;

export interface VoiceToolDefinition {
  type: "function";
  name: string;
  description: string;
  parameters: { type: "object"; properties: Record<string, unknown>; required: string[]; additionalProperties: false };
}

const SPAWNABLE: readonly MobileSpawnableAgent[] = ["claude", "codex", "opencode", "antigravity"];
const str = (description: string) => ({ type: "string", description });
const tool = (name: string, description: string, properties: Record<string, unknown>, required: string[] = []): VoiceToolDefinition => ({
  type: "function",
  name,
  description,
  parameters: { type: "object", properties, required, additionalProperties: false },
});

const THREAD_ID = str("The thread's id, from the square brackets in the world radar. Its exact name also works.");
const REQUEST_ID = str("The request id of the open ask, from the world radar.");
const WORKDESK_ID = str("The workdesk's id, from the world radar. Its exact name also works.");
const MAC_ID = str('A device\'s macId, from the world radar. Its name works when only one has it, and so do "production" and "dev".');
const CONFIRM_BUSY = { type: "boolean", description: "True only after the user heard the thread is busy and said to send anyway." };
const WHICH_PHOTO = str('Which photo: "last" (the default), "first", or its photoNumber from an earlier look.');
const LOOK_PURPOSES = ["answer", "send_to_thread", "both"] as const;
const LOOK_DETAILS = ["fast", "hd"] as const;
const HD_QUESTION_RE = /\b(fine print|small text|small print|code|stack ?trace|receipt|serial|barcode|qr ?code|error message|terminal)\b/i;
const STATUSES: readonly RadarStatus[] = ["working", "waiting", "done", "idle"];

export const VOICE_TOOLS: readonly VoiceToolDefinition[] = [
  tool(
    "perform_gesture",
    "Move your own 3D body on the user's screen, right now. Use it when you greet them, when a reaction comes naturally, and whenever they ask you to move, wave, say hi, spin, dance, nod, bow, celebrate, shrug or think. Call it silently: never say or describe the movement in words. It changes nothing on any Mac.",
    { gesture: { type: "string", enum: AVATAR_GESTURES, description: "The movement to make." } },
    ["gesture"],
  ),
  tool("list_devices", "List every paired Mac: Production or Dev, online or not, which one the phone is showing, and what waits on it. Read-only. Use this for any question about devices or Macs.", {}),
  tool("list_workdesks", "List workdesks with their threads, tasks and schedules counted. Read-only. Leave macId out for every Mac.", { macId: MAC_ID }),
  tool("list_threads", "List managers and agent threads with what each is doing, the ones that need the user first. Read-only: no agent is messaged. Leave everything out for all of them.", {
    macId: MAC_ID,
    workdeskId: WORKDESK_ID,
    status: { type: "string", enum: STATUSES, description: "Only threads in this state." },
  }),
  tool(
    "read_thread_summary",
    "Read a thread's last few messages, its plan and what it's doing now. Read-only: the agent isn't messaged or interrupted. Use this for any question about a thread's work.",
    { terminalId: THREAD_ID, macId: MAC_ID },
    ["terminalId"],
  ),
  tool("list_tasks", "List open tasks, the ones that need the user first. Read-only. Leave workdeskId out for every workdesk on every Mac.", { macId: MAC_ID, workdeskId: WORKDESK_ID }),
  tool("list_schedules", "List scheduled runs: on or paused, when each runs next and how the last one ended. Read-only. Leave workdeskId out for every workdesk.", { macId: MAC_ID, workdeskId: WORKDESK_ID }),
  tool("list_artifacts", "List the artifacts (documents, slides, pages) agents have made. Read-only. Leave workdeskId out for every workdesk.", { macId: MAC_ID, workdeskId: WORKDESK_ID }),
  tool("switch_view", "Show a Mac, a workdesk or a thread's chat on the user's iPhone. Only when they ask to open, show or switch to it.", { macId: MAC_ID, workdeskId: WORKDESK_ID, terminalId: THREAD_ID }),
  tool(
    "answer_question",
    "Answer a question an agent is waiting on. Only with an answer the user just gave; never choose for them.",
    {
      terminalId: THREAD_ID,
      requestId: REQUEST_ID,
      answers: {
        type: "array",
        description: "One entry for each question, in order.",
        items: {
          type: "object",
          properties: {
            questionId: str("The question's id. Leave out to go by order."),
            values: { type: "array", items: { type: "string" }, description: "The option labels chosen, or the user's own words." },
          },
          required: ["values"],
          additionalProperties: false,
        },
      },
    },
    ["terminalId", "requestId", "answers"],
  ),
  tool(
    "start_new_thread",
    "Start a new agent with its own clean thread for a new piece of work. Prefer this over messaging a thread that's busy with something else.",
    {
      workdeskId: WORKDESK_ID,
      agent: { type: "string", enum: SPAWNABLE, description: "Which agent to start." },
      prompt: str("What it should do, in the user's words, with the context it needs."),
      name: str("A short name for the thread."),
      macId: MAC_ID,
    },
    ["workdeskId", "agent", "prompt"],
  ),
  tool(
    "create_task",
    "Add a task to a workdesk's board, for work the user wants noted or done later. It doesn't start an agent.",
    { workdeskId: WORKDESK_ID, title: str("A short instruction."), body: str("What and why."), macId: MAC_ID },
    ["workdeskId", "title"],
  ),
  tool(
    "start_task",
    "Start a task that's already on a workdesk's board, so an agent works on it. Only when the user asks for it to start.",
    { workdeskId: WORKDESK_ID, taskId: str("The task's id, from list_tasks. Its number or exact title also works."), macId: MAC_ID },
    ["workdeskId", "taskId"],
  ),
  tool(
    "message_thread",
    "Send the user's message to an existing thread. If the thread is busy nothing is sent and you get a warning: ask the user whether to send anyway or start a new thread.",
    {
      terminalId: THREAD_ID,
      message: str("The message, in the user's words."),
      confirmBusy: CONFIRM_BUSY,
      macId: MAC_ID,
    },
    ["terminalId", "message"],
  ),
  tool(
    "look_through_glasses",
    "Look through the user's glasses now: this takes the photo itself, so the user never has to take or send one. Call it at once, in the same turn, whenever they say something like 'can you look at this?', 'look at this', 'what am I looking at?', 'what is this?' or 'read this', or want an agent to see what they see. Those words are the request: don't ask first, and don't ask them to take a photo. Don't call it when nothing they said is about what they see. With answer or both, the photo reaches you right after this result.",
    {
      purpose: { type: "string", enum: LOOK_PURPOSES, description: "answer: you look and tell the user. send_to_thread: it goes to a thread only, and you don't see it. both: you look and it goes to a thread." },
      detail: { type: "string", enum: LOOK_DETAILS, description: "fast (default): quick 640px conversational look. hd: only when reading small text, code, receipts, or fine print." },
      question: str("What the user wants to know about it, in their words."),
      terminalId: THREAD_ID,
      message: str("For the thread: what the user wants done with the photo, in their words."),
      confirmBusy: CONFIRM_BUSY,
      macId: MAC_ID,
    },
    ["purpose"],
  ),
  tool(
    "send_glasses_photo",
    "Send a photo already taken with the user's glasses to a thread, without taking a new one. For 'send that to Claude' or 'send the first one to Claude' after a look. If the thread is busy nothing is sent and you get a warning.",
    { terminalId: THREAD_ID, photo: WHICH_PHOTO, message: str("What the user wants done with the photo, in their words."), confirmBusy: CONFIRM_BUSY, macId: MAC_ID },
    ["terminalId"],
  ),
  tool(
    "watch_thread",
    "Tell the user out loud when a thread finishes or fails, or stop doing that. For 'let me know when Codex is done'. Threads the user messages or starts during this call are watched already.",
    { terminalId: THREAD_ID, watch: { type: "boolean", description: "False to stop. True when left out." }, macId: MAC_ID },
    ["terminalId"],
  ),
  tool(
    "wait_for_user",
    "Call this when the latest audio needs no spoken answer, such as silence, background noise, hold music, a TV, a side conversation, or speech not meant for you. It ends the turn without a spoken reply.",
    {},
  ),
  tool(
    "handle_approval",
    "Start settling a permission an agent is waiting on. You can't allow or deny it: the phone reads it out and takes the user's own word. Never tell the user it's allowed until this result says so.",
    { terminalId: THREAD_ID, requestId: REQUEST_ID, action: { type: "string", enum: ["allow", "deny"], description: "What the user said they want." } },
    ["terminalId", "requestId", "action"],
  ),
];

// ── finding things ────────────────────────────────────────────────────────

class ToolError extends Error {}

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

function text(args: Record<string, unknown>, key: string, max: number, required = true): string {
  const v = args[key];
  const s = typeof v === "string" ? v.trim() : "";
  if (!s && required) throw new ToolError(`${key} is missing.`);
  if (s.length > max) throw new ToolError(`${key} is too long.`);
  return s;
}

/** By id, or by a name only one thing has. Two Macs can hold the same id, so that has to be unique too. */
function pickOne<T>(items: readonly T[], ref: string, id: (t: T) => string, name: (t: T) => string, what: string, where: (t: T) => string): T {
  const byId = items.filter((t) => id(t) === ref);
  const hits = byId.length ? byId : items.filter((t) => same(name(t), ref));
  if (hits.length === 1) return hits[0];
  if (!hits.length) throw new ToolError(`No ${what} matches "${ref.slice(0, 80)}".`);
  throw new ToolError(`More than one ${what} is called that: ${hits.slice(0, 5).map((t) => `${name(t)} in ${where(t)} [${id(t)}]`).join("; ")}. Ask the user which one.`);
}

/** A Mac's name, marked when it's the Dev app. */
const nameOf = (dev: DeviceSummary): string => deviceLabel({ name: dev.displayName, channel: channelOf(dev) });

/** The Mac the model named, or null when it named none. "dev" and "production" work while one device is that. */
function findDevice(args: Record<string, unknown>, state: MultiLinkState): DeviceSummary | null {
  const ref = text(args, "macId", 200, false);
  if (!ref) return null;
  const channel = /^dev\b/i.test(ref) ? "dev" : /^prod(uction)?\b/i.test(ref) ? "prod" : null;
  const named = state.devices.filter((d) => d.macId === ref || same(d.displayName, ref) || same(nameOf(d), ref));
  const hits = named.length || !channel ? named : state.devices.filter((d) => channelOf(d) === channel);
  if (hits.length === 1) return hits[0];
  if (!hits.length) throw new ToolError(`No Mac matches "${ref.slice(0, 80)}".`);
  throw new ToolError(`More than one Mac fits: ${hits.slice(0, 5).map((d) => `${d.displayName}, ${CHANNEL_LABEL[channelOf(d)]} [${d.macId}]`).join("; ")}. Ask the user which one.`);
}

function findThread(args: Record<string, unknown>, state: MultiLinkState): RadarThread {
  const dev = findDevice(args, state);
  const ref = text(args, "terminalId", 200);
  const threads = allThreads(buildWorldRadar(state)).filter((t) => !dev || t.macId === dev.macId);
  return pickOne(threads, ref, (t) => t.terminalId, (t) => t.name, "thread", (t) => t.workdesk);
}

interface Desk {
  dev: DeviceSummary;
  wd: MobileWorkdesk;
}

/** For a result that covers several Macs. */
const placeOf = (d: Desk) => ({ workdesk: d.wd.name, device: nameOf(d.dev) });

/** Every workdesk on the Mac that was named, or on all of them. */
function desksOn(args: Record<string, unknown>, state: MultiLinkState): Desk[] {
  const dev = findDevice(args, state);
  return (dev ? [dev] : state.devices).flatMap((d) => d.workdesks.map((wd): Desk => ({ dev: d, wd })));
}

function findDesk(args: Record<string, unknown>, state: MultiLinkState): Desk {
  const ref = text(args, "workdeskId", 200);
  return pickOne(desksOn(args, state), ref, (d) => d.wd.workdeskId, (d) => d.wd.name, "workdesk", (d) => `${nameOf(d.dev)} (macId ${d.dev.macId})`);
}

const desksFor = (args: Record<string, unknown>, state: MultiLinkState): Desk[] => (args.workdeskId ? [findDesk(args, state)] : desksOn(args, state));

function linkOf(deps: VoiceToolDeps, macId: string): VoiceToolLink {
  const link = deps.linkFor(macId);
  if (!link) throw new ToolError("That Mac isn't connected.");
  return link;
}

const onlineOf = (state: MultiLinkState, macId: string): boolean => !!state.devices.find((d) => d.macId === macId)?.online;

/** Asks are matched by request id on the Mac that has the thread, never by position. */
function findAsk(args: Record<string, unknown>, state: MultiLinkState): { thread: RadarThread | null; macId: string; ask: MobileAsk } {
  const requestId = text(args, "requestId", 200);
  const ref = text(args, "terminalId", 200);
  const radar = buildWorldRadar(state);
  const hits = state.devices.flatMap((d) => d.asks.filter((a) => a.requestId === requestId).map((ask) => ({ macId: d.macId, ask })));
  const named = (h: { macId: string; ask: MobileAsk }) => allThreads(radar).find((t) => t.macId === h.macId && t.terminalId === h.ask.terminalId) ?? null;
  const match = hits.filter((h) => h.ask.terminalId === ref || same(named(h)?.name ?? "", ref));
  if (match.length !== 1) throw new ToolError("That ask isn't open any more.");
  return { ...match[0], thread: named(match[0]) };
}

// ── reading ───────────────────────────────────────────────────────────────

/** Waits a moment for something the Mac was just asked for. */
async function until(done: () => boolean, deps: VoiceToolDeps, tries = 12): Promise<boolean> {
  const wait = deps.wait ?? pause;
  for (let i = 0; i < tries && !done(); i++) await wait(250);
  return done();
}

function messageText(m: ChatMessage): string {
  if (m.role !== "assistant") return m.text ?? "";
  return m.parts
    .filter((p): p is Extract<typeof p, { type: "text" }> => p.type === "text")
    .map((p) => p.text)
    .join(" ");
}

async function readThread(args: Record<string, unknown>, deps: VoiceToolDeps): Promise<VoiceToolResult> {
  const state = deps.state();
  const t = findThread(args, state);
  const link = linkOf(deps, t.macId);
  if (t.chat && !link.chat(t.terminalId).loaded && onlineOf(state, t.macId)) {
    // Asks the Mac for the transcript. Nothing is sent to the agent.
    link.openChat(t.terminalId);
    await until(() => link.chat(t.terminalId).loaded, deps);
  }
  const chat: ChatView = link.chat(t.terminalId);
  const messages = chat.messages
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map((m) => ({ from: m.role === "user" ? "user" : "agent", text: snippet(messageText(m), 60) }))
    .filter((m) => m.text)
    .slice(-4);
  const plan = chat.activity?.plan ?? null;
  return {
    name: t.name,
    workdesk: t.workdesk,
    agent: t.agent,
    status: t.status,
    online: onlineOf(state, t.macId),
    ...(t.step ? { step: t.step } : {}),
    ...(plan?.length ? { plan: { done: plan.filter((p) => p.status === "done").length, total: plan.length, now: plan.find((p) => p.status === "active")?.text ?? null } } : {}),
    ...(messages.length ? { messages } : t.lastReply ? { lastReply: t.lastReply } : {}),
    ...(t.chat ? {} : { note: "Terminal-only: it can be watched, not messaged from the phone." }),
  };
}

const MAX_TASKS = 12;
/** The board's open columns; "later", "done" and "dropped" aren't in the counts either. */
const isOpenTask = (t: MobileTaskSummary): boolean => t.column === "needs" || t.column === "working" || t.column === "next";
const needsYou = (t: MobileTaskSummary): boolean => t.column === "needs" || t.openRequests > 0;

type Listing = "tasksByWorkdesk" | "schedulesByWorkdesk" | "artifactsByWorkdesk";
const LOADERS: Record<Listing, "loadTasks" | "loadSchedules" | "loadArtifacts"> = {
  tasksByWorkdesk: "loadTasks",
  schedulesByWorkdesk: "loadSchedules",
  artifactsByWorkdesk: "loadArtifacts",
};

/** What the phone holds for a workdesk now, looked up fresh each time. */
const listOf = <K extends Listing>(d: Desk, what: K, deps: VoiceToolDeps): DeviceSummary[K][string] | undefined => {
  const lists: DeviceSummary[K] | undefined = deps.state().devices.find((x) => x.macId === d.dev.macId)?.[what];
  return (lists as Record<string, DeviceSummary[K][string]> | undefined)?.[d.wd.workdeskId];
};

/** Asks online Macs for lists the phone doesn't have yet, and waits a moment. Returns the workdesks still unread. */
async function load(desks: readonly Desk[], what: Listing, deps: VoiceToolDeps, tries?: number): Promise<Desk[]> {
  const unread = () => desks.filter((d) => !listOf(d, what, deps)?.loaded);
  const asked = unread().filter((d) => d.dev.online);
  for (const d of asked) deps.linkFor(d.dev.macId)?.[LOADERS[what]](d.wd.workdeskId);
  if (asked.length) await until(() => asked.every((d) => listOf(d, what, deps)?.loaded), deps, tries);
  return unread();
}

/** Say what's missing rather than sound complete. */
const missed = (unread: readonly Desk[]) => (unread.length ? { couldNotRead: unread.map((d) => `${d.wd.name} on ${nameOf(d.dev)}`) } : {});

async function listTasks(args: Record<string, unknown>, deps: VoiceToolDeps): Promise<VoiceToolResult> {
  const desks = desksFor(args, deps.state());
  const hasOpen = (d: Desk) => d.wd.taskCounts.needs + d.wd.taskCounts.working + d.wd.taskCounts.next > 0;
  const unread = await load(desks.filter(hasOpen), "tasksByWorkdesk", deps);
  const open = desks.flatMap((d) => (listOf(d, "tasksByWorkdesk", deps)?.items ?? []).filter(isOpenTask).map((t) => ({ t, d })));
  open.sort((a, b) => Number(needsYou(b.t)) - Number(needsYou(a.t)));
  return {
    openTasks: open.length,
    tasks: open.slice(0, MAX_TASKS).map(({ t, d }) => ({
      taskId: t.id,
      n: t.n,
      title: snippet(t.title, 16),
      ...placeOf(d),
      workdeskId: d.wd.workdeskId,
      macId: d.dev.macId,
      column: t.column,
      needsYou: needsYou(t),
      ...(t.ownerName ? { owner: t.ownerName } : {}),
      ...(t.statusSummary ? { status: snippet(t.statusSummary, 16) } : {}),
    })),
    ...(open.length > MAX_TASKS ? { more: open.length - MAX_TASKS } : {}),
    ...missed(unread),
  };
}

function listDevices(deps: VoiceToolDeps): VoiceToolResult {
  const { devices } = buildWorldRadar(deps.state());
  const state = deps.state();
  return {
    paired: devices.length,
    online: devices.filter((d) => d.online).length,
    production: devices.filter((d) => d.channel === "prod").length,
    dev: devices.filter((d) => d.channel === "dev").length,
    devices: devices.map((d) => ({
      macId: d.macId,
      name: d.name,
      channel: d.channel,
      online: d.online,
      active: d.active,
      lastSeenAt: d.lastSeenAt ?? null,
      workdeskCount: d.workdesks.length,
      waitingCount: d.waitingCount,
      openAskCount: state.devices.find((x) => x.macId === d.macId)?.asks.length ?? 0,
    })),
  };
}

async function listWorkdesks(args: Record<string, unknown>, deps: VoiceToolDeps): Promise<VoiceToolResult> {
  const desks = desksOn(args, deps.state());
  // Only the schedule count needs asking for, so don't hold the answer up for long.
  await load(desks, "schedulesByWorkdesk", deps, 4);
  const { devices } = buildWorldRadar(deps.state());
  const count = (d: Desk, status: RadarStatus) =>
    devices.find((x) => x.macId === d.dev.macId)?.workdesks.find((w) => w.workdeskId === d.wd.workdeskId)?.threads.filter((t) => t.status === status).length ?? 0;
  return {
    count: desks.length,
    workdesks: desks.map((d) => {
      const schedules = listOf(d, "schedulesByWorkdesk", deps);
      const { needs, working, next } = d.wd.taskCounts;
      return {
        macId: d.dev.macId,
        deviceName: d.dev.displayName,
        channel: channelOf(d.dev),
        online: d.dev.online,
        workdeskId: d.wd.workdeskId,
        name: d.wd.name,
        active: d.wd.active,
        threadCount: d.wd.threads.length,
        workingCount: count(d, "working"),
        waitingCount: count(d, "waiting"),
        taskCounts: { needs, working, next },
        // null: this Mac hasn't said. 0 would sound like an answer.
        scheduleCount: schedules?.loaded ? schedules.items.length : null,
      };
    }),
  };
}

const MAX_THREADS = 24;
const URGENCY: Record<RadarStatus, number> = { waiting: 0, working: 1, done: 2, idle: 3 };

function listThreads(args: Record<string, unknown>, deps: VoiceToolDeps): VoiceToolResult {
  const state = deps.state();
  const status = args.status === undefined || args.status === null || args.status === "" ? null : STATUSES.find((s) => s === args.status);
  if (status === undefined) throw new ToolError(`status must be one of ${STATUSES.join(", ")}.`);
  const wanted = new Set(desksFor(args, state).map((d) => `${d.dev.macId}|${d.wd.workdeskId}`));
  const threads = allThreads(buildWorldRadar(state))
    .filter((t) => wanted.has(`${t.macId}|${t.workdeskId}`) && (!status || t.status === status))
    .sort((a, b) => URGENCY[a.status] - URGENCY[b.status] || Number(b.isManager) - Number(a.isManager) || (b.lastAt ?? "").localeCompare(a.lastAt ?? ""));
  const away = state.devices.filter((d) => !d.online && threads.some((t) => t.macId === d.macId));
  return {
    count: threads.length,
    threads: threads.slice(0, MAX_THREADS).map((t) => ({
      macId: t.macId,
      workdesk: t.workdesk,
      terminalId: t.terminalId,
      name: t.name,
      agent: t.agent,
      isManager: t.isManager,
      chat: t.chat,
      status: t.status,
      ...(t.step ? { step: t.step } : {}),
      ...(t.lastReply ? { lastReply: t.lastReply } : {}),
    })),
    ...(threads.length > MAX_THREADS ? { more: threads.length - MAX_THREADS } : {}),
    ...(away.length ? { lastKnownOnly: away.map(nameOf) } : {}),
  };
}

/** "in 3 hours", "2 days ago". The model has no clock, and an ISO time read out loud is no help. */
export function relativeTime(at: number, now: number): string {
  const mins = Math.round(Math.abs(at - now) / 60_000);
  if (mins < 1) return "now";
  const [n, unit] = mins < 60 ? [mins, "minute"] : mins < 48 * 60 ? [Math.round(mins / 60), "hour"] : [Math.round(mins / 1440), "day"];
  const span = `${n} ${unit}${n === 1 ? "" : "s"}`;
  return at > now ? `in ${span}` : `${span} ago`;
}

const MAX_SCHEDULES = 16;

async function listSchedules(args: Record<string, unknown>, deps: VoiceToolDeps): Promise<VoiceToolResult> {
  const desks = desksFor(args, deps.state());
  const unread = await load(desks, "schedulesByWorkdesk", deps);
  const now = Date.now();
  const all = desks.flatMap((d) => (listOf(d, "schedulesByWorkdesk", deps)?.items ?? []).map((s) => ({ s, d })));
  all.sort((a, b) => Number(b.s.enabled) - Number(a.s.enabled) || (a.s.nextRunAt ?? Infinity) - (b.s.nextRunAt ?? Infinity) || 0);
  return {
    count: all.length,
    schedules: all.slice(0, MAX_SCHEDULES).map(({ s, d }) => ({
      name: snippet(s.title, 16),
      ...placeOf(d),
      enabled: s.enabled,
      repeats: s.cadenceLabel,
      nextRun: s.enabled && s.nextRunAt !== null ? relativeTime(s.nextRunAt, now) : null,
      lastRun: s.lastRunAt !== null ? relativeTime(s.lastRunAt, now) : null,
      lastStatus: s.lastRunStatus ?? null,
      ...(s.pausedReason ? { pausedReason: snippet(s.pausedReason, 16) } : {}),
    })),
    ...(all.length > MAX_SCHEDULES ? { more: all.length - MAX_SCHEDULES } : {}),
    ...missed(unread),
  };
}

const MAX_ARTIFACTS = 16;

async function listArtifacts(args: Record<string, unknown>, deps: VoiceToolDeps): Promise<VoiceToolResult> {
  const desks = desksFor(args, deps.state());
  const unread = await load(desks.filter((d) => d.wd.artifactCount > 0), "artifactsByWorkdesk", deps);
  const all = desks.flatMap((d) => (listOf(d, "artifactsByWorkdesk", deps)?.items ?? []).map((a) => ({ a, d })));
  all.sort((x, y) => (y.a.updatedAt ?? "").localeCompare(x.a.updatedAt ?? ""));
  return {
    count: all.length,
    artifacts: all.slice(0, MAX_ARTIFACTS).map(({ a, d }) => ({ title: snippet(a.title, 16), kind: a.kind, ...placeOf(d) })),
    ...(all.length > MAX_ARTIFACTS ? { more: all.length - MAX_ARTIFACTS } : {}),
    ...missed(unread),
  };
}

// ── acting ────────────────────────────────────────────────────────────────

/** The model's answers as the Mac wants them, or an error naming what's wrong. */
export function answersFor(ask: MobileQuestionAsk, raw: unknown): Record<string, string[]> {
  const list = (v: unknown): string[] => (typeof v === "string" ? [v] : Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []).map((x) => x.trim()).filter(Boolean);
  const given = new Map<string, string[]>();
  if (Array.isArray(raw)) {
    raw.forEach((entry: unknown, i) => {
      const e = entry && typeof entry === "object" ? (entry as { questionId?: unknown; values?: unknown }) : null;
      const id = e && typeof e.questionId === "string" && e.questionId ? e.questionId : ask.questions[i]?.id;
      if (id) given.set(id, list(e ? e.values : entry));
    });
  } else if (raw && typeof raw === "object") {
    for (const [id, v] of Object.entries(raw)) given.set(id, list(v));
  } else if (typeof raw === "string" && ask.questions[0]) {
    given.set(ask.questions[0].id, list(raw));
  }
  const out: Record<string, string[]> = {};
  for (const q of ask.questions) {
    const values = given.get(q.id) ?? [];
    if (!values.length) throw new ToolError(`No answer for "${snippet(q.question, 16)}" [${q.id}]. Ask the user.`);
    if (!q.multiSelect && values.length > 1) throw new ToolError(`"${snippet(q.question, 16)}" takes one answer.`);
    out[q.id] = values.map((v) => {
      const option = q.options?.find((o) => same(o.label, v));
      if (option) return option.label;
      if (q.options?.length && !q.allowOther) throw new ToolError(`"${v.slice(0, 60)}" isn't one of the options: ${q.options.map((o) => o.label).join(", ")}.`);
      return v;
    });
  }
  return out;
}

function answerQuestion(args: Record<string, unknown>, deps: VoiceToolDeps): VoiceToolResult {
  const { ask, macId, thread } = findAsk(args, deps.state());
  if (ask.kind !== "question") throw new ToolError("That's a permission, not a question. Use handle_approval.");
  if (ask.secret) return { answered: false, spoken: "That one wants a secret. Answer it on your Mac." };
  const answers = answersFor(ask, args.answers);
  linkOf(deps, macId).answer(ask, answers, "voice");
  return { answered: true, name: thread?.name ?? "The agent", answers };
}

async function startThread(args: Record<string, unknown>, deps: VoiceToolDeps): Promise<VoiceToolResult> {
  const { dev, wd } = findDesk(args, deps.state());
  const agent = SPAWNABLE.find((a) => a === args.agent);
  if (!agent) throw new ToolError(`agent must be one of ${SPAWNABLE.join(", ")}.`);
  const prompt = text(args, "prompt", 8_000);
  const name = text(args, "name", 80, false);
  if (!dev.online) throw new ToolError(`${dev.displayName} is offline, so nothing can start there.`);
  const folder = wd.folders.find((f) => f.isPrimary) ?? wd.folders[0];
  if (!folder) throw new ToolError(`${wd.name} has no folder to start an agent in.`);
  const thread = await linkOf(deps, dev.macId).spawnAgent({ workdeskId: wd.workdeskId, folderId: folder.folderId, agent, prompt, ...(name ? { name } : {}) });
  deps.follow?.(dev.macId, thread.terminalId, true);
  return { started: true, terminalId: thread.terminalId, name: thread.name, workdesk: wd.name, folder: folder.projectName };
}

function createTask(args: Record<string, unknown>, deps: VoiceToolDeps): VoiceToolResult {
  const { dev, wd } = findDesk(args, deps.state());
  const title = text(args, "title", 200);
  const body = text(args, "body", 4_000, false);
  if (!linkOf(deps, dev.macId).createTask(wd.workdeskId, title, body || undefined)) throw new ToolError(`That task didn't reach ${dev.displayName}.`);
  return { created: true, title, workdesk: wd.name };
}

async function startTask(args: Record<string, unknown>, deps: VoiceToolDeps): Promise<VoiceToolResult> {
  const desk = findDesk(args, deps.state());
  const ref = text(args, "taskId", 200);
  if (!desk.dev.online) throw new ToolError(`${nameOf(desk.dev)} is offline, so nothing can start there.`);
  if ((await load([desk], "tasksByWorkdesk", deps)).length) throw new ToolError(`${desk.wd.name}'s tasks couldn't be read just now.`);
  const items = listOf(desk, "tasksByWorkdesk", deps)?.items ?? [];
  const number = /^(?:t-|#)?(\d+)$/i.exec(ref)?.[1];
  const byNumber = number && !items.some((t) => t.id === ref) ? items.find((t) => t.n === Number(number)) : undefined;
  const task = byNumber ?? pickOne(items, ref, (t) => t.id, (t) => t.title, "task", () => desk.wd.name);
  if (task.column === "working") return { started: false, warning: `"${snippet(task.title, 16)}" is already being worked on${task.ownerName ? ` by ${task.ownerName}` : ""}.` };
  if (task.column === "done" || task.column === "dropped") return { started: false, warning: `"${snippet(task.title, 16)}" is already closed.` };
  if (!linkOf(deps, desk.dev.macId).startTask(desk.wd.workdeskId, task.id)) throw new ToolError(`That didn't reach ${nameOf(desk.dev)}.`);
  return { started: true, taskId: task.id, title: snippet(task.title, 16), ...placeOf(desk) };
}

/** Works out where the user means, then hands it to the phone. A workdesk opens on its manager. */
function switchView(args: Record<string, unknown>, deps: VoiceToolDeps): VoiceToolResult {
  const state = deps.state();
  const thread = args.terminalId ? findThread(args, state) : null;
  const named = !thread && args.workdeskId ? findDesk(args, state) : null;
  const dev = thread ? state.devices.find((d) => d.macId === thread.macId) : (named?.dev ?? findDevice(args, state));
  if (!dev) throw new ToolError("Say which Mac, workdesk or thread to open.");
  const wd = thread ? dev.workdesks.find((w) => w.workdeskId === thread.workdeskId) : (named?.wd ?? dev.workdesks.find((w) => w.active) ?? dev.workdesks[0]);
  const chat = thread?.terminalId ?? wd?.threads.find((t) => t.terminalId === wd.managerId || t.isManager)?.terminalId;
  const view: VoiceView = { macId: dev.macId, ...(wd ? { workdeskId: wd.workdeskId } : {}), ...(chat ? { terminalId: chat } : {}) };
  if (!deps.navigate?.(view)) throw new ToolError("The phone couldn't open that.");
  return {
    opened: true,
    device: nameOf(dev),
    ...(wd ? { workdesk: wd.name } : {}),
    ...(thread ? { thread: thread.name } : {}),
    ...(dev.online ? {} : { note: "That Mac is offline, so this is how it looked last." }),
  };
}

const messageThread = (args: Record<string, unknown>, deps: VoiceToolDeps): VoiceToolResult => deliver(findThread(args, deps.state()), text(args, "message", 8_000), args.confirmBusy === true, deps);

/** Everything said to a thread goes through here, with or without a photo, and so past the same guard. */
function deliver(t: RadarThread, message: string, confirmBusy: boolean, deps: VoiceToolDeps, photo?: GlassesVisionShot): VoiceToolResult {
  const state = deps.state();
  if (!t.chat) return { sent: false, warning: `${t.name} is in terminal mode, so it can't be messaged from the phone.` };
  const link = linkOf(deps, t.macId);
  const online = onlineOf(state, t.macId);
  const open = state.devices.find((d) => d.macId === t.macId)?.asks.find((a) => a.terminalId === t.terminalId);
  // The list and the open chat arrive separately: either one saying it's working is enough.
  const busy = t.status === "working" || link.chat(t.terminalId).running;
  if (!confirmBusy) {
    if (busy) {
      const step = t.step ?? link.chat(t.terminalId).activity?.plan?.find((p) => p.status === "active")?.text;
      const on = step ? `on ${step}` : "on something";
      return { sent: false, busy: true, warning: `${t.name} is currently working ${on}. Ask the user whether to send anyway or start a new thread instead.` };
    }
    if (open) return { sent: false, waiting: true, requestId: open.requestId, warning: `${t.name} is waiting for the user to settle request ${open.requestId}. Settle that first, or ask the user whether to send anyway.` };
  }
  if (!(photo ? link.say(t.terminalId, message, "voice", [photo.picture]) : link.say(t.terminalId, message, "voice"))) throw new ToolError(`That didn't send to ${t.name}.`);
  deps.follow?.(t.macId, t.terminalId, true);
  if (photo) deps.onPhotoSent?.(photo.id, t.name);
  return { sent: true, name: t.name, ...(online ? {} : { queued: true, note: "The Mac is offline. It goes when the Mac is back." }) };
}

// ── the glasses' camera ───────────────────────────────────────────────────

const PHOTO_MESSAGE = "This is what I'm looking at, from my glasses.";
const photoMessage = (args: Record<string, unknown>): string => text(args, "message", 8_000, false) || PHOTO_MESSAGE;
const NO_PHOTO = "There's no photo from the last two minutes to send.";

/** Sends a photo, and says how to go on when the thread is busy: the photo is kept, so nobody has to look again. */
function deliverPhoto(t: RadarThread, args: Record<string, unknown>, deps: VoiceToolDeps, photo: GlassesVisionShot): VoiceToolResult {
  const r = deliver(t, photoMessage(args), args.confirmBusy === true, deps, photo);
  return r.busy || r.waiting ? { ...r, photoKept: true, next: "If the user says to send anyway, call send_glasses_photo with confirmBusy true." } : r;
}

async function lookThroughGlasses(args: Record<string, unknown>, deps: VoiceToolDeps): Promise<VoiceToolResult> {
  const purpose = LOOK_PURPOSES.find((p) => p === (args.purpose ?? "answer"));
  if (!purpose) throw new ToolError(`purpose must be one of ${LOOK_PURPOSES.join(", ")}.`);
  if (!deps.captureGlassesView) throw new ToolError("This phone can't use the glasses' camera.");
  // Whose photo it is comes first: with nobody to send it to, none is taken.
  const thread = purpose === "answer" ? null : findThread(args, deps.state());
  if (thread) photoMessage(args);
  const question = text(args, "question", 1_000, false);
  if (thread && !thread.chat && purpose === "send_to_thread") return deliver(thread, PHOTO_MESSAGE, false, deps);
  const profile: GlassesCaptureProfile = purpose !== "answer" || args.detail === "hd" || (question ? HD_QUESTION_RE.test(question) : false) ? "hd" : "fast";
  const shot = await deps.captureGlassesView(profile);
  let seen: VoiceToolResult = {};
  if (purpose !== "send_to_thread") {
    const note = `A photo from the user's glasses, taken just now.${question ? ` They ask: ${question}` : ""}`;
    seen = deps.sendVisionImage?.(shot.base64, note, shot.id)
      ? { looked: true, photoNumber: shot.no, note: "The photo comes right after this. Answer from what's in it." }
      : { looked: false, error: "The photo was taken, but it couldn't be shown to you. Don't guess what's in it." };
  }
  if (!thread) return seen;
  try {
    return { ...seen, ...deliverPhoto(thread, args, deps, shot) };
  } catch (e) {
    // They can still hear what's in it.
    return { ...seen, sent: false, error: [seen.error, wordsOf(e)].filter(Boolean).join(" ") };
  }
}

function sendGlassesPhoto(args: Record<string, unknown>, deps: VoiceToolDeps): VoiceToolResult {
  const thread = findThread(args, deps.state());
  const which = args.photo === undefined || args.photo === null ? "last" : String(args.photo).trim().toLowerCase();
  const number = which === "first" ? 1 : /^\d+$/.test(which) ? Number(which) : null;
  if (which !== "last" && number === null) throw new ToolError('photo must be "last", "first" or a photoNumber.');
  if (number !== null) {
    const kept = deps.glassesPhotos?.() ?? [];
    const named = kept.find((s) => s.no === number);
    if (named) return deliverPhoto(thread, args, deps, named);
    // Never another one in its place.
    return { sent: false, error: "That photo isn't kept any more.", ...(kept.length ? { photosKept: kept.map((s) => s.no) } : {}), next: "Say so, and ask whether to send another one or take a new one." };
  }
  const shot = deps.lastGlassesPhoto?.();
  if (!shot) return { sent: false, error: NO_PHOTO, next: "Offer to take a new one with look_through_glasses." };
  return deliverPhoto(thread, args, deps, shot);
}

/** Who "my manager", "Claude" or a thread's own name means, for a photo sent without a model to work it out. Null when it isn't one thread. */
export function threadMeant(state: MultiLinkState, to: string | null): RadarThread | null {
  const threads = allThreads(buildWorldRadar(state));
  const dev = state.devices.find((d) => d.macId === state.activeDeviceId) ?? null;
  const desk = dev?.workdesks.find((w) => w.workdeskId === state.activeWorkdeskId) ?? dev?.workdesks.find((w) => w.active) ?? dev?.workdesks[0];
  const here = threads.filter((t) => t.macId === dev?.macId && t.workdeskId === desk?.workdeskId);
  if (!to || /^(?:my |the |our )?(?:active |current )?manager$/i.test(to.trim())) return here.find((t) => t.isManager) ?? null;
  const named = threadNamedIn(buildWorldRadar(state), to);
  if (named) return named;
  const agent = SPAWNABLE.find((a) => new RegExp(`^(?:my |the )?${a}(?: code)?(?: agent| thread)?$`, "i").test(to.trim()));
  if (!agent) return null;
  const only = (list: RadarThread[]) => (list.length === 1 ? list[0] : null);
  const those = (list: RadarThread[]) => list.filter((t) => t.agent === agent && t.chat);
  return only(those(here)) ?? (those(here).length ? null : only(those(threads)));
}

function watchThread(args: Record<string, unknown>, deps: VoiceToolDeps): VoiceToolResult {
  const t = findThread(args, deps.state());
  const on = args.watch !== false;
  if (!deps.follow) throw new ToolError("Threads can't be watched in this call.");
  deps.follow(t.macId, t.terminalId, on);
  return { watching: on, name: t.name, status: t.status };
}

function handleApproval(args: Record<string, unknown>, deps: VoiceToolDeps): VoiceToolResult {
  const { ask, macId, thread } = findAsk(args, deps.state());
  if (ask.kind !== "approval") throw new ToolError("That's a question, not a permission. Use answer_question.");
  if (args.action !== "allow" && args.action !== "deny") throw new ToolError("action must be allow or deny.");
  const name = thread?.name ?? "The agent";
  if (ask.risk || !ask.allowVia.includes("voice")) {
    return { allowed: false, needsFaceId: true, spoken: `${name}'s permission needs Face ID on your phone.` };
  }
  return { handoffToLocalConfirm: true, macId, terminalId: ask.terminalId, requestId: ask.requestId, action: args.action };
}

const NO_BODY = "3D avatar isn't active right now (Orb mode or unavailable).";

function performGesture(a: Record<string, unknown>, deps: VoiceToolDeps): VoiceToolResult {
  const gesture = AVATAR_GESTURES.find((g) => g === a.gesture);
  if (!gesture) return { error: `There's no gesture like that. Use one of: ${AVATAR_GESTURES.join(", ")}.` };
  return deps.performGesture?.(gesture) ? { performed: true, gesture } : { performed: false, reason: NO_BODY };
}

const wordsOf = (e: unknown): string => (e instanceof Error ? e.message : "That didn't work.");

/**
 * Runs one tool call. Never throws: a model gets `{ error }` it can explain
 * or recover from.
 */
export async function executeVoiceTool(name: string, args: unknown, deps: VoiceToolDeps): Promise<VoiceToolResult> {
  const a = args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
  try {
    switch (name) {
      case "perform_gesture":
        return performGesture(a, deps);
      case "list_devices":
        return listDevices(deps);
      case "list_workdesks":
        return await listWorkdesks(a, deps);
      case "list_threads":
        return listThreads(a, deps);
      case "list_schedules":
        return await listSchedules(a, deps);
      case "list_artifacts":
        return await listArtifacts(a, deps);
      case "switch_view":
        return switchView(a, deps);
      case "start_task":
        return await startTask(a, deps);
      case "read_thread_summary":
        return await readThread(a, deps);
      case "list_tasks":
        return await listTasks(a, deps);
      case "answer_question":
        return answerQuestion(a, deps);
      case "start_new_thread":
        return await startThread(a, deps);
      case "create_task":
        return createTask(a, deps);
      case "message_thread":
        return messageThread(a, deps);
      case "look_through_glasses":
        return await lookThroughGlasses(a, deps);
      case "send_glasses_photo":
        return sendGlassesPhoto(a, deps);
      case "watch_thread":
        return watchThread(a, deps);
      case "wait_for_user":
        return { waiting: true };
      case "handle_approval":
        return handleApproval(a, deps);
      default:
        return { error: `There's no tool called ${name}.` };
    }
  } catch (e) {
    return { error: wordsOf(e) };
  }
}

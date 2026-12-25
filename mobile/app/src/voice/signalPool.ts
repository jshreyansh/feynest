import type { MobileAsk, MobileThread } from "../../../../shared/mobile-protocol";
import { isFinished, isWaiting, isWorking, terminalActivityOf } from "../chat/threadInboxModel";
import type { DeviceSummary, MultiLinkState } from "../link/multiHostManager";
import { RISK_LABEL } from "../link/words";
import { capWords, formatReply, numberWord, speakable } from "./earFormatter";

/**
 * What every paired Mac is doing, as one snapshot: Macs, workdesks, managers,
 * threads, open asks and task counts. Voice answers "what's running?" from
 * this, so nothing is ever sent to a chat to find out.
 * docs/architecture/meta-glasses-mode-plan.md §10.
 *
 * Pure (no React Native), tested in tests/mobile-glasses-voice.test.ts.
 */

export type RadarStatus = "working" | "waiting" | "done" | "idle";

export interface RadarThread {
  macId: string;
  workdeskId: string;
  workdesk: string;
  terminalId: string;
  name: string;
  agent: string;
  isManager: boolean;
  /** False for a terminal-mode agent: it can be watched, not messaged. */
  chat: boolean;
  status: RadarStatus;
  /** The plan step or tool it's on, while it's working. */
  step?: string;
  /** The start of its last reply. */
  lastReply?: string;
  lastAt?: string;
}

export interface RadarAsk {
  macId: string;
  workdesk: string;
  terminalId: string;
  requestId: string;
  /** The thread that asks. */
  name: string;
  kind: "question" | "approval";
  text: string;
  options?: string[];
  /** Which questions, for a board task's. */
  questions?: ReadonlyArray<{ id: string }>;
  /** Finished work waiting for a look, not a question. */
  check?: boolean;
  /** Why it can't be allowed by voice ("Deletes files"). */
  risk?: string;
  /** Where it can be settled: by voice, with Face ID on the phone, or only on the Mac. */
  settle: "voice" | "face_id" | "mac";
}

export interface RadarWorkdesk {
  workdeskId: string;
  name: string;
  /** The workdesk open on that Mac now. */
  active: boolean;
  /** Schedules the phone has loaded; 0 until it has. */
  schedules: number;
  artifacts: number;
  tasks: { needs: number; working: number; next: number };
  threads: RadarThread[];
}

/** The everyday app, or a build being worked on. One Mac can run both, as two devices. */
export type RadarChannel = "prod" | "dev";

export interface RadarDevice {
  macId: string;
  name: string;
  channel: RadarChannel;
  online: boolean;
  /** The one the phone is showing. */
  active: boolean;
  lastSeenAt?: string;
  waitingCount: number;
  scheduleCount: number;
  artifactCount: number;
  workdesks: RadarWorkdesk[];
}

export interface WorldRadar {
  devices: RadarDevice[];
  asks: RadarAsk[];
  /** Threads on Macs that are online now, plus every open ask and task. */
  totals: { working: number; waiting: number; done: number; idle: number; asks: number; openTasks: number };
}

type RadarState = Pick<MultiLinkState, "devices" | "activeDeviceId" | "chats">;

const AGENTS: Record<string, string> = { claude: "Claude", codex: "Codex", antigravity: "Antigravity", opencode: "OpenCode", terminal: "Terminal" };
const REPLY_WORDS = 14;

/**
 * One line, no markdown, cut to `words`. Agents wrote it, so it can hold
 * anything. `capWords` closes a phrase with a full stop for the ear; a label
 * or a step that had none doesn't keep it.
 */
export function snippet(text: string, words: number): string {
  const plain = speakable(text).replace(/\s+/g, " ").trim();
  const cut = capWords(plain, words).replace(/\s+/g, " ").trim();
  return cut.endsWith(".") && !plain.endsWith(".") ? cut.slice(0, -1) : cut;
}
const cleanName = (name: string): string => name.replace(/^#+\s*/, "").replace(/\s+/g, " ").trim();
const threadName = (t: MobileThread): string => cleanName(t.name) || (t.isManager ? "Manager" : (AGENTS[t.agent] ?? "Agent"));

export const CHANNEL_LABEL: Record<RadarChannel, string> = { prod: "Production", dev: "Dev" };
export const channelOf = (dev: Pick<DeviceSummary, "channel">): RadarChannel => (dev.channel === "dev" ? "dev" : "prod");
/** A Mac's name to say or show; "(Dev)" tells it from the everyday app on the same Mac. */
export const deviceLabel = (d: Pick<RadarDevice, "name" | "channel">): string => (d.channel === "dev" ? `${d.name} (Dev)` : d.name);

export const threadKey = (t: Pick<RadarThread, "macId" | "terminalId">): string => `${t.macId}|${t.terminalId}`;
/** One ask on one Mac; request ids alone can repeat between Macs. */
/** A board task keeps one request id for everything it asks, so what it asks now is part of its key: the next one is news too. */
export const askKeyOf = (macId: string, a: Pick<MobileAsk, "terminalId" | "requestId"> & { questions?: ReadonlyArray<{ id: string }> }): string =>
  `${macId}|${a.terminalId}:${a.requestId}${a.requestId.startsWith("taskreq:") && a.questions ? `#${a.questions.map((q) => q.id).join(",")}` : ""}`;

export const allThreads = (radar: WorldRadar): RadarThread[] => radar.devices.flatMap((d) => d.workdesks.flatMap((w) => w.threads));

function statusOf(t: MobileThread, asked: boolean): RadarStatus {
  if (asked || t.openAsks > 0 || isWaiting(t)) return "waiting";
  if (isWorking(t)) return "working";
  return isFinished(t) ? "done" : "idle";
}

function stepOf(t: MobileThread, state: RadarState, dev: DeviceSummary): string | undefined {
  // Only the Mac on screen has its chats loaded; its plan says more than the tool name.
  const activity = dev.macId === state.activeDeviceId ? state.chats[t.terminalId]?.activity : null;
  const step = activity?.plan?.find((p) => p.status === "active")?.text;
  if (step) return snippet(step, 10);
  return terminalActivityOf(t) === "working" && t.terminalTool ? snippet(t.terminalTool, 4) : undefined;
}

function radarAsk(ask: MobileAsk, dev: DeviceSummary): RadarAsk | null {
  if (ask.kind !== "question" && ask.kind !== "approval") return null;
  const wd = dev.workdesks.find((w) => w.threads.some((t) => t.terminalId === ask.terminalId));
  const thread = wd?.threads.find((t) => t.terminalId === ask.terminalId);
  const base = {
    macId: dev.macId,
    workdesk: wd ? cleanName(wd.name) : dev.displayName,
    terminalId: ask.terminalId,
    requestId: ask.requestId,
    name: thread ? threadName(thread) : "An agent",
    kind: ask.kind,
  };
  if (ask.kind === "approval") {
    const byVoice = !ask.risk && ask.allowVia.includes("voice");
    return { ...base, text: snippet(ask.readBack, 20), ...(ask.risk ? { risk: RISK_LABEL[ask.risk] } : {}), settle: byVoice ? "voice" : "face_id" };
  }
  const first = ask.questions[0];
  const options = first?.options?.map((o) => snippet(o.label, 8));
  const more = ask.questions.length > 1 ? ` (and ${ask.questions.length - 1} more)` : "";
  const check = ask.questions.length > 0 && ask.questions.every((q) => q.kind === "check");
  return { ...base, questions: ask.questions.map(({ id }) => ({ id })), ...(check ? { check } : {}), text: snippet(first?.question ?? "", 24) + more, ...(options?.length ? { options } : {}), settle: ask.secret ? "mac" : "voice" };
}

/** Everything on every paired Mac, from what the phone already knows. Sends nothing. */
export function buildWorldRadar(state: RadarState): WorldRadar {
  const totals = { working: 0, waiting: 0, done: 0, idle: 0, asks: 0, openTasks: 0 };
  const asks: RadarAsk[] = [];
  const devices = state.devices.map((dev): RadarDevice => {
    const mine = dev.asks.map((a) => radarAsk(a, dev)).filter((a): a is RadarAsk => a !== null);
    asks.push(...mine);
    const asking = new Set(mine.map((a) => a.terminalId));
    const workdesks = dev.workdesks.map((wd): RadarWorkdesk => {
      const { needs, working, next } = wd.taskCounts;
      totals.openTasks += needs + working + next;
      const threads = wd.threads.map((t): RadarThread => {
        const status = statusOf(t, asking.has(t.terminalId));
        // A Mac that's away left an old picture behind: don't count it as running now.
        if (dev.online) totals[status] += 1;
        const step = status === "working" ? stepOf(t, state, dev) : undefined;
        const lastReply = t.lastReply ? snippet(t.lastReply, REPLY_WORDS) : "";
        return {
          macId: dev.macId,
          workdeskId: wd.workdeskId,
          workdesk: cleanName(wd.name),
          terminalId: t.terminalId,
          name: threadName(t),
          agent: AGENTS[t.agent] ?? "Agent",
          isManager: t.isManager,
          chat: t.chat,
          status,
          ...(step ? { step } : {}),
          ...(lastReply ? { lastReply } : {}),
          ...(t.lastAt ? { lastAt: t.lastAt } : {}),
        };
      });
      const artifacts = dev.artifactsByWorkdesk?.[wd.workdeskId];
      return {
        workdeskId: wd.workdeskId,
        name: cleanName(wd.name),
        active: wd.active,
        schedules: dev.schedulesByWorkdesk?.[wd.workdeskId]?.items.length ?? 0,
        artifacts: artifacts?.loaded ? artifacts.items.length : (wd.artifactCount ?? 0),
        tasks: { needs, working, next },
        threads,
      };
    });
    return {
      macId: dev.macId,
      name: dev.displayName,
      channel: channelOf(dev),
      online: dev.online,
      active: dev.macId === state.activeDeviceId,
      ...(dev.lastSeenAt ? { lastSeenAt: dev.lastSeenAt } : {}),
      waitingCount: dev.waitingCount ?? mine.length,
      scheduleCount: workdesks.reduce((n, w) => n + w.schedules, 0),
      artifactCount: workdesks.reduce((n, w) => n + w.artifacts, 0),
      workdesks,
    };
  });
  totals.asks = asks.length;
  return { devices, asks, totals };
}

// ── for the realtime model ────────────────────────────────────────────────

const RANK: Record<RadarStatus, number> = { waiting: 0, working: 1, done: 2, idle: 3 };
/** About 500 tokens. */
export const RADAR_TEXT_CHARS = 2_000;

/** "Devices (2 paired, 1 online): Air [m1] (Production, active, 3 workdesks); Air [m2] (Dev, OFFLINE, 1 workdesk)". */
function devicesLine(radar: WorldRadar): string {
  const online = radar.devices.filter((d) => d.online).length;
  const each = radar.devices.map((d) => {
    const facts = [CHANNEL_LABEL[d.channel], ...(d.active ? ["active"] : []), ...(d.online ? [] : ["OFFLINE"]), `${d.workdesks.length} workdesk${d.workdesks.length === 1 ? "" : "s"}`];
    return `${d.name} [${d.macId}] (${facts.join(", ")})`;
  });
  return `Devices (${radar.devices.length} paired, ${online} online): ${each.join("; ") || "none"}`;
}

/**
 * The radar as short lines for a model's context. Asks come first, then the
 * threads that matter most; whatever doesn't fit is counted, not dropped
 * silently (its tools find any thread by name).
 */
export function radarText(radar: WorldRadar, maxChars = RADAR_TEXT_CHARS): string {
  const t = radar.totals;
  const lines = [devicesLine(radar), `Now: ${t.working} working, ${t.waiting} waiting, ${t.asks} open asks, ${t.openTasks} open tasks.`];
  let used = lines.join("\n").length;
  let left = 0;
  const add = (line: string, must = false): void => {
    if (!must && used + line.length + 1 > maxChars - 40) {
      left += 1;
      return;
    }
    lines.push(line);
    used += line.length + 1;
  };
  for (const d of radar.devices) {
    const desks = d.workdesks.map((w) => `${w.name} [${w.workdeskId}]${w.active ? " active" : ""} tasks ${w.tasks.needs} need you/${w.tasks.working} working/${w.tasks.next} next`);
    add(`Mac ${deviceLabel(d)} ${d.online ? "online" : "OFFLINE (last known)"}: ${desks.join("; ") || "no workdesks"}`);
  }
  for (const a of radar.asks) {
    const how = a.settle === "voice" ? "" : a.settle === "face_id" ? " (needs Face ID on the phone)" : " (answer on the Mac)";
    add(`ASK ${a.kind} from ${a.name} [${a.terminalId}] request [${a.requestId}] in ${a.workdesk}: ${a.text}${a.options ? ` Options: ${a.options.join(" | ")}` : ""}${how}`);
  }
  const threads = allThreads(radar).sort((a, b) => RANK[a.status] - RANK[b.status] || Number(b.isManager) - Number(a.isManager) || (b.lastAt ?? "").localeCompare(a.lastAt ?? ""));
  for (const th of threads) {
    const tail = th.step ? `: ${th.step}` : th.status !== "idle" && th.lastReply ? `: "${th.lastReply}"` : "";
    add(`${th.name} [${th.terminalId}]${th.isManager ? " manager" : ""}${th.chat ? "" : " terminal-only"} in ${th.workdesk}, ${th.status}${tail}`);
  }
  if (left) add(`${left} more not listed.`, true);
  return lines.join("\n");
}

const two = (n: number): string => String(n).padStart(2, "0");
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** The phone's own clock, so "this morning" means theirs. */
export function clockLine(now = new Date()): string {
  return `It's now ${DAYS[now.getDay()]} ${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}, ${two(now.getHours())}:${two(now.getMinutes())} where the user is.`;
}

// ── what changed ──────────────────────────────────────────────────────────

function changeLine(a: RadarThread, b: RadarThread, asked: boolean, settled: boolean): string | null {
  const at = `${b.name} in ${b.workdesk}`;
  const said = b.lastReply ? `: ${b.lastReply}` : ".";
  if (a.status === b.status) {
    // A turn short enough to start and end between two looks.
    return b.status === "done" && a.lastReply !== b.lastReply ? `${at} finished${said}` : null;
  }
  if (b.status === "waiting") return asked ? null : `${at} is waiting for you.`;
  if (b.status === "working") return settled || a.status === "waiting" ? `${at} was answered and is working again.` : `${at} started working.`;
  if (a.status === "working") return b.status === "done" ? `${at} finished${said}` : `${at} stopped working.`;
  // The settled ask gets its own line.
  if (a.status === "waiting") return settled ? null : `${at} isn't waiting any more.`;
  return null;
}

/**
 * One short line for each thing that changed: a thread finished, started or
 * got stuck, an ask came in or was settled, a Mac went away or came back.
 */
export function diffWorldRadar(prev: WorldRadar, next: WorldRadar): string[] {
  const out: string[] = [];
  const key = (a: RadarAsk) => askKeyOf(a.macId, a);
  const had = new Set(prev.asks.map(key));
  const has = new Set(next.asks.map(key));
  const newAsks = next.asks.filter((a) => !had.has(key(a)));
  const gone = prev.asks.filter((a) => !has.has(key(a)));
  for (const a of newAsks) {
    const verb = a.check ? "finished a task and waits for the user's look" : a.kind === "question" ? "asks" : "needs permission";
    const how = a.settle === "face_id" ? " Needs Face ID on the phone." : a.settle === "mac" ? " Answer it on the Mac." : "";
    out.push(`${a.name} in ${a.workdesk} ${verb}: ${a.text}${a.options ? ` Options: ${a.options.join(", ")}.` : ""}${how} [${a.terminalId}] request [${a.requestId}]`);
  }
  const askedNow = new Set(newAsks.map(threadKey));
  const settledNow = new Set(gone.map(threadKey));
  const before = new Map(allThreads(prev).map((t) => [threadKey(t), t]));
  const told = new Set<string>();

  for (const d of next.devices) {
    const old = prev.devices.find((x) => x.macId === d.macId);
    if (old && old.online !== d.online) out.push(d.online ? `${deviceLabel(d)} is back online.` : `${deviceLabel(d)} went offline.`);
    // Away, or its threads are only now loading: not news, one by one.
    if (!d.online || !old?.workdesks.length) continue;
    for (const t of d.workdesks.flatMap((w) => w.threads)) {
      const was = before.get(threadKey(t));
      const line = was
        ? changeLine(was, t, askedNow.has(threadKey(t)), settledNow.has(threadKey(t)))
        : askedNow.has(threadKey(t))
          ? null
          : `${t.name} in ${t.workdesk} is new, ${t.status}.`;
      if (!line) continue;
      told.add(threadKey(t));
      out.push(line);
    }
  }
  for (const a of gone) if (!told.has(threadKey(a))) out.push(`${a.name} in ${a.workdesk}: its ${a.kind === "question" ? "question" : "permission"} was settled.`);
  return out.map((l) => l.replace(/\s+/g, " ").trim());
}

/** Threads whose turn ended between two looks, for the quiet cue. */
export function finishedBetween(prev: WorldRadar, next: WorldRadar): RadarThread[] {
  const before = new Map(allThreads(prev).map((t) => [threadKey(t), t]));
  const online = new Set(next.devices.filter((d) => d.online).map((d) => d.macId));
  return allThreads(next).filter((t) => online.has(t.macId) && t.status === "done" && before.get(threadKey(t))?.status === "working");
}

/**
 * How the turns of these threads (`threadKey`) ended between two looks: with
 * an answer, or by stopping or closing without one.
 */
export function endedBetween(prev: WorldRadar, next: WorldRadar, of: ReadonlySet<string>): Array<{ thread: RadarThread; how: "finish" | "failure" }> {
  const now = new Map(allThreads(next).map((t) => [threadKey(t), t]));
  const there = (radar: WorldRadar) => new Set(radar.devices.filter((d) => d.online && d.workdesks.length).map((d) => d.macId));
  const [was, is] = [there(prev), there(next)];
  return allThreads(prev).flatMap((a): Array<{ thread: RadarThread; how: "finish" | "failure" }> => {
    // A Mac that's away or only now loading says nothing about how its threads ended.
    if (!of.has(threadKey(a)) || !was.has(a.macId) || !is.has(a.macId)) return [];
    const b = now.get(threadKey(a));
    if (!b) return a.status === "working" ? [{ thread: a, how: "failure" }] : [];
    if (b.status === "done" && (a.status !== "done" || a.lastReply !== b.lastReply)) return [{ thread: b, how: "finish" }];
    return a.status === "working" && b.status === "idle" ? [{ thread: b, how: "failure" }] : [];
  });
}

// ── said out loud ─────────────────────────────────────────────────────────

/** How many threads or asks are named before "and three more". */
const SPOKEN_LIST = 3;
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const stop = (s: string): string => (/[.?!…]$/.test(s) ? s : `${s}.`);

function listed<T>(items: readonly T[], line: (t: T) => string): string {
  const more = items.length - SPOKEN_LIST;
  return [...items.slice(0, SPOKEN_LIST).map(line), ...(more > 0 ? [`And ${numberWord(more)} more.`] : [])].join(" ");
}

function spokenRunning(radar: WorldRadar): string {
  const online = new Set(radar.devices.filter((d) => d.online).map((d) => d.macId));
  const working = allThreads(radar).filter((t) => t.status === "working" && online.has(t.macId));
  if (!working.length) return "Nothing's running.";
  return `${cap(numberWord(working.length))} running. ${listed(working, (t) => stop(`${t.name} in ${t.workdesk}${t.step ? `, on ${t.step}` : ""}`))}`;
}

function spokenWaiting(radar: WorldRadar): string {
  const asking = new Set(radar.asks.map(threadKey));
  const online = new Set(radar.devices.filter((d) => d.online).map((d) => d.macId));
  // Waiting at a prompt on the Mac, with nothing the phone can answer.
  const stuck = allThreads(radar).filter((t) => t.status === "waiting" && !asking.has(threadKey(t)) && online.has(t.macId));
  const n = radar.asks.length + stuck.length;
  if (!n) return "Nothing's waiting for you.";
  const lines = [
    ...radar.asks.map((a) => stop(`${a.name} in ${a.workdesk} ${a.kind === "question" ? "asks" : "needs permission"}: ${snippet(a.text, 14)}`)),
    ...stuck.map((t) => `${t.name} in ${t.workdesk} is waiting on your Mac.`),
  ];
  return `${cap(numberWord(n))} waiting for you. ${listed(lines, (l) => l)}`;
}

/** The answer to "what's running?", "what's waiting?" or "status". */
export function spokenRadar(radar: WorldRadar, about: "status" | "running" | "waiting"): string {
  if (!radar.devices.length) return "No Mac is paired yet.";
  const away = radar.devices.filter((d) => !d.online);
  const offline = away.length ? ` ${away.map(deviceLabel).join(" and ")} ${away.length > 1 ? "are" : "is"} offline.` : "";
  if (away.length === radar.devices.length && !radar.asks.length) return offline.trim();
  if (about === "running") return spokenRunning(radar) + offline;
  if (about === "waiting") return spokenWaiting(radar) + offline;
  const waits = radar.asks.length || radar.totals.waiting;
  if (!waits && !radar.totals.working) return `All quiet. Nothing's running, and nothing's waiting for you.${offline}`;
  return `${waits ? `${spokenWaiting(radar)} ` : ""}${spokenRunning(radar)}${waits ? "" : " Nothing's waiting for you."}${offline}`;
}

/** The one thread named in what was said ("what's the QA reviewer doing?"), or null. */
export function threadNamedIn(radar: WorldRadar, said: string): RadarThread | null {
  const norm = (s: string) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
  const heard = norm(said);
  const hits = allThreads(radar).filter((t) => norm(t.name).trim().length > 1 && heard.includes(norm(t.name)));
  const longest = Math.max(0, ...hits.map((t) => t.name.length));
  const best = hits.filter((t) => t.name.length === longest);
  if (best.length < 2) return best[0] ?? null;
  const inDesk = best.filter((t) => heard.includes(norm(t.workdesk)));
  return inDesk.length === 1 ? inDesk[0] : null;
}

/** Where one thread stands, in a sentence. `reply` is its last reply in full, if there is one. */
export function spokenThread(t: RadarThread, reply?: string): { first: string; more: string[] } {
  const at = `${t.name} in ${t.workdesk}`;
  if (reply && (t.status === "done" || t.status === "idle")) {
    // The reply's own verdict ("Done.", "Blocked.") says how it ended.
    const ear = formatReply(reply);
    return { first: `${at}. ${ear.first}`, more: ear.more };
  }
  const lead =
    t.status === "working" ? `${at} is working${t.step ? ` on ${t.step}` : ""}.`
    : t.status === "waiting" ? `${at} is waiting for you.`
    : t.status === "done" ? `${at} is done.`
    : `${at} is idle.`;
  return { first: lead, more: [] };
}

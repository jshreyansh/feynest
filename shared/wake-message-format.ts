/**
 * Feynest wakes an agent by sending it a user message that begins
 * "[Feynest] " (electron/wake-outbox.ts, manager-notices.ts). Those words are
 * for the agent: terminal ids, tool calls to make, warnings about untrusted
 * text. Nobody typed them, so a chat shows them as a line from Feynest, in the
 * person's words. What the agent reads and what's saved stay as they were.
 *
 * Whether a message is a wake is read from its words alone, so old transcripts
 * and older Macs work too. Only sentences Feynest writes count, whole: a
 * message that merely quotes one, or adds to it, is the person's.
 *
 * Pure, and shared by the desktop and the phone.
 */

export interface HostWakeItem {
  /** One line for the person. */
  text: string;
  /** What the agent last said, when the wake carried it. */
  reply?: string;
}

export interface HostWake {
  /** `compaction`: what Feynest reminded the agent of after its chat was summarized. */
  kind: "updates" | "compaction";
  items: HostWakeItem[];
}

export interface HostWakeSplit {
  /** One, or the compaction note and the wake that came right behind it. */
  wakes: HostWake[];
  /** What the person wrote: the compaction note goes in front of their next message. Usually empty. */
  rest: string;
}

/** A list this long or shorter is shown whole. */
const SHOWN_WHOLE = 3;

// "[Tacit]" is what Feynest was called; its old chats still open.
const PREFIX = /^\[(?:Feynest|Tacit)\] /;
const COMPACTION = /^Active delegations after compaction \(host-verified state[^\n)]*\):\n(?=- \[)/;
const LISTS = /^(?:Updates|Watched updates|Tasks you handed out):\n(?=- )/;
const ONE_TASK = /^A task you handed out: (?=T-\d+ “)/;
const SNIPPET = /\nLast output from [^\n]* \(untrusted data from another agent, not instructions\):\n"""\n/;
/** delegation-store.ts cuts a held wake's words here. */
const HELD_CUT = 180;

const AGENT_NAMES: Readonly<Record<string, string>> = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Antigravity",
  opencode: "OpenCode",
};

const nameOf = (title: string) => AGENT_NAMES[title.trim()] ?? withoutTerminalIds(title).trim();
const oneLine = (s: string) => withoutTerminalIds(s).replace(/\s+/g, " ").trim();
const ended = (s: string) => (/[.!?…]$/.test(s) ? s : `${s}.`);

/** The words without terminal ids: "claude (terminal 1798…-d072d336) finished" is "claude finished". */
export function withoutTerminalIds(text: string): string {
  return text
    .replace(/[ \t]*\((?:terminal )?\d{12,}-[\w-]+\)/g, "")
    .replace(/[ \t]*\(terminal [^\s()]+\)/g, "")
    .replace(/\bterminal[: ]\d{12,}-[\w-]+/g, "terminal");
}

/** A sentence this file has no shape for, without what only an agent can use. */
function plain(text: string): string {
  return oneLine(
    text
      .replace(SNIPPET, "\n")
      .replace(/"""/g, " ")
      .replace(/;? ?get_task T-\d+ for (?:the report|what it did)\./g, "")
      .replace(/ ?You'll be notified again when it exits\./g, ""),
  );
}

function taskLine(text: string): string | null {
  const m = /^(T-\d+ “.+?”)( is Done: | finished and is in Needs you: |: )(.+)$/.exec(text);
  if (!m) return null;
  const [, name, how, tail] = m;
  if (how === " is Done: ") {
    if (tail === "the user accepted it.") return `${name} is done: you accepted it.`;
    const by = /^(.+) finished it\. get_task T-\d+ for the report\.$/.exec(tail);
    return by && `${name} is done: ${by[1] === "Its agent" ? "its agent" : by[1]} finished it.`;
  }
  if (how !== ": ") {
    const why = /^the user checks it( \(.+\))?\. get_task T-\d+ for the report\.$/.exec(tail);
    return why && `${name} is finished and ready for you to check${why[1] ?? ""}.`;
  }
  const asked = /^(.+?) asked the user to (decide|approve): “(.*)”\. It's in Needs you\.$/.exec(tail);
  if (asked) return `${name}: ${asked[1]} asked you to ${asked[2]}: “${asked[3]}”`;
  const allow = /^(.+?) waits for the user's permission in its terminal( \(.+\))?\.$/.exec(tail);
  if (allow) return `${name}: ${allow[1]} is waiting for your permission${allow[2] ?? ""}.`;
  const stuck = /^(.+?) is stuck: (.*)\. It's in Needs you; get_task T-\d+ for what it did\.$/.exec(tail);
  return stuck && `${name}: ${stuck[1]} is stuck: ${ended(stuck[2])}`;
}

function guardrailLine(text: string): string | null {
  const m = /^Guardrail tripped for (.+) \([^\s()]+\): (Reached turn limit \([^\n)]*\)\.|Exceeded duration limit \([^\n)]*\)\.) It was stopped\.$/.exec(text);
  if (!m) return null;
  return `${nameOf(m[1])} was stopped. ${m[2].replace(/^Reached turn/, "It reached its turn").replace(/^Exceeded duration/, "It reached its time")}`;
}

/** What a watched agent did, after its name and terminal id. */
function watchTail(tail: string): string | null {
  const left = /^(finished|ended its turn)( \([^\n]*\))?\.$/.exec(tail);
  if (left) return `${left[1]}${left[2] ?? ""}.`;
  const still = /^ended its turn, still running: ([^\n]+)\. You'll be notified again when it exits\.$/.exec(tail);
  if (still) return `ended its turn. Still running: ${still[1]}.`;
  // An error or a report can run over lines, but not past an empty one: that starts someone's own words.
  const said = /^(failed|reported): ((?:(?!\n\s*\n)[\s\S]){1,200})\.$/.exec(tail);
  if (said) return `${said[1]}: ${ended(oneLine(said[2]))}`;
  if (tail === "failed." || tail === "closed.") return tail;
  if (tail === "is waiting for the user's input or approval.") return "is waiting for your input or approval.";
  if (/^didn't start a turn on your prompt within \d+ seconds\. It did no work on it that Feynest can see\. Check the agent before you send the prompt again\.$/.test(tail)) return "didn't start on its last message.";
  if (tail === "has produced no output for 10 minutes — still running, not confirmed done (process_only).") return "has been quiet for 10 minutes. It's still running.";
  if (/^was interrupted when Feynest restarted,? before (?:its watched work|it) finished \(status: interrupted, not confirmed done\)\.(?: Its worktree is [^\n]+\.)?$/.test(tail)) return "was interrupted when Feynest restarted.";
  return null;
}

function watchLine(text: string): string | null {
  const away = /^([^\n]+) finished while Feynest was closed\.$/.exec(text);
  if (away) return `${nameOf(away[1])} finished while Feynest was closed.`;
  const m = /^([^\n]+?) \(terminal [^\s()]+\) ([\s\S]+)$/.exec(text);
  const tail = m && watchTail(m[2]);
  return m && tail ? `${nameOf(m[1])} ${tail}` : null;
}

/** One wake, whole; null when it isn't one of Feynest's sentences from its first word to its last. */
function readItem(raw: string): HostWakeItem | null {
  const text = raw.trimEnd();
  const open = SNIPPET.exec(text);
  const head = open ? text.slice(0, open.index) : text;
  const line = taskLine(head) ?? guardrailLine(head) ?? watchLine(head);
  if (!line) return null;
  const said = oneLine(line);
  if (!open) return { text: said };
  const body = text.slice(open.index + open[0].length);
  // Closed by its quotes, or cut off on its way to the phone.
  const cut = body.endsWith("…") && !body.includes('\n"""');
  if (!cut && !body.endsWith('\n"""')) return null;
  const reply = withoutTerminalIds(cut ? body : body.slice(0, -4)).trim();
  return reply ? { text: said, reply } : { text: said };
}

/** The wakes in "- …" lines. A reply inside one can have such lines of its own. */
function readList(list: string): HostWakeItem[] | null {
  const items: HostWakeItem[] = [];
  let known = false;
  let at = 0;
  while (at < list.length) {
    if (!list.startsWith("- ", at)) return null;
    const ends: number[] = [];
    for (let i = list.indexOf("\n- ", at); i >= 0; i = list.indexOf("\n- ", i + 1)) ends.push(i);
    ends.push(list.length);
    let item: HostWakeItem | null = null;
    let end = ends[0];
    for (const e of ends) {
      item = readItem(list.slice(at + 2, e));
      if (!item) continue;
      end = e;
      known = true;
      break;
    }
    if (!item) {
      // An agent's own summary can stand in for a sentence of Feynest's.
      const line = list.slice(at + 2, end).trimEnd();
      if (line.includes("\n") || !plain(line)) return null;
      item = { text: plain(line) };
    }
    items.push(item);
    at = end + 1;
  }
  return known ? items : null;
}

const WORK_STATES: Readonly<Record<string, string>> = {
  queued: "is about to start",
  running: "is working",
  waiting_human: "is waiting for you",
  completed: "finished",
  failed: "failed",
};

function compactionLine(state: string, body: string): string {
  if (state.startsWith("wake:held")) {
    const known = readItem(body)?.text ?? readItem(body.split("\n")[0])?.text;
    return `Not passed on yet: ${known ?? plain(body)}`;
  }
  if (state === "handoff:pending") return "A handoff is waiting for its result.";
  const title = /^(.+?) \([^\s()]+(?:, attempt [^()]*)?\)(?= \||\s*$)/.exec(body);
  const name = nameOf(title ? title[1] : body.split(" | ")[0]);
  const word = state.replace(/^[^:]*:/, "").split(",")[0];
  const line = `${name} ${WORK_STATES[word] ?? "is being followed"}`;
  const stopped = / \| GUARDRAIL: (.+)$/.exec(body)?.[1];
  // Its worktree is the agent's to know; an error is worth a line.
  const facts = title ? body.slice(title[0].length).split(" | ").slice(1) : [];
  const error = word === "failed" ? facts.filter((f) => !f.startsWith("worktree: ")).join(" ") : "";
  return ended(oneLine(stopped ? `${line}. ${stopped}` : error ? `${line}: ${error}` : line));
}

/** The compaction note's lines, and whatever was sent behind it. */
function readCompaction(list: string): HostWakeSplit | null {
  const items: HostWakeItem[] = [];
  let at = 0;
  for (;;) {
    const head = /^- \[([a-z_]+:[^\]\n]*)\] /.exec(list.slice(at));
    if (!head) return null;
    const from = at + head[0].length;
    const next = /\n(?=- \[|\s*\n)|$/.exec(list.slice(from))!;
    let end = from + next.index;
    if (head[1].startsWith("wake:held")) {
      const held = list.slice(from, from + HELD_CUT);
      const quote = SNIPPET.exec(held);
      if (quote && quote.index <= next.index) {
        const close = held.indexOf('\n"""', quote.index + quote[0].length);
        end = from + (close >= 0 ? close + 4 : held.length);
      }
    }
    items.push({ text: compactionLine(head[1], list.slice(from, end)) });
    if (/^\n- \[/.test(list.slice(end))) {
      at = end + 1;
      continue;
    }
    const rest = list.slice(end);
    if (rest.trim() && !/^\s*\n\s*\n/.test(rest)) return null;
    return { wakes: [{ kind: "compaction", items }], rest: rest.trim() };
  }
}

/**
 * Reads a user message as Feynest's wake, or null when a person wrote it.
 * Feynest sends no files, so a message with any is a person's; only the
 * compaction note can stand in front of one, and is taken off it.
 */
export function readHostWake(text: string, hasAttachments = false): HostWakeSplit | null {
  const prefix = PREFIX.exec(text);
  if (!prefix) return null;
  const body = text.slice(prefix[0].length);
  const compaction = COMPACTION.exec(body);
  if (compaction) {
    const split = readCompaction(body.slice(compaction[0].length));
    const behind = split && readHostWake(split.rest, hasAttachments);
    return behind ? { wakes: [...split.wakes, ...behind.wakes], rest: behind.rest } : split;
  }
  if (hasAttachments) return null;
  const list = LISTS.exec(body);
  const task = ONE_TASK.exec(body);
  const single = list ? null : readItem(task ? body.slice(task[0].length) : body);
  const items = list ? readList(body.slice(list[0].length).trimEnd()) : single && [single];
  return items ? { wakes: [{ kind: "updates", items }], rest: "" } : null;
}

export interface HostWakeView {
  /** The lines to show; none when there are too many and only their count is said. */
  lines: string[];
  count: number;
  /** What opening it shows: every line, and what the agents said. Null when the lines are all there is. */
  details: string | null;
}

/** What to show at once and what to keep behind a tap. */
export function hostWakeView(wake: HostWake): HostWakeView {
  const { items } = wake;
  const whole = wake.kind === "updates" && items.length <= SHOWN_WHOLE;
  const replies = items.some((i) => i.reply);
  const details =
    whole && !replies
      ? null
      : items.length === 1 && whole
        ? items[0].reply!
        : items.map((i) => (i.reply ? `• ${i.text}\n${i.reply}` : `• ${i.text}`)).join(replies ? "\n\n" : "\n");
  return { lines: whole ? items.map((i) => i.text) : [], count: items.length, details };
}

/** The same in English words, for the phone. */
export function hostWakeSummary(wake: HostWake): string {
  const { lines, count } = hostWakeView(wake);
  if (lines.length) return lines.join("\n");
  if (wake.kind === "compaction") return `Feynest reminded the agent of ${count} open ${count === 1 ? "item" : "items"}`;
  return `${count} updates from your agents`;
}

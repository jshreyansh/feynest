import { HistoryPolicy } from './history-policy';
import fs from "node:fs";
import path from "node:path";
import { detectHarnessText, detectLegacyAppText } from "../shared/capture";
import {
  normalizeCaptureEntry,
  type CaptureEntry,
  type CaptureEntryView,
  type CaptureNodeRef,
  type LegacyCaptureEntry,
} from "../shared/capture";
import {
  recall,
  type RecallDoc,
  type RecallHit,
  type RecallQuery,
} from "../shared/recall";

/**
 * Makes the decision record and the workspace journal readable.
 *
 * Both were write-only: the record had no reader at all, and the journal was
 * only ever surfaced as "the ten most recent entries" — fine for picking up
 * where someone left off, useless for "have I done this before".
 *
 * Loaded fresh when the files change rather than watched, because the manager
 * asks a handful of times a session and a full parse of a year of record is
 * milliseconds (see the note in shared/recall.ts on why this is not a vector
 * store). A cache keyed on mtime keeps repeated questions cheap without going
 * stale after the agent writes something new.
 */
export class RecallService {
  private cache: { docs: RecallDoc[]; signature: string } | null = null;

  constructor(
    private readonly recordDir: string,
    /** Resolves the workspace journal directory for the active canvas. */
    private readonly journalDir: () => string | null,
  ) {}

  /** `extra`: more documents to search with these, such as memory notes. */
  query(q: RecallQuery, now = Date.now(), extra: readonly RecallDoc[] = []): RecallHit[] {
    return recall(extra.length ? [...this.load(), ...extra] : this.load(), q, now);
  }

  /**
   * Compact orientation for a manager that has just been handed the role.
   *
   * Deliberately not "the last N entries": a fresh holder needs to know what
   * this workspace is FOR before it needs to know what happened most recently.
   * So — what the user has been asking for, what got abandoned, and only then
   * the latest journal notes.
   */
  digest(limits = { asks: 8, abandoned: 5, notes: 5 }): string {
    const docs = this.load();
    const lines: string[] = [];

    // Only asks that say something: "hey", "ok", "stop it" tell the next
    // manager nothing, and repeats say it once.
    const seen = new Set<string>();
    const asks = docs
      .filter((d) => d.origin === "record" && d.kind === "prompt" && !d.source && isSubstantiveAsk(d.summary))
      .reverse()
      .filter((d) => {
        const key = d.summary.toLowerCase().replace(/\s+/g, " ").slice(0, 120);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, limits.asks);
    if (asks.length) {
      lines.push("What the user has been asking for (most recent first):");
      for (const a of asks) lines.push(`  - ${a.summary}`);
    }

    const abandoned = this.findAbandoned(docs).slice(-limits.abandoned).reverse();
    if (abandoned.length) {
      lines.push("", "Tried and dropped — worth not repeating:");
      for (const a of abandoned) lines.push(`  - ${a}`);
    }

    // "Took over the manager role" is every holder's first line, not news.
    const notes = docs.filter((d) => d.origin === "journal" && !ROLE_TAKEOVER.test(d.summary)).slice(-limits.notes).reverse();
    if (notes.length) {
      lines.push("", "Recent journal notes:");
      for (const n of notes) lines.push(`  - ${n.summary}`);
    }

    return lines.join("\n");
  }

  /**
   * Nodes created and then closed shortly after.
   *
   * This is the signal that exists nowhere else — a transcript records what was
   * tried, never what was given up on. Derived at read time rather than stored,
   * so the writer stays dumb and the threshold can change without a migration.
   */
  private findAbandoned(docs: RecallDoc[], withinMs = 5 * 60 * 1000): string[] {
    const spawned = new Map<string, RecallDoc>();
    const out: string[] = [];
    for (const doc of docs) {
      if (doc.origin !== "record") continue;
      const node = doc.nodes[0];
      if (!node) continue;
      if (doc.kind === "spawn") spawned.set(node, doc);
      else if (doc.kind === "close") {
        const start = spawned.get(node);
        if (!start) continue;
        const lived = new Date(doc.at).getTime() - new Date(start.at).getTime();
        if (lived >= 0 && lived <= withinMs) {
          const secs = Math.round(lived / 1000);
          // Only the detail, not the whole summary — that already begins with
          // the node id this line opens with.
          const detail = start.summary.includes(" — ")
            ? ` (${start.summary.split(" — ").slice(1).join(" — ")})`
            : "";
          out.push(`${node} — opened and closed after ${secs}s${detail}`);
        }
        spawned.delete(node);
      }
    }
    return out;
  }

  private load(): RecallDoc[] {
    const files = this.listFiles();
    const barrier = path.join(this.recordDir, '.history.json');
    const barrierSignature = fs.existsSync(barrier) ? fs.readFileSync(barrier, 'utf8') : '';
    const signature = barrierSignature + files.map((f) => `${f.path}:${f.mtimeMs}`).join("|");
    if (this.cache?.signature === signature) return this.cache.docs;

    const docs: RecallDoc[] = [];
    for (const file of files) {
      try {
        if (file.kind === "record") docs.push(...readRecordFile(file.path));
        else docs.push(...readJournalFile(file.path));
      } catch {
        // One unreadable file must not cost the whole history.
      }
    }
    docs.sort((a, b) => a.at.localeCompare(b.at));
    this.cache = { docs, signature };
    return docs;
  }

  /**
   * Newest-first slice of the decision record, for the UI's Activity tab.
   *
   * Walks files newest-first and stops the moment `limit` is met, so opening
   * the tab reads a file or two rather than parsing a year of history. The
   * digest path deliberately does the opposite — it loads everything and
   * caches on mtime — because it is asked once a session and this is asked
   * every time someone clicks refresh.
   */
  listRecord(
    options: { limit?: number; canvasId?: string | null } = {},
  ): CaptureEntryView[] {
    const limit = Math.max(1, Math.min(options.limit ?? 200, 2000));
    const canvasId = options.canvasId ?? null;

    let files: string[];
    try {
      files = fs
        .readdirSync(this.recordDir)
        .filter((name) => name.endsWith(".jsonl"))
        // File names are ISO dates, so lexical order is chronological.
        .sort()
        .reverse()
        .map((name) => path.join(this.recordDir, name));
    } catch {
      return []; // No record directory yet — an empty history, not an error.
    }

    const policy = new HistoryPolicy(this.recordDir);
    const out: CaptureEntryView[] = [];
    // A drawing request is one line: how it ended, which is newer, stands
    // for its asking too. One not answered yet shows as asked.
    const ended = new Set<string>();
    for (const filePath of files) {
      let lines: string[];
      try {
        lines = fs.readFileSync(filePath, "utf-8").split("\n");
      } catch {
        continue; // One unreadable day must not cost the rest.
      }
      const base = path.basename(filePath);
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i].trim()) continue;
        let entry: CaptureEntry;
        try {
          entry = normalizeCaptureEntry(
            JSON.parse(lines[i]) as CaptureEntry | LegacyCaptureEntry,
          );
        } catch {
          continue; // a truncated tail is normal on a hard kill
        }
        if (!policy.entryAllowed(entry)) continue;
        // Entries written before the renderer reported a canvas carry null,
        // and those belong to every canvas rather than none.
        if (canvasId && entry.canvas && entry.canvas !== canvasId) continue;
        if (entry.kind === "drawing_request") {
          if (entry.state === "asked" && ended.has(entry.request)) continue;
          if (entry.state !== "asked") ended.add(entry.request);
        }
        out.push({
          id: `${base}#${i}`,
          at: entry.at,
          kind: entry.kind,
          summary: summarize(entry),
          nodes: nodesOf(entry),
          intent: entry.intent,
          canvas: entry.canvas,
          actorKind: entry.actor_identity?.kind ?? "system",
          taskId: entry.task_id ?? null,
          ...(runDetail(entry) ? { run: runDetail(entry)! } : {}),
          ...(entry.kind === "drawing_request" ? { drawings: entry.targets } : {}),
        });
        if (out.length >= limit) return out;
      }
    }
    return out;
  }

  private listFiles(): Array<{ path: string; mtimeMs: number; kind: "record" | "journal" }> {
    const out: Array<{ path: string; mtimeMs: number; kind: "record" | "journal" }> = [];
    const scan = (dir: string | null, kind: "record" | "journal", ext: string) => {
      if (!dir) return;
      try {
        for (const name of fs.readdirSync(dir)) {
          if (!name.endsWith(ext)) continue;
          // The journal index lists the notes; surfacing it as a note of its
          // own puts "# Memory Index" in every digest.
          if (kind === "journal" && name.toLowerCase() === "memory.md") continue;
          const p = path.join(dir, name);
          out.push({ path: p, mtimeMs: fs.statSync(p).mtimeMs, kind });
        }
      } catch {
        // Directory may not exist yet — an empty history, not an error.
      }
    };
    scan(this.recordDir, "record", ".jsonl");
    scan(this.journalDir(), "journal", ".md");
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }
}

const ROLE_TAKEOVER = /\b(took over|assumed|taking over|picked up)\b.*\b(manager|workspace|workdesk)\b.*\brole\b|\brole assumed\b/i;
const CHATTER = /^(hi|hey+|hello|yo|ok(ay)?|k|thanks?|thank you|ty|yes|no|yep|nope|sure|cool|nice|great|stop( it)?|wait|continue|go( ahead| on)?|test(ing)?|ping)[\s.!?]*$/i;

/** An ask with something in it: not a greeting, a one-word nudge or a typo-length line. */
export function isSubstantiveAsk(text: string): boolean {
  const t = text.trim();
  if (t.length < 12 && t.split(/\s+/).length < 3) return false;
  return !CHATTER.test(t);
}

/** One line of prose describing an entry, for a reader rather than a parser. */
const WORKER_STATE_WORDS = {
  turn_completed: "finished its turn",
  waiting_for_human: "is waiting for a person",
  errored: "stopped with an error",
} as const;

const RUN_END_WORDS = {
  ended: "ended",
  superseded: "ended: a new task started",
  idle: "ended after 5 quiet minutes",
} as const;

/** What the Activity tab needs to head a task's group with. */
function runDetail(entry: CaptureEntry): CaptureEntryView["run"] | null {
  switch (entry.kind) {
    case "run_started":
      return { goal: entry.goal, by: entry.started_by };
    case "run_named":
      return { goal: entry.goal, by: entry.by };
    case "run_ended":
      return { by: entry.by, reason: entry.reason };
    default:
      return null;
  }
}

export function summarize(entry: CaptureEntry): string {
  switch (entry.kind) {
    case "prompt":
      return entry.text ? entry.text.replace(/\s+/g, " ").slice(0, 220) : "(empty prompt)";
    case "spawn":
      return `opened ${entry.node}${entry.detail ? ` — ${entry.detail.replace(/\s+/g, " ").slice(0, 160)}` : ""}`;
    case "wire":
      return `connected ${entry.from} to ${entry.to} (${entry.origin})`;
    case "unwire":
      return `disconnected ${entry.from} from ${entry.to}`;
    case "retype_wire":
      return `rewired ${entry.from} to ${entry.to}: ${entry.previous_type} became ${entry.connection_type}`;
    case "redirect_wire":
      return entry.two_way
        ? `made the wire between ${entry.from} and ${entry.to} two-way`
        : `made the wire run one way, from ${entry.from} to ${entry.to}`;
    case "edit_wire": {
      const changes: string[] = [];
      if (entry.purpose !== undefined) {
        changes.push(entry.purpose ? `its purpose is now "${entry.purpose}"` : "its purpose was cleared");
      }
      if (entry.rule) changes.push(entry.rule);
      if (entry.track) changes.push(`hand-offs along it are tracked: ${entry.track}`);
      if (entry.role !== undefined) changes.push(entry.role ? `its far end plays the ${entry.role} role` : "its role was cleared");
      if (entry.note_mode) {
        changes.push(entry.note_mode === "reread" ? "the agent now rereads the note as standing context" : "the note is now sent by hand");
      }
      if (entry.browser_access) {
        changes.push(entry.browser_access === "read" ? "it is now read-only" : "it can drive the page again");
      }
      return `changed the wire from ${entry.from} to ${entry.to}: ${changes.join("; ") || "no change"}`;
    }
    case "tracked_handoff":
      return entry.state === "started"
        ? `handed tracked work from ${entry.from} to ${entry.to} (${entry.dir})`
        : `tracked hand-off from ${entry.from} to ${entry.to}: ${entry.state}${entry.stuck_reason ? ` (${entry.stuck_reason})` : ""}`;
    case "close":
      return `closed ${entry.node}${entry.reason ? ` — ${entry.reason.replace(/\s+/g, " ").slice(0, 160)}` : ""}`;
    case "rename":
      return `renamed ${entry.node} to "${entry.title}"`;
    case "drawing_request":
      return drawingRequestWords(entry);
    case "manager":
      return entry.node ? `${entry.node} became the workdesk manager` : "workdesk manager unassigned";
    case "browser_action":
      return `${entry.ok ? "used" : "failed"} ${entry.action} on ${entry.node} via ${entry.backend}${entry.url ? ` — ${entry.url}` : ""}${entry.error ? ` — ${entry.error}` : ""}`;
    case "spawn_refused":
      return `refused another ${entry.node_kind} for ${entry.by}: ${entry.open} of ${entry.limit} already open`;
    case "worker_state":
      return `${entry.node} ${WORKER_STATE_WORDS[entry.state]}${entry.detail ? ` — ${entry.detail.replace(/\s+/g, " ").slice(0, 160)}` : ""}`;
    case "session":
      return `${entry.node} is running ${entry.provider} session ${entry.session_id}`;
    case "journal_write":
      return `${entry.by} ${entry.tool === "forget" ? "marked outdated in" : "wrote to"} the ${entry.scope === "workspace" ? "workdesk journal" : entry.scope === "project" ? "project memory" : `${entry.scope} memory`} — ${entry.title.replace(/\s+/g, " ").slice(0, 160)}${entry.tainted ? ` (after reading web content: ${entry.taint_sources.map((read) => read.url ?? read.source).join(", ")})` : ""}`;
    case "handoff":
      return `${entry.via === "paste" ? "pasted" : "dropped"} ${handoffWhat(entry)} into ${entry.to} from ${entry.from === "external" ? "outside Feynest" : entry.from === "app" ? "Feynest's panels" : entry.from}${entry.attribution === "inferred" ? " (inferred)" : ""}`;
    case "run_started":
      return `task started${entry.started_by === "auto" ? " automatically" : entry.started_by === "user" ? "" : ` by ${entry.started_by}`}${entry.goal ? ` — ${entry.goal.replace(/\s+/g, " ").slice(0, 160)}` : ""}`;
    case "run_named":
      return entry.goal_source === "agent_title"
        ? `task named from the agent's session title — ${entry.goal.replace(/\s+/g, " ").slice(0, 160)}`
        : `task ${entry.by === "user" ? "renamed" : `named by ${entry.by}`} — ${entry.goal.replace(/\s+/g, " ").slice(0, 160)}`;
    case "run_ended":
      return `task ${RUN_END_WORDS[entry.reason]}${entry.reason === "ended" && entry.by !== "user" ? ` by ${entry.by}` : ""}`;
    case "topology":
      return `canvas: ${entry.terminals} terminals, ${entry.browsers} browsers, ${entry.notes} notes, ${entry.wires.length} wires`;
  }
}

/** "terminal:x asked to rename "maza" to "jazz" — you allowed it once", whichever way it ended. */
function drawingRequestWords(entry: Extract<CaptureEntry, { kind: "drawing_request" }>): string {
  const names = entry.titles.length === 1 ? `"${entry.titles[0]}"` : entry.titles.length ? `${entry.titles.length} drawings (${entry.titles.slice(0, 3).map((t) => `"${t}"`).join(", ")})` : "a drawing";
  const asked = `${entry.node} asked to ${entry.what} ${names}${entry.what === "rename" && entry.to !== undefined ? ` to "${entry.to}"` : ""}`;
  const note = entry.note ? entry.note.replace(/\s+/g, " ").slice(0, 200) : "";
  switch (entry.state) {
    case "asked":
      return `${asked} — waiting for your answer`;
    case "allowed":
      return `${asked} — you allowed it once`;
    case "allowed_always":
      return `${asked} — you allowed it, and always for ${entry.titles.length === 1 ? "that drawing" : "those drawings"}`;
    case "denied":
      return `${asked} — you said no${note ? `: "${note}"` : ""}`;
    case "failed":
      return `${asked} — you allowed it, but it couldn't be done${note ? `: ${note}` : ""}`;
    case "dropped":
      return `${asked} — not answered: its agent closed first`;
  }
}

function handoffWhat(entry: Extract<CaptureEntry, { kind: "handoff" }>): string {
  if (entry.files) return entry.files.length === 1 ? entry.files[0].path : `${entry.files.length} files`;
  if (entry.from.startsWith("note:") && entry.via === "drop") return "a note";
  return entry.length !== undefined ? `${entry.length} characters` : "text";
}

function nodesOf(entry: CaptureEntry): CaptureNodeRef[] {
  switch (entry.kind) {
    case "spawn":
    case "close":
    case "rename":
    case "drawing_request":
    case "browser_action":
      return [entry.node];
    case "wire":
    case "unwire":
    case "retype_wire":
    case "redirect_wire":
    case "edit_wire":
    case "tracked_handoff":
      return [entry.from, entry.to];
    case "prompt":
      return [entry.actor];
    case "manager":
      return entry.node ? [entry.node] : [];
    case "spawn_refused":
      return entry.by === "user" || entry.by === "system" ? [] : [entry.by];
    case "worker_state":
    case "session":
      return [entry.node];
    case "journal_write":
      return [entry.by];
    case "handoff":
      return entry.from === "external" || entry.from === "app" ? [entry.to] : [entry.from, entry.to];
    case "run_started":
    case "run_named":
    case "run_ended":
    case "topology":
      return [];
  }
}

function readRecordFile(filePath: string): RecallDoc[] {
  const policy = new HistoryPolicy(path.dirname(filePath));
  const docs: RecallDoc[] = [];
  const lines = fs.readFileSync(filePath, "utf-8").split("\n");
  lines.forEach((line, i) => {
    if (!line.trim()) return;
    let entry: CaptureEntry;
    try {
      entry = normalizeCaptureEntry(
        JSON.parse(line) as CaptureEntry | LegacyCaptureEntry,
      );
    } catch {
      return; // a truncated tail is normal on a hard kill
    }
    const summary = summarize(entry);
    const nodes = nodesOf(entry);
    if (!policy.entryAllowed(entry)) return;
    docs.push({
      id: `${path.basename(filePath)}#${i}`,
      at: entry.at,
      kind: entry.kind,
      origin: "record",
      workdesk: entry.canvas,
      private: entry.privacy_scope !== "workspace",
      // Node refs join the searchable text so "what happened with browser-4"
      // works as a plain question, not only as a structural filter.
      text: `${summary} ${nodes.join(" ")}`,
      nodes,
      actor: entry.kind === "prompt" ? entry.actor : undefined,
      // Re-derived rather than trusted: everything recorded before prompts
      // carried an author has no source field, and those entries are exactly
      // the noise the digest must not present as things the user asked for.
      source:
        entry.kind === "prompt"
          ? (entry.source ??
            (entry.text && detectHarnessText(entry.text)
              ? "harness"
              : entry.text && detectLegacyAppText(entry.text)
                ? "app"
                : undefined))
          : undefined,
      summary,
    });
  });
  return docs;
}

/** Journal notes carry name/description front matter; the body is the detail. */
function readJournalFile(filePath: string): RecallDoc[] {
  const raw = fs.readFileSync(filePath, "utf-8");
  const fm = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(raw);
  const front = fm?.[1] ?? "";
  const body = (fm?.[2] ?? raw).trim();
  const description =
    /^description:\s*(.+)$/m.exec(front)?.[1]?.trim() ??
    body.split("\n", 1)[0] ??
    path.basename(filePath);

  let at = new Date(fs.statSync(filePath).mtime).toISOString();
  // The manager names journal files with an ISO stamp; prefer it over mtime,
  // which a copy or a sync would rewrite.
  const stamped = /(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})/.exec(path.basename(filePath));
  if (stamped) at = `${stamped[1]}T${stamped[2]}:${stamped[3]}:${stamped[4]}.000Z`;

  return [
    {
      id: path.basename(filePath),
      at,
      kind: "note",
      origin: "journal",
      text: `${description} ${body}`,
      nodes: [...new Set(body.match(/(?:terminal|browser|note):[\w-]+/g) ?? [])],
      summary: description,
    },
  ];
}

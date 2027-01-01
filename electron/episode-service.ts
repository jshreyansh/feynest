import { HistoryPolicy } from './history-policy';
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { normalizeCaptureEntry, transcriptPath, type CaptureEntry } from "../shared/capture";
import type { Episode, EpisodeInput } from "../shared/episodes";
import { approves, type Task, type Try } from "../shared/task";
import { assembleEpisode, episodeSignalKind, episodeFolderVerified } from "./episode-assembler";
import { EpisodeStore } from "./episode-store";
import type { Sources as CuratorSources } from "../eval/memory/compounding/contracts.ts";
import {
  isTranscriptSizeLimitError,
  readTranscriptTextDetailed,
  resolveTranscriptPath,
} from "./transcript-codec";

const terminalRef = (id: string) => id.startsWith("terminal:") ? id : `terminal:${id}`;
const episodeId = (key: string) => `ep-${createHash("sha256").update(key).digest("hex").slice(0, 32)}`;
const MAX_SOURCE_BYTES = 32 * 1024 * 1024;

/** Reads only Feynest's durable record and masked transcript copies, never CLI homes. */
export class EpisodeService {
  constructor(
    private readonly recordDir: string,
    readonly store: EpisodeStore,
    private readonly placeOf: (cwd: string) => { folder: string; worktree: string | null } =
      (cwd) => ({ folder: path.resolve(cwd), worktree: null }),
  ) {}

  private record(workdesk: string, from: string, to: string): { entries: CaptureEntry[]; gaps: string[] } {
    const entries: CaptureEntry[] = [], gaps: string[] = [];
    if (!fs.existsSync(this.recordDir)) return { entries, gaps: ["decision record unavailable"] };
    const policy = new HistoryPolicy(this.recordDir);
    let bytes = 0;
    const seenDays = new Set<string>();
    for (const name of fs.readdirSync(this.recordDir).sort().reverse()) {
      if (!/^\d{4}-\d{2}-\d{2}\.jsonl(?:\.zst)?$/.test(name)) continue;
      const dayKey = name.slice(0, 10);
      if (seenDays.has(dayKey)) continue;
      seenDays.add(dayKey);
      // Capture filenames use local dates. Read one day on either side of UTC bounds.
      const day = Date.parse(dayKey);
      if (day < Date.parse(from) - 172800000 || day > Date.parse(to) + 86400000) continue;
      const file = resolveTranscriptPath(path.join(this.recordDir, `${dayKey}.jsonl`));
      if (!file) continue;
      const remaining = MAX_SOURCE_BYTES - bytes;
      if (remaining <= 0) { gaps.push("decision record byte budget exceeded"); break; }
      let text: string;
      try {
        text = readTranscriptTextDetailed(file, {
          recordDir: this.recordDir,
          maxOutputBytes: remaining,
        }).text;
      } catch (error) {
        if (isTranscriptSizeLimitError(error)) { gaps.push("decision record byte budget exceeded"); break; }
        gaps.push(`unreadable decision record entry in ${name}`);
        continue;
      }
      const size = Buffer.byteLength(text, "utf8");
      if ((bytes += size) > MAX_SOURCE_BYTES) { gaps.push("decision record byte budget exceeded"); break; }
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        try {
          const e = normalizeCaptureEntry(JSON.parse(line));
          // Legacy null canvases are NOT implicitly shared with all workdesks.
          if (policy.entryAllowed(e) && e.canvas === workdesk && e.at >= from && e.at <= to && e.privacy_scope === "workspace") entries.push(e);
        } catch { gaps.push(`unreadable decision record entry in ${name}`); }
      }
    }
    return { entries: entries.sort((a, b) => a.at.localeCompare(b.at)), gaps };
  }

  private input(scope: Episode["scope"], key: string, agents: Episode["agents"], entries: CaptureEntry[], from: string, to: string, gaps: string[]): EpisodeInput {
    const input: EpisodeInput = {
      id: episodeId(key), scope, agents, outcome: "unknown", signals: [], checks: [], evidence: [], gaps: [...gaps], webTainted: false,
    };
    for (const e of entries) {
      const ref = `record:${e.event_id}`;
      input.evidence.push(ref);
      if (e.kind === "prompt" && !e.source && e.text && e.actor_identity.kind === "user") {
        // Correction was never an inferred CaptureIntent, so old explicitly
        // tagged corrections remain readable. Old decision intents are ambiguous.
        const intent = e.provenance.intent_explicit || e.intent === "correction" ? e.intent : undefined;
        input.signals.push({ at: e.at, text: e.text, ref, kind: episodeSignalKind(e.text, intent), user: true });
        if (e.truncated) input.gaps.push(`prompt truncated: ${ref}`);
      }
      if ((e.kind === "browser_action" && e.ok) || (e.kind === "journal_write" && e.tainted)) input.webTainted = true;
    }
    // Session links are evidence, not permission to read the CLI's native files.
    const sessions = new Map<string, { provider: string; id: string }>();
    for (const e of entries) {
      if (e.kind === "session" && e.session_id) sessions.set(`${e.provider}:${e.session_id}`, { provider: e.provider, id: e.session_id });
      if (e.kind === "prompt" && e.session_id && e.harness && transcriptPath(e.harness, e.session_id)) sessions.set(`${e.harness}:${e.session_id}`, { provider: e.harness, id: e.session_id });
      if (e.kind === "run_ended") for (const t of e.transcripts ?? []) {
        if (agents.some((a) => terminalRef(a.terminal) === t.node)) sessions.set(`${t.provider}:${t.session_id}`, { provider: t.provider, id: t.session_id });
      }
    }
    if (!sessions.size) input.gaps.push("no masked transcript linked to this span");
    for (const { provider, id } of sessions.values()) {
      const relative = transcriptPath(provider, id);
      const baseFile = relative ? path.join(this.recordDir, relative) : null;
      const file = baseFile ? resolveTranscriptPath(baseFile) : null;
      if (!file) { input.gaps.push(`masked transcript unavailable: ${provider}:${id}`); continue; }
      if (fs.statSync(file).size > MAX_SOURCE_BYTES) { input.gaps.push(`masked transcript exceeds byte budget: ${provider}:${id}`); continue; }
      let transcriptText: string;
      try {
        const readResult = readTranscriptTextDetailed(file, {
          recordDir: this.recordDir,
          maxOutputBytes: MAX_SOURCE_BYTES,
        });
        transcriptText = readResult.text;
        if (readResult.blobIssues.length > 0) {
          input.gaps.push(`masked transcript blob restore issues: ${provider}:${id}`);
        }
      } catch (error) {
        if (isTranscriptSizeLimitError(error)) {
          input.gaps.push(`masked transcript exceeds byte budget: ${provider}:${id}`);
        } else {
          input.gaps.push(`unreadable masked transcript entry: ${provider}:${id}`);
        }
        continue;
      }
      let turn = 0;
      const selectedTurns: number[] = [];
      for (const line of transcriptText.split("\n")) {
        if (!line.trim()) continue;
        try {
          const row = JSON.parse(line);
          // Number message-bearing JSONL entries, including tools. Provider
          // metadata is not a turn. Missing timestamps cannot prove a span.
          const message = row.message ?? row.data ?? (row.type === "response_item" ? row.payload : row);
          const at = row.timestamp ?? row.time_created ?? row.time?.created;
          const stamp = typeof at === "number" ? new Date(at).toISOString() : at;
          // Tool parts may be separate rows (OpenCode); inspect taint even
          // when the row is not itself a numbered message.
          if (typeof stamp === "string" && stamp >= from && stamp <= to && /webfetch|websearch|web_search|web__run|browser_|https?:\/\//i.test(line)) input.webTainted = true;
          if (!message?.role && !["user", "assistant", "tool"].includes(row.type)) continue;
          turn++;
          if (typeof stamp !== "string" || !Number.isFinite(Date.parse(stamp))) {
            input.gaps.push(`transcript message timestamps missing: ${provider}:${id}`);
            continue;
          }
          if (stamp < from || stamp > to) continue;
          selectedTurns.push(turn);
        } catch { input.gaps.push(`unreadable masked transcript entry: ${provider}:${id}`); }
      }
      // Do not bridge over an untimestamped or out-of-scope message, even
      // when timestamps in the source are not monotonic.
      for (let i = 0; i < selectedTurns.length;) {
        const first = selectedTurns[i];
        let last = first;
        while (++i < selectedTurns.length && selectedTurns[i] === last + 1) last = selectedTurns[i];
        input.evidence.push(`transcript:${provider}:${id}#${first}-${last}`);
      }
      if (!selectedTurns.length) input.gaps.push(`no timestamped transcript turns in span: ${provider}:${id}`);
    }
    if (!input.environment) input.gaps.push("branch and tool versions not recorded; current environment is not historical evidence");
    return input;
  }

  /**
   * The durable record entries these episodes cite, in the curator's trusted
   * source form. Only an uninjected prompt the person typed is theirs; an
   * explicit decision intent is a decision. Everything else is not the person.
   * Transcript turns are not read here, so they never count as the person's words.
   */
  sources(workdesk: string, episodes: readonly Episode[]): CuratorSources {
    const wanted = new Set<string>();
    let from = Infinity, to = -Infinity;
    for (const e of episodes) {
      if (e.scope.workdesk !== workdesk) continue;
      for (const ref of [...e.evidence, ...e.decisions.map((d) => d.ref), ...e.corrections.map((c) => c.ref)]) {
        const m = /^record:(\S+)$/.exec(ref);
        if (m) wanted.add(m[1]);
      }
      for (const at of [e.chat?.from, e.chat?.to, e.assembled_at, ...e.decisions.map((d) => d.at), ...e.corrections.map((c) => c.at)]) {
        const t = at ? Date.parse(at) : NaN;
        if (Number.isFinite(t)) { from = Math.min(from, t); to = Math.max(to, t); }
      }
    }
    const record: CuratorSources["record"] = [];
    if (!wanted.size || !Number.isFinite(from)) return { tasks: [], record, transcripts: [] };
    // Evidence in a span can predate its first item: look back a week.
    const { entries } = this.record(workdesk, new Date(from - 7 * 86400000).toISOString(), new Date(to).toISOString());
    for (const e of entries) {
      if (!wanted.has(e.event_id)) continue;
      const text = e.kind === "prompt" ? e.text ?? "" : "";
      if (e.kind === "prompt" && !e.source && e.actor_identity.kind === "user") {
        record.push({ id: e.event_id, at: e.at, kind: e.provenance.intent_explicit && e.intent === "decision" ? "decision" : "user-message", actor: "you", text });
      } else if (e.kind === "browser_action") record.push({ id: e.event_id, at: e.at, kind: "web-read", actor: "feynest", text: "", injected: true });
      else record.push({ id: e.event_id, at: e.at, kind: e.actor_identity.kind === "agent" ? "agent-message" : "notice", actor: e.actor_identity.ref, text, injected: true });
    }
    return { tasks: [], record, transcripts: [] };
  }

  task(task: Task, now = new Date(), peers: Task[] = [task]): Episode[] {
    const policy = new HistoryPolicy(this.recordDir);
    if (policy.paused(task.workdesk) || policy.sourceDenied(task.workdesk, `task:${task.id}`)) return [];
    return task.tries.map((attempt: Try) => {
      const to = attempt.ended ?? task.closed?.at ?? now.toISOString();
      const taskPlace = task.folder ? this.placeOf(task.folder) : null;
      const tryPlace = attempt.worktree ? this.placeOf(attempt.worktree) : null;
      const verified = episodeFolderVerified(taskPlace?.folder ?? null, tryPlace?.folder);
      const scope = verified && tryPlace
        ? { workdesk: task.workdesk, ...tryPlace }
        : { workdesk: task.workdesk, folder: task.folder, worktree: attempt.worktree ?? null };
      const key = `${task.workdesk}/${task.id}/${attempt.id}`;
      const taskRef = { id: task.id, n: task.n, try: attempt.n, ...(attempt.part ? { part: attempt.part } : {}) };
      if (!verified) {
        const episode = assembleEpisode({
          id: episodeId(key), scope, task: taskRef,
          agents: [{ terminal: attempt.terminal, cli: "unknown", name: attempt.name }],
          outcome: "unknown", signals: [], checks: [], evidence: [], webTainted: false,
          environment: { repo: null, branch: null, tools: {} },
          gaps: ["folder mismatch or missing recorded path; all curation evidence withheld; no repository relationship verified"],
        }, now);
        this.store.save(episode);
        return episode;
      }
      const { entries, gaps } = this.record(task.workdesk, attempt.at, to);
      const node = terminalRef(attempt.terminal);
      // capture.task_id is a RUN id, not a task-board id. Never equate them.
      const ambiguous = peers.some((p) => p.id !== task.id && p.tries.some((t) => terminalRef(t.terminal) === node && t.at <= to && (t.ended ?? p.closed?.at ?? now.toISOString()) >= attempt.at));
      const selected = ambiguous ? [] : entries.filter((e) => e.node_ref === node || e.actor_identity.ref === node || (e.kind === "run_ended" && e.transcripts?.some((t) => t.node === node)));
      if (ambiguous) gaps.push("overlapping task on terminal; record and transcript evidence withheld");
      const cli = selected.find((e) => e.harness)?.harness ?? "unknown";
      const input = this.input(scope, key, [{ terminal: attempt.terminal, cli, name: attempt.name }], selected, attempt.at, to, gaps);
      input.task = taskRef;
      input.evidence.push(`task:${task.id}#${attempt.id}`);
      // Proofs have timestamps but no try id. Attribute only to the report's
      // try, within its time bounds; never copy the latest proof to old tries.
      if (task.report?.try === attempt.id) {
        for (const l of task.doneWhen) if (l.proof && !l.proof.outdated && l.proof.at >= attempt.at && l.proof.at <= to) input.checks.push({ line: l.text, how: l.proof.src, ref: `check:${task.id}#${l.id}` });
        if (input.checks.length < task.doneWhen.length) input.gaps.push("some Done-when lines have no proof within this try");
        if (task.report.stale) input.gaps.push("task report is stale; checks do not establish a current outcome");
      } else input.gaps.push("no try-specific report/checks retained");
      const accepted = task.closed?.as === "done" && task.closed.by === "user" && task.report?.try === attempt.id && !task.report.stale;
      input.outcome = task.closed?.as === "dropped" ? "dropped" : accepted ? "accepted" : task.report?.try === attempt.id && !task.report.stale && input.checks.length > 0 && input.checks.length === task.doneWhen.length && input.checks.every((c) => c.how === "saw") ? "checked" : "unknown";
      for (const d of task.decisions) if (d.at >= attempt.at && d.at <= to && !approves(d.answer)) {
        // The task object is the resolvable source for board answers.
        input.signals.push({ at: d.at, text: `${d.text}\n${d.answer}`, ref: `task:${task.id}#${attempt.id}`, kind: "decision", user: true });
      }
      input.gaps.push("record joined by terminal and time; concurrent task attribution may be incomplete");
      const episode = assembleEpisode(input, now);
      this.store.save(episode);
      return episode;
    });
  }

  endedRun(workdesk: string, runId: string, at: string, tasks: Task[] = []): Episode[] {
    const { entries } = this.record(workdesk, at, at);
    const end = entries.find((e): e is Extract<CaptureEntry, { kind: "run_ended" }> => e.kind === "run_ended" && e.run_id === runId);
    if (!end) throw new Error("Durable run end unavailable for episode assembly");
    return this.run(end, tasks);
  }

  /** A run can have multiple agents. Each chat is bounded and workdesk-only:
   * capture does not establish a folder for free chat. Run end is never success. */
  run(end: Extract<CaptureEntry, { kind: "run_ended" }>, tasks: Task[] = []): Episode[] {
    if (!end.canvas || new HistoryPolicy(this.recordDir).paused(end.canvas) || new HistoryPolicy(this.recordDir).sourceDenied(end.canvas, `run:${end.run_id}`)) return [];
    const { entries, gaps } = this.record(end.canvas, "1970-01-01T00:00:00.000Z", end.at);
    const run = entries.filter((e) => e.task_id === end.run_id);
    const start = run.find((e) => e.kind === "run_started");
    if (!start) throw new Error("Run start unavailable; cannot establish bounded chat");
    // Refresh reports whose run just obtained its durable transcript copies.
    for (const task of tasks) if (task.workdesk === end.canvas && task.tries.some((t) => t.at <= end.at && (t.ended ?? end.at) >= start.at)) this.task(task, new Date(end.at), tasks);
    const agents = [...new Set(run.filter((e) => e.node_ref?.startsWith("terminal:")).map((e) => e.node_ref!))];
    return agents.filter((node) => !tasks.some((t) => t.workdesk === end.canvas && t.tries.some((a) => terminalRef(a.terminal) === node && a.at <= end.at && (a.ended ?? end.at) >= start.at))).map((node) => {
      const selected = run.filter((e) => e.node_ref === node || e.actor_identity.ref === node || e.kind === "run_ended");
      const cli = selected.find((e) => e.harness)?.harness ?? "unknown";
      const input = this.input({ workdesk: end.canvas!, folder: null, worktree: null }, `${end.canvas}/${end.run_id}/${node}`, [{ terminal: node.slice(9), cli, name: node }], selected, start.at, end.at, gaps);
      input.chat = { terminal: node.slice(9), from: start.at, to: end.at };
      input.gaps.push("free chat has no evidenced folder scope; procedures require task checks");
      const episode = assembleEpisode(input);
      this.store.save(episode);
      return episode;
    });
  }
}

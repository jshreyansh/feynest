import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type { LedgerEvent } from "../shared/memory";
import type { CuratorProposal, CuratorState } from "./memory-curator";

const held = new Set<string>();
export function withCuratorLock<T>(root: string, fn: () => T): T {
  const dir = path.resolve(root, ".curator");
  if (held.has(dir)) return fn(); // synchronous store erase/recovery inside controller
  fs.mkdirSync(dir, { recursive: true });
  const lock = path.join(dir, "lock");
  try {
    const fd = fs.openSync(lock, "wx", 0o600);
    try { fs.writeFileSync(fd, String(process.pid)); } finally { fs.closeSync(fd); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const recovery = path.join(dir, "recover-lock");
    try { fs.mkdirSync(recovery); } catch { throw new Error("Curator lock recovery busy; retry"); }
    let abandoned = false;
    try {
      const owner = Number(fs.readFileSync(lock, "utf8"));
      if (!Number.isSafeInteger(owner) || owner <= 0) throw new Error("Invalid curator lock; inspect before retrying");
      try { process.kill(owner, 0); } catch (probe) {
        if ((probe as NodeJS.ErrnoException).code === "ESRCH") { fs.unlinkSync(lock); abandoned = true; }
      }
    } finally { fs.rmdirSync(recovery); }
    if (abandoned) return withCuratorLock(root, fn);
    throw new Error("Curator review busy; retry");
  }
  for (const name of fs.readdirSync(dir)) if (/^(state|forgotten)\.json\.\d+\.tmp$/.test(name)) fs.unlinkSync(path.join(dir, name));
  held.add(dir);
  try { return fn(); } finally { held.delete(dir); fs.unlinkSync(lock); }
}
export function writeCuratorJson(file: string, data: unknown) {
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = fs.openSync(tmp, "w", 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(data)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
  const dir = fs.openSync(path.dirname(file), "r");
  try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
}
interface Barrier { event: LedgerEvent; denied: string[] }
const identity = (scope: string, place: string, value: string) => createHash("sha256").update(JSON.stringify([scope, place, value])).digest("hex");
function barriers(root: string): Barrier[] {
  const file = path.join(root, ".curator", "forgotten.json");
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
}
export function curatorPlace(root: string, dir: string): string { return path.relative(root, dir).split(path.sep).join("/"); }
export function deniedProposal(root: string, scope: string, place: string, p: CuratorProposal, episodes: readonly { id: string; evidence: string[] }[]): boolean {
  return barriers(root).some(b => b.event.scope === scope && b.event.place === place &&
    (b.event.note === p.name || p.evidence.some(ref => b.denied.includes(identity(scope, place, ref))) ||
      episodes.some(e => (p.episode === e.id || e.evidence.some(ref => p.evidence.includes(ref))) && b.denied.includes(identity(scope, place, `episode:${e.id}`)))));
}

export function deniedEpisode(root: string, scope: string, place: string, episode: { id: string; evidence: string[] }): boolean {
  return barriers(root).some(b => b.event.scope === scope && b.event.place === place &&
    (b.denied.includes(identity(scope, place, `episode:${episode.id}`)) || episode.evidence.some(ref => b.denied.includes(identity(scope, place, ref)))));
}

/** Pure scrub used on every read, including after interruption between barrier and state writes. */
export function scrubCuratorState(root: string, state: CuratorState, placeFor: (scope: string, place: import("./memory-store").MemoryPlace) => string | null): void {
  for (const barrier of barriers(root)) {
    const event = barrier.event;
    const affectedItems = new Set<string>();
    const affectedKinds = new Set<string>();
    const affectedNames = new Set<string>([event.note]);
    for (const saved of Object.values(state.batches)) {
      const matchesPlace = placeFor(event.scope, saved.place) === event.place;
      if (!matchesPlace) continue;
      const denied = new Set(barrier.denied);
      const episodeBad = (e: { id: string; evidence: string[] }) => denied.has(identity(event.scope, event.place!, `episode:${e.id}`)) || e.evidence.some(ref => denied.has(identity(event.scope, event.place!, ref)));
      const removed = saved.episodes.filter(episodeBad);
      saved.episodes = saved.episodes.filter(e => !episodeBad(e));
      for (const item of saved.batch.items) {
        const p = item.validation.proposal;
        if (p && (p.scope === event.scope && (p.name === event.note || p.replaces === event.note || p.evidence.some(ref => denied.has(identity(event.scope, event.place!, ref)))) ||
          removed.some(e => p.episode === e.id || p.evidence.some(ref => e.evidence.includes(ref)))) ||
          item.previous?.scope === event.scope && item.previous.name === event.note) {
          affectedItems.add(item.id);
          if (p) { affectedKinds.add(p.kind); affectedNames.add(p.name); }
          item.validation = { outcome: "rejected", reason: "Forgotten source" };
          delete item.previous; delete item.error; delete item.admittedVersion;
          item.expectedVersion = 0; item.state = "rejected";
        }
      }
    }
    for (const audit of state.audit) if (audit.item && affectedItems.has(audit.item)) {
      delete audit.evidence; delete audit.reason;
    }
    // Procedure cache keys used to contain bodies. Clear only policies for this
    // scope directory, leaving other audiences' settings and verification intact.
    for (const [key, policy] of Object.entries(state.policies)) {
      const [scope, workdeskId, folder, worktree, kind] = JSON.parse(key);
      if (scope === event.scope && placeFor(scope, { workdeskId, folder, worktree }) === event.place) {
        for (const taskKey of Object.keys(policy.tasks)) if (affectedNames.has(JSON.parse(taskKey)[0])) delete policy.tasks[taskKey];
        if (affectedKinds.has(kind)) { policy.enabled = false; policy.streak = 0; }
      }
    }
  }
}

/** Called under the store's erase journal and before starting a new erase.
 * Only a bare ledger event and opaque denial keys survive; no source text/refs.
 */
export function eraseCuratorPayloads(root: string, event: LedgerEvent, evidence: readonly string[] = [], resolve: (scope: string, place: import("./memory-store").MemoryPlace) => string | null): void {
  withCuratorLock(root, () => {
    const dir = path.join(root, ".curator");
    const file = path.join(dir, "state.json");
    const state: CuratorState | null = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
    const all = barriers(root);
    let barrier = all.find(b => b.event.scope === event.scope && b.event.place === event.place && b.event.note === event.note);
    if (!barrier) { barrier = { event, denied: [] }; all.push(barrier); }
    const denied = new Set(barrier.denied);
    for (const ref of evidence) denied.add(identity(event.scope, event.place!, ref));
    if (state) for (const saved of Object.values(state.batches)) for (const item of saved.batch.items) {
      const p = item.validation.proposal;
      // Legacy snapshots retain the previous note's canonical filePath.
      const previousMatch = item.previous?.scope === event.scope && item.previous.name === event.note && item.previous.filePath && curatorPlace(root, path.dirname(item.previous.filePath)) === event.place;
      if (p?.scope === event.scope && p.name === event.note && resolve(p.scope, saved.place) === event.place || previousMatch) {
        for (const ref of [...(p?.evidence ?? []), ...(item.previous?.evidence ?? [])]) denied.add(identity(event.scope, event.place!, ref));
        for (const e of saved.episodes) if (p?.episode === e.id || e.evidence.some(ref => p?.evidence.includes(ref))) {
          denied.add(identity(event.scope, event.place!, `episode:${e.id}`));
          for (const ref of e.evidence) denied.add(identity(event.scope, event.place!, ref));
        }
      }
    }
    barrier.denied = [...denied];
    // Durable denial precedes payload removal. Recovery can always finish scrub.
    writeCuratorJson(path.join(dir, "forgotten.json"), all);
    if (state) { scrubCuratorState(root, state, resolve); writeCuratorJson(file, state); }
    for (const name of fs.readdirSync(dir)) if (/^(state|forgotten)\.json\.\d+\.tmp$/.test(name)) fs.unlinkSync(path.join(dir, name));
  });
}

/** Upgrade recovery: old store versions may have erased notes before the
 * curator participated. The existing bare ledger is sufficient to scrub them.
 */
export function syncCuratorForgotten(root: string, events: readonly LedgerEvent[], resolve: (scope: string, place: import("./memory-store").MemoryPlace) => string | null): void {
  const known = barriers(root);
  for (const event of events) if (event.type === "forgotten" && !known.some(b => b.event.scope === event.scope && b.event.place === event.place && b.event.note === event.note)) {
    eraseCuratorPayloads(root, event, [], resolve);
  }
}

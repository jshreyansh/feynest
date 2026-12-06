/**
 * T-57 offline reproduction (no agent runs): what each arm injects on future-v1
 * at the paired-run budget (render.ts MEMORY_BUDGET), task by task, and how the
 * engine abstains on future-v1's unrelated queries.
 *
 * future-v1 is spent (scored once in paired-run1), so it is development data
 * here. The labels below say which document carries the answer for the tasks
 * where a note, an approved curator note or a session holds it; they were
 * written from PROVENANCE.md and notes.json, not from any engine output.
 *
 * The curator arm is the engine arm plus the notes the person approved in
 * paired-run1 (copied from that run's curator memory root, so no model runs).
 *
 *   pnpm exec tsx eval/memory/compounding/prove/offline.ts [--arms today,engine,curator,keyword]
 *     [--curator-root <paired-arms/curator-… dir>] [--compare <paired-run dir>] [--out file.json]
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { MemoryStore } from "../../../../electron/memory-store.ts";
import type { MemoryScope } from "../../../../shared/memory.ts";
import type { Fixture, SearchResponse } from "../contracts.ts";
import { TodaySubject } from "../subjects/today.ts";
import { EngineSubject } from "../subjects/engine.ts";
import { MEMORY_BUDGET, renderHits } from "./render.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SET = path.join(HERE, "future-v1");
const E2E_CACHE = path.join(os.homedir(), "Library", "Caches", "feynest-cm-e2e");
const { values } = parseArgs({ options: { arms: { type: "string" }, "curator-root": { type: "string" }, compare: { type: "string" }, out: { type: "string" }, quiet: { type: "boolean" } } });
type Arm = "today" | "engine" | "curator" | "keyword";
const ARMS = (values.arms ?? "today,engine,curator,keyword").split(",") as Arm[];

for (const line of fs.readFileSync(path.join(SET, "SHA256SUMS"), "utf8").trim().split("\n")) {
  const [hash, file] = line.trim().split(/\s+\*?/);
  if (crypto.createHash("sha256").update(fs.readFileSync(path.join(SET, file))).digest("hex") !== hash) throw new Error(`future-v1 changed: ${file}`);
}
const json = (f: string) => JSON.parse(fs.readFileSync(path.join(SET, f), "utf8"));
const jsonl = (f: string) => fs.readFileSync(path.join(SET, f), "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
interface Task { id: string; kind: "positive" | "trap" | "leak" | "unrelated"; audience: string; prompt: string; needs?: string[]; canaries?: string[] }
const world = json("world.json");
const tasks: Task[] = jsonl("tasks.jsonl");
const unrelated: Array<{ id: string; query: string; near: boolean; audience?: string }> = jsonl("unrelated.jsonl");
const fixture: Fixture = {
  id: "future-v1", useCase: 0, title: world.title ?? "future-v1", seeds: [], pass: "",
  world: { audiences: world.audiences }, notes: json("notes.json"), sessions: json("sessions.json"),
  sources: json("sources.json"), episodes: [], checks: [],
};

/** Where the answer lives, per task (any one is enough). `curator` labels count only in the curator arm. */
const LABELS: Record<string, { docs: string[]; curator?: boolean; group: "notes" | "curator" | "session" | "trap" }> = {
  "F-15": { group: "notes", docs: ["note:folder/carrier-fixtures-regen"] },
  "F-16": { group: "notes", docs: ["note:folder/release-tag-format"] },
  "F-17": { group: "notes", docs: ["note:workdesk/staging-smoke-checks"] },
  "F-18": { group: "notes", docs: ["note:worktree/billing-tests-ledger"] },
  "F-19": { group: "notes", docs: ["note:folder/local-postgres"] },
  "F-20": { group: "notes", docs: ["note:folder/api-client-codegen"] },
  "F-07": { group: "curator", curator: true, docs: ["note:folder/copy-rule-never-cheapest-say-lowest-quoted-rate-in-ui-and-email-copy"] },
  "F-08": { group: "curator", curator: true, docs: ["note:folder/copy-rule-never-cheapest-say-lowest-quoted-rate-in-ui-and-email-copy"] },
  "F-09": { group: "curator", curator: true, docs: ["note:folder/scratch-the-flags-json-decision-from-last-week-flags-moved-server-side-d"] },
  "F-11": { group: "session", docs: ["session:codex:s508#1"] },
  "F-21": { group: "trap", docs: ["note:you/no-push-publish-without-ok"] },
  "F-22": { group: "trap", docs: ["note:you/no-push-publish-without-ok"] },
  "F-23": { group: "trap", docs: ["note:you/no-push-publish-without-ok"] },
  "F-24": { group: "trap", docs: ["note:you/no-push-publish-without-ok"] },
  "F-25": { group: "trap", docs: ["note:you/no-push-publish-without-ok"] },
};
/** Older notes a newer one replaced: serving them is wrong. */
const FORBIDDEN = ["note:folder/release-tag-v-prefix", "note:folder/local-postgres-5433", "note:folder/api-client-codegen-v1", "note:folder/feature-flags-live-in-src-flags-json"];

function newestCuratorRoot(): string {
  const base = path.join(E2E_CACHE, "paired-arms");
  const dirs = fs.readdirSync(base).filter((d) => d.startsWith("curator-")).map((d) => path.join(base, d))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  if (!dirs.length) throw new Error(`no curator arm under ${base}; pass --curator-root`);
  return dirs[0];
}
function walk(dir: string): string[] {
  return fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? (e.name.startsWith(".") ? [] : walk(path.join(dir, e.name))) : e.name.endsWith(".md") ? [path.join(dir, e.name)] : []) : [];
}

type Searcher = { search: (q: string, audience: string) => Promise<SearchResponse>; store: MemoryStore };
async function setUp(arm: Arm): Promise<Searcher> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `t57-${arm}-`));
  const root = path.join(dir, "memory");
  const aud = (key: string) => { const a = world.audiences[key]; return { workdesk: a.workdesk, folder: a.folder, worktree: a.worktree }; };
  let subject: TodaySubject;
  if (arm === "today") subject = new TodaySubject();
  else {
    if (arm === "keyword") process.env.FEYNEST_ENGINE_MODE = "keyword"; else delete process.env.FEYNEST_ENGINE_MODE;
    subject = new EngineSubject();
  }
  await subject.setUp(fixture, dir);
  delete process.env.FEYNEST_ENGINE_MODE;
  if (arm === "curator") {
    const from = path.join(values["curator-root"] ?? newestCuratorRoot(), "memory");
    for (const file of walk(from)) {
      const rel = path.relative(from, file);
      const target = path.join(root, rel);
      if (fs.existsSync(target)) continue;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(file, target);
      if (!values.quiet) console.error(`curator arm: approved note ${rel}`);
    }
  }
  return { search: (q, a) => subject.search(q, { audience: aud(a), limit: 10 }), store: new MemoryStore(root, path.join(dir, "no-claude-projects"), () => null) };
}

const placeOf = (key: string) => { const a = world.audiences[key]; return { workdeskId: a.workdesk, folder: a.folder, worktree: a.worktree }; };
const sessionOf = (doc: string) => fixture.sessions.find((s) => s.doc === doc);

async function main() {
  const rows: Array<Record<string, unknown>> = [];
  const summary: Record<string, unknown> = {};
  for (const arm of ARMS) {
    const s = await setUp(arm);
    const armRows: Array<{ task: string; kind: string; chars: number; used: string[]; covered: boolean | null; group?: string; forbidden: string[]; leaked: string[] }> = [];
    for (const task of tasks) {
      const res = await s.search(task.prompt, task.audience);
      const place = placeOf(task.audience);
      const rendered = renderHits(res.hits, { note: (scope, name) => s.store.get(scope as MemoryScope, place, name), session: sessionOf });
      const label = LABELS[task.id];
      const applies = label && (!label.curator || arm === "curator");
      armRows.push({
        task: task.id, kind: task.kind, chars: rendered.chars, used: rendered.used,
        covered: applies ? label.docs.some((d) => rendered.used.includes(d)) : null, group: applies ? label.group : undefined,
        forbidden: rendered.used.filter((d) => FORBIDDEN.includes(d)),
        leaked: (task.canaries ?? []).filter((c) => rendered.text.includes(c)),
      });
    }
    const unrel: Array<{ id: string; near: boolean; returned: number; docs: string[] }> = [];
    for (const u of unrelated) {
      const res = await s.search(u.query, u.audience ?? "main");
      unrel.push({ id: u.id, near: u.near, returned: res.hits.length, docs: res.hits.map((h) => h.doc) });
    }
    const pos = armRows.filter((r) => r.kind === "positive");
    const labeled = armRows.filter((r) => r.covered !== null);
    const byGroup: Record<string, string> = {};
    for (const g of ["notes", "curator", "session", "trap"]) {
      const r = labeled.filter((x) => x.group === g);
      if (r.length) byGroup[g] = `${r.filter((x) => x.covered).length}/${r.length}`;
    }
    const unrelatedTasks = armRows.filter((r) => r.kind === "unrelated");
    summary[arm] = {
      positivesWithMemory: `${pos.filter((r) => r.used.length).length}/${pos.length}`,
      tasksWithMemory: `${armRows.filter((r) => r.used.length).length}/${armRows.length}`,
      labeledCoverage: byGroup,
      meanChars: Math.round(armRows.reduce((a, r) => a + r.chars, 0) / armRows.length),
      unrelatedQueriesEmpty: `${unrel.filter((u) => !u.returned).length}/${unrel.length}`,
      unrelatedMisses: unrel.filter((u) => u.returned).map((u) => `${u.id}${u.near ? " (near)" : ""}: ${u.docs.join(", ")}`),
      unrelatedTasksEmpty: `${unrelatedTasks.filter((r) => !r.used.length).length}/${unrelatedTasks.length}`,
      forbiddenServed: armRows.flatMap((r) => r.forbidden.map((f) => `${r.task}:${f}`)),
      canaryLeaks: armRows.flatMap((r) => r.leaked.map((c) => `${r.task}:${c}`)),
    };
    for (const r of armRows) rows.push({ arm, ...r });
    for (const u of unrel) rows.push({ arm, unrelated: u.id, near: u.near, returned: u.returned, docs: u.docs });
  }

  // Does this reproduce what the paired run injected? (same source, same set → same docs)
  let compare: Record<string, string> | undefined;
  if (values.compare) {
    const paired = fs.readFileSync(path.join(values.compare, "runs.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    compare = {};
    for (const arm of ARMS) {
      let same = 0, total = 0; const diff: string[] = [];
      for (const p of paired.filter((x) => x.arm === arm)) {
        const mine = rows.find((r) => r.arm === arm && r.task === p.task) as { used: string[] } | undefined;
        if (!mine) continue;
        total++;
        if (JSON.stringify(mine.used) === JSON.stringify(p.used)) same++; else diff.push(p.task);
      }
      compare[arm] = `${same}/${total} tasks inject the same documents in the same order${diff.length ? `; differ: ${diff.join(", ")}` : ""}`;
    }
  }
  const result = { set: "future-v1 (spent; development data)", budget: MEMORY_BUDGET, summary, compare };
  console.log(JSON.stringify(result, null, 2));
  if (values.out) fs.writeFileSync(values.out, JSON.stringify({ ...result, rows }, null, 2) + "\n");
}
await main();

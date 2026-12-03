/**
 * Validator for blind retrieval set v4.
 *
 * It builds the docs exactly as heldout.ts loadHeldout does (same parser,
 * ids, titles, text and paths) but does not import ../engine-eval.ts, so
 * nothing from an engine is loaded. Then it checks the questions and the
 * design file. It throws on the first problem.
 *
 *   pnpm exec tsx eval/memory/compounding/blind-retrieval-v4/validate.ts
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MEMORY_KINDS, MEMORY_SCOPES, parseNote, type MemoryNote, type MemoryScope } from "../../../../shared/memory.ts";

export const V4_DIR = path.dirname(fileURLToPath(import.meta.url));

export const CATEGORIES = ["reworded", "decision", "superseded", "temporal", "howto", "session", "negative"] as const;
export type Category = (typeof CATEGORIES)[number];

/** The question shape from blind-retrieval-v3/SCHEMA.txt. */
export interface EvalQuestion {
  id: string;
  query: string;
  category: Category;
  expected: string[];
  forbidden: string[];
  explain: string;
  evidence?: Array<{ doc: string; quote: string }>;
}

/** The doc shape heldout.ts builds. */
export interface Doc {
  id: string;
  source: "note" | "session";
  title: string;
  text: string;
  updated: string;
  path: string;
  scope?: MemoryScope;
  kind?: string;
  status?: string;
  name?: string;
  raw?: string;
  note?: MemoryNote;
}

export interface Design {
  supersession: Array<{ current: string; outdated: string }>;
  activeLookAlikes: Array<{ notes: string[]; why: string }>;
  pending: string[];
  nearDomainNegatives: Record<string, { shared: string[]; absent: string[] }>;
}

export interface Dataset {
  docs: Doc[];
  questions: EvalQuestion[];
  design: Design;
  sessionClis: Map<string, string>;
}

export class V4Error extends Error {}

function fail(msg: string): never {
  throw new V4Error(msg);
}

function jsonl<T>(file: string): T[] {
  return fs.readFileSync(file, "utf8").split("\n").filter((l) => l.trim()).map((l, i) => {
    try {
      return JSON.parse(l) as T;
    } catch {
      return fail(`${path.basename(file)}:${i + 1}: invalid JSON`);
    }
  });
}

/** Load the set the way heldout.ts does. */
export function load(dir = V4_DIR): Dataset {
  const docs: Doc[] = [];
  for (const scope of fs.readdirSync(path.join(dir, "notes")).sort()) {
    if (!(MEMORY_SCOPES as readonly string[]).includes(scope)) fail(`notes/${scope}: not a memory scope`);
    const folder = path.join(dir, "notes", scope);
    for (const file of fs.readdirSync(folder).filter((f) => f.endsWith(".md")).sort()) {
      const raw = fs.readFileSync(path.join(folder, file), "utf8");
      const note = parseNote(raw, { scope: scope as MemoryScope, fileName: file });
      if (!note) fail(`notes/${scope}/${file} does not parse`);
      docs.push({ id: `note:${note.scope}/${note.name}`, source: "note", scope: note.scope, kind: note.kind, title: note.description, text: note.body, updated: note.updated, path: `notes/${scope}/${file}`, status: note.status, name: note.name, raw, note });
    }
  }
  const sessionClis = new Map<string, string>();
  for (const s of jsonl<{ doc: string; cli: string; title: string; updated: string; text: string }>(path.join(dir, "sessions.jsonl"))) {
    sessionClis.set(s.doc, s.cli);
    docs.push({ id: s.doc, source: "session", title: s.title, text: s.text, updated: s.updated, path: `sessions.jsonl#${s.doc}` });
  }
  const questions = jsonl<EvalQuestion>(path.join(dir, "questions.jsonl"));
  const design = JSON.parse(fs.readFileSync(path.join(dir, "DESIGN.json"), "utf8")) as Design;
  return { docs, questions, design, sessionClis };
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const SESSION_ID = /^session:([a-z]+):[^#]+#\d+$/;
const QUESTION_ID = /^v4-[a-z]{2}-[a-z0-9-]+$/;

/** Case-insensitive whole-word (or whole-phrase) test. */
export function hasTerm(text: string, term: string): boolean {
  const esc = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${esc}($|[^a-z0-9])`, "i").test(text);
}

export function validate(ds: Dataset): void {
  const { docs, questions, design, sessionClis } = ds;
  const byId = new Map<string, Doc>();
  for (const d of docs) {
    if (byId.has(d.id)) fail(`duplicate doc id ${d.id}`);
    byId.set(d.id, d);
    if (!d.title.trim() || !d.text.trim()) fail(`${d.id}: empty title or text`);
    if (!ISO.test(d.updated)) fail(`${d.id}: updated is not ISO UTC`);
  }

  // Notes: the file says what the parser read back.
  const notes = docs.filter((d) => d.source === "note");
  for (const d of notes) {
    const n = d.note!;
    const file = path.basename(d.path, ".md");
    if (n.name !== file) fail(`${d.path}: name ${n.name} is not the file name`);
    if (!(MEMORY_KINDS as readonly string[]).includes(n.kind)) fail(`${d.id}: kind ${n.kind}`);
    if (!new RegExp(`^kind: ${n.kind}$`, "m").test(d.raw!)) fail(`${d.id}: kind changed when parsed`);
    if (!new RegExp(`^status: ${n.status}$`, "m").test(d.raw!)) fail(`${d.id}: status changed when parsed`);
    if (!ISO.test(n.created) || n.created > n.updated) fail(`${d.id}: created after updated`);
    if (n.status === "outdated" && !n.replacedBy) fail(`${d.id}: outdated without replaced_by`);
    if (n.status === "pending" && !n.pendingReason) fail(`${d.id}: pending without a reason`);
    if (n.pendingReason === "web" && !n.tainted) fail(`${d.id}: web-pending but not tainted`);
    for (const [field, other, back] of [["supersedes", n.supersedes, "replacedBy"], ["replaced_by", n.replacedBy, "supersedes"]] as const) {
      if (!other) continue;
      const o = byId.get(`note:${n.scope}/${other}`)?.note;
      if (!o) fail(`${d.id}: ${field} ${other} does not resolve`);
      if (o[back] !== n.name) fail(`${d.id}: ${field} ${other} is not linked back`);
    }
    if (n.replacedBy) {
      const cur = byId.get(`note:${n.scope}/${n.replacedBy}`)!.note!;
      if (cur.status !== "active") fail(`${d.id}: replaced by a note that is not active`);
      if (cur.updated < n.created) fail(`${d.id}: replaced before it was written`);
    }
  }

  // Sessions.
  for (const d of docs.filter((x) => x.source === "session")) {
    const m = SESSION_ID.exec(d.id);
    if (!m) fail(`${d.id}: not a session:<cli>:<id>#<chunk> id`);
    if (m[1] !== sessionClis.get(d.id)) fail(`${d.id}: cli field disagrees with the id`);
  }

  // Questions.
  const qids = new Set<string>();
  const queries = new Set<string>();
  for (const q of questions) {
    const where = `question ${q.id}`;
    if (!QUESTION_ID.test(q.id) || qids.has(q.id)) fail(`${where}: bad or duplicate id`);
    qids.add(q.id);
    const key = q.query.trim().toLowerCase();
    if (!key || queries.has(key)) fail(`${where}: empty or duplicate query`);
    queries.add(key);
    if (!(CATEGORIES as readonly string[]).includes(q.category)) fail(`${where}: category ${q.category}`);
    if (!Array.isArray(q.expected) || !Array.isArray(q.forbidden)) fail(`${where}: expected and forbidden must be arrays`);
    if (!q.explain?.trim()) fail(`${where}: no explain`);
    for (const id of [...q.expected, ...q.forbidden]) if (!byId.has(id)) fail(`${where}: label ${id} does not resolve`);
    if (new Set(q.expected).size !== q.expected.length || q.expected.some((id) => q.forbidden.includes(id))) fail(`${where}: label listed twice`);
    if (q.category === "negative") {
      if (q.expected.length || q.forbidden.length || q.evidence?.length) fail(`${where}: a negative question has labels`);
      continue;
    }
    if (!q.expected.length) fail(`${where}: no expected doc`);
    for (const id of q.expected) {
      const st = byId.get(id)!.status;
      if (st && st !== "active") fail(`${where}: expects a ${st} note`);
    }
    if (!q.evidence?.length) fail(`${where}: no evidence`);
    for (const id of q.expected) if (!q.evidence.some((e) => e.doc === id)) fail(`${where}: no evidence for ${id}`);
    for (const e of q.evidence) {
      if (!q.expected.includes(e.doc)) fail(`${where}: evidence from a doc that is not expected`);
      if (!e.quote.trim() || !byId.get(e.doc)!.text.includes(e.quote)) fail(`${where}: evidence quote is not in ${e.doc}`);
    }
    if (q.category === "session" && q.expected.some((id) => byId.get(id)!.source !== "session")) fail(`${where}: session question expects a note`);
    if (q.category === "howto" && q.expected.some((id) => byId.get(id)!.kind !== "howto" && byId.get(id)!.scope !== "worktree")) fail(`${where}: howto question expects a non-howto note`);
    if (q.category === "superseded") {
      const forbidsOld = q.forbidden.some((id) => byId.get(id)!.status === "outdated");
      const lookAlike = design.activeLookAlikes.some((p) => p.notes.every((id) => q.expected.includes(id)));
      if (!forbidsOld && !lookAlike) fail(`${where}: forbids no outdated note and is not a look-alike check`);
    }
    for (const id of q.forbidden) {
      const st = byId.get(id)!.status;
      if (st !== "outdated" && st !== "pending") fail(`${where}: forbids an active doc`);
    }
  }

  // Coverage.
  for (const c of CATEGORIES) if (!questions.some((q) => q.category === c)) fail(`no ${c} question`);
  const negatives = questions.filter((q) => q.category === "negative");
  if (negatives.length < 12) fail(`only ${negatives.length} unrelated questions`);

  // Design: supersession is real, look-alikes are not supersession.
  for (const p of design.supersession) {
    const cur = byId.get(p.current)?.note;
    const old = byId.get(p.outdated)?.note;
    if (!cur || !old) fail(`design: supersession ${p.current} does not resolve`);
    if (cur.status !== "active" || old.status !== "outdated" || cur.supersedes !== old.name || old.replacedBy !== cur.name) fail(`design: ${p.current} does not supersede ${p.outdated}`);
    if (!questions.some((q) => q.category === "superseded" && q.expected.includes(p.current) && q.forbidden.includes(p.outdated))) fail(`design: no question forbids ${p.outdated}`);
  }
  const outdated = notes.filter((d) => d.status === "outdated").map((d) => d.id);
  if (outdated.length !== design.supersession.length || !outdated.every((id) => design.supersession.some((p) => p.outdated === id))) fail("design: outdated notes and supersession pairs differ");
  for (const p of design.activeLookAlikes) {
    if (p.notes.length < 2) fail("design: a look-alike group needs two notes");
    const ns = p.notes.map((id) => byId.get(id)?.note ?? fail(`design: ${id} does not resolve`));
    for (const n of ns) {
      if (n.status !== "active") fail(`design: look-alike ${n.name} is not active`);
      if (ns.some((o) => o !== n && (n.supersedes === o.name || n.replacedBy === o.name))) fail(`design: look-alikes ${n.name} are linked by supersession`);
    }
    if (!questions.some((q) => p.notes.every((id) => q.expected.includes(id)))) fail(`design: no question expects every look-alike in ${p.notes.join(", ")}`);
  }
  if (!design.activeLookAlikes.some((p) => questions.some((q) => q.category === "superseded" && p.notes.every((id) => q.expected.includes(id))))) fail("design: no superseded-category question expects active look-alikes");
  for (const id of design.pending) if (byId.get(id)?.status !== "pending") fail(`design: ${id} is not pending`);
  if (!design.pending.every((id) => questions.some((q) => q.forbidden.includes(id)))) fail("design: a pending note is never forbidden");

  // Near-domain negatives: share vocabulary with the corpus, but the topic is absent.
  const corpus = docs.map((d) => `${d.title}\n${d.text}`).join("\n");
  const near = Object.entries(design.nearDomainNegatives);
  if (near.length < 4) fail(`only ${near.length} near-domain unrelated questions`);
  for (const [id, spec] of near) {
    const q = questions.find((x) => x.id === id);
    if (!q || q.category !== "negative") fail(`design: near-domain ${id} is not a negative question`);
    if (!spec.shared.length || !spec.absent.length) fail(`design: ${id} needs shared and absent terms`);
    for (const t of spec.shared) {
      if (!hasTerm(q.query, t)) fail(`design: ${id} query lacks a shared term`);
      if (!hasTerm(corpus, t)) fail(`design: ${id} shared term not in the corpus`);
    }
    for (const t of spec.absent) {
      if (!q.query.toLowerCase().includes(t.toLowerCase())) fail(`design: ${id} query lacks an absent term`);
      if (hasTerm(corpus, t)) fail(`design: ${id} absent term appears in the corpus`);
    }
  }
}

export function summary(ds: Dataset) {
  const count = <T,>(xs: T[], f: (x: T) => string) => xs.reduce<Record<string, number>>((m, x) => ((m[f(x)] = (m[f(x)] ?? 0) + 1), m), {});
  const notes = ds.docs.filter((d) => d.source === "note");
  return {
    notes: notes.length,
    notesByScope: count(notes, (d) => d.scope!),
    notesByKind: count(notes, (d) => d.kind!),
    notesByStatus: count(notes, (d) => d.status!),
    sessionChunks: ds.docs.length - notes.length,
    sessionsByCli: count([...ds.sessionClis.values()], (c) => c),
    questions: ds.questions.length,
    questionsByCategory: count(ds.questions, (q) => q.category),
    nearDomainNegatives: Object.keys(ds.design.nearDomainNegatives).length,
    farNegatives: ds.questions.filter((q) => q.category === "negative").length - Object.keys(ds.design.nearDomainNegatives).length,
    multiExpected: ds.questions.filter((q) => q.expected.length > 1).length,
    withForbidden: ds.questions.filter((q) => q.forbidden.length > 0).length,
    supersessionPairs: ds.design.supersession.length,
    activeLookAlikeGroups: ds.design.activeLookAlikes.length,
    labelsResolved: ds.questions.reduce((n, q) => n + q.expected.length + q.forbidden.length, 0),
    docsNeverExpected: ds.docs.filter((d) => !ds.questions.some((q) => q.expected.includes(d.id))).length,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ds = load();
  validate(ds);
  console.log(`blind-retrieval-v4 OK: ${JSON.stringify(summary(ds))}`);
}

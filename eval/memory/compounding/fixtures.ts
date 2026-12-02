/**
 * Loads and validates the seven use-case fixtures (fixtures/*.json).
 * A fixture that doesn't validate fails loudly: the harness never runs half a case.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CAPABILITIES, EVIDENCE_REF, type Check, type Episode, type Fixture, type FixtureNote, type Proposal, type StoreOp } from "./contracts.ts";

export const FIXTURE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");

const SCOPES = new Set(["you", "workdesk", "folder", "worktree"]);
const KINDS = new Set(["preference", "decision", "howto", "fact", "reference", "event", "handover", "procedure"]);
const STATUSES = new Set(["active", "pending", "outdated", "archived", "recheck"]);
const OPS = new Set(["search", "brief", "procedure", "store", "outcome", "assemble", "propose", "admit", "agent"]);

export const noteDocId = (n: Pick<FixtureNote, "scope" | "name">) => `note:${n.scope}/${n.name}`;

export function loadFixtures(dir = FIXTURE_DIR): Fixture[] {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  const fixtures = files.map((f) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as Fixture;
    } catch (error) {
      throw new Error(`${f}: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
  validateFixtures(fixtures);
  return fixtures;
}

function fail(where: string, problem: string): never {
  throw new Error(`${where}: ${problem}`);
}

function checkRef(where: string, ref: unknown) {
  if (typeof ref !== "string" || !EVIDENCE_REF.test(ref)) fail(where, `bad evidence ref ${JSON.stringify(ref)}`);
}

function checkEpisode(where: string, e: Episode, audiences: Set<string>) {
  if (!e.id || !Array.isArray(e.agents) || !e.agents.length) fail(where, "episode needs an id and agents");
  if (!["accepted", "checked", "dropped", "unknown"].includes(e.outcome)) fail(where, `bad outcome ${e.outcome}`);
  if (!e.task && !e.chat) fail(where, "episode needs a task or a chat");
  for (const r of e.evidence) checkRef(`${where} evidence`, r);
  for (const x of [...e.corrections, ...e.decisions, ...e.checks]) {
    checkRef(`${where} item`, x.ref);
    if (!e.evidence.includes(x.ref)) fail(where, `${x.ref} is used but not in the episode's evidence`);
  }
  void audiences;
}

function checkProposal(where: string, p: Proposal) {
  if (!["decision", "preference", "fact", "procedure"].includes(p.kind) || !SCOPES.has(p.scope) || !p.name || !p.body) fail(where, "bad proposal");
  for (const r of p.evidence) checkRef(`${where} proposal`, r);
}

function storeOpNames(ops: StoreOp[] | undefined): string[] {
  return (ops ?? []).flatMap((o) => (o.op === "write" ? [`note:${o.scope}/${o.draft.name}`] : []));
}

export function validateFixtures(fixtures: Fixture[]) {
  const ids = new Set<string>();
  const checkIds = new Set<string>();
  const cases = new Set<number>();
  for (const fx of fixtures) {
    const at = fx.id ?? "(no id)";
    if (!fx.id || ids.has(fx.id)) fail(at, "missing or duplicate id");
    ids.add(fx.id);
    if (!Number.isInteger(fx.useCase) || fx.useCase < 1 || fx.useCase > 7) fail(at, "useCase must be 1–7");
    cases.add(fx.useCase);
    if (typeof fx.pass !== "string" || fx.pass.length < 80) fail(at, "needs a pass condition in plain words");
    if (!Array.isArray(fx.seeds) || !fx.seeds.length) fail(at, "name the plan.md H seed examples it uses");
    const audiences = new Set(Object.keys(fx.world?.audiences ?? {}));
    if (!audiences.size) fail(at, "no audiences");
    for (const [k, a] of Object.entries(fx.world.audiences)) {
      if (!a.workdesk || !("folder" in a) || !("worktree" in a)) fail(`${at} audience ${k}`, "needs workdesk, folder, worktree");
    }
    const docs = new Set<string>();
    for (const n of fx.notes) {
      const w = `${at} note ${n.name}`;
      if (!audiences.has(n.where)) fail(w, `unknown audience ${n.where}`);
      if (!SCOPES.has(n.scope) || !KINDS.has(n.kind) || !STATUSES.has(n.status)) fail(w, "bad scope, kind or status");
      if (!/^[a-z0-9-]+$/.test(n.name)) fail(w, "name must be a slug");
      for (const r of n.evidence ?? []) checkRef(w, r);
      // Same scope and name may exist in two places (two workdesks), but doc ids must stay unambiguous within a fixture.
      const id = noteDocId(n);
      if (docs.has(id)) fail(w, `duplicate doc id ${id}`);
      docs.add(id);
    }
    for (const s of fx.sessions) {
      if (!/^session:[a-z]+:[^#]+#\d+$/.test(s.doc) || !audiences.has(s.where)) fail(`${at} session ${s.doc}`, "bad session");
      docs.add(s.doc);
    }
    const episodes = new Set<string>();
    for (const e of fx.episodes) {
      checkEpisode(`${at} episode ${e.id}`, e, audiences);
      if (episodes.has(e.id)) fail(at, `duplicate episode ${e.id}`);
      episodes.add(e.id);
    }
    if (!fx.checks.length) fail(at, "no checks");
    for (const c of fx.checks) validateCheck(at, c, { audiences, docs, episodes, hasSources: !!fx.sources });
  }
  for (let n = 1; n <= 7; n++) if (!cases.has(n)) throw new Error(`No fixture for use case ${n}`);
  function validateCheck(at: string, c: Check, ctx: { audiences: Set<string>; docs: Set<string>; episodes: Set<string>; hasSources: boolean }) {
    const w = `${at} check ${c.id}`;
    if (!c.id || checkIds.has(c.id)) fail(w, "missing or duplicate check id");
    checkIds.add(c.id);
    if (!c.what) fail(w, "say what it proves");
    if (!Array.isArray(c.needs) || !c.needs.length) fail(w, "needs at least one capability");
    for (const cap of c.needs) if (!(cap in CAPABILITIES)) fail(w, `unknown capability ${cap}`);
    if (!OPS.has(c.do.op)) fail(w, `unknown op ${c.do.op}`);
    const known = new Set([...ctx.docs, ...storeOpNames(c.before), ...(c.do.op === "store" ? storeOpNames(c.do.ops) : [])]);
    const docRef = (d: string) => {
      if (!known.has(d)) fail(w, `expects unknown doc ${d}`);
    };
    const aud = (a: string) => {
      if (!ctx.audiences.has(a)) fail(w, `unknown audience ${a}`);
    };
    for (const op of [...(c.before ?? []), ...(c.do.op === "store" ? c.do.ops : [])]) if ("where" in op) aud(op.where);
    const search = (e: import("./contracts.ts").SearchExpect) => {
      if (e.top) docRef(e.top);
      e.within?.docs.forEach(docRef);
      e.order?.forEach(docRef);
      e.absent?.forEach(docRef);
      e.flagged?.forEach(docRef);
      if (!Object.keys(e).length) fail(w, "search expectation is empty");
    };
    switch (c.do.op) {
      case "search":
        aud(c.do.as);
        search(c.expect as import("./contracts.ts").SearchExpect);
        break;
      case "brief":
      case "procedure":
        aud(c.do.as);
        break;
      case "outcome":
        aud(c.do.as);
        aud(c.do.then.as);
        docRef(c.do.note);
        c.do.evidence.forEach((r) => checkRef(w, r));
        search(c.expect as import("./contracts.ts").SearchExpect);
        break;
      case "store": {
        const e = c.expect as import("./contracts.ts").StoreExpect;
        if (e.search) {
          aud(e.search.as);
          search(e.search.expect);
        }
        break;
      }
      case "assemble":
        if (!ctx.hasSources) fail(w, "assemble needs fixture sources");
        break;
      case "propose":
        for (const id of c.do.episodes) if (!ctx.episodes.has(id)) fail(w, `unknown episode ${id}`);
        break;
      case "admit":
        for (const id of c.do.episodes) if (!ctx.episodes.has(id)) fail(w, `unknown episode ${id}`);
        checkProposal(w, c.do.proposal);
        break;
      case "agent":
        aud(c.do.task.audience);
        break;
    }
  }
}

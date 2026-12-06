// T-52: production curator runners. The local runner (frozen r2 selection plus
// a llama.cpp command pick), the pinned on-demand model, the assigned-agent
// runner and the confirm-only setup. Synthetic data only.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { MemoryCuratorService } from "../electron/memory-curator-service";
import { MemoryCuratorController, storeContext } from "../electron/memory-curator";
import { MemoryStore } from "../electron/memory-store";
import { EpisodeStore } from "../electron/episode-store";
import { EpisodeService } from "../electron/episode-service";
import { CaptureService } from "../electron/capture-service";
import { LocalCuratorRunner } from "../electron/curator-local-runner";
import { CuratorModelStore, developmentModelPath, type PinnedModel } from "../electron/curator-model";
import { llamaPicker, parseExcerpt, excerptRequest, resolveLlamaRuntime, type CommandPicker } from "../electron/curator-llama";
import { AgentCuratorRunner } from "../electron/curator-agent-runner";
import { CuratorSetup } from "../electron/curator-setup";
import type { Episode } from "../shared/episodes";
import type { CaptureEvent, CaptureRecordContext } from "../shared/capture";
import type { Sources } from "../eval/memory/compounding/contracts.ts";

const at = "2026-12-02T10:00:00.000Z";
const scope = { workdesk: "wd", folder: "/fixture/repo", worktree: null };
const place = { workdeskId: "wd", folder: "/fixture/repo", worktree: null };
const ep = (over: Partial<Episode>): Episode => ({ id: "ep", scope, agents: [], outcome: "unknown", corrections: [], decisions: [], checks: [],
  environment: { repo: "/fixture/repo", branch: null, tools: {} }, evidence: [], gaps: [], webTainted: false, assembled_at: "2026-12-02T10:30:00.000Z", ...over });
const said = (id: string, text: string, kind: Sources["record"][number]["kind"] = "user-message"): Sources["record"][number] => ({ id, at, kind, actor: "you", text });

function tmp(t: TestContext, name: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function world(t: TestContext, episodes: Episode[], sources: Sources | null, picker: () => Promise<CommandPicker | null> = async () => null) {
  const root = tmp(t, "curator-runners");
  const store = new MemoryStore(path.join(root, "memory"), path.join(root, "no-native"), () => null);
  const controller = new MemoryCuratorController(store);
  const episodeStore = new EpisodeStore(path.join(root, "episodes"));
  for (const e of episodes) episodeStore.save(e);
  const assembler = new EpisodeService(path.join(root, "record"), episodeStore);
  const service = new MemoryCuratorService({ controller, episodes: episodeStore, assembler, idle: () => true, whenEvidenceIdle: async () => {}, tasks: () => [] });
  const runner = new LocalCuratorRunner({ sources: () => sources, notes: (s, p) => store.list(s, p), context: (p) => storeContext(store, p), picker });
  return { root, store, controller, service, runner };
}

// --- Local runner -----------------------------------------------------------

test("local runner: the person's rule is proposed in their exact words and held for review; nothing is admitted", async (t) => {
  const rule = "Don't squash migration commits; keep one per migration.";
  const e = ep({ id: "e1", corrections: [{ at, text: rule, ref: "record:r1" }, { at, text: "The build was slow today.", ref: "record:r2" }], evidence: ["record:r1", "record:r2"] });
  const { service, controller, store, runner } = world(t, [e], { tasks: [], record: [said("r1", rule), said("r2", "The build was slow today.")], transcripts: [] });
  service.assign({ runner, assigned: true, qualified: true });
  const result = await service.activity("wd");
  assert.equal(result.state, "review");
  const [batch] = controller.list();
  assert.equal(batch.items.length, 1);
  assert.equal(batch.items[0].state, "held");
  assert.equal(batch.items[0].validation.proposal!.body, rule);
  assert.equal(batch.items[0].validation.proposal!.runner, "local");
  assert.deepEqual(store.list("folder", place).filter((n) => n.status === "active"), []);
});

test("local runner: unknown sources, agent text and web-tainted episodes give nothing", async (t) => {
  const text = "Always rebase before pushing.";
  const e = ep({ id: "e2", decisions: [{ at, text, ref: "record:a" }], evidence: ["record:a"] });
  for (const [episodes, sources] of [
    [[e], null],
    [[e], { tasks: [], record: [{ ...said("a", text), actor: "terminal:x", kind: "agent-message" as const }], transcripts: [] }],
    [[{ ...e, webTainted: true }], { tasks: [], record: [said("a", text)], transcripts: [] }],
  ] as const) {
    const { runner } = world(t, [...episodes], sources as Sources | null);
    assert.deepEqual(await runner.propose({ episodes, signal: new AbortController().signal }), []);
  }
});

const fix = "That broke the vendored files. Run it as prettier --write src/app only.";
const procEpisode = ep({ id: "e3", task: { id: "T1", n: 1, try: 1 }, outcome: "accepted", corrections: [{ at, text: fix, ref: "record:f" }],
  checks: [{ line: "Only src/app changed", how: "saw", ref: "check:T1#L1" }], evidence: ["task:T1#1", "record:f", "check:T1#L1"] });
const procSources: Sources = { tasks: [], record: [said("f", fix)], transcripts: [] };

test("local runner: the model only picks the command among exact spans; a valid pick becomes a held procedure", async (t) => {
  let asked: unknown = null;
  const { runner } = world(t, [procEpisode], procSources, async () => async (c) => { asked = c; return "prettier --write src/app"; });
  const [p] = await runner.propose({ episodes: [procEpisode], signal: new AbortController().signal });
  assert.equal(p.kind, "procedure");
  assert.match(p.body, /Run `prettier --write src\/app`\./);
  assert.deepEqual(p.evidence.sort(), ["check:T1#L1", "record:f", "task:T1#1"]);
  assert.deepEqual(asked, { correction: { ref: "record:f", text: fix }, check: { ref: "check:T1#L1", line: "Only src/app changed" } });
});

test("local runner: no model, or invalid model output, drops only the procedure", async (t) => {
  const none = world(t, [procEpisode], procSources).runner;
  assert.deepEqual(await none.propose({ episodes: [procEpisode], signal: new AbortController().signal }), []);
  assert.deepEqual(none.lastDropped, { "model not ready": 1 });
  const bad = world(t, [procEpisode], procSources, async () => async () => { throw new Error("Command is not an exact excerpt"); }).runner;
  assert.deepEqual(await bad.propose({ episodes: [procEpisode], signal: new AbortController().signal }), []);
  assert.deepEqual(bad.lastDropped, { "invalid model output": 1 });
});

test("llama output: invented commands, wrong citations and non-JSON are rejected", () => {
  const c = { correction: { ref: "record:f", text: fix }, check: { ref: "check:T1#L1", line: "Only src/app changed" } };
  const { refs, schema } = excerptRequest(c);
  assert.deepEqual(JSON.parse(schema).properties.command.enum, ["prettier --write", "prettier --write src/app"]);
  const wrap = (json: string) => `\n> prompt\n\n${json}\n\n[ Prompt: 1 t/s ]`;
  assert.equal(parseExcerpt(c, wrap(JSON.stringify({ evidence: refs, command: "prettier --write src/app" })), refs), "prettier --write src/app");
  assert.throws(() => parseExcerpt(c, wrap(JSON.stringify({ evidence: refs, command: "git commit -m fix" })), refs), /exact excerpt/);
  assert.throws(() => parseExcerpt(c, wrap(JSON.stringify({ evidence: ["record:f"], command: "prettier --write src/app" })), refs), /Unsupported/);
  assert.throws(() => parseExcerpt(c, wrap("not json"), refs), /isn't JSON/);
});

function fakeBinary(root: string, body: string) {
  const bin = path.join(root, "llama-cli");
  fs.writeFileSync(bin, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return bin;
}

test("llama picker: runs with no shell and a scrubbed environment; cancel and failure are explicit", async (t) => {
  const root = tmp(t, "llama");
  const c = { correction: { ref: "record:f", text: fix }, check: { ref: "check:T1#L1", line: "Only src/app changed" } };
  const out = JSON.stringify({ evidence: ["record:f", "check:T1#L1"], command: "prettier --write src/app" });
  process.env.FEYNEST_TEST_SECRET = "leak";
  t.after(() => { delete process.env.FEYNEST_TEST_SECRET; });
  const ok = fakeBinary(root, `[ -z "$FEYNEST_TEST_SECRET" ] || exit 9\nprintf '\\n> p\\n\\n%s\\n' '${out}'`);
  assert.equal(await llamaPicker({ binary: ok, model: "m.gguf", cwd: path.join(root, "run") })(c, new AbortController().signal), "prettier --write src/app");
  const fail = fakeBinary(path.join(root), "exit 3");
  await assert.rejects(llamaPicker({ binary: fail, model: "m.gguf", cwd: path.join(root, "run") })(c, new AbortController().signal), /Local model failed/);
  const hang = path.join(root, "hang");
  fs.writeFileSync(hang, "#!/bin/sh\nexec sleep 30\n", { mode: 0o755 });
  const abort = new AbortController();
  const pending = llamaPicker({ binary: hang, model: "m.gguf", cwd: path.join(root, "run") })(c, abort.signal);
  setTimeout(() => abort.abort(), 50);
  await assert.rejects(pending, /cancelled/);
});

test("local runner under the service: a hung model times out, is aborted, and nothing is proposed", async (t) => {
  let aborted = false;
  const { root, controller } = world(t, [], null);
  const store = new MemoryStore(path.join(root, "memory2"), path.join(root, "no-native"), () => null);
  const episodes = new EpisodeStore(path.join(root, "episodes2"));
  episodes.save(procEpisode);
  const service = new MemoryCuratorService({ controller, episodes, assembler: new EpisodeService(path.join(root, "record"), episodes), idle: () => true, whenEvidenceIdle: async () => {}, tasks: () => [], timeoutMs: 30 });
  const runner = new LocalCuratorRunner({ sources: () => procSources, notes: (s, p) => store.list(s, p), context: (p) => storeContext(store, p),
    picker: async () => (_c, signal) => new Promise((_r, reject) => signal.addEventListener("abort", () => { aborted = true; reject(new Error("Curator run cancelled")); })) });
  service.assign({ runner, assigned: true, qualified: true });
  const result = await service.activity("wd");
  assert.equal(result.state, "failed");
  assert.match(result.reason!, /timed out/);
  assert.equal(aborted, true);
  assert.equal(controller.list().length, 0);
});

test("service cancel stops a run in progress", async (t) => {
  const { service, controller } = world(t, [procEpisode], null);
  service.assign({ runner: { id: "slow", propose: ({ signal }) => new Promise((_r, reject) => signal.addEventListener("abort", () => reject(new Error("stopped")))) }, assigned: true, qualified: true });
  const pending = service.activity("wd");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(service.cancel(), true);
  const result = await pending;
  assert.equal(result.state, "failed");
  assert.match(result.reason!, /cancelled|stopped/);
  assert.equal(controller.list().length, 0);
  assert.equal(service.cancel(), false);
});

test("episode sources: only the person's uninjected prompts are theirs; other workdesks are never read", (t) => {
  const root = tmp(t, "sources");
  const record = path.join(root, "record");
  const capture = new CaptureService(record, undefined, { harnessOf: () => "opencode" });
  const write = (event: CaptureEvent, context: CaptureRecordContext, desk = "wd") => assert.equal(capture.record(event, desk, new Date(at), { taskId: "run-1", ...context }), true);
  write({ kind: "prompt", actor: "terminal:agent", session: null, text: "Keep one commit per migration." }, { eventId: "mine", intent: "correction" });
  write({ kind: "prompt", actor: "terminal:agent", session: null, text: "Use Node for this engine." }, { eventId: "decided", intent: "decision" });
  write({ kind: "prompt", actor: "terminal:agent", session: null, source: "agent", by: "terminal:boss", text: "Always push." }, { eventId: "agent" });
  write({ kind: "prompt", actor: "terminal:agent", session: null, text: "Private words." }, { eventId: "other" }, "private");
  const service = new EpisodeService(record, new EpisodeStore(path.join(root, "episodes")));
  const e = ep({ corrections: [{ at, text: "Keep one commit per migration.", ref: "record:mine" }], evidence: ["record:mine", "record:decided", "record:agent", "record:other"] });
  const sources = service.sources("wd", [e]);
  const byId = Object.fromEntries(sources.record.map((r) => [r.id, r]));
  assert.deepEqual([byId.mine.kind, byId.mine.actor, byId.mine.injected], ["user-message", "you", undefined]);
  assert.equal(byId.decided.kind, "decision");
  assert.equal(byId.agent.injected, true);
  assert.notEqual(byId.agent.actor, "you");
  assert.equal(byId.other, undefined);
  assert.deepEqual(sources.transcripts, []);
  assert.deepEqual(service.sources("private", [e]).record, []);
});

// --- Model ------------------------------------------------------------------

const BYTES = Buffer.from("synthetic gguf bytes for the curator model test, not a model".repeat(50));
const pinned = (over: Partial<PinnedModel> = {}): PinnedModel => ({ file: "model.gguf", url: "https://huggingface.co/x/y/resolve/abc/model.gguf",
  sha256: createHash("sha256").update(BYTES).digest("hex"), bytes: BYTES.length, licence: "Apache-2.0", source: "test", ...over });

function server(opts: { body?: Buffer; failAfter?: number; ignoreRange?: boolean; status?: number } = {}) {
  const calls: Array<Record<string, string>> = [];
  const fetch = async (_url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => {
    calls.push(init.headers);
    const body = opts.body ?? BYTES;
    const range = /^bytes=(\d+)-$/.exec(init.headers.Range ?? "");
    const from = range && !opts.ignoreRange ? Number(range[1]) : 0;
    const chunk = body.subarray(from);
    async function* stream() {
      for (let i = 0; i < chunk.length; i += 512) {
        if (opts.failAfter !== undefined && i >= opts.failAfter) throw new Error("connection reset");
        if (init.signal.aborted) throw new Error("aborted");
        yield new Uint8Array(chunk.subarray(i, i + 512));
        await new Promise((r) => setImmediate(r));
      }
    }
    return { ok: (opts.status ?? 200) < 400, status: opts.status ?? (from ? 206 : 200), headers: { get: () => null }, body: stream() };
  };
  return { fetch, calls };
}

test("model: downloads only when asked, verifies the pinned digest, and is removable", async (t) => {
  const dir = path.join(tmp(t, "model"), "models");
  const { fetch, calls } = server();
  const model = new CuratorModelStore({ dir, model: pinned(), fetch, free: () => 1e12 });
  assert.equal(model.status().state, "absent");
  assert.equal(calls.length, 0, "nothing downloads until asked");
  assert.equal((await model.download()).state, "ready");
  assert.equal(await model.ready(), path.join(dir, "model.gguf"));
  assert.equal(fs.existsSync(path.join(dir, "model.gguf.part")), false);
  assert.equal(model.remove().state, "absent");
  assert.equal(fs.existsSync(path.join(dir, "model.gguf")), false);
});

test("model: digest mismatch deletes the download; a tampered file on disk is removed before use", async (t) => {
  const dir = path.join(tmp(t, "model"), "models");
  const model = new CuratorModelStore({ dir, model: pinned({ sha256: "0".repeat(64) }), fetch: server().fetch, free: () => 1e12 });
  const s = await model.download();
  assert.equal(s.state, "failed");
  assert.match((s as { reason: string }).reason, /Digest mismatch/);
  assert.equal(fs.existsSync(path.join(dir, "model.gguf.part")), false);
  assert.equal(fs.existsSync(path.join(dir, "model.gguf")), false);
  const good = new CuratorModelStore({ dir, model: pinned(), fetch: server().fetch, free: () => 1e12 });
  await good.download();
  const tampered = Buffer.from(BYTES); tampered[0] ^= 1;
  fs.writeFileSync(path.join(dir, "model.gguf"), tampered);
  const fresh = new CuratorModelStore({ dir, model: pinned(), fetch: server().fetch, free: () => 1e12 });
  assert.equal(await fresh.ready(), null);
  assert.equal(fs.existsSync(path.join(dir, "model.gguf")), false);
});

test("model: a failed download keeps its part and resumes with Range; a server ignoring Range restarts cleanly", async (t) => {
  const dir = path.join(tmp(t, "model"), "models");
  const broken = new CuratorModelStore({ dir, model: pinned(), fetch: server({ failAfter: 1024 }).fetch, free: () => 1e12 });
  const failed = await broken.download();
  assert.equal(failed.state, "failed");
  const partial = (failed as { partial: number }).partial;
  assert.ok(partial > 0 && partial < BYTES.length);
  const resume = server();
  const model = new CuratorModelStore({ dir, model: pinned(), fetch: resume.fetch, free: () => 1e12 });
  assert.equal((await model.download()).state, "ready");
  assert.equal(resume.calls[0].Range, `bytes=${partial}-`);
  assert.equal(await model.ready(), path.join(dir, "model.gguf"));

  const dir2 = path.join(tmp(t, "model"), "models");
  await new CuratorModelStore({ dir: dir2, model: pinned(), fetch: server({ failAfter: 1024 }).fetch, free: () => 1e12 }).download();
  const restart = new CuratorModelStore({ dir: dir2, model: pinned(), fetch: server({ ignoreRange: true }).fetch, free: () => 1e12 });
  assert.equal((await restart.download()).state, "ready");
  assert.ok(await restart.ready());
});

test("model: HTTP errors, low disk, cancel and an unpinned host fail explicitly", async (t) => {
  const dir = path.join(tmp(t, "model"), "models");
  const http = await new CuratorModelStore({ dir, model: pinned(), fetch: server({ status: 404 }).fetch, free: () => 1e12 }).download();
  assert.match((http as { reason: string }).reason, /HTTP 404/);
  const disk = await new CuratorModelStore({ dir, model: pinned(), fetch: server().fetch, free: () => 10 }).download();
  assert.match((disk as { reason: string }).reason, /disk space/);
  const host = await new CuratorModelStore({ dir, model: pinned({ url: "https://example.com/model.gguf" }), fetch: server().fetch, free: () => 1e12 }).download();
  assert.match((host as { reason: string }).reason, /pinned host/);
  const model = new CuratorModelStore({ dir, model: pinned(), fetch: server().fetch, free: () => 1e12 });
  const pending = model.download();
  await new Promise((r) => setImmediate(r));
  assert.equal(model.cancel(), true);
  const cancelled = await pending;
  assert.equal(cancelled.state, "failed");
  assert.match((cancelled as { reason: string }).reason, /cancelled/);
});

test("model: a development copy is used in place and never removed", async (t) => {
  const root = tmp(t, "model");
  const external = path.join(root, "cached.gguf");
  fs.writeFileSync(external, BYTES);
  const { fetch, calls } = server();
  const model = new CuratorModelStore({ dir: path.join(root, "models"), model: pinned(), external, fetch, free: () => 1e12 });
  assert.equal(await model.ready(), external);
  assert.equal((await model.download()).state, "ready");
  assert.equal(calls.length, 0);
  model.remove();
  assert.equal(fs.existsSync(external), true);
});

test("model: the development copy lives in the user's Caches, never /tmp; FEYNEST_CURATOR_MODEL overrides it", () => {
  assert.equal(developmentModelPath({}, "/Users/x"), "/Users/x/Library/Caches/feynest-curator-eval/Qwen3-1.7B-Q4_K_M.gguf");
  assert.equal(developmentModelPath({ FEYNEST_CURATOR_MODEL: "/elsewhere/m.gguf" }, "/Users/x"), "/elsewhere/m.gguf");
});

// --- Runtime ----------------------------------------------------------------

test("runtime: a packaged app uses only its bundled llama-cli; development may use a local build", (t) => {
  const root = tmp(t, "runtime");
  const dev = fakeBinary(root, "exit 0");
  assert.equal(resolveLlamaRuntime({ packaged: true, resourcesPath: root, arch: "arm64", env: { FEYNEST_LLAMA_CLI: dev } }), null);
  assert.deepEqual(resolveLlamaRuntime({ packaged: false, resourcesPath: root, arch: "arm64", env: { FEYNEST_LLAMA_CLI: dev } }), { binary: dev, from: "development" });
  const bundled = path.join(root, "curator-runtime", "darwin-arm64", "llama-cli");
  fs.mkdirSync(path.dirname(bundled), { recursive: true });
  fs.writeFileSync(bundled, "#!/bin/sh\n", { mode: 0o755 });
  assert.deepEqual(resolveLlamaRuntime({ packaged: true, resourcesPath: root, arch: "arm64", env: {} }), { binary: bundled, from: "bundled" });
  assert.equal(resolveLlamaRuntime({ packaged: true, resourcesPath: root, arch: "x64", env: {} }), null);
});

// --- Assigned agent -----------------------------------------------------------

function agentWorld(t: TestContext, terminal: { workdesk: string; type: string } | null = { workdesk: "wd", type: "opencode" }) {
  const rule = "Keep changelog entries in past tense.";
  const e = ep({ id: "e9", corrections: [{ at, text: rule, ref: "record:c" }], evidence: ["record:c"] });
  const w = world(t, [e], null);
  const sent: Array<{ text: string; tag: string }> = [], unsent: string[] = [];
  const runner = new AgentCuratorRunner("term-1", "opencode", {
    input: episodes => ({ episodes, sources: { tasks: [], record: [{ id: "c", at, actor: "you", kind: "user-message", text: rule }], transcripts: [] }, notes: [], context: () => ({}) }),
    terminal: async () => terminal,
    deliver: async (_id, text, tag) => { sent.push({ text, tag }); return { status: "queued" }; },
    unsend: (_id, tag) => { unsent.push(tag); },
  });
  return { ...w, runner, sent, unsent, rule, e };
}

test("agent runner: only the assigned terminal reads and answers its job; proposals are validated and held", async (t) => {
  const { service, controller, store, runner, sent, rule } = agentWorld(t);
  service.assign({ runner, assigned: true, qualified: true });
  const pending = service.activity("wd");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /curation_job/);
  assert.doesNotMatch(sent[0].text, /past tense/, "no episode text goes into the terminal");
  assert.throws(() => runner.read("term-2"), /assigned curator/);
  assert.throws(() => runner.read(null), /assigned curator/);
  const job = runner.read("term-1") as { job: string; requests: Array<{ prompt: string }> };
  assert.match(job.requests[0].prompt, /Keep changelog entries in past tense/);
  assert.throws(() => runner.submit("term-1", "other-job", []), /No such curation job/);
  assert.throws(() => runner.submit("term-2", job.job, []), /assigned curator/);
  const proposal = { kind: "decision", scope: "folder", name: "changelog-past-tense", description: rule, body: rule, evidence: ["record:c"], episode: "e9", why: "The person's words", runner: "ignored" };
  assert.throws(() => runner.submit("term-1", job.job, [proposal]), /strict judgment/);
  assert.deepEqual(runner.submit("term-1", job.job, [{ episode: "e9", result: { items: [{ basis: "The person states a durable changelog rule", ref: "record:c", durable: true, retracted: false, temporary: false, duplicate: false, permission: false, scope: "folder", kind: "decision", description: rule, replaces: "", steps: [] }] } }]).received, 1);
  const result = await pending;
  assert.equal(result.state, "review");
  const [batch] = controller.list();
  assert.equal(batch.items[0].state, "held");
  assert.equal(batch.items[0].validation.proposal!.runner, "agent:term-1");
  assert.deepEqual(store.list("folder", place).filter((n) => n.status === "active"), []);
  assert.deepEqual(runner.read("term-1"), { job: null });
});

test("agent runner: invalid output fails closed; another workdesk, a closed terminal or a different CLI is refused", async (t) => {
  for (const bad of [{ not: "an array" }, [1, 2, 3, 4]]) {
    const { service, controller, runner } = agentWorld(t);
    service.assign({ runner, assigned: true, qualified: true });
    const pending = service.activity("wd");
    await new Promise((r) => setTimeout(r, 10));
    const { job } = runner.read("term-1") as { job: string };
    assert.throws(() => runner.submit("term-1", job, bad), /strict judgment/);
    runner.dispose();
    assert.equal((await pending).state, "failed");
    assert.equal(controller.list().length, 0);
  }
  for (const [terminal, reason] of [[{ workdesk: "other", type: "opencode" }, /another workdesk/], [null, /isn't open/], [{ workdesk: "wd", type: "claude" }, /no longer runs/]] as const) {
    const { service, runner, sent } = agentWorld(t, terminal);
    service.assign({ runner, assigned: true, qualified: true });
    const result = await service.activity("wd");
    assert.equal(result.state, "failed");
    assert.match(result.reason!, reason);
    assert.equal(sent.length, 0);
  }
});

test("agent runner: timeout unsends the notice and ends the job", async (t) => {
  const { root, runner, unsent, e } = agentWorld(t);
  const episodes = new EpisodeStore(path.join(root, "episodes3"));
  episodes.save(e);
  const store = new MemoryStore(path.join(root, "memory3"), path.join(root, "no-native"), () => null);
  const service = new MemoryCuratorService({ controller: new MemoryCuratorController(store), episodes, assembler: new EpisodeService(path.join(root, "record"), episodes), idle: () => true, whenEvidenceIdle: async () => {}, tasks: () => [], timeoutMs: 30 });
  service.assign({ runner, assigned: true, qualified: true });
  const result = await service.activity("wd");
  assert.match(result.reason!, /timed out/);
  assert.equal(unsent.length, 1);
  assert.deepEqual(runner.read("term-1"), { job: null });
});

// --- Setup: confirm-only defaults -------------------------------------------

function setupWorld(t: TestContext, opts: { localEnabled?: boolean; runtime?: boolean; model?: boolean; terminal?: { workdesk: string; type: string } | null } = {}) {
  const root = tmp(t, "setup");
  const w = world(t, [], null);
  if (opts.model) fs.writeFileSync(path.join(root, "cached.gguf"), BYTES);
  const model = new CuratorModelStore({ dir: path.join(root, "models"), model: pinned(), external: path.join(root, "cached.gguf"), fetch: server().fetch, free: () => 1e12 });
  const make = () => new CuratorSetup({
    file: path.join(root, "choice.json"), localEnabled: opts.localEnabled ?? true, service: w.service, model,
    runtime: () => opts.runtime === false ? null : { binary: "/bin/false", from: "development" },
    local: () => w.runner,
    agent: (terminal, cli) => new AgentCuratorRunner(terminal, cli, { terminal: async () => opts.terminal ?? null, deliver: async () => ({ status: "queued" }), unsend: () => {} }),
    terminal: async () => opts.terminal ?? null,
  });
  return { ...w, model, make, root };
}

test("setup: unconfigured by default; local needs the runtime and the verified model; policy is confirm-only", async (t) => {
  const none = setupWorld(t);
  const s0 = await none.make().load();
  assert.deepEqual(s0.choice, { runner: "none" });
  assert.equal(s0.configured, false);
  assert.deepEqual(s0.policy, { confirmOnly: true, automatic: false, graduation: false });
  assert.equal((await none.service.activity("wd")).state, "unconfigured");

  const noModel = setupWorld(t, { model: false });
  const s1 = await noModel.make().choose({ runner: "local" });
  assert.equal(s1.configured, false);
  assert.match(s1.blocked!, /Download the model/);
  const noModelSetup = noModel.make();
  await noModelSetup.choose({ runner: "local" });
  const downloaded = await noModelSetup.download();
  assert.equal(downloaded.configured, true, "a verified download assigns the chosen local runner");
  const gone = await noModelSetup.removeModel();
  assert.equal(gone.configured, false);
  assert.match(gone.blocked!, /Download the model/);

  const noRuntime = setupWorld(t, { model: true, runtime: false });
  const s2 = await noRuntime.make().choose({ runner: "local" });
  assert.equal(s2.configured, false);
  assert.match(s2.blocked!, /runtime/);

  const ready = setupWorld(t, { model: true });
  const setup = ready.make();
  const s3 = await setup.choose({ runner: "local" });
  assert.equal(s3.configured, true);
  assert.equal(s3.curator.runner, "local");
  assert.equal(s3.model.state, "ready");
  // The choice persists across launches.
  const again = await ready.make().load();
  assert.deepEqual(again.choice, { runner: "local" });
  assert.equal(again.configured, true);
  // Removing the model unassigns the local runner.
  const removed = await setup.removeModel();
  assert.equal(removed.configured, true, "a development copy is never removed, so it stays usable");
});

test("setup: an agent must be an open Claude or OpenCode terminal; bad choices change nothing", async (t) => {
  const w = setupWorld(t, { terminal: { workdesk: "wd", type: "opencode" } });
  const setup = w.make();
  await assert.rejects(setup.choose({ runner: "agent", terminal: "term-1", cli: "claude" }), /runs opencode/);
  await assert.rejects(setup.choose({ runner: "agent", terminal: "term-1", cli: "invalid" }), /Choose none/);
  await assert.rejects(setup.choose({ runner: "auto" }), /Choose none/);
  assert.equal(setup.status().configured, false);
  const s = await setup.choose({ runner: "agent", terminal: "term-1", cli: "opencode" });
  assert.equal(s.configured, true);
  assert.equal(s.curator.runner, "agent:term-1");
  assert.equal(setup.agent()?.terminal, "term-1");
  const cleared = await setup.choose({ runner: "none" });
  assert.equal(cleared.configured, false);
  assert.equal(setup.agent(), null);
  const missing = setupWorld(t, { terminal: null }).make();
  await assert.rejects(missing.choose({ runner: "agent", terminal: "term-1", cli: "opencode" }), /isn't open/);
});


test("v1 setup: local choice and download disabled, persisted local ignored, Codex supported", async t => {
  const w = setupWorld(t, { localEnabled: false, model: true, terminal: { workdesk: "wd", type: "codex" } });
  fs.writeFileSync(path.join(w.root, "choice.json"), JSON.stringify({ runner: "local" }));
  const setup = w.make();
  const status = await setup.load();
  assert.deepEqual(status.choice, { runner: "none" });
  assert.deepEqual(status.capabilities, { agent: true, local: false });
  assert.equal(status.configured, false);
  assert.equal(status.runtime.available, false);
  await assert.rejects(setup.choose({ runner: "local" }), /disabled in v1/);
  await assert.rejects(setup.download(), /disabled in v1/);
  assert.equal((await setup.choose({ runner: "agent", terminal: "term-1", cli: "codex" })).configured, true);
});

test("agent: read and submission fail closed when person evidence is forgotten while waiting", async () => {
  let forgotten = false;
  const rule = "Keep one migration per commit.";
  const e = ep({ decisions: [{ at, text: rule, ref: "record:rule" }], evidence: ["record:rule"] });
  const runner = new AgentCuratorRunner("term-1", "claude", {
    terminal: async () => ({ workdesk: "wd", type: "claude" }), deliver: async () => ({ status: "queued" }), unsend: () => {},
    input: episodes => ({ episodes, sources: { tasks: [], transcripts: [], record: forgotten ? [] : [said("rule", rule)] }, notes: [], context: () => ({}) }),
  });
  const pending = runner.propose({ episodes: [e], signal: new AbortController().signal });
  const rejected = assert.rejects(pending, /unassigned/);
  await new Promise(r => setImmediate(r));
  assert.ok(runner.read("term-1").job);
  forgotten = true;
  assert.throws(() => runner.read("term-1"), /evidence changed/);
  await rejected;
});

test("agent: changed terminal cannot keep access; no person sources yields no job", async () => {
  let desk = "wd";
  const runner = new AgentCuratorRunner("term-1", "claude", {
    terminal: async () => ({ workdesk: desk, type: "claude" }), deliver: async () => { throw Error("must not deliver"); }, unsend: () => {},
  });
  assert.deepEqual(await runner.propose({ episodes: [ep({ evidence: ["record:agent"] })], signal: new AbortController().signal }), []);
  desk = "other";
  await assert.rejects(runner.authorize("someone"), /unavailable or changed/);
});


test("agent job withholds web and agent-only episodes from the assigned terminal", async () => {
  const text = "Keep local changelog entries short.";
  const a = ep({ id: "person", corrections: [{ at, text, ref: "record:p" }], evidence: ["record:p"] });
  const web = ep({ id: "web", webTainted: true, evidence: ["record:web"] });
  const bot = ep({ id: "bot", evidence: ["record:bot"] });
  const runner = new AgentCuratorRunner("term-1", "codex", {
    terminal: async () => ({ workdesk: "wd", type: "codex" }), deliver: async () => ({ status: "queued" }), unsend: () => {},
    input: episodes => ({ episodes, sources: { tasks: [], transcripts: [], record: [said("p", text), said("web", "TAINTED_PRIVATE_WORDS"), { ...said("bot", "AGENT_PRIVATE_WORDS"), actor: "agent", kind: "agent-message" }] }, notes: [], context: () => ({}) }),
  });
  const pending = runner.propose({ episodes: [a, web, bot], signal: new AbortController().signal });
  await new Promise(r => setImmediate(r));
  const job = runner.read("term-1");
  assert.ok(job.job);
  if (!job.job) throw Error("missing job");
  assert.deepEqual(job.requests.map(r => r.episode), ["person"]);
  assert.doesNotMatch(JSON.stringify(job), /TAINTED_PRIVATE_WORDS|AGENT_PRIVATE_WORDS/);
  runner.submit("term-1", job.job, [{ episode: "person", result: { items: [] } }]);
  assert.deepEqual(await pending, []);
});


test("v1 setup: omitted experimental flag cannot resolve a runtime or assign local inference", async t => {
  const w=setupWorld(t);
  const setup=new CuratorSetup({ file: path.join(w.root,"default-choice.json"), service:w.service, model:w.model,
    runtime:()=>{throw Error("runtime must not be consulted");}, local:()=>{throw Error("local must not be constructed");},
    agent:()=>{throw Error("no assignment");}, terminal:async()=>null });
  assert.equal((await setup.load()).capabilities.local,false);
  assert.equal(setup.status().configured,false);
  await assert.rejects(setup.choose({runner:"local"}),/disabled in v1/);
  await assert.rejects(setup.download(),/disabled in v1/);
});

test("agent: moving the assigned terminal to another workdesk revokes a waiting job", async t => {
  const terminal={workdesk:"wd",type:"opencode"};
  const {service,runner,controller}=agentWorld(t,terminal);
  service.assign({runner,assigned:true,qualified:true});
  const pending=service.activity("wd");
  await new Promise(r=>setTimeout(r,10));
  assert.ok(runner.read("term-1").job);
  terminal.workdesk="other";
  await assert.rejects(runner.authorize("term-1"),/unavailable or changed/);
  assert.equal((await pending).state,"failed");
  assert.deepEqual(runner.read("term-1"),{job:null});
  assert.equal(controller.list().length,0);
});

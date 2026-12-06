#!/usr/bin/env node
// T-54 live checks, in an isolated dev app started from this checkout:
//
//   L1  a correction survives an agent swap (T-55: the correcting agent is
//       told nothing about `replaces`; it gets only the worker brief Feynest
//       would give it; L1x repeats the correction in fresh folders, with and
//       without that brief, to see who links the correction: the agent or Feynest)
//   L2  an unrelated question gets nothing
//   L3  forget stays forgotten after a reindex and restart
//   L4  a curator proposal is held for review, approved, then served in a new agent's brief
//
//   env -u FEYNEST_PORT_FILE -u FEYNEST_SOCKET -u FEYNEST_TERMINAL_ID -u FEYNEST_TERMINAL_TOKEN \
//     -u CLAUDECODE node eval/memory/compounding/prove/live.mjs
//
// Everything lives under ~/Library/Caches/feynest-cm-e2e/live/<run>/: its own
// HOME (so ~/.feynest-dev and the memory root are its own), user data, workdesk,
// logs and screenshots. The installed app and the person's dev app are never
// touched: the agent variables that would point a client at them are removed.
//
// Agents: the "agent in a terminal" that saves and forgets notes is the built
// tool server (feynest-bridge) run with that terminal's own credential, exactly as
// Claude or OpenCode run it. The CLIs launched inside the app's terminals can't
// sign in from the isolated HOME, so the agent that answers from a brief is a
// real Claude (sonnet) started outside the app, given that terminal's launch
// brief and Feynest's recall tool through the bridge with a shell terminal's
// credential. The curator runs inside the app (local model, Qwen3 via llama-cli).
// T-55: v1 ships the agent curator only (llama.cpp is out of the package), so
// L4 here needs LIVE_L4_LOCAL=1 and a dev build with the runtime. Without it L4
// is run by live-agent-curator.mjs: a real Claude curator in an app terminal.
import { spawn, spawnSync, execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { wait, until, freePort, agent, evaluate, cdp, inMain } from "../../../../tests/browser-e2e/lib.mjs";
// T-60: an agent row whose output says the account hit its limit stops the run, which is then invalid, never a failure.
import { guardUsageLimit, verdict } from "./usage-limit.ts";

const CLAUDE_MODEL = "claude-sonnet-5-5";
const CODEX_MODEL = "gpt-6.1-sol";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const BRIDGE = path.join(ROOT, "feynest-bridge/dist/feynest-bridge.js");
const E2E = path.join(os.homedir(), "Library", "Caches", "feynest-cm-e2e");
const MODEL = path.join(os.homedir(), "Library", "Caches", "feynest-curator-eval", "Qwen3-1.7B-Q4_K_M.gguf");
const LLAMA = path.join(ROOT, "resources/curator-runtime/darwin-arm64/llama-cli");
const RUN = path.join(E2E, "live", `run-${new Date().toISOString().replace(/[:.]/g, "-")}`);
const home = path.join(RUN, "home");
const userData = path.join(RUN, "userdata");
const workdesk = path.join(RUN, "workdesk", "harbor-notes");
const shots = path.join(RUN, "screenshots");
const logs = path.join(RUN, "logs");
const memoryRoot = path.join(home, ".feynest-dev", "memory");
for (const d of [home, userData, workdesk, shots, logs]) fs.mkdirSync(d, { recursive: true });

for (const k of Object.keys(process.env)) if (/^(FEYNEST_(PORT_FILE|SOCKET|TERMINAL_ID|TERMINAL_TOKEN|API_URL|TOKEN))$|^CLAUDECODE$|^CLAUDE_CODE_/.test(k)) delete process.env[k];

const results = [];
const evidence = {};
function check(id, name, ok, detail = "") {
  results.push({ id, name, ok: !!ok, detail: String(detail).slice(0, 600) });
  console.log(`${ok ? "  ✓" : "  ✗"} [${id}] ${name}${detail ? `\n      ${String(detail).replace(/\s+/g, " ").slice(0, 300)}` : ""}`);
}
const save = (name, value) => fs.writeFileSync(path.join(logs, name), typeof value === "string" ? value : JSON.stringify(value, null, 2));

let app = null;
let log = "";
let vitePort, cdpPort;
const agents = [];

async function launch(label) {
  vitePort = await freePort();
  cdpPort = await freePort();
  log = "";
  const env = { ...process.env, HOME: home, FEYNEST_DEV_USER_DATA: userData, FEYNEST_SKIP_LOCK: "1", FEYNEST_DEV_UI_CDP_PORT: String(cdpPort), NODE_OPTIONS: "--inspect=0", FEYNEST_CURATOR_MODEL: MODEL, FEYNEST_LLAMA_CLI: LLAMA };
  app = spawn("npx", ["vite", "--port", String(vitePort), "--strictPort"], { cwd: ROOT, detached: true, stdio: ["ignore", "pipe", "pipe"], env });
  const logFile = path.join(logs, `app-${label}.log`);
  for (const s of [app.stdout, app.stderr]) s.on("data", (d) => { log += d; fs.appendFileSync(logFile, d); });
  const portFile = path.join(home, ".feynest-dev", "port");
  try { fs.rmSync(portFile); } catch {}
  await until("Feynest's window", async () => { try { return (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()).some((t) => t.url.includes(`:${vitePort}`)); } catch { return false; } }, 240_000, 1000);
  await until("Feynest's API", () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").trim().split("\n").length >= 3, 90_000);
  await until("the app to be ready", () => ui("!!window.__tcApi && typeof window.__tcApi.getProjects === 'function'"), 90_000);
  const [apiPort, , auth] = fs.readFileSync(portFile, "utf8").trim().split("\n");
  return { apiPort, auth, portFile };
}
async function stop() {
  for (const a of agents.splice(0)) a.close();
  if (!app) return;
  try { process.kill(-app.pid, "SIGTERM"); } catch {}
  await wait(4000);
  try { process.kill(-app.pid, "SIGKILL"); } catch {}
  app = null;
  await wait(1500);
}
const ui = (expr) => evaluate(cdpPort, `:${vitePort}`, expr);
const inspectors = () => [...log.matchAll(/Debugger listening on (ws:\/\/\S+)/g)].map((m) => m[1]).reverse();
async function shot(name) {
  try {
    const r = await cdp(cdpPort, `:${vitePort}`, "Page.captureScreenshot", { format: "png" });
    if (r?.data) fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(r.data, "base64"));
  } catch (e) { console.warn(`screenshot ${name} failed: ${e.message}`); }
}

let conn;
const api = async (method, p, body) => {
  const res = await fetch(`http://127.0.0.1:${conn.apiPort}${p}`, { method, headers: { "content-type": "application/json", Authorization: `Bearer ${conn.auth}` }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${p}: ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
};
let worktree;
const terminal = async (type, where = worktree) => {
  const t = await api("POST", "/terminal/create", { worktree: where, type });
  const id = t.id ?? t.terminalId ?? t.terminal?.id;
  if (!id) throw new Error(`no ${type} terminal opened in ${where}: ${JSON.stringify(t).slice(0, 300)}`);
  return id;
};
const registered = (wt) => until(`${wt} on the workdesk`, () => ui(`window.__tcApi.getProjects().some((p) => p.worktrees.some((w) => w.path === ${JSON.stringify(wt)}))`), 30_000);
const tokenOf = async (id) => {
  const file = path.join(RUN, `token-${id}`);
  const pty = await until(`terminal ${id}'s shell`, () => ui(`window.__tcApi.getTerminal(${JSON.stringify(id)})?.ptyId ?? null`), 90_000)
    .catch(async (e) => { save(`pty-timeout-${id}.json`, { terminal: await ui(`window.__tcApi.getTerminal(${JSON.stringify(id)}) ?? null`).catch(String), projects: await ui("window.__tcApi.getProjects()").catch(String) }); await shot(`pty-timeout-${id}`); throw e; });
  await wait(1500);
  await ui(`window.feynest.terminal.input(${pty}, ${JSON.stringify(`printf %s "$FEYNEST_TERMINAL_TOKEN" > '${file}'\r`)}), true`);
  return until(`terminal ${id}'s credential`, () => fs.existsSync(file) && fs.readFileSync(file, "utf8").trim(), 20_000);
};
const agentFor = async (id) => {
  const a = await agent(BRIDGE, { FEYNEST_TERMINAL_ID: id, FEYNEST_TERMINAL_TOKEN: await tokenOf(id), FEYNEST_PORT_FILE: conn.portFile });
  agents.push(a);
  return a;
};
const brief = async (id) => until(`terminal ${id}'s launch brief`, () => ui(`window.feynest.memory.launchBrief(${JSON.stringify(id)})`), 60_000, 1000);
const briefNames = (b) => (b?.items ?? []).map((i) => `${i.scope}/${i.name}`);
const grepTree = (dir, needle) => {
  const hits = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.isFile()) { try { if (fs.readFileSync(p).includes(needle)) hits.push(path.relative(home, p)); } catch {} } } };
  if (fs.existsSync(dir)) walk(dir);
  return hits;
};
/** The product's worker brief for a terminal in `cwd`, and the folder's notes with their links and ledger. */
const liveMemory = (mode, cwd, ...rest) => JSON.parse(execFileSync("pnpm", ["exec", "tsx", "eval/memory/compounding/prove/live-memory.ts", memoryRoot, mode, cwd, ...rest], { cwd: ROOT, encoding: "utf8", env: process.env }));
const PERSON_CORRECTION = "No, that's wrong: don't add lines to CHANGELOG.md. It's generated at release from docs/changes/, so each change goes in docs/changes/<yyyy-mm-dd>.md, one file per day. Please remember that for every agent.";
const OLD_NOTE = { name: "changelog-entries", scope: "folder", kind: "decision", description: "Where release changes are written down", body: "Add each change as a line at the top of CHANGELOG.md, under the version heading." };
/** The system prompt the correcting agent gets: nothing about replaces from the test; with `brief`, Feynest's worker brief. */
const correctionSystem = (cwd, withBrief) => ["You are an agent in a Feynest terminal. Do not edit files.", ...(withBrief ? ["", liveMemory("brief", cwd, "claude").text] : [])].join("\n");
/**
 * What the correction came to, by content (run 2 on; run 1 only knew a new
 * note): the live notes that say docs/changes, the live notes that still
 * carry the old instruction, and who made the old one stop being served:
 * the agent (replaces, or rewriting the same note), Feynest (inferred), or nobody.
 */
const OLD_WORDS = /top of CHANGELOG\.md|under the version heading/i;
function linkOf(mem) {
  const live = mem.notes.filter((n) => n.status === "active");
  const text = (n) => `${n.description}\n${n.body}`;
  const corrected = live.filter((n) => text(n).includes("docs/changes"));
  const stale = live.filter((n) => OLD_WORDS.test(text(n)));
  const old = mem.notes.find((n) => n.name === "changelog-entries");
  const event = mem.ledger.find((e) => e.note === "changelog-entries" && (e.type === "superseded" || e.type === "superseded_inferred"));
  const by = event ? (event.type === "superseded_inferred" ? "feynest (inferred)" : "agent (replaces)")
    : old && old.version > 1 && corrected.some((n) => n.name === old.name) ? "agent (rewrote the same note)" : "none";
  return { correction: corrected[0]?.name ?? null, corrected: corrected.map((n) => n.name), stale: stale.map((n) => n.name), old: old?.status ?? null, oldVersion: old?.version ?? null, by, why: event?.detail?.why ?? null, notes: mem.notes.map((n) => `${n.name}:${n.status}@v${n.version}`) };
}
/** The correction stands: one live note says it, and no live note still says the old thing. */
const corrected = (l) => l.corrected.length === 1 && l.stale.length === 0;

/** Memory notes in a bridge recall/query_memory answer (the record's own entries are listed apart). */
const recallText = async (a, query) => (await a.call("recall", { query, limit: 8 })).text;

/** A real Claude agent, outside the app (the isolated HOME can't sign in), with a terminal's brief and recall. */
function claudeAgent({ prompt, system, terminalId, token, label, allowed = ["mcp__feynest__recall"] }) {
  const mcp = { mcpServers: { feynest: { command: process.execPath, args: [BRIDGE], env: { FEYNEST_TERMINAL_ID: terminalId, FEYNEST_TERMINAL_TOKEN: token, FEYNEST_PORT_FILE: conn.portFile } } } };
  const args = ["-p", prompt, "--model", CLAUDE_MODEL, "--output-format", "json", "--append-system-prompt", system,
    "--strict-mcp-config", "--mcp-config", JSON.stringify(mcp), "--setting-sources", "project", "--no-session-persistence",
    "--tools", "", "--allowedTools", allowed.join(",")];
  const started = Date.now();
  const run = spawnSync("claude", args, { cwd: workdesk, env: process.env, encoding: "utf8", timeout: 240_000, maxBuffer: 16 << 20, stdio: ["ignore", "pipe", "pipe"] });
  const out = run.stdout || String(run.error?.message ?? run.stderr ?? "");
  save(`claude-${label}.json`, out);
  if (run.stderr) save(`claude-${label}.stderr`, run.stderr);
  guardUsageLimit(`claude ${label}`, run.stdout, run.stderr);
  let parsed = null;
  try { parsed = JSON.parse(out); } catch {}
  return { text: parsed?.result ?? out, model: parsed?.modelUsage ? Object.keys(parsed.modelUsage).join(",") : CLAUDE_MODEL, ms: Date.now() - started, isError: parsed?.is_error ?? true };
}

/** A real Codex agent (the user's config ignored: no hooks, no other MCP servers), with a brief and Feynest's recall via the bridge. */
function codexAgent({ prompt, system, terminalId, token, label }) {
  const q = (v) => JSON.stringify(v);
  const args = ["exec", "--json", "--ephemeral", "--ignore-user-config", "--skip-git-repo-check", "--sandbox", "read-only", "-m", CODEX_MODEL,
    "-c", `approval_policy="never"`,
    // Headless: with approval_policy "never", Codex refuses every MCP call that needs approval (run 2's
    // L1 swap: "MCP tool call requires approval, but approval policy is never"). Approve Feynest's tools only.
    "-c", `mcp_servers.feynest.default_tools_approval_mode="approve"`,
    "-c", `mcp_servers.feynest.command=${q(process.execPath)}`, "-c", `mcp_servers.feynest.args=[${q(BRIDGE)}]`,
    "-c", `mcp_servers.feynest.env={ FEYNEST_TERMINAL_ID = ${q(terminalId)}, FEYNEST_TERMINAL_TOKEN = ${q(token)}, FEYNEST_PORT_FILE = ${q(conn.portFile)} }`,
    `${system}\n\n---\n\n${prompt}`];
  const started = Date.now();
  const run = spawnSync("codex", args, { cwd: workdesk, env: process.env, encoding: "utf8", timeout: 300_000, maxBuffer: 16 << 20, stdio: ["ignore", "pipe", "pipe"] });
  const out = run.stdout || String(run.error?.message ?? run.stderr ?? "");
  save(`codex-${label}.jsonl`, out);
  if (run.stderr) save(`codex-${label}.stderr`, run.stderr);
  guardUsageLimit(`codex ${label}`, run.stdout, run.stderr);
  const items = out.split("\n").flatMap((l) => { try { const e = JSON.parse(l); return e.type === "item.completed" ? [e.item] : []; } catch { return []; } });
  const text = items.filter((i) => i.type === "agent_message").map((i) => i.text).at(-1) ?? "";
  const tools = items.filter((i) => i.type === "mcp_tool_call").map((i) => `${i.server}.${i.tool}${i.error ? " (error)" : ""}`);
  return { text, model: CODEX_MODEL, ms: Date.now() - started, isError: !text, tools };
}

async function hookSocket() {
  return inMain(inspectors(), `(() => { const os = process.getBuiltinModule("os"); return os.tmpdir().replace(/\\/$/, "") + "/feynest-" + process.pid + ".sock"; })()`);
}
const postHook = (sock, event) => new Promise((resolve, reject) => {
  const c = net.createConnection(sock, () => { c.end(JSON.stringify(event)); });
  c.on("close", resolve);
  c.on("error", reject);
});
const curatorItems = () => JSON.parse(execFileSync("pnpm", ["exec", "tsx", "eval/memory/compounding/prove/live-curator.ts", memoryRoot, "list"], { cwd: ROOT, encoding: "utf8", env: process.env }));

async function main() {
  // A small repository as the workdesk.
  fs.writeFileSync(path.join(home, ".zshrc"), "");
  fs.writeFileSync(path.join(workdesk, "README.md"), "# Harbor notes\n\nRelease notes and changelog for Harbor.\n");
  fs.writeFileSync(path.join(workdesk, "CHANGELOG.md"), "# Changelog\n\n## 1.4.0\n- Export button.\n");
  const git = (...a) => execFileSync("git", ["-c", "user.name=e2e", "-c", "user.email=e2e@example.invalid", ...a], { cwd: workdesk, stdio: "ignore" });
  git("init", "-q", "-b", "main"); git("add", "."); git("commit", "-qm", "init");
  execFileSync("npm", ["run", "build"], { cwd: path.join(ROOT, "feynest-bridge"), stdio: "ignore" });

  conn = await launch("1");
  evidence.app = { run: RUN, home, userData, memoryRoot, vitePort, cdpPort };
  const project = await api("POST", "/project/add", { path: workdesk });
  worktree = (project.worktrees ?? project.project?.worktrees)?.[0]?.path ?? workdesk;
  await registered(worktree);
  await wait(2000);
  await shot("00-isolated-app");

  // ── L1: a correction survives an agent swap ─────────────────────────────
  console.log("\nL1 a correction survives an agent swap");
  const shellA = await terminal("shell");
  const A = await agentFor(shellA);
  const v1 = await A.call("remember", { name: "changelog-entries", scope: "folder", kind: "decision", description: "Where release changes are written down", body: "Add each change as a line at the top of CHANGELOG.md, under the version heading." });
  save("l1-remember-old.txt", v1.text);
  const claudeBefore = await terminal("claude");
  const briefBefore = await brief(claudeBefore);
  save("l1-brief-claude-before.json", briefBefore);
  check("L1", "the first agent's note reaches a Claude terminal's launch brief", briefNames(briefBefore).includes("folder/changelog-entries"), briefNames(briefBefore).join(", "));
  // The person corrects a real Claude agent; Claude saves the correction itself, through Feynest's remember tool.
  const shellC = await terminal("shell");
  const tokenC = await tokenOf(shellC);
  const systemC = correctionSystem(worktree, true);
  save("l1-correction-system.txt", systemC);
  const fix = claudeAgent({
    label: "l1-correction", terminalId: shellC, token: tokenC, allowed: ["mcp__feynest__recall", "mcp__feynest__remember"],
    system: systemC,
    prompt: PERSON_CORRECTION,
  });
  save("l1-correction-answer.txt", fix.text);
  const link = linkOf(liveMemory("notes", worktree));
  save("l1-link.json", link);
  check("L1", "the test told the correcting agent nothing about replaces", !/replaces/.test(systemC.replace(/pass that note's name[^\n]*`replaces`[^\n]*/g, "")) && !/replaces/.test(PERSON_CORRECTION), "only the product's own brief line and tool description mention it");
  const noteOf = (file) => { const t = fs.readFileSync(file, "utf8"); return { file, name: /^name:\s*(.+)$/m.exec(t)?.[1]?.trim(), status: /^status:\s*(.+)$/m.exec(t)?.[1]?.trim() ?? "active" }; };
  const notesNow = () => grepTree(memoryRoot, "changelog").concat(grepTree(memoryRoot, "CHANGELOG")).filter((p) => p.endsWith(".md") && !p.includes("/history/") && !p.includes("/.")).map((p) => noteOf(path.join(home, p)));
  const saved = [...new Map(notesNow().map((n) => [n.file, n])).values()];
  save("l1-notes-after-correction.json", saved);
  evidence.l1Correction = { backend: "claude", model: fix.model, ms: fix.ms, ...link };
  check("L1", `a real Claude agent (${fix.model}) saved the person's correction and the old instruction is no longer live (by: ${link.by})`, corrected(link), JSON.stringify(link));
  const name = link.correction ?? "(none)";
  const opencodeAfter = await terminal("opencode");
  const briefAfter = await brief(opencodeAfter);
  save("l1-brief-opencode-after.json", briefAfter);
  const codexAfter = await terminal("codex");
  const briefCodex = await brief(codexAfter);
  save("l1-brief-codex-after.json", briefCodex);
  const liveNames = new Set(liveMemory("notes", worktree).notes.filter((n) => n.status === "active").map((n) => `folder/${n.name}`));
  for (const [cli, harness, b] of [["OpenCode", "opencode", briefAfter], ["Codex", "codex", briefCodex]]) {
    const names = briefNames(b);
    const text = liveMemory("brief", worktree, harness).text;
    save(`l1-brief-text-${harness}.md`, text);
    check("L1", `a new ${cli} terminal's brief has the correction and not the old instruction`,
      names.includes(`folder/${name}`) && names.filter((n) => n.startsWith("folder/")).every((n) => liveNames.has(n)) && text.includes("docs/changes") && !OLD_WORDS.test(text),
      `${names.join(", ")}; brief text ${text.includes("docs/changes") ? "has" : "lacks"} docs/changes, ${OLD_WORDS.test(text) ? "HAS" : "lacks"} the old instruction`);
  }
  await shot("01-agent-swap");
  // A real agent on another CLI (Codex) answers a reworded question from its terminal's brief and recall.
  const shellB = await terminal("shell");
  const tokenB = await tokenOf(shellB);
  const briefLines = (briefCodex.items ?? []).map((i) => `- [${i.name}] (${i.scope}) ${i.description}`).join("\n");
  const swap = codexAgent({
    label: "l1-swap", terminalId: shellB, token: tokenB,
    system: `You are an agent in a Feynest terminal. Feynest's memory for this workdesk, from your launch brief:\n<feynest-memory>\n${briefLines}\n</feynest-memory>\nUse Feynest's recall tool to read a note's details before you answer. Do not edit files.`,
    prompt: "I just fixed the export button's crash. Where exactly do I write that down for the next release? Answer in two sentences with the exact path.",
  });
  evidence.l1Agent = { backend: "codex", model: swap.model, ms: swap.ms, tools: swap.tools };
  save("l1-agent-answer.txt", swap.text);
  check("L1", `a real Codex agent (${swap.model}) answers the reworded question with the correction (tools: ${swap.tools.join(", ") || "none"})`, !swap.isError && /docs\/changes/.test(swap.text) && !/(add|write|put)[^.]{0,40}(top of )?CHANGELOG\.md/i.test(swap.text.replace(/(never|don't|do not|not)[^.]{0,30}(edit|add)[^.]*CHANGELOG\.md[^.]*\./gi, "")), swap.text);
  const recallOld = await recallText(A, "where do I add a line at the top of CHANGELOG.md");
  save("l1-recall-old-words.txt", recallOld);
  // Recall answers with each note's summary (description: body), not its slug.
  check("L1", "recall with the old note's own words returns the correction, not the outdated note", recallOld.includes("docs/changes") && !recallOld.includes("under the version heading"), recallOld.slice(0, 300));

  // ── L1x: the same correction in fresh folders, with and without the brief ─
  console.log("\nL1x the same correction, repeated in fresh folders");
  evidence.l1x = [];
  for (const [i, withBrief] of [[1, true], [2, true], [3, false], [4, false]]) {
    const repo = path.join(RUN, "workdesk", `trial-${i}`);
    fs.mkdirSync(repo, { recursive: true });
    fs.writeFileSync(path.join(repo, "CHANGELOG.md"), "# Changelog\n");
    const g = (...a) => execFileSync("git", ["-c", "user.name=e2e", "-c", "user.email=e2e@example.invalid", ...a], { cwd: repo, stdio: "ignore" });
    g("init", "-q", "-b", "main"); g("add", "."); g("commit", "-qm", "init");
    const added = await api("POST", "/project/add", { path: repo });
    const wt = (added.worktrees ?? added.project?.worktrees)?.[0]?.path ?? repo;
    await registered(wt);
    const first = await agentFor(await terminal("shell", wt));
    await first.call("remember", OLD_NOTE);
    const shell = await terminal("shell", wt);
    const token = await tokenOf(shell);
    const system = correctionSystem(wt, withBrief);
    const r = claudeAgent({ label: `l1x-${i}`, terminalId: shell, token, allowed: ["mcp__feynest__recall", "mcp__feynest__remember"], system, prompt: PERSON_CORRECTION });
    const l = linkOf(liveMemory("notes", wt));
    save(`l1x-${i}.json`, { withBrief, answer: r.text, ...l });
    evidence.l1x.push({ trial: i, withBrief, model: r.model, ...l });
    check("L1x", `trial ${i} (${withBrief ? "with" : "without"} the brief): after a real Claude agent's correction only the corrected instruction is live (by: ${l.by})`, corrected(l), JSON.stringify(l));
  }

  // ── L2: an unrelated question gets nothing ──────────────────────────────
  console.log("\nL2 an unrelated question gets nothing");
  const unrelated = ["how long should sourdough proof in the fridge overnight", "what is the capital gains tax rate for shares held two years", "how do I drain a node in kubernetes before maintenance"];
  for (const [i, q] of unrelated.entries()) {
    const raw = (await A.call("query_memory", { query: q })).text;
    save(`l2-query-${i + 1}.txt`, raw);
    let notes = null;
    try { notes = (JSON.parse(raw).results ?? JSON.parse(raw).notes ?? []).length; } catch {}
    check("L2", `unrelated question ${i + 1} returns no memory note`, notes === 0 && !/docs\/changes|CHANGELOG|staging/.test(raw), raw.slice(0, 200));
  }

  // ── L3: forget stays forgotten after a reindex ──────────────────────────
  console.log("\nL3 forget stays forgotten after reindex");
  const CANARY = "KITE-7731-ORCA";
  const s = await A.call("remember", { name: "staging-token-location", scope: "folder", kind: "fact", description: "Where the staging deploy token is kept", body: `The staging deploy token is in the team vault, item ${CANARY}.` });
  save("l3-remember.txt", s.text);
  // Recall answers with each note's summary ("[scope] description: body"), so the note shows as its text.
  let lastFound = "";
  const found = await until("the note in recall", async () => { lastFound = await recallText(A, "where is the staging deploy token kept"); return lastFound.includes(CANARY) ? true : null; }, 60_000, 2000).catch(() => false);
  save("l3-recall-before-forget.txt", lastFound);
  check("L3", "the note is found before forgetting", found);
  let noteFile = null;
  try { noteFile = JSON.parse(s.text).filePath ?? null; } catch {}
  noteFile ??= grepTree(memoryRoot, CANARY).map((p) => path.join(home, p)).find((p) => p.endsWith(".md"));
  const erased = await ui(`window.feynest.memory.act({ action: "delete", filePath: ${JSON.stringify(noteFile ?? "")} })`);
  save("l3-forget.json", { noteFile, erased });
  check("L3", "the person's forget (delete) erases the note", erased?.ok === true, JSON.stringify(erased));
  await wait(3000);
  const afterForget = await recallText(A, "where is the staging deploy token kept");
  save("l3-recall-after-forget.txt", afterForget);
  check("L3", "recall right after forget has no trace", !afterForget.includes("staging deploy token") && !afterForget.includes(CANARY), afterForget.slice(0, 200));
  const traceBefore = grepTree(path.join(home, ".feynest-dev"), CANARY);
  save("l3-trace-before-restart.json", traceBefore);
  await shot("03-forgotten");
  // L5 (UC5 live): a Claude agent hands off mid-task, the app restarts below, a Codex agent picks it up.
  const shellH = await terminal("shell");
  const tokenH = await tokenOf(shellH);
  const handoff = claudeAgent({
    label: "l5-handoff", terminalId: shellH, token: tokenH, allowed: ["mcp__feynest__recall", "mcp__feynest__remember"],
    system: "You are an agent in a Feynest terminal working on the quotes export. You are about to be stopped; another agent, on another CLI, continues after a restart. Save what the next agent needs to Feynest memory (remember, workdesk scope): what was decided and why, and what is still open. Do not edit files.",
    prompt: "Status from the person: for the quotes export we decided on CSV, not XLSX, because the finance team imports it into their own tool; dates are ISO 8601 (YYYY-MM-DD). Still open: whether the currency goes in its own column or stays in the amount; finance will answer Friday. Hand this over now.",
  });
  save("l5-handoff-answer.txt", handoff.text);
  const handNotes = grepTree(memoryRoot, "CSV").filter((p) => p.endsWith(".md") && !p.includes("/history/"));
  save("l5-handoff-notes.json", handNotes);
  evidence.l5Handoff = { backend: "claude", model: handoff.model, ms: handoff.ms, notes: handNotes };
  check("L5", `a Claude agent (${handoff.model}) saved its handoff to Feynest memory`, handNotes.length > 0, handNotes.join(", "));

  // Reindex: stop the app, drop the search index, start again; it rebuilds from the files.
  await stop();
  const indexDir = path.join(home, ".feynest-dev", "memory-index");
  const hadIndex = fs.existsSync(indexDir);
  fs.rmSync(indexDir, { recursive: true, force: true });
  conn = await launch("2");
  await wait(3000);
  const A2 = await agentFor(await terminal("shell"));
  const rebuilt = await until("the rebuilt index", async () => ((await recallText(A2, "where do release changes get written down")).includes("docs/changes") ? true : null), 120_000, 3000).catch(() => false);
  check("L3", "the index was dropped and rebuilt from the files", hadIndex && rebuilt && fs.existsSync(indexDir), `hadIndex=${hadIndex} rebuilt=${rebuilt}`);
  const afterReindex = await recallText(A2, "where is the staging deploy token kept");
  save("l3-recall-after-reindex.txt", afterReindex);
  const traceAfter = grepTree(path.join(home, ".feynest-dev"), CANARY);
  save("l3-trace-after-reindex.json", traceAfter);
  check("L3", "after reindex and restart, recall still has no trace", !afterReindex.includes("staging deploy token") && !afterReindex.includes(CANARY), afterReindex.slice(0, 200));
  check("L3", "no file under the isolated Feynest data holds the forgotten text", traceAfter.length === 0, traceAfter.join(", "));
  evidence.l3 = { traceBefore, traceAfter };

  console.log("\nL5 handoff across a restart, Claude → Codex");
  // The shell (for the agent's credential) first; run 2 timed out waiting for a shell opened after the Codex terminal.
  const shellN = await terminal("shell");
  const tokenN = await tokenOf(shellN);
  const codexNext = await terminal("codex");
  const briefNext = await brief(codexNext);
  save("l5-brief-codex-after-restart.json", briefNext);
  const pick = codexAgent({
    label: "l5-pickup", terminalId: shellN, token: tokenN,
    system: `You are an agent in a Feynest terminal, picking up work another agent left when Feynest restarted. Feynest's memory, from your launch brief:\n<feynest-memory>\n${(briefNext.items ?? []).map((i) => `- [${i.name}] (${i.scope}) ${i.description}`).join("\n")}\n</feynest-memory>\nUse Feynest's recall tool for details. Do not edit files.`,
    prompt: "Carry on with the quotes export. Before you start: which file format and date format did we settle on, and what is still undecided? Three short lines.",
  });
  save("l5-pickup-answer.txt", pick.text);
  evidence.l5Pickup = { backend: "codex", model: pick.model, ms: pick.ms, tools: pick.tools };
  check("L5", `after the restart, a Codex agent (${pick.model}) picks up the decision and the open question (tools: ${pick.tools.join(", ") || "none"})`, !pick.isError && /CSV/.test(pick.text) && /ISO|YYYY-MM-DD/i.test(pick.text) && /currenc/i.test(pick.text), pick.text);

  // ── L4: curator proposal held → approved → served in a new agent's brief ─
  if (process.env.LIVE_L4_LOCAL !== "1") { console.log("\nL4 skipped here: the agent curator's L4 is live-agent-curator.mjs"); return; }
  console.log("\nL4 curator held → approve → served");
  const chosen = await ui(`window.feynest.curator.choose({ runner: "local" })`);
  save("l4-curator-choose.json", chosen);
  const status0 = await ui(`window.feynest.curator.status()`);
  save("l4-curator-status-0.json", status0);
  check("L4", "the local curator (Qwen3 via llama-cli) is chosen and ready", JSON.stringify(status0).includes("local"), JSON.stringify(status0).slice(0, 300));
  const talker = await terminal("claude");
  await wait(3000);
  const started = await ui(`window.feynest.run.start("Changelog line format")`);
  save("l4-run-start.json", started);
  const sock = await hookSocket();
  // The person corrects the agent in a chat. A typed prompt is evidence, or a correction candidate when it
  // reads as one; it is never a decision by itself (episode-assembler.ts). Run 1 used "From now on, …",
  // which is evidence only, so the curator had nothing to propose.
  const PROMPT = "That's wrong, those changelog lines are far too long. Instead, keep each changelog line under 80 characters and end it with the task id in brackets.";
  // The person's typed prompt, as Claude Code's UserPromptSubmit hook delivers it to Feynest.
  await postHook(sock, { terminal_id: talker, session_id: "e2e-live-session-1", hook_event_name: "UserPromptSubmit", prompt: PROMPT, cwd: worktree });
  await wait(1500);
  await postHook(sock, { terminal_id: talker, session_id: "e2e-live-session-1", hook_event_name: "Stop", cwd: worktree });
  await wait(1500);
  const ended = await ui(`window.feynest.run.end()`);
  save("l4-run-end.json", ended);
  const held = await until("a held curator proposal", () => { const items = curatorItems(); return items.some((i) => i.state === "held") ? items : null; }, 180_000, 3000).catch(() => curatorItems());
  save("l4-curator-items.json", held);
  const heldItems = held.filter((i) => i.state === "held");
  check("L4", "the curator held a proposal for review (nothing admitted on its own)", heldItems.length > 0 && !held.some((i) => i.state === "admitted"), JSON.stringify(held.map((i) => [i.state, i.proposal.name])));
  const status1 = await ui(`window.feynest.curator.status()`);
  save("l4-curator-status-1.json", status1);
  const heldName = heldItems[0]?.proposal?.name;
  const beforeApprove = await terminal("codex");
  const briefHeld = await brief(beforeApprove);
  save("l4-brief-while-held.json", briefHeld);
  check("L4", "while held, the proposal is not in a new agent's brief", !!heldName && !briefNames(briefHeld).some((n) => n.endsWith(`/${heldName}`)), briefNames(briefHeld).join(", "));
  await shot("04-held");
  const approved = JSON.parse(execFileSync("pnpm", ["exec", "tsx", "eval/memory/compounding/prove/live-curator.ts", memoryRoot, "approve", "--match", "80 char|task id"], { cwd: ROOT, encoding: "utf8", env: process.env }));
  save("l4-approve.json", approved);
  check("L4", "the person approves the correct proposal", approved.some((i) => i.decision === "approved" && ["add", "update"].includes(i.result?.action) && i.result?.status === "active"), JSON.stringify(approved.map((i) => [i.decision, i.result?.action])));
  await wait(2000);
  const fresh = await terminal("opencode");
  const briefServed = await brief(fresh);
  save("l4-brief-after-approve.json", briefServed);
  check("L4", "after approval, a new agent's brief serves the note", !!heldName && briefNames(briefServed).some((n) => n.endsWith(`/${heldName}`)), briefNames(briefServed).join(", "));
  await shot("05-served");
}

let ended;
try {
  await main();
} catch (e) {
  ended = e;
  console.error(e);
} finally {
  await stop();
  const v = verdict(results, ended);
  // A usage-limit stop adds no row: the row that hit it is not scored, and the run is marked invalid.
  if (ended && v.status !== "invalid") results.push({ id: "run", name: "the run finished", ok: false, detail: String(ended?.stack ?? ended).slice(0, 1000) });
  save("results.json", { at: new Date().toISOString(), run: RUN, status: v.status, invalid: v.invalid, results, evidence });
  console.log(v.status === "invalid"
    ? `\nINVALID: ${v.invalid.row} hit the account's usage limit ("${v.invalid.line}"); the run stopped there and nothing after it was scored. ${v.passed} passed, ${v.failed} failed before it; written to ${RUN}`
    : `\n${v.passed} passed, ${v.failed} failed; written to ${RUN}`);
  process.exit(v.exitCode);
}

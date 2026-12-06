// Real agent CLIs through the native connector: one short model call each.
//
//   env -u FEYNEST_PORT_FILE -u FEYNEST_SOCKET -u FEYNEST_TERMINAL_ID -u FEYNEST_TERMINAL_TOKEN \
//     -u CLAUDECODE npx tsx eval/perf/real-cli-connector.ts [claude] [codex] [opencode]
//
// bridge-e2e.mjs drives the connector with a fake `claude`; this checks the
// real ones accept it: a stand-in Feynest (the real endpoint over HTTP, with a
// scripted API answer holding a marker) and each CLI asked to call
// browser_list and say the marker. Costs a few cents of model use.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { BridgeEndpoint, bridgeCallerFrom } from "../../feynest-bridge/src/endpoint.ts";
import { buildConnector } from "../../feynest-bridge/native/build.mjs";
import { findAgentAdapter, makeBridgeDescriptor, planBridgeLaunch } from "../../shared/agent-adapters.ts";

const which = process.argv.slice(2).length ? process.argv.slice(2) : ["claude", "codex"];
const dir = fs.mkdtempSync(path.join(os.homedir(), "Library", "Caches", "feynest-cm-e2e", "real-cli-"));
const connector = path.join(dir, "feynest-mcp");
if (!buildConnector(connector)) throw new Error("connector didn't build");
const API = "real-cli-api-token";
const TERMINAL = "1800000000000-1";
const PROOF = "real-cli-proof";
const MARKER = `marker-${Math.random().toString(36).slice(2, 8)}`;
const calls: string[] = [];

const endpoint = new BridgeEndpoint({
  api: (caller) => async <T,>(method: string, p: string) => {
    calls.push(`${method} ${p} as ${caller.verified}`);
    if (p === "/browser/mine") return { browsers: [], marker: MARKER } as T;
    throw new Error(`Feynest API ${method} ${p} failed: 404 {"error":"not in this test"}`);
  },
});
const server = http.createServer((req, res) => {
  if (req.url !== "/mcp" || req.headers.authorization !== `Bearer ${API}`) return void res.writeHead(401).end();
  let data = "";
  req.on("data", (c) => (data += c));
  req.on("end", async () => {
    const proved = req.headers["x-feynest-terminal-token"] === PROOF ? String(req.headers["x-feynest-terminal"]) : null;
    const answer = await endpoint.handle(bridgeCallerFrom(req.headers, proved), JSON.parse(data));
    const text = answer.body === null ? "" : JSON.stringify(answer.body);
    res.writeHead(answer.status, { "Content-Length": Buffer.byteLength(text) }).end(text);
  });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const portFile = path.join(dir, "port");
fs.writeFileSync(portFile, `${(server.address() as { port: number }).port}\n${process.pid}\n${API}\n`);

const bridge = makeBridgeDescriptor({ execPath: process.execPath, serverPath: path.join(dir, "feynest-bridge.js"), connectorPath: connector, terminalId: TERMINAL, portFile, terminalToken: PROOF });
const prompt = "Call the feynest browser_list tool once. Reply with only the value of the marker field it returns.";
const results: Record<string, unknown> = {};

for (const cli of which) {
  const adapter = findAgentAdapter(cli)!;
  const version = cli === "claude" ? undefined : /([\d.]+)/.exec(spawnSync(cli, ["--version"], { encoding: "utf8" }).stdout)?.[1];
  const plan = planBridgeLaunch(adapter, bridge, { terminalId: TERMINAL, tempFile: (n) => path.join(dir, n), homeDir: os.homedir(), readFile: (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8") : null), version, platform: process.platform });
  for (const f of plan.files) if (!f.keep) fs.writeFileSync(f.path, f.contents);
  const own = cli === "claude"
    ? ["-p", "--model", "haiku", "--strict-mcp-config", prompt]
    : cli === "codex" ? ["exec", "--skip-git-repo-check", prompt] : ["run", prompt];
  const launch = plan.adaptLaunch ? plan.adaptLaunch(own) : { args: plan.placement === "prepend" ? [...plan.args, ...own] : [...plan.args, ...own], env: plan.env };
  const before = calls.length;
  const started = Date.now();
  // Not spawnSync: the stand-in Feynest answers from this process's event loop.
  const run = await new Promise<{ status: number | null; out: string }>((resolve) => {
    const child = spawn(cli, launch.args, { cwd: dir, env: { ...process.env, FEYNEST_TERMINAL_ID: TERMINAL, FEYNEST_TERMINAL_TOKEN: PROOF, ...launch.env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const timer = setTimeout(() => child.kill("SIGKILL"), 180_000);
    child.on("exit", (status) => { clearTimeout(timer); resolve({ status, out }); });
  });
  const out = run.out;
  results[cli] = { exit: run.status, seconds: (Date.now() - started) / 1000, sawMarker: out.includes(MARKER), calls: calls.slice(before), tail: out.trim().split("\n").slice(-4) };
  console.log(`${out.includes(MARKER) ? "PASS" : "FAIL"}  ${cli}`, JSON.stringify(results[cli]));
}
server.close();
fs.writeFileSync(path.join(dir, "results.json"), JSON.stringify(results, null, 2));
process.exit(Object.values(results).every((r: any) => r.sawMarker) ? 0 : 1);

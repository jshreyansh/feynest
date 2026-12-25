import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { startHostDaemon } from "../host/host-daemon";
import { git, gitText } from "../electron/cloud-sessions/handoff-snapshot";

async function fixture(t: TestContext, drainOnEnqueue = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "host-http-")); const repo = path.join(dir, "repo"); const dataDir = path.join(dir, "data"); fs.mkdirSync(repo);
  git(repo, ["init", "-q", "-b", "main"]); git(repo, ["config", "user.name", "Host HTTP Fixture"]); git(repo, ["config", "user.email", "http@invalid"]);
  fs.writeFileSync(path.join(repo, "code.txt"), "base\n"); git(repo, ["add", "."]); git(repo, ["commit", "-qm", "base"]);
  const commitOid = gitText(repo, ["rev-parse", "HEAD"]);
  const daemon = await startHostDaemon({ dataDir, folders: [repo], port: 0, drainOnEnqueue });
  daemon.core.cloudRegistry.register("cloud-terminal", { cwd: repo, provider: "codex" });
  t.after(async () => { await daemon.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const input = { terminalId: "cloud-terminal", cwd: repo, commitOid, mode: "artifacts_only", expectedOwnershipEpoch: 1 };
  const request = async (route: string, method = "GET", body?: unknown, token: string | null = daemon.core.token) => {
    const response = await fetch(daemon.baseUrl + route, { method, headers: { ...(token === null ? {} : { Authorization: `Bearer ${token}` }), ...(body === undefined ? {} : { "Content-Type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() as any };
  };
  return { dir, repo, dataDir, daemon, input, request };
}
function rawRequest(baseUrl: string, route: string, method: string, headers: http.OutgoingHttpHeaders | string[], chunks: string[]): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const req = http.request(new URL(route, baseUrl), { method, headers }, (res) => {
      const result: Buffer[] = []; res.on("data", (chunk) => result.push(chunk)); res.on("error", reject);
      res.on("end", () => { try { resolve({ status: res.statusCode!, body: JSON.parse(Buffer.concat(result).toString("utf8")) }); } catch (error) { reject(error); } });
    }); req.on("error", reject); for (const chunk of chunks) req.write(chunk); req.end();
  });
}

test("real daemon defaults to loopback, binds ephemeral port, and reports authenticated status", async (t) => {
  const f = await fixture(t); const address = f.daemon.server.address(); assert.ok(address && typeof address !== "string"); assert.equal(address.address, "127.0.0.1"); assert.ok(address.port > 0);
  const response = await f.request("/v1/host/status"); assert.equal(response.status, 200); assert.equal(response.body.state, "running"); assert.equal(response.body.schema, "feynest/host/v1"); assert.equal(response.body.pid, process.pid); assert.equal(response.body.hostId, f.daemon.core.identity.hostId);
  assert.equal(JSON.stringify(response.body).includes(f.daemon.core.token), false);
  const runtime = JSON.parse(fs.readFileSync(path.join(f.daemon.core.hostDir, "runtime.json"), "utf8")); assert.equal(runtime.baseUrl, f.daemon.baseUrl); assert.equal("token" in runtime, false);
});
test("every route, including unknown routes, refuses missing and wrong bearer tokens", async (t) => {
  const f = await fixture(t);
  for (const [route, method] of [["/v1/host/status", "GET"], ["/v1/host/pull-intents", "GET"], ["/v1/host/pull-intents", "POST"], ["/v1/host/pull-intents/abcd/cancel", "POST"], ["/v1/host/shutdown", "POST"], ["/unknown", "GET"]]) {
    for (const token of [null, "x".repeat(43), "wrong"]) {
      const response = await f.request(route, method, undefined, token); assert.equal(response.status, 401); assert.equal(JSON.stringify(response.body).includes(f.daemon.core.token), false);
    }
  }
});
test("duplicate Authorization headers are rejected even with the correct token", async (t) => {
  const f = await fixture(t); const auth = `Bearer ${f.daemon.core.token}`;
  assert.equal((await rawRequest(f.daemon.baseUrl, "/v1/host/status", "GET", ["Host", new URL(f.daemon.baseUrl).host, "Authorization", auth, "Authorization", auth], [])).status, 401);
});
test("non-loopback binding requires explicit opt-in before creating state", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "host-bind-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const bind of ["0.0.0.0", "::", "192.0.2.1", "example.com"]) await assert.rejects(startHostDaemon({ dataDir: dir, bind, port: 0 }), /allowRemote/);
  assert.equal(fs.existsSync(path.join(dir, "host")), false);
});
test("explicit remote opt-in can bind and still requires authentication", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "host-bind-optin-")); const daemon = await startHostDaemon({ dataDir: dir, bind: "0.0.0.0", allowRemote: true, port: 0 });
  t.after(async () => { await daemon.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const response = await fetch(`http://127.0.0.1:${daemon.port}/v1/host/status`); assert.equal(response.status, 401); await response.text();
});
test("duplicate daemon startup cannot recover or disrupt the active queue", async (t) => {
  const f = await fixture(t); const intent = f.daemon.core.enqueue(f.input); f.daemon.core.pullQueue.markState(intent.intentId, "accepted"); f.daemon.core.pullQueue.markState(intent.intentId, "running");
  await assert.rejects(startHostDaemon({ dataDir: f.dataDir, folders: [f.repo], port: 0 }), /already owns/);
  assert.equal(f.daemon.core.pullQueue.get(intent.intentId)?.status, "running"); assert.equal((await f.request("/v1/host/status")).status, 200);
});
test("stale daemon lock is recovered after process death", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "host-stale-lock-")); const host = path.join(dir, "host"); fs.mkdirSync(host); fs.writeFileSync(path.join(host, "daemon.lock"), JSON.stringify({ pid: 2_000_000_000 }));
  const daemon = await startHostDaemon({ dataDir: dir, port: 0 }); t.after(async () => { await daemon.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  assert.equal(daemon.core.status(daemon.baseUrl, Date.now()).state, "running");
});
test("real POST enqueue, GET list and POST cancel persist the exact safe intent", async (t) => {
  const f = await fixture(t); const response = await f.request("/v1/host/pull-intents", "POST", f.input); assert.equal(response.status, 201); assert.equal(response.body.ok, true);
  const intent = response.body.intent; assert.equal(intent.mode, "artifacts_only"); assert.equal(intent.conflictPolicy, "hold_for_review");
  assert.deepEqual((await f.request("/v1/host/pull-intents")).body.intents, [intent]);
  const cancel = await f.request(`/v1/host/pull-intents/${intent.intentId}/cancel`, "POST"); assert.equal(cancel.status, 200); assert.equal(cancel.body.intent.status, "cancelled");
  assert.deepEqual((await f.request(`/v1/host/pull-intents/${intent.intentId}/cancel`, "POST")).body.intent, cancel.body.intent);
  assert.equal((await f.request("/v1/host/status")).body.pendingPullIntents, 0);
});
test("running intent cancellation returns 409 and leaves its state intact", async (t) => {
  const f = await fixture(t); const intent = f.daemon.core.enqueue(f.input); f.daemon.core.pullQueue.markState(intent.intentId, "accepted"); f.daemon.core.pullQueue.markState(intent.intentId, "running");
  assert.equal((await f.request(`/v1/host/pull-intents/${intent.intentId}/cancel`, "POST")).status, 409); assert.equal(f.daemon.core.pullQueue.get(intent.intentId)?.status, "running");
});
for (const bad of [{ cwd: "/tmp" }, { terminalId: "unknown-terminal" }, { mode: "keep_branch" }, { expectedOwnershipEpoch: -1 }, { commitOid: "HEAD" }, { worktreeName: "../escape" }, { conflictPolicy: "auto_merge" }, { overwriteExistingArtifacts: ["demo"] }, { command: "rm -rf /" }]) test(`HTTP intent validator refuses ${JSON.stringify(bad)}`, async (t) => {
  const f = await fixture(t); assert.equal((await f.request("/v1/host/pull-intents", "POST", { ...f.input, ...bad })).status, 400); assert.equal(f.daemon.core.pullQueue.list().length, 0);
});
test("route and method handling rejects aliases, traversal, queries and unsupported verbs", async (t) => {
  const f = await fixture(t);
  for (const route of ["/v1/host/status?x=1", "/v1/host/status/", "/v1/host/pull-intents/abc/cancel", "/v1/host/pull-intents/../cancel"]) {
    const response = await f.request(route, "POST"); assert.ok([400, 404].includes(response.status));
  }
  assert.equal((await f.request("/v1/host/status", "POST")).status, 405); assert.equal((await f.request("/v1/host/pull-intents", "PUT")).status, 405);
  assert.equal((await f.request("/v1/host/pull-intents/abcd/cancel", "POST")).status, 404);
});
test("JSON size cap rejects both Content-Length and chunked oversized requests", async (t) => {
  const f = await fixture(t); const headers = { Authorization: `Bearer ${f.daemon.core.token}`, "Content-Type": "application/json" };
  assert.equal((await rawRequest(f.daemon.baseUrl, "/v1/host/pull-intents", "POST", { ...headers, "Content-Length": String(256 * 1024 + 1) }, [" ".repeat(256 * 1024 + 1)])).status, 413);
  assert.equal((await rawRequest(f.daemon.baseUrl, "/v1/host/pull-intents", "POST", { ...headers, "Transfer-Encoding": "chunked" }, [" ".repeat(128 * 1024), " ".repeat(129 * 1024)])).status, 413);
  assert.equal(f.daemon.core.pullQueue.list().length, 0);
});
test("malformed JSON, wrong content type, array bodies and shutdown payloads are refused", async (t) => {
  const f = await fixture(t); const auth = { Authorization: `Bearer ${f.daemon.core.token}` };
  assert.equal((await rawRequest(f.daemon.baseUrl, "/v1/host/pull-intents", "POST", { ...auth, "Content-Type": "application/json" }, ["{"])).status, 400);
  assert.equal((await rawRequest(f.daemon.baseUrl, "/v1/host/pull-intents", "POST", { ...auth, "Content-Type": "text/plain" }, ["{}"])).status, 415);
  assert.equal((await f.request("/v1/host/pull-intents", "POST", [])).status, 400);
  assert.equal((await f.request("/v1/host/shutdown", "POST", { command: "evil" })).status, 400); assert.equal((await f.request("/v1/host/status")).status, 200);
});
test("POST shutdown acknowledges before closing and removes runtime and lock files", async (t) => {
  const f = await fixture(t); assert.deepEqual(await f.request("/v1/host/shutdown", "POST"), { status: 200, body: { ok: true } }); await f.daemon.close();
  for (const file of ["runtime.json", "daemon.lock"]) assert.equal(fs.existsSync(path.join(f.daemon.core.hostDir, file)), false);
  assert.equal(fs.existsSync(path.join(f.daemon.core.hostDir, "identity.json")), true); assert.equal(fs.existsSync(path.join(f.daemon.core.hostDir, "token")), true);
});
test("enqueue can trigger real isolated import without changing main", async (t) => {
  const f = await fixture(t, true); const before = gitText(f.repo, ["rev-parse", "HEAD"]); const response = await f.request("/v1/host/pull-intents", "POST", { ...f.input, mode: "isolated_worktree", worktreeName: "http-return" });
  assert.equal(response.status, 201); await f.daemon.core.drainPullIntents(); assert.equal(f.daemon.core.pullQueue.get(response.body.intent.intentId)?.status, "completed"); assert.equal(gitText(f.repo, ["rev-parse", "HEAD"]), before); assert.equal(gitText(f.repo, ["branch", "--show-current"]), "main");
});

function runCli(args: string[], env: NodeJS.ProcessEnv = process.env): string {
  return execFileSync(process.execPath, ["--import", "tsx", path.resolve("cli/feynest.ts"), "host", ...args], { encoding: "utf8", env, timeout: 15_000 });
}
async function asyncCli(args: string[]): Promise<string> {
  const child = spawn(process.execPath, ["--import", "tsx", path.resolve("cli/feynest.ts"), "host", ...args], { stdio: ["ignore", "pipe", "pipe"] });
  let output = ""; let error = ""; child.stdout.on("data", (d) => { output += d; }); child.stderr.on("data", (d) => { error += d; });
  const [code] = await once(child, "close"); if (code !== 0) throw new Error(`CLI failed: ${error}`); return output;
}
for (const platform of ["darwin", "linux"]) test(`init-service ${platform} is dry run unless --write is explicit`, (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "host-service-")); t.after(() => fs.rmSync(home, { recursive: true, force: true })); const env = { ...process.env, HOME: home };
  const dry = JSON.parse(runCli(["init-service", "--platform", platform, "--port", "7091"], env)); const target = path.join(home, dry.installPath.replace(/^~\//, ""));
  assert.equal(dry.written, false); assert.equal(fs.existsSync(target), false);
  const written = JSON.parse(runCli(["init-service", "--platform", platform, "--port", "7091", "--write"], env)); assert.equal(written.written, true); assert.equal(fs.readFileSync(target, "utf8"), dry.content);
  assert.equal(fs.statSync(target).mode & 0o777, 0o600);
});
test("service options reject unsafe values and never invoke service managers", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "host-service-invalid-")); const bin = path.join(home, "bin"); fs.mkdirSync(bin); const marker = path.join(home, "executed");
  for (const name of ["launchctl", "systemctl"]) fs.writeFileSync(path.join(bin, name), `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
  const env = { ...process.env, HOME: home, PATH: bin + path.delimiter + process.env.PATH }; t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  runCli(["init-service", "--platform", "linux", "--write"], env); assert.equal(fs.existsSync(marker), false);
  for (const args of [["init-service", "--bind", "0.0.0.0"], ["init-service", "--platform", "win32"], ["init-service", "--port", "0"], ["start", "--port", "NaN"], ["start", "--port", "--dir"], ["status", "--command", "evil"]]) assert.throws(() => runCli(args, env));
});
test("CLI status on an uninitialized directory does not create credentials", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "host-status-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(JSON.parse(runCli(["status", "--dir", dir])).state, "stopped"); assert.equal(fs.existsSync(path.join(dir, "host")), false);
});
test("real CLI start, status and stop use the daemon rather than the desktop API", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "host-cli-process-"));
  const child: ChildProcess = spawn(process.execPath, ["--import", "tsx", path.resolve("cli/feynest.ts"), "host", "start", "--dir", dir, "--port", "0"], { stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => { if (child.exitCode === null) child.kill("SIGKILL"); fs.rmSync(dir, { recursive: true, force: true }); });
  const exit = once(child, "exit");
  await new Promise<void>((resolve, reject) => {
    let stdout = ""; let stderr = "";
    const timer = setTimeout(() => reject(new Error("Host CLI did not become ready")), 15_000);
    child.stdout!.on("data", (chunk) => { stdout += chunk; if (stdout.includes('"state": "running"')) { clearTimeout(timer); resolve(); } });
    child.stderr!.on("data", (chunk) => { stderr += chunk; }); child.once("error", (error) => { clearTimeout(timer); reject(error); }); child.once("exit", (code) => { clearTimeout(timer); if (code !== 0) reject(new Error(`Host exited ${code}: ${stderr}`)); });
  });
  const status = JSON.parse(await asyncCli(["status", "--dir", dir])); assert.equal(status.state, "running"); assert.equal(status.pid, child.pid);
  assert.deepEqual(JSON.parse(await asyncCli(["stop", "--dir", dir])), { ok: true }); const [code] = await exit; assert.equal(code, 0); assert.equal(fs.existsSync(path.join(dir, "host/runtime.json")), false);
});

test("CLI status and stop control an explicitly remote-enabled wildcard bind locally", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "host-wildcard-cli-")); const daemon = await startHostDaemon({ dataDir: dir, bind: "0.0.0.0", allowRemote: true, port: 0 });
  t.after(async () => { await daemon.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const status = JSON.parse(await asyncCli(["status", "--dir", dir])); assert.equal(status.state, "running"); assert.equal(new URL(status.baseUrl).hostname, "127.0.0.1");
  assert.deepEqual(JSON.parse(await asyncCli(["stop", "--dir", dir])), { ok: true }); await daemon.close();
});

test("Desktop host-client consumes real daemon status and intent responses", async (t) => {
  const f = await fixture(t); const { AlwaysOnHostClient } = await import("../electron/cloud-sessions/host-client");
  const client = new AlwaysOnHostClient({ dataDir: f.dataDir, secretBox: { isAvailable: () => false, encrypt: () => { throw new Error("Unused"); }, decrypt: () => { throw new Error("Unused"); } }, resolveCli: async () => { throw new Error("Already running"); }, spawn: () => { throw new Error("Already running"); }, ownershipEpoch: () => 1 });
  assert.equal((await client.getStatus()).state, "running");
  const enqueued = await client.enqueuePullIntent(f.input); assert.equal(enqueued.ok, true); assert.ok(enqueued.intent);
  assert.equal((await client.listPullIntents())[0].intentId, enqueued.intent!.intentId);
  assert.equal((await client.cancelPullIntent(enqueued.intent!.intentId)).intent?.status, "cancelled");
  assert.equal(JSON.stringify(await client.getConfig()).includes(f.daemon.core.token), false);
});
test("bundled feyn CLI does not accidentally run the daemon module entry point", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "host-cli-bundle-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); const outfile = path.join(dir, "feyn.mjs");
  const { build } = await import("esbuild"); await build({ entryPoints: [path.resolve("cli/feynest.ts")], outfile, platform: "node", format: "esm", bundle: true });
  const output = execFileSync(process.execPath, [outfile, "host", "status", "--dir", path.join(dir, "data")], { encoding: "utf8", timeout: 15_000 }); assert.equal(JSON.parse(output).state, "stopped");
  const service = JSON.parse(execFileSync(process.execPath, [outfile, "host", "init-service", "--platform", "linux", "--port", "7093"], { encoding: "utf8", timeout: 15_000 }));
  assert.ok(service.content.includes(JSON.stringify(process.execPath))); assert.ok(service.content.includes(JSON.stringify(outfile))); assert.ok(service.installCommand.includes("--platform linux --bind 127.0.0.1 --port 7093 --write"));
});

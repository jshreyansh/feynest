import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { isIP } from "node:net";
import { createRequire } from "node:module";
import { createHash, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  HOST_SCHEMA_V1,
  buildHostServiceTemplate,
  isValidHostAgentId,
  isValidPullIntentId,
} from "../shared/host-contract";
import { getFeynestDataDir, resolveFeynestInstance } from "../shared/feynest-instance";
import { HostCore, atomicHostJson, type HostCoreOptions } from "./host-core";

export interface HostDaemonOptions extends HostCoreOptions {
  bind?: string;
  port?: number;
  allowRemote?: boolean;
  drainOnEnqueue?: boolean;
}
export interface RunningHostDaemon {
  core: HostCore;
  server: http.Server;
  baseUrl: string;
  port: number;
  close(): Promise<void>;
}
export const isLoopbackBind = (bind: string): boolean => ["127.0.0.1", "localhost", "::1"].includes(bind);
class HttpFailure extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function lockHost(hostDir: string): () => void {
  fs.mkdirSync(hostDir, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(hostDir).isSymbolicLink()) throw new Error("Host directory cannot be a symbolic link");
  const file = path.join(hostDir, "daemon.lock");
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(file, "wx", 0o600);
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid }));
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      return () => {
        fs.unlinkSync(file);
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (fs.lstatSync(file).isSymbolicLink()) throw new Error("Invalid daemon lock");
      const lock = JSON.parse(fs.readFileSync(file, "utf8")) as { pid: number };
      if (!Number.isSafeInteger(lock.pid) || lock.pid < 1) throw new Error("Invalid daemon lock");
      try {
        process.kill(lock.pid, 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") {
          fs.unlinkSync(file);
          continue;
        }
        throw error;
      }
      throw new Error("A host daemon already owns this data directory");
    }
  }
  throw new Error("Could not acquire daemon lock");
}

function authenticated(req: http.IncomingMessage, token: string): boolean {
  const occurrences = req.rawHeaders.filter(
    (_, index) => index % 2 === 0 && req.rawHeaders[index].toLowerCase() === "authorization",
  ).length;
  const match = /^Bearer ([A-Za-z0-9_-]{43,128})$/.exec(req.headers.authorization ?? "");
  const supplied = match?.[1] ?? "";
  const hash = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(hash(supplied), hash(token)) && occurrences === 1 && match !== null;
}

function readBody(req: http.IncomingMessage, optional = false): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    let refused = false;
    const fail = (error: Error) => {
      refused = true;
      chunks.length = 0;
      reject(error);
    };
    const length = req.headers["content-length"];
    if (length && (!/^\d+$/.test(length) || Number(length) > 256 * 1024)) {
      req.resume();
      fail(new HttpFailure(413, "JSON body exceeds 256 KB"));
      return;
    }
    req.on("data", (chunk: Buffer) => {
      if (refused) return;
      bytes += chunk.length;
      if (bytes > 256 * 1024) {
        fail(new HttpFailure(413, "JSON body exceeds 256 KB"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (refused) return;
      if (optional && bytes === 0) {
        resolve({});
        return;
      }
      if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers["content-type"] ?? "") || req.headers["content-encoding"]) {
        fail(new HttpFailure(415, "Use uncompressed application/json"));
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        fail(new HttpFailure(400, "Invalid JSON"));
      }
    });
    req.on("error", () => fail(new HttpFailure(400, "Incomplete JSON body")));
    req.on("aborted", () => fail(new HttpFailure(400, "Incomplete JSON body")));
  });
}

function requireEmptyBody(body: unknown): void {
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length > 0) {
    throw new HttpFailure(400, "This operation accepts an empty body only");
  }
}

function safeErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof HttpFailure) return error.message;
  if (error instanceof Error) {
    const msg = error.message;
    if (
      msg === "Folder is not authorized" ||
      msg === "Host is stopping" ||
      msg === "Unknown agent session" ||
      msg === "Agent session is not running" ||
      msg.startsWith("Full access") ||
      msg.startsWith("Agent must be") ||
      msg.startsWith("Unsupported agent") ||
      msg.startsWith("Invalid ") ||
      msg.startsWith("Unknown ") ||
      msg.startsWith("Prompt ") ||
      msg.startsWith("Message ") ||
      msg.startsWith("Folder path") ||
      msg.startsWith("Answer ") ||
      msg.startsWith("Question ")
    ) {
      return msg;
    }
  }
  return fallback;
}

export async function startHostDaemon(opts: HostDaemonOptions): Promise<RunningHostDaemon> {
  const bind = opts.bind ?? "127.0.0.1";
  const port = opts.port ?? 7080;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid host port");
  if (!isLoopbackBind(bind) && !(opts.bind && opts.allowRemote === true)) {
    throw new Error("Non-loopback bind requires explicit bind and allowRemote");
  }
  if (bind !== "localhost" && !isIP(bind)) throw new Error("Use a literal host bind address or localhost");
  const hostDir = path.join(path.resolve(opts.dataDir), "host");
  const release = lockHost(hostDir);
  let core: HostCore;
  try {
    core = new HostCore(opts);
  } catch (error) {
    release();
    throw error;
  }
  let closing: Promise<void> | null = null;
  const runtimeFile = path.join(core.hostDir, "runtime.json");
  const startedAt = Date.now();
  let baseUrl = "";
  const send = (res: http.ServerResponse, code: number, value: unknown) => {
    res.writeHead(code, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(JSON.stringify(value));
  };
  const server = http.createServer((req, res) => {
    void (async () => {
      if (!authenticated(req, core.token)) {
        req.resume();
        send(res, 401, { ok: false, error: "Unauthorized" });
        return;
      }
      const route = req.url ?? "";
      const cancelPull = /^\/v1\/host\/pull-intents\/([A-Za-z0-9_-]+)\/cancel$/.exec(route);
      const agentDetail = /^\/v1\/host\/agents\/([A-Za-z0-9_-]+)$/.exec(route);
      const agentMessage = /^\/v1\/host\/agents\/([A-Za-z0-9_-]+)\/message$/.exec(route);
      const agentStop = /^\/v1\/host\/agents\/([A-Za-z0-9_-]+)\/stop$/.exec(route);
      const agentAnswer = /^\/v1\/host\/agents\/([A-Za-z0-9_-]+)\/answer$/.exec(route);

      const getRoute =
        route === "/v1/host/status" ||
        route === "/v1/host/pull-intents" ||
        route === "/v1/host/agents" ||
        route === "/v1/host/mobile/status" ||
        agentDetail !== null;
      const postRoute =
        route === "/v1/host/pull-intents" ||
        route === "/v1/host/shutdown" ||
        route === "/v1/host/agents" ||
        route === "/v1/host/mobile/enable" ||
        route === "/v1/host/mobile/pair" ||
        route === "/v1/host/mobile/pair/cancel" ||
        cancelPull !== null ||
        agentMessage !== null ||
        agentStop !== null ||
        agentAnswer !== null;

      if (!getRoute && !postRoute) {
        req.resume();
        send(res, 404, { ok: false, error: "Unknown host route" });
        return;
      }
      if (!((req.method === "GET" && getRoute) || (req.method === "POST" && postRoute))) {
        req.resume();
        send(res, 405, { ok: false, error: "Method not allowed" });
        return;
      }

      if (req.method === "GET") {
        if (Number(req.headers["content-length"] ?? 0) !== 0 || req.headers["transfer-encoding"]) {
          throw new HttpFailure(400, "GET does not accept a body");
        }
        if (route === "/v1/host/status") {
          send(res, 200, core.status(baseUrl, startedAt));
          return;
        }
        if (route === "/v1/host/pull-intents") {
          send(res, 200, { intents: core.pullQueue.list() });
          return;
        }
        if (route === "/v1/host/agents") {
          send(res, 200, { ok: true, agents: core.listAgents(), folders: core.listAuthorizedFolders() });
          return;
        }
        if (route === "/v1/host/mobile/status") {
          send(res, 200, { ok: true, mobile: core.getMobileStatus() });
          return;
        }
        if (agentDetail) {
          if (!isValidHostAgentId(agentDetail[1])) throw new HttpFailure(400, "Invalid agent ID");
          const detail = core.getAgentDetail(agentDetail[1]);
          if (!detail) throw new HttpFailure(404, "Unknown agent session");
          send(res, 200, { ok: true, detail });
          return;
        }
      }

      if (route === "/v1/host/pull-intents") {
        const body = await readBody(req);
        const intent = core.enqueue(body);
        send(res, 201, { ok: true, intent });
        if (opts.drainOnEnqueue !== false) {
          void core.drainPullIntents().catch(() => console.error("Host queue drain failed. Intents remain durable for review."));
        }
        return;
      }

      if (route === "/v1/host/agents") {
        const body = await readBody(req);
        const agent = await core.startAgent(body);
        send(res, 201, { ok: true, agent });
        return;
      }

      if (agentMessage) {
        if (!isValidHostAgentId(agentMessage[1])) throw new HttpFailure(400, "Invalid agent ID");
        const body = await readBody(req);
        if (!core.agents.getAgent(agentMessage[1])) throw new HttpFailure(404, "Unknown agent session");
        const agent = await core.sendAgentMessage(agentMessage[1], body);
        send(res, 200, { ok: true, agent });
        return;
      }

      if (agentStop) {
        if (!isValidHostAgentId(agentStop[1])) throw new HttpFailure(400, "Invalid agent ID");
        const body = await readBody(req, true);
        requireEmptyBody(body);
        const agent = await core.stopAgent(agentStop[1]);
        if (!agent) throw new HttpFailure(404, "Unknown agent session");
        send(res, 200, { ok: true, agent });
        return;
      }

      if (agentAnswer) {
        if (!isValidHostAgentId(agentAnswer[1])) throw new HttpFailure(400, "Invalid agent ID");
        const body = await readBody(req);
        const existing = core.agents.getAgent(agentAnswer[1]);
        if (!existing) throw new HttpFailure(404, "Unknown agent session");
        if (!existing.running) throw new HttpFailure(409, "Agent session is not running");
        const { result, session } = core.answerAgent(agentAnswer[1], body);
        send(res, 200, { ok: true, result, agent: session });
        return;
      }

      if (route === "/v1/host/mobile/enable") {
        const body = await readBody(req);
        if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpFailure(400, "Invalid mobile enable payload");
        const keys = Object.keys(body);
        const enabled = (body as { enabled?: unknown }).enabled;
        if (keys.length !== 1 || keys[0] !== "enabled" || typeof enabled !== "boolean") {
          throw new HttpFailure(400, "Specify { enabled: boolean }");
        }
        const mobile = await core.setMobileEnabled(enabled);
        send(res, 200, { ok: true, mobile });
        return;
      }

      const body = await readBody(req, true);
      requireEmptyBody(body);

      if (route === "/v1/host/mobile/pair") {
        const mobile = await core.startMobilePairing();
        send(res, 200, { ok: true, mobile });
        return;
      }

      if (route === "/v1/host/mobile/pair/cancel") {
        const mobile = core.cancelMobilePairing();
        send(res, 200, { ok: true, mobile });
        return;
      }

      if (cancelPull) {
        if (!isValidPullIntentId(cancelPull[1])) throw new HttpFailure(400, "Invalid intent ID");
        const intent = core.pullQueue.get(cancelPull[1]);
        if (!intent) throw new HttpFailure(404, "Unknown pull intent");
        if (!["pending", "waiting_host", "accepted", "needs_review", "cancelled"].includes(intent.status)) {
          throw new HttpFailure(409, "Import cannot be cancelled in its current state");
        }
        const cancelled = core.pullQueue.cancel(cancelPull[1]);
        core.mobile.onPullIntentsChanged();
        send(res, 200, { ok: true, intent: cancelled });
        return;
      }

      res.once("finish", () => {
        void close().catch(() => console.error("Host shutdown failed"));
      });
      send(res, 200, { ok: true });
    })().catch((error: unknown) => {
      if (!res.headersSent) {
        const status = error instanceof HttpFailure ? error.status : 400;
        const message = safeErrorMessage(
          error,
          "Request refused. Check request fields, folder authorization, and registration.",
        );
        send(res, status, { ok: false, error: message });
      }
    });
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 1000;
  const close = (): Promise<void> => {
    if (closing) return closing;
    closing = (async () => {
      try {
        await new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
          server.closeIdleConnections();
        });
        await core.close();
      } finally {
        fs.rmSync(runtimeFile, { force: true });
        release();
      }
    })();
    return closing;
  };
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, bind, () => {
        server.off("error", reject);
        resolve();
      });
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Host did not bind TCP");
    const controlBind = bind === "0.0.0.0" ? "127.0.0.1" : bind === "::" ? "::1" : bind;
    baseUrl = `http://${controlBind.includes(":") ? `[${controlBind}]` : controlBind}:${address.port}`;
    atomicHostJson(runtimeFile, {
      schema: "feynest/host-runtime/v1",
      hostId: core.identity.hostId,
      pid: process.pid,
      baseUrl,
      bind,
      port: address.port,
      startedAt,
    });
    await core.initMobile(opts.enableMobile);
    await core.drainPullIntents();
    return { core, server, baseUrl, port: address.port, close };
  } catch (error) {
    if (server.listening) await close();
    else {
      await core.close();
      release();
    }
    throw error;
  }
}

const BOOL_FLAGS = new Set(["--allow-remote", "--write", "--enable-mobile", "--allow-full-access", "--cancel", "--disable", "--status"]);

function parseFlags(command: string | undefined, args: string[]): { flags: Map<string, string[]>; positionals: string[] } {
  const allowedByCommand: Record<string, string[]> = {
    start: ["--bind", "--port", "--allow-remote", "--dir", "--folder", "--enable-mobile"],
    "init-service": ["--platform", "--write", "--bind", "--port"],
    status: ["--dir"],
    stop: ["--dir"],
    agents: ["--dir"],
    run: ["--dir", "--agent", "--cwd", "--name", "--prompt", "--model", "--effort", "--mode", "--allow-full-access"],
    "stop-agent": ["--dir", "--id"],
    pair: ["--dir", "--cancel", "--disable", "--status"],
  };
  const allowed = allowedByCommand[command ?? ""] ?? ["--dir"];
  const flags = new Map<string, string[]>();
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (!key.startsWith("--")) {
      if (command === "stop-agent" && positionals.length === 0) {
        positionals.push(key);
        continue;
      }
      throw new Error("Unexpected positional argument");
    }
    if (!allowed.includes(key) || (flags.has(key) && key !== "--folder")) {
      throw new Error("Invalid or duplicate host option");
    }
    const value = BOOL_FLAGS.has(key) ? "true" : args[++i];
    if (!value || value.startsWith("--")) throw new Error("Host option requires a value");
    flags.set(key, [...(flags.get(key) ?? []), value]);
  }
  return { flags, positionals };
}

async function requestHostRuntime(dataDir: string, route: string, method: string, body?: unknown): Promise<unknown> {
  const hostDir = path.join(dataDir, "host");
  const runtime = JSON.parse(fs.readFileSync(path.join(hostDir, "runtime.json"), "utf8"));
  const url = new URL(runtime.baseUrl);
  // CLI controls the local daemon only. Remote credentials belong to Desktop's host client.
  const localAddresses = new Set([
    "127.0.0.1",
    "localhost",
    "::1",
    ...Object.values(os.networkInterfaces()).flatMap((entries) => (entries ?? []).map((entry) => entry.address)),
  ]);
  if (
    url.protocol !== "http:" ||
    !localAddresses.has(url.hostname.replace(/^\[|\]$/g, "")) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error("Runtime endpoint is not local");
  }
  const file = path.join(hostDir, "token");
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077)) throw new Error("Host token must be private");
  const token = fs.readFileSync(file, "utf8").trim();
  const payload = body === undefined ? null : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      new URL(route, url),
      {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(payload === null ? {} : { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(payload)) }),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let bytes = 0;
        res.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 1024 * 1024) {
            res.destroy(new Error("Host response is too large"));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { error?: string };
            if (res.statusCode !== 200 && res.statusCode !== 201) {
              reject(new Error(parsed?.error || "Host request refused"));
            } else {
              resolve(parsed);
            }
          } catch (error) {
            reject(error);
          }
        });
        res.on("error", reject);
      },
    );
    req.setTimeout(15_000, () => req.destroy(new Error("Host request timed out")));
    req.on("error", reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

export async function runHostCommand(command: string | undefined, args: string[]): Promise<void> {
  const validCommands = ["start", "status", "stop", "init-service", "agents", "run", "stop-agent", "pair"];
  if (!validCommands.includes(command ?? "")) {
    throw new Error("Usage: feyn host <start|status|stop|init-service|agents|run|stop-agent|pair>");
  }
  const { flags, positionals } = parseFlags(command, args);
  const value = (key: string) => flags.get(key)?.[0];
  const dataDir = path.resolve(value("--dir") ?? getFeynestDataDir(resolveFeynestInstance()));

  if (command === "status" || command === "stop") {
    try {
      console.log(
        JSON.stringify(
          await requestHostRuntime(
            dataDir,
            command === "status" ? "/v1/host/status" : "/v1/host/shutdown",
            command === "status" ? "GET" : "POST",
          ),
          null,
          2,
        ),
      );
    } catch (error) {
      if (command === "status" && (error as NodeJS.ErrnoException).code === "ENOENT" && !fs.existsSync(path.join(dataDir, "host/runtime.json"))) {
        console.log(
          JSON.stringify({
            schema: HOST_SCHEMA_V1,
            state: "stopped",
            hostId: null,
            label: "This host",
            baseUrl: "http://127.0.0.1:7080",
            isLocal: true,
            version: null,
            platform: "unknown",
            pid: null,
            uptimeMs: null,
            activeTerminals: 0,
            activeAgents: 0,
            activeHandoffs: 0,
            pendingPullIntents: 0,
            mobileEnabled: false,
            checkedAt: Date.now(),
          }),
        );
      } else {
        throw error;
      }
    }
    return;
  }

  if (command === "agents") {
    console.log(JSON.stringify(await requestHostRuntime(dataDir, "/v1/host/agents", "GET"), null, 2));
    return;
  }

  if (command === "run") {
    const agent = value("--agent");
    const cwd = value("--cwd");
    if (!agent || !cwd) throw new Error("Usage: feyn host run --agent <claude|codex|antigravity|opencode> --cwd <path>");
    const payload = {
      agent,
      cwd: path.resolve(cwd),
      ...(value("--name") ? { name: value("--name") } : {}),
      ...(value("--prompt") ? { prompt: value("--prompt") } : {}),
      ...(value("--model") ? { model: value("--model") } : {}),
      ...(value("--effort") ? { effort: value("--effort") } : {}),
      ...(value("--mode") ? { mode: value("--mode") } : {}),
      ...(flags.has("--allow-full-access") ? { allowFullAccess: true } : {}),
    };
    console.log(JSON.stringify(await requestHostRuntime(dataDir, "/v1/host/agents", "POST", payload), null, 2));
    return;
  }

  if (command === "stop-agent") {
    const id = value("--id") ?? positionals[0];
    if (!id || !isValidHostAgentId(id)) throw new Error("Usage: feyn host stop-agent <sessionKey>");
    console.log(
      JSON.stringify(
        await requestHostRuntime(dataDir, `/v1/host/agents/${encodeURIComponent(id)}/stop`, "POST"),
        null,
        2,
      ),
    );
    return;
  }

  if (command === "pair") {
    if (flags.has("--status")) {
      console.log(JSON.stringify(await requestHostRuntime(dataDir, "/v1/host/mobile/status", "GET"), null, 2));
      return;
    }
    if (flags.has("--disable")) {
      console.log(
        JSON.stringify(await requestHostRuntime(dataDir, "/v1/host/mobile/enable", "POST", { enabled: false }), null, 2),
      );
      return;
    }
    if (flags.has("--cancel")) {
      console.log(JSON.stringify(await requestHostRuntime(dataDir, "/v1/host/mobile/pair/cancel", "POST"), null, 2));
      return;
    }
    console.log(JSON.stringify(await requestHostRuntime(dataDir, "/v1/host/mobile/pair", "POST"), null, 2));
    return;
  }

  const bind = value("--bind") ?? "127.0.0.1";
  const rawPort = value("--port") ?? "7080";
  const port = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || !Number.isInteger(port) || port < 0 || port > 65535 || (command === "init-service" && port === 0)) {
    throw new Error("Invalid host port");
  }
  if (command === "init-service") {
    const platform = value("--platform") ?? process.platform;
    if (platform !== "darwin" && platform !== "linux") throw new Error("Service platform must be darwin or linux");
    if (!isLoopbackBind(bind)) throw new Error("Service templates require a loopback bind");
    if (process.versions.electron) throw new Error("Generate services using standalone Node.js");
    const script = path.resolve(process.argv[1]);
    const program = [
      process.execPath,
      ...(script.endsWith(".ts") ? ["--import", createRequire(import.meta.url).resolve("tsx")] : []),
      script,
      "host",
      "start",
      "--bind",
      bind,
      "--port",
      String(port),
    ];
    if (program.some((argument) => /[\r\n\0]/.test(argument))) throw new Error("Invalid service executable path");
    const template = buildHostServiceTemplate(platform, { bind, port });
    if (platform === "darwin") {
      const escape = (text: string) =>
        text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
      template.content = template.content.replace(
        /<array>[\s\S]*?<\/array>/,
        `<array>\n${program.map((argument) => `    <string>${escape(argument)}</string>`).join("\n")}\n  </array>`,
      );
    } else {
      template.content = template.content.replace(
        /^ExecStart=.*$/m,
        `ExecStart=${program.map((argument) => JSON.stringify(argument).replace(/%/g, "%%")).join(" ")}`,
      );
    }
    template.installCommand = template.installCommand.replace(
      "feyn host init-service --write",
      `feyn host init-service --platform ${platform} --bind ${bind} --port ${port} --write`,
    );
    if (flags.has("--write")) {
      const target = path.join(os.homedir(), template.installPath.replace(/^~\//, ""));
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) throw new Error("Service file cannot be a symbolic link");
      atomicHostServiceFile(target, template.content);
    }
    console.log(JSON.stringify({ ...template, written: flags.has("--write") }, null, 2));
    return;
  }
  const daemon = await startHostDaemon({
    dataDir,
    bind,
    port,
    allowRemote: flags.has("--allow-remote"),
    folders: flags.get("--folder") ?? [],
    enableMobile: flags.has("--enable-mobile"),
  });
  console.log(JSON.stringify(daemon.core.status(daemon.baseUrl, Date.now()), null, 2));
  const shutdown = () => {
    void daemon.close().catch(() => {
      console.error("Host shutdown failed");
      process.exitCode = 1;
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  daemon.server.once("close", () => {
    process.off("SIGINT", shutdown);
    process.off("SIGTERM", shutdown);
  });
}

function atomicHostServiceFile(file: string, content: string): void {
  const temp = `${file}.${process.pid}.tmp`;
  const fd = fs.openSync(temp, "wx", 0o600);
  try {
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

if (
  process.argv[1] &&
  /^host-daemon\.(?:ts|js|mjs)$/.test(path.basename(process.argv[1])) &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  void runHostCommand(process.argv[2] ?? "start", process.argv.slice(3)).catch(() => {
    console.error("Host command failed. Check local configuration and permissions.");
    process.exitCode = 1;
  });
}

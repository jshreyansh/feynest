import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  findAgentAdapter,
  makeBridgeDescriptor,
  parseCliVersion,
  planBridgeLaunch,
  type AgentLaunchPlan,
} from "../shared/agent-adapters";

/**
 * Carries out an agent adapter's launch plan: resolves the bridge, writes the
 * files the plan names, and hands back what to add to the launch.
 *
 * Shared by the two places an agent is started — the app's own terminals
 * (electron/main.ts) and `claude`/`codex` typed in a plain shell
 * (cli/agent-shims/run.ts, which esbuild bundles on its own, so nothing here
 * may import Electron).
 *
 * Failures throw with a reason a person can act on. Both callers used to
 * catch and return nothing, and the agent then started with no workspace
 * tools and no sign anything had gone wrong — the manager role handed out
 * with nothing behind it.
 */

export class BridgeUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BridgeUnavailableError";
  }
}

export interface BridgeLaunchOptions {
  terminalType: string | undefined;
  terminalId: string;
  /**
   * The terminal's own credential (electron/terminal-credentials.ts). Only
   * main makes them: main passes the one it made, and an agent started by
   * typing its name in a Feynest shell passes on the one that shell has.
   */
  terminalToken?: string;
  /** The built feynest-bridge.js, or null when none could be found. */
  serverPath: string | null;
  /** The native connector to run instead; found beside serverPath when absent, null for none. */
  connectorPath?: string | null;
  portFile: string;
  execPath?: string;
  tempFile?: (name: string) => string;
  /** What the agent would start with; see LaunchContext.inheritedEnv. */
  inheritedEnv?: Record<string, string | undefined>;
  platform?: string;
  readFile?: (file: string) => string | null;
  writeFile?: (file: string, contents: string) => void;
  homeDir?: string;
  /** The executable the launch runs, when it isn't the adapter's command (a Settings override, the shim's real one). */
  command?: string;
  /** The output of `command` run with these arguments; throws when it can't run. */
  runVersion?: (command: string, args: readonly string[], env: Record<string, string | undefined>) => string;
  /** Feynest's memory brief for this agent (shared/memory.ts), or null for none. */
  memoryBrief?: string | null;
  /** True when the chat protocol delivers the brief natively (avoids double delivery via MCP). */
  memoryDeliveredByProtocol?: boolean;
}

const VERSION_TIMEOUT_MS = 5_000;

/** Set to 1 to give agents the Node bridge even where the native connector is. */
export const BRIDGE_NODE_ENV = "FEYNEST_BRIDGE_NODE";

const PACKAGED_MAC_ELECTRON = /\.app\/Contents\/MacOS\//;

/**
 * When packaged macOS builds disable Electron's RunAsNode fuse, the packaged
 * Feynest binary cannot execute `feynest-bridge.js` as Node. If a caller
 * explicitly disables the native `feynest-mcp` connector (`FEYNEST_BRIDGE_NODE=1`),
 * resolve a standalone `node` binary from PATH instead.
 */
export function resolveBridgeExecPath(
  execPath: string,
  env: Record<string, string | undefined> = process.env,
  isExecutable: (file: string) => boolean = (file) => {
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return fs.statSync(file).isFile();
    } catch {
      return false;
    }
  },
): string {
  if (!PACKAGED_MAC_ELECTRON.test(execPath)) return execPath;
  const dirs = [
    ...(env.PATH ?? "").split(path.delimiter).filter(Boolean),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  for (const dir of dirs) {
    const candidate = path.join(dir, "node");
    if (isExecutable(candidate)) return candidate;
  }
  return execPath;
}

/**
 * The native connector built beside the bridge script (feynest-mcp, from
 * feynest-bridge/native/feynest-mcp.c), or null when it isn't there or can't
 * run: then the agent gets the Node bridge, as before.
 */
export function findBridgeConnector(
  serverPath: string,
  env: Record<string, string | undefined> = process.env,
  isRunnable: (file: string) => boolean = (file) => {
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return fs.statSync(file).isFile();
    } catch {
      return false;
    }
  },
): string | null {
  if (env[BRIDGE_NODE_ENV] === "1") return null;
  const connector = path.join(path.dirname(serverPath), "feynest-mcp");
  return isRunnable(connector) ? connector : null;
}

function runVersionSync(command: string, args: readonly string[], env: Record<string, string | undefined>): string {
  return execFileSync(command, [...args], { env, timeout: VERSION_TIMEOUT_MS, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/** A file's contents, or null when it does not exist. Other errors throw. */
function readFileIfPresent(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Written beside the target and renamed over it, so an agent (or the
 * person's other tools) reading a shared config never sees half a file.
 *
 * The replacement keeps the file's permissions. A shared config can hold
 * other MCP servers' keys, and a new file gets the umask's default
 * (readable by everyone), so a file the person had made private would
 * otherwise become readable by other users. A file Feynest creates is private.
 */
export function writeFileAtomically(file: string, contents: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let mode = 0o600;
  try {
    mode = fs.statSync(file).mode & 0o777;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const staging = `${file}.feynest-${process.pid}-${Date.now()}.tmp`;
  try {
    fs.writeFileSync(staging, contents, { encoding: "utf-8", mode });
    // The umask can narrow `mode` on creation; set it exactly.
    fs.chmodSync(staging, mode);
    fs.renameSync(staging, file);
  } catch (error) {
    fs.rmSync(staging, { force: true });
    throw error;
  }
}

/**
 * Temp files for one launch, named apart from any other launch of the same
 * terminal. They're removed when that launch's process exits, and a
 * terminal started again (a reload, a restart, Terminal from Chat) can
 * launch before the old process's exit lands; with the terminal's id alone
 * in the name, that exit deleted the new launch's files, and Claude failed
 * with "Append system prompt file not found".
 */
export function launchTempFile(dir = os.tmpdir(), tag = randomBytes(4).toString("hex")): (name: string) => string {
  return (name) => {
    const dot = name.lastIndexOf(".");
    return path.join(dir, dot > 0 ? `${name.slice(0, dot)}-${tag}${name.slice(dot)}` : `${name}-${tag}`);
  };
}

/**
 * The plan for giving this terminal the bridge, with its files written, or
 * null when the terminal is not an agent Feynest wires (a shell, lazygit).
 */
export function prepareBridgeLaunch(
  options: BridgeLaunchOptions,
): AgentLaunchPlan | null {
  const adapter = findAgentAdapter(options.terminalType);
  if (!adapter) return null;

  if (!options.serverPath) {
    throw new BridgeUnavailableError(
      "the feynest-bridge server was not found — in development, build it with `pnpm --filter @feynest/feynest-bridge build`",
    );
  }

  if (!options.portFile) {
    throw new BridgeUnavailableError(
      "FEYNEST_PORT_FILE is not set, so the tools would have no way to reach Feynest",
    );
  }

  const mergedEnv = { ...process.env, ...options.inheritedEnv };
  const connectorPath = options.connectorPath !== undefined
    ? options.connectorPath
    : findBridgeConnector(options.serverPath, mergedEnv);
  const rawExecPath = options.execPath ?? process.execPath;
  const bridge = makeBridgeDescriptor({
    execPath: connectorPath ? rawExecPath : resolveBridgeExecPath(rawExecPath, mergedEnv),
    serverPath: options.serverPath,
    connectorPath,
    terminalId: options.terminalId,
    portFile: options.portFile,
    ...(options.terminalToken ? { terminalToken: options.terminalToken } : {}),
  });
  let version: string | undefined;
  if (adapter.launchDependsOnVersion) {
    // Read at each launch, not from the dock's cached detection: an upgrade
    // in a terminal changes it. It takes about 40 ms for OpenCode.
    const command = options.command ?? adapter.command;
    let output: string;
    try {
      output = (options.runVersion ?? runVersionSync)(command, adapter.versionArgs, options.inheritedEnv ?? process.env);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new BridgeUnavailableError(`could not read the ${adapter.displayName} version: ${reason}`);
    }
    version = parseCliVersion(output) ?? undefined;
    if (!version) {
      throw new BridgeUnavailableError(`\`${command} ${adapter.versionArgs.join(" ")}\` printed no version number`);
    }
  }

  const plan = planBridgeLaunch(adapter, bridge, {
    terminalId: options.terminalId,
    tempFile: options.tempFile ?? launchTempFile(),
    inheritedEnv: options.inheritedEnv,
    platform: options.platform ?? process.platform,
    readFile: options.readFile ?? readFileIfPresent,
    homeDir: options.homeDir ?? os.homedir(),
    version,
    memoryBrief: options.memoryBrief ?? null,
    ...(options.memoryDeliveredByProtocol ? { memoryDeliveredByProtocol: true } : {}),
  });

  const writeFile = options.writeFile ?? writeFileAtomically;
  for (const file of plan.files) {
    try {
      writeFile(file.path, file.contents);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new BridgeUnavailableError(
        `could not write ${file.path}: ${reason}`,
      );
    }
  }
  return plan;
}

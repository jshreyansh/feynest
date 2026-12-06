import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { prepareBridgeLaunch } from "../../electron/agent-launch";
import { applyLaunchPlan, findAgentAdapter } from "../../shared/agent-adapters";

type AgentShimProvider = "claude" | "codex" | "opencode" | "gemini" | "antigravity";

function moduleDir(): string {
  return path.dirname(fileURLToPath(import.meta.url));
}

function commandCandidates(command: string): string[] {
  if (process.platform !== "win32") return [command];

  const lower = command.toLowerCase();
  if (lower.endsWith(".exe") || lower.endsWith(".cmd") || lower.endsWith(".bat")) {
    return [command];
  }
  return [`${command}.exe`, `${command}.cmd`, `${command}.bat`, command];
}

function normalizePathEntry(entry: string): string {
  const normalized = path.resolve(entry);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function resolveRealCommand(command: string): string | null {
  const shimDir = normalizePathEntry(moduleDir());
  const pathEntries = (process.env.PATH ?? "")
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter(Boolean);

  for (const entry of pathEntries) {
    if (normalizePathEntry(entry) === shimDir) continue;
    for (const candidateName of commandCandidates(command)) {
      const candidate = path.join(entry, candidateName);
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch {
        // Keep searching PATH.
      }
    }
  }

  return null;
}

/**
 * Where the built feynest-bridge server may sit relative to this shim.
 *
 * The packaged candidate was missing: electron-builder puts the shims in
 * Resources/cli/agent-shims/ and the bridge in Resources/feynest-bridge/, and
 * none of the old guesses pointed there. So in an installed app, `claude` or
 * `codex` typed in a canvas shell never got Feynest's tools, silently. Pinned
 * by a test against both layouts.
 */
export function feynestBridgeCandidates(shimDir: string): string[] {
  return [
    // Packaged: Resources/cli/agent-shims -> Resources/feynest-bridge/feynest-bridge.js
    path.resolve(shimDir, "..", "..", "feynest-bridge", "feynest-bridge.js"),
    // Dev: dist-cli/agent-shims -> feynest-bridge/dist/feynest-bridge.js
    path.resolve(shimDir, "..", "..", "feynest-bridge", "dist", "feynest-bridge.js"),
  ];
}

/**
 * The bridge this shim hands to the agent, or null when it can't be found —
 * which runAgentShim reports in the terminal rather than ignoring.
 */
function resolveFeynestBridgeCliPath(): string | null {
  return (
    feynestBridgeCandidates(moduleDir()).find((candidate) => fs.existsSync(candidate)) ??
    null
  );
}

export function runAgentShim(provider: AgentShimProvider): never {
  // The executable isn't always the id: Antigravity's is `agy`.
  const command = findAgentAdapter(provider)?.command ?? provider;
  const realCommand = resolveRealCommand(command);
  if (!realCommand) {
    console.error(`Feynest could not find the real ${command} executable in PATH.`);
    process.exit(127);
  }

  let args = process.argv.slice(2);
  let env = process.env;
  // Only a terminal Feynest spawned carries FEYNEST_TERMINAL_ID. Without it this
  // is `claude` run somewhere else, which should launch untouched.
  const terminalId = process.env.FEYNEST_TERMINAL_ID?.trim();
  if (terminalId) {
    try {
      const plan = prepareBridgeLaunch({
        terminalType: provider,
        terminalId,
        // The shell's own, from Feynest; this shim can't make one.
        terminalToken: process.env.FEYNEST_TERMINAL_TOKEN?.trim() || undefined,
        serverPath: resolveFeynestBridgeCliPath(),
        portFile: process.env.FEYNEST_PORT_FILE ?? "",
        inheritedEnv: process.env,
        // Not the command's name: on this PATH that's this shim.
        command: realCommand,
      });
      if (plan) {
        const launch = applyLaunchPlan(args, plan);
        args = launch.args;
        env = { ...env, ...launch.env };
      }
    } catch (error) {
      // Still launch the agent, but say so in the terminal it is about to
      // take over — the only place the person can see it from here.
      const reason = error instanceof Error ? error.message : String(error);
      console.error(`Feynest: workspace tools unavailable in this ${provider} session: ${reason}`);
    }
  }

  const result = spawnSync(realCommand, args, {
    stdio: "inherit",
    env,
  });

  if (result.error) {
    console.error(`${provider} failed to start: ${result.error.message}`);
    process.exit(127);
  }
  if (result.signal) {
    process.kill(process.pid, result.signal);
  }
  process.exit(result.status ?? 1);
}

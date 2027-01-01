import { execFile } from "child_process";
import { TERMINAL_TOKEN_ENV, terminalCredentials } from "./terminal-credentials";
import fs from "fs";
import os from "os";
import path from "path";
import {
  getFeynestDataDir,
  type FeynestInstance,
} from "../shared/feynest-instance";
import { shellIntegrationLaunch } from "./shell-integration";
import { gitHooksDir, withGitHooks } from "./secret-shield/hooks";

export interface PtyLaunchOptions {
  cwd: string;
  shell?: string;
  args?: string[];
  extraPathEntries?: string[];
  /**
   * Folder holding the generated startup files (electron/shell-integration.ts)
   * that keep extraPathEntries first after a login shell's own startup.
   */
  shellIntegrationDir?: string;
  envOverrides?: Record<string, string | undefined>;
  terminalId?: string;
  terminalType?: string;
  /** Who opened this terminal ("user" | "agent"), when known. */
  origin?: string;
  theme?: "dark" | "light";
}

export interface PtyResolvedLaunchSpec {
  cwd: string;
  file: string;
  args: string[];
  env: Record<string, string>;
}

function applyThemeHints(
  env: Record<string, string>,
  theme: "dark" | "light" | undefined,
): void {
  if (!theme) return;

  env.FEYNEST_THEME = theme;
  env.COLORFGBG = theme === "dark" ? "15;0" : "0;15";
}

export interface LaunchResolverDeps {
  platform: NodeJS.Platform;
  pathDelimiter: string;
  pathSeparator: string;
  existsSync: (file: string) => boolean;
  isExecutable: (file: string) => boolean;
  readFileSync: (file: string, encoding: BufferEncoding) => string;
  homeDir: () => string;
  getShellEnv: () => Promise<Record<string, string | undefined>>;
}

const LOGIN_SHELL_ENV_BLOCKLIST = new Set([
  "NO_COLOR",
  "TERM_PROGRAM",
  "TERM_PROGRAM_VERSION",
  "TERM_SESSION_ID",
  // Feynest plain shells export CLAUDE_CONFIG_DIR when an isolated Claude sign-in
  // is default (T-105). Strip it from the login-shell seed so launching Feynest
  // from a Feynest shell never pollutes System Default Claude launches.
  "CLAUDE_CONFIG_DIR",
]);

const LOGIN_SHELL_ENV_BLOCKED_PREFIXES = [
  "CODEX_",
  "P9K_",
] as const;

const FEYNEST_RUNTIME_ENV_BLOCKLIST = new Set([
  "FEYNEST_SOCKET",
  "FEYNEST_TERMINAL_ID",
  "FEYNEST_TERMINAL_TOKEN",
  "FEYNEST_TERMINAL_TYPE",
  "FEYNEST_TOOL_PACK",
  "FEYNEST_INSTANCE",
  "FEYNEST_PORT_FILE",
  "FEYNEST_PATH_FIRST",
  "FEYNEST_USER_ZDOTDIR",
  // Claude Code sets this on processes it spawns, and switches transcript
  // saving OFF when it sees it inherited — a nested agent shouldn't litter
  // the user's session history. Launch Feynest from inside a Claude Code
  // session (or from any agent-spawned shell) and the whole app inherits the
  // marker, so every terminal it opens silently stops writing a transcript.
  // That breaks resume specifically: the session id is still captured and
  // still passed to `claude --resume`, but the transcript it points at was
  // never written, so there is nothing to restore and the agent comes back
  // as a fresh session. Terminals Feynest opens are top-level user
  // sessions, not children of whatever launched the app, so the marker must
  // not carry into them.
  "CLAUDE_CODE_CHILD_SESSION",
]);

function getEnvVarCaseInsensitive(
  env: Record<string, string | undefined>,
  key: string,
): string | undefined {
  if (typeof env[key] === "string") return env[key];

  const found = Object.entries(env).find(([entryKey, entryValue]) =>
    entryKey.toLowerCase() === key.toLowerCase() &&
    typeof entryValue === "string"
  );
  return found?.[1];
}

function getPlatformPath(platform: NodeJS.Platform): typeof path.posix {
  return platform === "win32" ? path.win32 : path.posix;
}

function defaultPathEntriesForPlatform(
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>,
): string[] {
  const platformPath = getPlatformPath(platform);

  if (platform === "win32") {
    return [
      "C:\\Windows\\System32",
      "C:\\Windows",
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0",
      getEnvVarCaseInsensitive(env, "LOCALAPPDATA")
        ? platformPath.join(
            getEnvVarCaseInsensitive(env, "LOCALAPPDATA")!,
            "Microsoft",
            "WindowsApps",
          )
        : "",
      getEnvVarCaseInsensitive(env, "LOCALAPPDATA")
        ? platformPath.join(
            getEnvVarCaseInsensitive(env, "LOCALAPPDATA")!,
            "OpenAI",
            "Codex",
            "bin",
          )
        : "",
      getEnvVarCaseInsensitive(env, "APPDATA")
        ? platformPath.join(getEnvVarCaseInsensitive(env, "APPDATA")!, "npm")
        : "",
      getEnvVarCaseInsensitive(env, "USERPROFILE")
        ? platformPath.join(
            getEnvVarCaseInsensitive(env, "USERPROFILE")!,
            ".local",
            "bin",
          )
        : "",
      getEnvVarCaseInsensitive(env, "USERPROFILE")
        ? platformPath.join(getEnvVarCaseInsensitive(env, "USERPROFILE")!, "bin")
        : "",
    ].filter(Boolean);
  }
  const home = env.HOME || os.homedir();
  return [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
    ...(home
      ? [
          path.posix.join(home, ".local", "bin"),
          path.posix.join(home, ".bun", "bin"),
          path.posix.join(home, ".volta", "bin"),
          path.posix.join(home, ".npm-global", "bin"),
          path.posix.join(home, ".local", "share", "mise", "shims"),
          path.posix.join(home, ".asdf", "shims"),
          path.posix.join(home, ".nvm", "current", "bin"),
        ]
      : []),
  ];
}

function mergePathValue(
  pathValue: string | undefined,
  platform: NodeJS.Platform,
  delimiter: string,
  env: Record<string, string | undefined>,
): string {
  const seen = new Set<string>();
  const merged: string[] = [];

  const addEntry = (value: string) => {
    const trimmed = value.trim();
    const key = platform === "win32" ? trimmed.toLowerCase() : trimmed;
    if (!trimmed || seen.has(key)) return;
    seen.add(key);
    merged.push(trimmed);
  };

  const addEntries = (value: string | undefined) => {
    if (!value) return;
    for (const entry of value.split(delimiter)) {
      addEntry(entry);
    }
  };

  addEntries(pathValue);
  for (const entry of defaultPathEntriesForPlatform(platform, env)) {
    addEntry(entry);
  }

  return merged.join(delimiter);
}

export function sanitizeEnv(
  env: Record<string, string | undefined>,
  deps: Pick<LaunchResolverDeps, "platform" | "pathDelimiter">,
): Record<string, string> {
  const cleaned: Record<string, string> = {};

  for (const [key, value] of Object.entries(env)) {
    if (typeof value === "string") {
      cleaned[key] = value;
    }
  }

  for (const key of FEYNEST_RUNTIME_ENV_BLOCKLIST) {
    delete cleaned[key];
  }

  cleaned.PATH = mergePathValue(
    getEnvVarCaseInsensitive(env, "PATH"),
    deps.platform,
    deps.pathDelimiter,
    env,
  );
  return cleaned;
}

function shouldStripFromLoginShellSeed(key: string): boolean {
  if (LOGIN_SHELL_ENV_BLOCKLIST.has(key)) {
    return true;
  }

  return LOGIN_SHELL_ENV_BLOCKED_PREFIXES.some((prefix) =>
    key.startsWith(prefix)
  );
}

export function sanitizeLoginShellSeedEnv(
  env: Record<string, string | undefined>,
  deps: Pick<LaunchResolverDeps, "platform" | "pathDelimiter">,
): Record<string, string> {
  const cleaned = sanitizeEnv(env, deps);
  for (const key of Object.keys(cleaned)) {
    if (shouldStripFromLoginShellSeed(key)) {
      delete cleaned[key];
    }
  }
  return cleaned;
}

function hasPathSeparator(command: string): boolean {
  return command.includes("/") || command.includes("\\");
}

function pathEntryExists(
  entries: string[],
  target: string,
  platform: NodeJS.Platform,
): boolean {
  const normalizedTarget = platform === "win32"
    ? target.toLowerCase()
    : target;
  return entries.some((entry) =>
    (platform === "win32" ? entry.toLowerCase() : entry) === normalizedTarget
  );
}

function getWindowsCommandCandidates(command: string): string[] {
  const lower = command.toLowerCase();
  if (lower.endsWith(".exe") || lower.endsWith(".cmd") || lower.endsWith(".bat")) {
    return [command];
  }
  return [`${command}.exe`, `${command}.cmd`, `${command}.bat`, command];
}

function getWindowsPathCandidates(target: string): string[] {
  const lower = target.toLowerCase();
  if (lower.endsWith(".exe") || lower.endsWith(".cmd") || lower.endsWith(".bat")) {
    return [target];
  }
  return [`${target}.exe`, `${target}.cmd`, `${target}.bat`, target];
}

function resolveExactExecutable(
  target: string,
  deps: Pick<LaunchResolverDeps, "existsSync" | "isExecutable">,
): string | null {
  if (!deps.existsSync(target)) return null;
  if (!deps.isExecutable(target)) return null;
  return target;
}

export function resolveExecutable(
  command: string,
  env: Record<string, string>,
  deps: Pick<
    LaunchResolverDeps,
    "platform" | "pathDelimiter" | "existsSync" | "isExecutable"
  >,
): string | null {
  if (!command) return null;

  const platformPath = getPlatformPath(deps.platform);

  if (platformPath.isAbsolute(command) || hasPathSeparator(command)) {
    const candidates =
      deps.platform === "win32" ? getWindowsPathCandidates(command) : [command];

    for (const candidate of candidates) {
      const resolved = resolveExactExecutable(candidate, deps);
      if (resolved) return resolved;
    }

    return null;
  }

  const pathEntries = (env.PATH ?? "")
    .split(deps.pathDelimiter)
    .map((entry) => entry.trim())
    .filter(Boolean);
  const commandNames =
    deps.platform === "win32" ? getWindowsCommandCandidates(command) : [command];

  for (const dir of pathEntries) {
    for (const name of commandNames) {
      const candidate = platformPath.join(dir, name);
      const resolved = resolveExactExecutable(candidate, deps);
      if (resolved) return resolved;
    }
  }

  return null;
}

function isWindowsBatchScript(file: string, platform: NodeJS.Platform): boolean {
  if (platform !== "win32") return false;
  const lower = file.toLowerCase();
  return lower.endsWith(".cmd") || lower.endsWith(".bat");
}

export function resolveUserShell(
  env: Record<string, string>,
  deps: Pick<
    LaunchResolverDeps,
    "platform" | "pathDelimiter" | "existsSync" | "isExecutable"
  >,
): string {
  const candidates =
    deps.platform === "win32"
      ? [env.ComSpec, "pwsh.exe", "powershell.exe", "cmd.exe"]
      : [env.SHELL, "/bin/zsh", "/bin/bash", "/bin/sh"];

  for (const candidate of candidates) {
    if (!candidate) continue;
    const resolved = resolveExecutable(candidate, env, deps);
    if (resolved) return resolved;
  }

  throw new Error("Could not resolve a usable shell executable");
}

function parseNullDelimitedEnv(output: Buffer): Record<string, string> {
  const parsed: Record<string, string> = {};
  for (const entry of output.toString("utf-8").split("\0")) {
    if (!entry) continue;
    const separatorIndex = entry.indexOf("=");
    if (separatorIndex === -1) continue;
    const key = entry.slice(0, separatorIndex);
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) continue;
    const value = entry.slice(separatorIndex + 1);
    parsed[key] = value;
  }
  return parsed;
}

async function captureLoginShellEnv(
  shell: string,
  baseEnv: Record<string, string>,
): Promise<Record<string, string>> {
  return new Promise((resolve, reject) => {
    execFile(
      shell,
      ["-lic", "/usr/bin/env -0"],
      {
        env: baseEnv,
        encoding: "buffer",
        maxBuffer: 1024 * 1024 * 4,
        timeout: 10_000,
      },
      (error, stdout) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(parseNullDelimitedEnv(stdout as Buffer));
      },
    );
  });
}

let cachedShellEnvPromise: Promise<Record<string, string>> | null = null;

/**
 * Drops the cached login-shell environment so a live Re-scan after installing
 * a CLI picks up newly-added PATH entries without restarting Feynest.
 */
export function invalidateLoginShellEnvCache(): void {
  cachedShellEnvPromise = null;
}

const defaultDeps: LaunchResolverDeps = {
  platform: process.platform,
  pathDelimiter: path.delimiter,
  pathSeparator: path.sep,
  existsSync: (file) => fs.existsSync(file),
  readFileSync: (file, encoding) => fs.readFileSync(file, encoding),
  homeDir: () => os.homedir(),
  isExecutable: (file) => {
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  },
  getShellEnv: async () => {
    if (cachedShellEnvPromise) {
      return cachedShellEnvPromise;
    }

    const baseEnv = sanitizeLoginShellSeedEnv(process.env, {
      platform: process.platform,
      pathDelimiter: path.delimiter,
    });

    if (process.platform === "win32") {
      return baseEnv;
    }

    const shell = resolveUserShell(baseEnv, {
      platform: process.platform,
      pathDelimiter: path.delimiter,
      existsSync: (file) => fs.existsSync(file),
      isExecutable: (file) => {
        try {
          fs.accessSync(file, fs.constants.X_OK);
          return true;
        } catch {
          return false;
        }
      },
    });

    cachedShellEnvPromise = captureLoginShellEnv(shell, baseEnv)
      .then((loginEnv) =>
        sanitizeEnv(loginEnv, {
          platform: process.platform,
          pathDelimiter: path.delimiter,
        }),
      )
      .catch((error) => {
        console.warn(
          `[Feynest] Failed to capture login shell environment via ${shell}; falling back to process env.`,
          error,
        );
        return baseEnv;
      });

    return cachedShellEnvPromise;
  },
};

export class PtyLaunchError extends Error {
  readonly code: string;
  readonly command: string;

  constructor(code: string, message: string, command: string) {
    super(message);
    this.name = "PtyLaunchError";
    this.code = code;
    this.command = command;
  }
}

/**
 * The environment a terminal starts from — the person's login shell, as
 * captured once and cached. Exposed so a launch plan that must merge into a
 * variable the person already sets (OpenCode's OPENCODE_CONFIG_CONTENT) sees
 * the same value the terminal will.
 */
export function getLoginShellEnv(): Promise<Record<string, string | undefined>> {
  return defaultDeps.getShellEnv();
}

export async function buildLaunchSpec(
  options: PtyLaunchOptions,
  deps: LaunchResolverDeps = defaultDeps,
): Promise<PtyResolvedLaunchSpec> {
  if (!deps.existsSync(options.cwd)) {
    throw new Error(`Directory does not exist: ${options.cwd}`);
  }

  const shellEnv = sanitizeEnv(await deps.getShellEnv(), deps);

  if (options.terminalId) {
    shellEnv.FEYNEST_TERMINAL_ID = options.terminalId;
    // Its own credential, so what it asks of Feynest can be told apart from
    // another terminal's (electron/terminal-credentials.ts).
    shellEnv[TERMINAL_TOKEN_ENV] = terminalCredentials.tokenFor(options.terminalId);
  }
  if (options.terminalType) {
    shellEnv.FEYNEST_TERMINAL_TYPE = options.terminalType;
  }
  const instance: FeynestInstance = process.env.VITE_DEV_SERVER_URL
    ? "dev"
    : "prod";
  shellEnv.FEYNEST_INSTANCE = instance;
  shellEnv.FEYNEST_PORT_FILE = path.join(
    getFeynestDataDir(instance),
    "port",
  );
  applyThemeHints(shellEnv, options.theme);
  if (options.envOverrides) {
    for (const [key, value] of Object.entries(options.envOverrides)) {
      if (value === undefined) {
        delete shellEnv[key];
      } else {
        shellEnv[key] = value;
      }
    }
  }

  const launchArgs = options.args ?? [];

  // Git in a terminal of ours looks for secrets before a commit or a push.
  const hooksDir = options.terminalId ? await gitHooksDir() : null;
  if (hooksDir) Object.assign(shellEnv, withGitHooks(shellEnv, hooksDir));
  const extraPathEntries = [...(options.extraPathEntries ?? []), ...(hooksDir ? [path.join(hooksDir, "bin")] : [])];

  if (extraPathEntries.length) {
    const entries = shellEnv.PATH.split(deps.pathDelimiter);
    for (const dir of extraPathEntries) {
      if (!pathEntryExists(entries, dir, deps.platform)) entries.unshift(dir);
    }
    shellEnv.PATH = entries.join(deps.pathDelimiter);
  }

  if (options.shell) {
    const executable = resolveExecutable(options.shell, shellEnv, deps);
    if (!executable) {
      throw new PtyLaunchError(
        "executable-not-found",
        `Executable not found: ${options.shell}`,
        options.shell,
      );
    }

    if (isWindowsBatchScript(executable, deps.platform)) {
      const commandShell = resolveExecutable(
        shellEnv.ComSpec ?? "cmd.exe",
        shellEnv,
        deps,
      );
      if (!commandShell) {
        throw new Error("Could not resolve cmd.exe for Windows batch launch");
      }

      return {
        cwd: options.cwd,
        file: commandShell,
        args: ["/d", "/s", "/c", executable, ...launchArgs],
        env: shellEnv,
      };
    }

    return {
      cwd: options.cwd,
      file: executable,
      args: launchArgs,
      env: shellEnv,
    };
  }

  const shell = resolveUserShell(shellEnv, deps);
  if (deps.platform === "win32") {
    return { cwd: options.cwd, file: shell, args: launchArgs, env: shellEnv };
  }

  // Prepending above is undone by a login shell's own startup files, so for
  // shells we know, re-apply the order after them (see shell-integration.ts).
  // The PATH as built above is the order to keep: the last entry unshifted
  // is first.
  if (
    extraPathEntries.length &&
    options.shellIntegrationDir &&
    deps.existsSync(options.shellIntegrationDir)
  ) {
    const integration = shellIntegrationLaunch({
      shell,
      integrationDir: options.shellIntegrationDir,
      pathFirst: [...extraPathEntries].reverse(),
      env: shellEnv,
    });
    if (integration) {
      return {
        cwd: options.cwd,
        file: shell,
        args: [...integration.args, ...launchArgs],
        env: { ...shellEnv, ...integration.env },
      };
    }
  }

  return {
    cwd: options.cwd,
    file: shell,
    args: ["-l", ...launchArgs],
    env: shellEnv,
  };
}

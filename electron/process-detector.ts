import { execFile } from "child_process";

export interface DetectedCli {
  pid: number;
  cliType: string;
  args: string;
}

export interface ProcessEntry {
  pid: number;
  ppid: number;
  args: string;
}

export interface ProcessSnapshotEntry {
  pid: number;
  ppid?: number;
  command: string;
  cliType: string | null;
  depth: number;
}

export interface ProcessSnapshot {
  descendantProcesses: ProcessSnapshotEntry[];
  foregroundTool: string | null;
}

const CLI_PATTERNS: [RegExp, string][] = [
  [/\bclaude\b/, "claude"],
  [/\bcodex\b/, "codex"],
  [/\bkimi\b/, "kimi"],
  [/\bagy\b/, "antigravity"],
  [/\bopencode\b/, "opencode"],
  [/\bwuu\b/, "wuu"],
  [/\blazygit\b/, "lazygit"],
  [/\btmux\b/, "tmux"],
];

const AUTO_APPROVE_PATTERNS: Record<string, RegExp> = {
  claude: /--dangerously-skip-permissions/,
  codex: /--dangerously-bypass-approvals-and-sandbox/,
  antigravity: /--dangerously-skip-permissions/,
};

// Wrappers that delegate to another binary — check subsequent args for the real CLI
const WRAPPER_NAMES = new Set(["node", "bun", "npx", "bunx"]);
const SHELL_NAMES = new Set([
  "bash",
  "cmd",
  "fish",
  "login",
  "powershell",
  "powershell.exe",
  "pwsh",
  "sh",
  "tmux",
  "zsh",
]);

function normalizeProcessName(token: string): string {
  const trimmed = token.replace(/^"|"$/g, "");
  const baseName = trimmed.split(/[\\/]/).pop() ?? "";
  return baseName.replace(/\.(exe|cmd|bat)$/i, "").toLowerCase();
}

export function splitCommandLine(args: string): {
  command: string;
  rest: string;
} {
  const match = args.match(/^\s*(?:"([^"]+)"|(\S+))(.*)$/);
  return {
    command: match?.[1] ?? match?.[2] ?? "",
    rest: match?.[3]?.trimStart() ?? "",
  };
}

function matchCli(args: string): string | null {
  const { command, rest } = splitCommandLine(args);
  const baseName = normalizeProcessName(command);

  if (WRAPPER_NAMES.has(baseName)) {
    for (const [pattern, cliType] of CLI_PATTERNS) {
      if (pattern.test(rest)) return cliType;
    }
    return null;
  }

  for (const [pattern, cliType] of CLI_PATTERNS) {
    if (pattern.test(baseName)) return cliType;
  }
  return null;
}

function collectDetectedClis(
  processes: ProcessEntry[],
  shellPids: number[],
): DetectedCli[] {
  return buildProcessSnapshotFromEntries(processes, shellPids)
    .descendantProcesses.filter((process) => process.cliType)
    .map((process) => ({
      pid: process.pid,
      cliType: process.cliType!,
      args: process.command,
    }));
}

function collectDescendantProcesses(
  processes: ProcessEntry[],
  shellPids: number[],
): ProcessSnapshotEntry[] {
  const childrenOf = new Map<number, number[]>();
  for (const p of processes) {
    let siblings = childrenOf.get(p.ppid);
    if (!siblings) {
      siblings = [];
      childrenOf.set(p.ppid, siblings);
    }
    siblings.push(p.pid);
  }

  const descendants = new Set<number>();
  const queue = shellPids.map((pid) => ({ pid, depth: 0 }));
  let qi = 0;
  while (qi < queue.length) {
    const current = queue[qi++];
    const children = childrenOf.get(current.pid);
    if (!children) continue;
    for (const child of children) {
      if (!descendants.has(child)) {
        descendants.add(child);
        queue.push({ pid: child, depth: current.depth + 1 });
      }
    }
  }

  const processMap = new Map(processes.map((p) => [p.pid, p]));
  const results: ProcessSnapshotEntry[] = [];
  for (const entry of queue.slice(shellPids.length)) {
    const proc = processMap.get(entry.pid);
    if (!proc) continue;
    results.push({
      pid: proc.pid,
      ppid: proc.ppid,
      command: proc.args,
      cliType: matchCli(proc.args),
      depth: entry.depth,
    });
  }

  return results;
}

function chooseForegroundTool(
  descendants: ProcessSnapshotEntry[],
): string | null {
  if (descendants.length === 0) return null;
  for (let index = descendants.length - 1; index >= 0; index -= 1) {
    const candidate = descendants[index];
    const baseName = normalizeProcessName(
      splitCommandLine(candidate.command).command,
    );
    if (!SHELL_NAMES.has(baseName)) {
      return candidate.command;
    }
  }

  const cliCandidate = descendants.find((process) => process.cliType);
  if (cliCandidate) return cliCandidate.command;

  const lastProcess = descendants[descendants.length - 1];
  const baseName = normalizeProcessName(
    splitCommandLine(lastProcess.command).command,
  );
  return SHELL_NAMES.has(baseName) ? null : lastProcess.command;
}

export function buildProcessSnapshotFromEntries(
  processes: ProcessEntry[],
  shellPids: number[],
): ProcessSnapshot {
  const descendantProcesses = collectDescendantProcesses(processes, shellPids);
  return {
    descendantProcesses,
    foregroundTool: chooseForegroundTool(descendantProcesses),
  };
}

/**
 * Parse `ps -eo pid,ppid,args` output and find CLI processes
 * among all descendants (not just direct children) of the given shell PIDs.
 * Uses BFS so shallower matches appear first in results.
 */
export function parsePsOutput(
  psOutput: string,
  shellPids: number[],
): DetectedCli[] {
  const processes: ProcessEntry[] = [];
  const lines = psOutput.split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("PID")) continue;

    const match = trimmed.match(/^(\d+)\s+(\d+)\s+(.+)$/);
    if (!match) continue;

    processes.push({
      pid: parseInt(match[1], 10),
      ppid: parseInt(match[2], 10),
      args: match[3],
    });
  }

  return collectDetectedClis(processes, shellPids);
}

export function parsePsSnapshot(
  psOutput: string,
  shellPids: number[],
): ProcessSnapshot {
  const processes: ProcessEntry[] = [];
  for (const line of psOutput.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("PID")) continue;
    const match = trimmed.match(/^(\d+)\s+(\d+)\s+(.+)$/);
    if (!match) continue;
    processes.push({
      pid: parseInt(match[1], 10),
      ppid: parseInt(match[2], 10),
      args: match[3],
    });
  }
  return buildProcessSnapshotFromEntries(processes, shellPids);
}

export function parseWindowsProcessListOutput(
  processJson: string,
  shellPids: number[],
): DetectedCli[] {
  return buildWindowsProcessSnapshot(processJson, shellPids)
    .descendantProcesses.filter((process) => process.cliType)
    .map((process) => ({
      pid: process.pid,
      cliType: process.cliType!,
      args: process.command,
    }));
}

export function buildWindowsProcessSnapshot(
  processJson: string,
  shellPids: number[],
): ProcessSnapshot {
  if (!processJson.trim()) {
    return { descendantProcesses: [], foregroundTool: null };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(processJson);
  } catch {
    return { descendantProcesses: [], foregroundTool: null };
  }

  const entries = Array.isArray(parsed) ? parsed : [parsed];
  const processes: ProcessEntry[] = [];

  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as {
      ProcessId?: unknown;
      ParentProcessId?: unknown;
      CommandLine?: unknown;
    };
    if (
      typeof row.ProcessId !== "number" ||
      typeof row.ParentProcessId !== "number" ||
      typeof row.CommandLine !== "string" ||
      row.CommandLine.trim().length === 0
    ) {
      continue;
    }

    processes.push({
      pid: row.ProcessId,
      ppid: row.ParentProcessId,
      args: row.CommandLine,
    });
  }

  return buildProcessSnapshotFromEntries(processes, shellPids);
}

export function getProcessListCommand(platform = process.platform): {
  command: string;
  args: string[];
} {
  if (platform === "win32") {
    return {
      command: "powershell.exe",
      args: [
        "-NoProfile",
        "-Command",
        "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress",
      ],
    };
  }

  return {
    command: "ps",
    args: ["-eo", "pid,ppid,args"],
  };
}

/**
 * Detect a CLI tool running as a descendant of the given shell PID.
 * Returns the CLI type and optional session name (for tmux).
 */
export async function detectCli(shellPid: number): Promise<{
  cliType: string;
  pid?: number;
  sessionName?: string;
  autoApprove?: boolean;
} | null> {
  const results = collectDetectedClis(await readSharedProcessTable(), [shellPid]);
  if (results.length === 0) return null;

  const first = results[0];

  if (first.cliType === "tmux") {
    try {
      const sessionName = await new Promise<string>((resolve, reject) => {
        execFile(
          "tmux",
          ["display-message", "-p", "#S"],
          { timeout: 10_000 },
          (err, stdout) => {
            if (err) return reject(err);
            resolve(stdout.trim());
          },
        );
      });
      return { cliType: "tmux", pid: first.pid, sessionName };
    } catch {
      return { cliType: "tmux", pid: first.pid };
    }
  }

  const approvePattern = AUTO_APPROVE_PATTERNS[first.cliType];
  const autoApprove = approvePattern ? approvePattern.test(first.args) : false;

  return {
    cliType: first.cliType,
    pid: first.pid,
    autoApprove: autoApprove || undefined,
  };
}

/**
 * T-16: whether this CLI is running in a terminal: as the PTY's own process
 * (an agent launched directly) or under it (one started from a shell). Read
 * from a ps listing; anything unreadable is "no".
 */
export function cliRunsUnder(psOutput: string, rootPid: number, cliType: string): boolean {
  const processes: ProcessEntry[] = [];
  for (const line of psOutput.split("\n")) {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
    if (match) processes.push({ pid: parseInt(match[1], 10), ppid: parseInt(match[2], 10), args: match[3] });
  }
  const root = processes.find((p) => p.pid === rootPid);
  if (root && matchCli(root.args) === cliType) return true;
  return collectDescendantProcesses(processes, [rootPid]).some((p) => p.cliType === cliType);
}

export async function isCliRunningUnder(rootPid: number, cliType: string): Promise<boolean> {
  if (process.platform === "win32") return (await getProcessSnapshot(rootPid)).descendantProcesses.some((p) => p.cliType === cliType);
  const { command, args } = getProcessListCommand();
  const output = await new Promise<string>((resolve) => {
    execFile(command, args, { timeout: 10_000 }, (err, stdout) => resolve(err ? "" : stdout));
  });
  return cliRunsUnder(output, rootPid, cliType);
}

/**
 * Coalesce whole-system queries across terminal monitors and CLI detection.
 * A completed table is reused for at most one second; failures are never cached
 * or replaced with the last successful table. Consumers still own their errors.
 */
export function createSharedProcessTableReader(
  load: () => Promise<ProcessEntry[]>,
  now: () => number = Date.now,
  maxAgeMs = 1_000,
): () => Promise<ProcessEntry[]> {
  let cached: { entries: ProcessEntry[]; at: number } | undefined;
  let pending: Promise<ProcessEntry[]> | undefined;
  return () => {
    if (pending) return pending;
    if (cached && now() - cached.at < maxAgeMs) return Promise.resolve(cached.entries);
    // Expired data cannot be reused after a failed refresh.
    cached = undefined;
    const startedAt = now();
    pending = Promise.resolve().then(load).then((entries) => {
      cached = { entries, at: startedAt };
      return entries;
    }).finally(() => { pending = undefined; });
    return pending;
  };
}

function parseProcessTable(output: string): ProcessEntry[] {
  if (process.platform === "win32") {
    if (!output.trim()) return [];
    const parsed = JSON.parse(output) as unknown;
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    return rows.flatMap((row) =>
      row && typeof row === "object" &&
      typeof row.ProcessId === "number" &&
      typeof row.ParentProcessId === "number" &&
      typeof row.CommandLine === "string" && row.CommandLine.trim()
        ? [{ pid: row.ProcessId, ppid: row.ParentProcessId, args: row.CommandLine }]
        : []);
  }
  return output.split("\n").flatMap((line) => {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
    return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), args: match[3] }] : [];
  });
}

const readSharedProcessTable = createSharedProcessTableReader(async () => {
  const { command, args } = getProcessListCommand();
  const output = await new Promise<string>((resolve, reject) => {
    execFile(command, args, { timeout: 10_000 }, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout);
    });
  });
  return parseProcessTable(output);
});

export async function getProcessSnapshot(
  shellPid: number,
): Promise<ProcessSnapshot> {
  return buildProcessSnapshotFromEntries(await readSharedProcessTable(), [shellPid]);
}

/**
 * Returns the subset of `pids` that currently have a listening TCP socket
 * (T-108 Phase 3: service hint so dev servers aren't mistaken for finite builds).
 * Uses non-shell `execFile("lsof", ...)` with a short timeout; returns an empty
 * set on non-POSIX platforms or errors.
 */
export async function readListeningPids(pids: readonly number[]): Promise<Set<number>> {
  const valid = [...new Set(pids.filter((p) => Number.isInteger(p) && p > 0))];
  if (valid.length === 0 || process.platform === "win32") return new Set();
  return new Promise((resolve) => {
    execFile(
      "lsof",
      ["-nP", "-iTCP", "-sTCP:LISTEN", "-a", "-p", valid.join(","), "-F", "p"],
      { timeout: 600, maxBuffer: 64 * 1024 },
      (_err, stdout) => {
        const found = new Set<number>();
        if (typeof stdout === "string" && stdout) {
          for (const line of stdout.split("\n")) {
            if (line.startsWith("p")) {
              const pid = Number.parseInt(line.slice(1), 10);
              if (Number.isInteger(pid) && pid > 0) found.add(pid);
            }
          }
        }
        resolve(found);
      },
    );
  });
}

/**
 * Expands `listeningPids` upward through `descendants`' `ppid` links so if a
 * child process (e.g. `node vite`) listens on TCP, its enclosing shell wrapper
 * PID is also marked as listening.
 */
export function listeningAncestorPids(
  descendants: ReadonlyArray<{ pid: number; ppid?: number }>,
  listeningPids: ReadonlySet<number>,
): Set<number> {
  if (listeningPids.size === 0) return new Set();
  const ppidByPid = new Map<number, number>();
  for (const d of descendants) {
    if (typeof d.ppid === "number" && d.ppid > 0) ppidByPid.set(d.pid, d.ppid);
  }
  const expanded = new Set<number>();
  for (const pid of listeningPids) {
    let cur: number | undefined = pid;
    let guard = 0;
    while (cur !== undefined && !expanded.has(cur) && guard++ < 64) {
      expanded.add(cur);
      cur = ppidByPid.get(cur);
    }
  }
  return expanded;
}

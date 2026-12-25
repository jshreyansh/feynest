import { stripVTControlCharacters } from "node:util";

export interface AgyCloudLaunchOptions {
  projectRef?: string;
  prompt?: string;
  model?: string;
  effort?: string;
  mode?: string;
}

/** Remote agents have a PTY surface only. Do not inject local bridge config. */
export function buildAgyCloudPtyLaunch(options: AgyCloudLaunchOptions) {
  const model = options.model?.trim();
  const effort = options.effort?.trim();
  const mode = options.mode?.trim();
  return {
    args: [
      "--remote-agent",
      ...(options.projectRef ? ["--project", options.projectRef] : []),
      ...(model ? ["--model", model] : []),
      ...(effort ? ["--effort", effort] : []),
      ...(mode ? ["--mode", mode] : []),
      ...(options.prompt ? ["--prompt-interactive", options.prompt] : []),
    ],
    env: {} as Record<string, string>,
  };
}

export interface AgyCloudOutputSignal {
  state?: "waiting_human" | "working" | "idle" | "failed";
  reason?: string;
  authExpired?: boolean;
}

function lastMatchEnd(text: string, pattern: RegExp): number {
  const re = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
  let end = -1;
  for (let match = re.exec(text); match !== null; match = re.exec(text)) {
    end = match.index + match[0].length;
    if (match[0].length === 0) re.lastIndex += 1;
  }
  return end;
}

/**
 * Parses Antigravity `--remote-agent` terminal output so the Cloud status pill
 * reflects real live progress (`Needs your input` on folder trust, `Working in
 * Cloud` while generating, `Connected to remote workspace` when idle/ready)
 * instead of staying stuck on `Starting in Cloud` or `Working in Cloud`.
 */
export function parseAgyCloudOutput(chunk: string): AgyCloudOutputSignal {
  const clean = stripVTControlCharacters(chunk);
  if (/Please sign in|agy login|authentication(?:\s+has)?\s+expired|not logged in/i.test(clean)) {
    return { state: "waiting_human", authExpired: true, reason: "Sign in to Antigravity in the terminal." };
  }
  if (/Do you trust the contents of this project\?|Yes,\s*I trust this folder|Allow once|Approve this action/i.test(clean)) {
    return { state: "waiting_human", reason: "Approve folder trust in the terminal." };
  }
  const errLine = /^Error:\s*(.+)$/m.exec(clean);
  if (errLine && errLine[1].trim()) {
    return { state: "failed", reason: errLine[1].trim() };
  }
  // While generating, the TUI footer shows `esc to cancel` (often alongside the
  // static right-hand `remote · ...` label). When a turn finishes, it replaces
  // `esc to cancel` with `? for shortcuts`. Compare the last marker in the chunk
  // so fast turns or batched redraws settle on the latest visible state.
  const workingEnd = lastMatchEnd(clean, /Generating\.\.\.|Thinking\.\.\.|esc to cancel/i);
  const idleEnd = lastMatchEnd(clean, /\?\s*for shortcuts|Antigravity CLI\s+\d|remote workspace/i);
  if (idleEnd > workingEnd) {
    return { state: "idle", reason: "Connected to remote workspace" };
  }
  if (workingEnd >= 0) {
    return { state: "working", reason: "Working in Antigravity Cloud." };
  }
  if (/remote\s*·\s*/i.test(clean)) {
    return { state: "idle", reason: "Connected to remote workspace" };
  }
  return {};
}

import {
  allocateWorktreePort,
  resolvePreviewUrl,
  type EffectiveFolderConfig,
} from "../../../shared/folder-config";
import type { ScheduleDefinition } from "../../../shared/schedules";
import type { ProjectData, TerminalStatus } from "../../types";

/**
 * Pure model for surfacing running Folder Actions (Dev / Build / Test / Setup),
 * local dev servers (`localhost:<port>`), and running Scheduled Tasks inside
 * the Workdesk Manager tray (`ComposerDock` / `Activity.tsx`) and `JobBar.tsx`.
 *
 * Strictly DOM-free so unit tests verify every detection & collection rule.
 */

export interface DetectedLocalServer {
  readonly url: string;
  readonly label: string;
  readonly port: number;
}

export interface WorkdeskProcessItem {
  readonly id: string;
  readonly projectId: string;
  readonly worktreeId: string;
  readonly terminalId: string;
  readonly kind: "folder_action" | "dev_server";
  readonly title: string;
  readonly subtitle: string;
  readonly running: boolean;
  readonly server: DetectedLocalServer | null;
}

export interface RunningScheduleItem {
  readonly id: string;
  readonly name: string;
  readonly workdeskId: string;
}

export interface WorkdeskProcessesSummary {
  readonly items: readonly WorkdeskProcessItem[];
  readonly runningCount: number;
  readonly schedules: readonly RunningScheduleItem[];
}

const EXPLICIT_LOCAL_URL_RE =
  /\b(https?):\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):(\d{2,5})(?:\/[^\s)'"`<>]*)?/gi;

const LISTENING_PORT_RE =
  /\b(?:listening(?:\s+on)?|ready(?:\s+on)?|serving(?:\s+on)?|started(?:\s+on)?|running(?:\s+on)?|local:)\s*(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|port)?\s*[:=]?\s*(\d{2,5})\b/gi;

const PORT_FLAG_RE = /(?:--port(?:=|\s+)|-p\s+|\b(?:FEYNEST_)?PORT=)(\d{2,5})\b/gi;

const SERVER_HINT_RE =
  /\b(dev|serve|server|start|preview|vite|next|nuxt|astro|storybook|webpack|uvicorn|flask|rails|watch)\b/i;

function validPort(raw: string): number | null {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 80 || n > 65535) return null;
  return n;
}

/**
 * Extracts the most recent local HTTP/HTTPS server URL or port from a command,
 * job title, or terminal output tail (e.g. `http://localhost:3000`,
 * `http://127.0.0.1:4000`, `vite --port 5173`, `listening on port 8080`).
 */
export function detectLocalServerUrl(text?: string | null): DetectedLocalServer | null {
  if (!text) return null;

  let bestUrl: DetectedLocalServer | null = null;
  for (const match of text.matchAll(EXPLICIT_LOCAL_URL_RE)) {
    const port = validPort(match[2]);
    if (!port) continue;
    const protocol = match[1].toLowerCase() === "https" ? "https" : "http";
    bestUrl = {
      url: `${protocol}://localhost:${port}`,
      label: `localhost:${port}`,
      port,
    };
  }
  if (bestUrl) return bestUrl;

  for (const match of text.matchAll(LISTENING_PORT_RE)) {
    const port = validPort(match[1]);
    if (!port) continue;
    bestUrl = {
      url: `http://localhost:${port}`,
      label: `localhost:${port}`,
      port,
    };
  }
  if (bestUrl) return bestUrl;

  for (const match of text.matchAll(PORT_FLAG_RE)) {
    const port = validPort(match[1]);
    if (!port) continue;
    bestUrl = {
      url: `http://localhost:${port}`,
      label: `localhost:${port}`,
      port,
    };
  }
  return bestUrl;
}

function serverFromUrl(url: string | null): DetectedLocalServer | null {
  if (!url) return null;
  const detected = detectLocalServerUrl(url);
  if (detected) return detected;
  try {
    const parsed = new URL(url);
    const port = Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
    return { url, label: parsed.host, port };
  } catch {
    return null;
  }
}

export interface RuntimeTerminalInfo {
  readonly ptyId?: number | null;
  readonly status?: TerminalStatus;
}

export interface CollectWorkdeskProcessesInput {
  readonly projects: readonly ProjectData[];
  readonly runtimeByTerminal: Readonly<Record<string, RuntimeTerminalInfo | undefined>>;
  readonly getFolderConfig?: (repoPath: string) => EffectiveFolderConfig | undefined;
  readonly readTail?: (terminalId: string) => readonly string[] | null;
  readonly schedules?: readonly ScheduleDefinition[];
  readonly runningScheduleIds?: Readonly<Record<string, boolean | undefined>>;
}

function isTerminalAlive(
  terminalStatus: TerminalStatus,
  terminalPtyId: number | null,
  runtime: RuntimeTerminalInfo | undefined,
): boolean {
  const status = runtime?.status ?? terminalStatus;
  const ptyId = runtime && "ptyId" in runtime ? runtime.ptyId : terminalPtyId;
  if (status === "active" || status === "running" || status === "waiting") return true;
  if (status === "error" || status === "completed") return false;
  return ptyId !== null && ptyId !== undefined;
}

/**
 * Collects active Folder Actions (Dev / Build / Test / Setup), live standalone
 * local dev servers (`localhost:<port>`), and currently running Scheduled Tasks
 * for the Workdesk Manager tray.
 */
export function collectWorkdeskProcesses(
  input: CollectWorkdeskProcessesInput,
): WorkdeskProcessesSummary {
  const items: WorkdeskProcessItem[] = [];

  for (const project of input.projects) {
    const config = input.getFolderConfig?.(project.path);
    for (const worktree of project.worktrees) {
      for (const terminal of worktree.terminals) {
        if (terminal.stashed) continue;
        const runtime = input.runtimeByTerminal[terminal.id];
        const running = isTerminalAlive(terminal.status, terminal.ptyId, runtime);
        const tailLines = input.readTail?.(terminal.id);
        const tailText = tailLines && tailLines.length > 0 ? tailLines.join("\n") : "";

        if (terminal.folderScript) {
          const script = config?.scripts.find((s) => s.id === terminal.folderScript?.scriptId);
          const port = allocateWorktreePort(project.path, worktree.path, worktree.isPrimary);
          const detected =
            detectLocalServerUrl(tailText) ??
            detectLocalServerUrl(script?.command) ??
            detectLocalServerUrl(terminal.title);
          const configuredPreview = script?.openBrowserUrl
            ? serverFromUrl(resolvePreviewUrl(script.openBrowserUrl, port))
            : null;
          const looksLikeServer = SERVER_HINT_RE.test(
            `${script?.name ?? ""} ${script?.command ?? ""} ${terminal.title}`,
          );
          const server =
            detected ??
            configuredPreview ??
            (looksLikeServer
              ? { url: `http://localhost:${port}`, label: `localhost:${port}`, port }
              : null);
          const branchLabel = worktree.isPrimary ? project.name : `${project.name} · ${worktree.name}`;
          items.push({
            id: `action:${terminal.id}`,
            projectId: project.id,
            worktreeId: worktree.id,
            terminalId: terminal.id,
            kind: "folder_action",
            title: script?.name || terminal.customTitle?.trim() || terminal.title,
            subtitle: branchLabel,
            running,
            server,
          });
          continue;
        }

        // Any standalone shell terminal announcing a local dev server while running.
        if (terminal.type === "shell" && running) {
          const detected =
            detectLocalServerUrl(tailText) ??
            detectLocalServerUrl(terminal.initialPrompt) ??
            detectLocalServerUrl(terminal.title);
          if (detected) {
            const branchLabel = worktree.isPrimary ? project.name : `${project.name} · ${worktree.name}`;
            items.push({
              id: `server:${terminal.id}`,
              projectId: project.id,
              worktreeId: worktree.id,
              terminalId: terminal.id,
              kind: "dev_server",
              title: terminal.customTitle?.trim() || terminal.title || `Server on ${detected.label}`,
              subtitle: branchLabel,
              running: true,
              server: detected,
            });
          }
        }
      }
    }
  }

  // Running items first, then servers with detected ports, then alphabetical.
  items.sort((a, b) => {
    if (a.running !== b.running) return a.running ? -1 : 1;
    if (Boolean(a.server) !== Boolean(b.server)) return a.server ? -1 : 1;
    return a.title.localeCompare(b.title);
  });

  const schedules: RunningScheduleItem[] = [];
  for (const s of input.schedules ?? []) {
    if (input.runningScheduleIds?.[s.id]) {
      schedules.push({ id: s.id, name: s.title, workdeskId: s.workdeskId });
    }
  }

  return {
    items,
    runningCount: items.filter((i) => i.running).length,
    schedules,
  };
}

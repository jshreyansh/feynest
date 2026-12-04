import fs from "node:fs";
import { resolveTacitPortFile } from "../../shared/tacit-instance.ts";
import { MEMORY_BRIEF_ENV, MEMORY_DELIVERED_ENV } from "../../shared/agent-adapters.ts";

/**
 * Every spawned terminal already gets TACIT_TERMINAL_ID and (usually)
 * TACIT_PORT_FILE in its environment — see electron/pty-launch.ts's
 * buildLaunchSpec. This mirrors cli/tacit.ts's own port-file discovery
 * so this MCP server (run via cli/agent-shims/run.ts's --mcp-config
 * injection) talks to whichever Tacit instance actually spawned it.
 */
function resolveConnection(): { baseUrl: string; authToken: string } {
  const envUrl = process.env.TACIT_URL?.trim();
  if (envUrl) {
    return {
      baseUrl: envUrl.replace(/\/$/, ""),
      authToken: process.env.TACIT_API_TOKEN?.trim() ?? "",
    };
  }

  const portFile = resolveTacitPortFile(process.env);
  const raw = fs.readFileSync(portFile, "utf-8").trim();
  const [portText, , authToken = ""] = raw.split("\n");
  const port = parseInt(portText, 10);
  if (!Number.isFinite(port)) {
    throw new Error(`Invalid port in ${portFile}`);
  }
  return { baseUrl: `http://127.0.0.1:${port}`, authToken };
}

export async function apiRequest<T = unknown>(
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const { baseUrl, authToken } = resolveConnection();
  if (!authToken) {
    throw new Error("Tacit API credentials are unavailable");
  }
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${authToken}`,
      // Which terminal this is, and its proof (electron/terminal-credentials.ts).
      ...terminalHeaders(),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Tacit API ${method} ${path} failed: ${res.status} ${text}`);
  }
  return (await res.json()) as T;
}

function terminalHeaders(): Record<string, string> {
  const id = process.env.TACIT_TERMINAL_ID?.trim();
  const token = process.env.TACIT_TERMINAL_TOKEN?.trim();
  return id && token ? { "X-Tacit-Terminal": id, "X-Tacit-Terminal-Token": token } : {};
}

export function getTerminalId(): string | null {
  return process.env.TACIT_TERMINAL_ID?.trim() || null;
}

/** Which terminal the tools act for, and how their calls reach Tacit. */
export interface BridgeContext {
  terminalId: string | null;
  /** Throws `Tacit API <method> <path> failed: <status> <body>` on a refusal, as apiRequest does. */
  api: <T = unknown>(method: string, path: string, body?: unknown) => Promise<T>;
  /** "1" when the memory brief already reached the agent at launch. */
  memoryDelivered?: string;
  /** The memory brief to give as the server's instructions, or null for none. */
  memoryBrief?: () => string | null;
}

/** The context of an agent's own stdio server: all from its environment. */
export function contextFromEnv(env: NodeJS.ProcessEnv = process.env): BridgeContext {
  return {
    terminalId: getTerminalId(),
    api: apiRequest,
    memoryDelivered: env[MEMORY_DELIVERED_ENV],
    memoryBrief: () => {
      const file = env[MEMORY_BRIEF_ENV];
      if (!file) return null;
      try {
        return fs.readFileSync(file, "utf-8");
      } catch {
        // The file went with its terminal; the how-to still helps.
        return null;
      }
    },
  };
}

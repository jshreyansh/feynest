import fs from "node:fs";
import { resolveFeynestPortFile } from "../../shared/feynest-instance.ts";
import { MEMORY_BRIEF_ENV, MEMORY_DELIVERED_ENV } from "../../shared/agent-adapters.ts";
import { normalizeToolPack, TOOL_PACK_ENV, type ToolPackId } from "../../shared/mcp-tool-packs.ts";

/**
 * Every spawned terminal already gets FEYNEST_TERMINAL_ID and (usually)
 * FEYNEST_PORT_FILE in its environment — see electron/pty-launch.ts's
 * buildLaunchSpec. This mirrors cli/feynest.ts's own port-file discovery
 * so this MCP server (run via cli/agent-shims/run.ts's --mcp-config
 * injection) talks to whichever Feynest instance actually spawned it.
 */
function resolveConnection(): { baseUrl: string; authToken: string } {
  const envUrl = process.env.FEYNEST_URL?.trim();
  if (envUrl) {
    return {
      baseUrl: envUrl.replace(/\/$/, ""),
      authToken: process.env.FEYNEST_API_TOKEN?.trim() ?? "",
    };
  }

  const portFile = resolveFeynestPortFile(process.env);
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
    throw new Error("Feynest API credentials are unavailable");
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
    throw new Error(`Feynest API ${method} ${path} failed: ${res.status} ${text}`);
  }
  return (await res.json()) as T;
}

function terminalHeaders(): Record<string, string> {
  const id = process.env.FEYNEST_TERMINAL_ID?.trim();
  const token = process.env.FEYNEST_TERMINAL_TOKEN?.trim();
  return id && token ? { "X-Feynest-Terminal": id, "X-Feynest-Terminal-Token": token } : {};
}

export function getTerminalId(): string | null {
  return process.env.FEYNEST_TERMINAL_ID?.trim() || null;
}

/** Which terminal the tools act for, and how their calls reach Feynest. */
export interface BridgeContext {
  terminalId: string | null;
  /** Throws `Feynest API <method> <path> failed: <status> <body>` on a refusal, as apiRequest does. */
  api: <T = unknown>(method: string, path: string, body?: unknown) => Promise<T>;
  /** "1" when the memory brief already reached the agent at launch. */
  memoryDelivered?: string;
  /** The memory brief to give as the server's instructions, or null for none. */
  memoryBrief?: () => string | null;
  /** Role-scoped MCP tool pack (defaults to "full"). */
  toolPack?: ToolPackId;
}

/** The context of an agent's own stdio server: all from its environment. */
export function contextFromEnv(env: NodeJS.ProcessEnv = process.env): BridgeContext {
  return {
    terminalId: getTerminalId(),
    api: apiRequest,
    memoryDelivered: env[MEMORY_DELIVERED_ENV],
    toolPack: normalizeToolPack(env[TOOL_PACK_ENV]),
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

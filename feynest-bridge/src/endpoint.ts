import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { createFeynestBridgeServer } from "./mcp-server.ts";
import type { BridgeContext } from "./client.ts";
import type { ToolPackId } from "../../shared/mcp-tool-packs.ts";

/**
 * Feynest's tools served from the main process, for the native connector
 * (feynest-bridge/native/feynest-mcp.c) an agent starts as its MCP server.
 *
 * Each agent used to start its own copy of the Node bridge, which in the app
 * is Electron running as Node: ~75 MB per agent. Now the agent starts a ~1 MB
 * connector that posts each JSON-RPC message here, and the same server code
 * (feynest-bridge/src/mcp-server.ts) answers in-process.
 *
 * One server per connector process (its X-Feynest-Bridge-Session), kept while
 * it's in use, so a cancellation reaches the call it cancels. A connector
 * whose server was dropped (idle, or Feynest restarted) just gets a new one:
 * the tools hold no state between calls, and the SDK serves a call without
 * a fresh initialize.
 */

/** Same as a JSON-RPC message, loosely: what arrives may be anything. */
type Message = Record<string, unknown>;

/** A server unused this long is dropped; its connector gets a new one if it calls again. */
export const BRIDGE_SESSION_IDLE_MS = 30 * 60 * 1000;
/** More sessions than this and the least recently used go first. */
const MAX_SESSIONS = 256;

/**
 * Carries one HTTP request's messages into the server and its answers back.
 * Messages the server sends unasked (logging, progress) have nowhere to go
 * and are dropped: the tools send none that matter.
 */
class RequestTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  private readonly waiting = new Map<string, (message: Message) => void>();

  async start(): Promise<void> {}

  async close(): Promise<void> {
    for (const [key, resolve] of this.waiting) {
      resolve(errorFor(JSON.parse(key) as string | number, "Feynest closed this session"));
    }
    this.waiting.clear();
    this.onclose?.();
  }

  async send(message: JSONRPCMessage): Promise<void> {
    const m = message as Message;
    if (!("id" in m) || !("result" in m || "error" in m)) return;
    const key = JSON.stringify(m.id);
    const resolve = this.waiting.get(key);
    if (!resolve) return;
    this.waiting.delete(key);
    resolve(m);
  }

  /** Hands one message in; for a request, resolves with its answer. */
  deliver(message: Message): Promise<Message> | null {
    const isRequest = typeof message.method === "string" && "id" in message;
    if (!isRequest) {
      this.onmessage?.(message as JSONRPCMessage);
      return null;
    }
    const key = JSON.stringify(message.id);
    if (this.waiting.has(key)) {
      return Promise.resolve(errorFor(message.id as string | number, `A request with id ${key} is already in progress`));
    }
    const answer = new Promise<Message>((resolve) => this.waiting.set(key, resolve));
    this.onmessage?.(message as JSONRPCMessage);
    return answer;
  }
}

function errorFor(id: string | number | null, text: string, code = -32603): Message {
  return { jsonrpc: "2.0", id, error: { code, message: text } };
}

export interface BridgeCaller {
  /** The X-Feynest-Terminal header: the terminal the tools act for, proved or not. */
  terminalId: string | null;
  /** The terminal the request proved it is (its credential checked), or null. */
  verified: string | null;
  /** The connector process (X-Feynest-Bridge-Session). */
  session: string;
  memoryDelivered?: string;
  /** Path of the memory brief file (X-Feynest-Memory-Brief, decoded). */
  memoryBriefFile?: string;
}

export interface BridgeEndpointDeps {
  /** How a tool's call reaches Feynest's API, as this caller. */
  api: (caller: BridgeCaller) => BridgeContext["api"];
  now?: () => number;
  /** Where memory brief files may be read from; os.tmpdir() by default. */
  briefDir?: string;
  createServer?: (context: BridgeContext) => McpServer;
  /** Optional resolver for role-scoped MCP tool packs by terminal id. */
  resolveToolPack?: (terminalId: string | null) => ToolPackId;
}

interface Session {
  server: McpServer;
  transport: RequestTransport;
  terminalId: string | null;
  lastUsed: number;
}

export interface BridgeAnswer {
  status: 200 | 202 | 400;
  body: unknown;
}

export class BridgeEndpoint {
  private readonly sessions = new Map<string, Session>();

  constructor(private readonly deps: BridgeEndpointDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Answers one POST /mcp body: a message or (older clients) a batch. */
  async handle(caller: BridgeCaller, body: unknown): Promise<BridgeAnswer> {
    const batch = Array.isArray(body);
    const messages = (batch ? body : [body]) as unknown[];
    if (!messages.length || !messages.every((m) => m && typeof m === "object" && !Array.isArray(m))) {
      return { status: 400, body: errorFor(null, "Not a JSON-RPC message", -32600) };
    }
    const session = this.session(caller);
    const answers = (messages as Message[])
      .map((m) => session.transport.deliver(m))
      .filter((a): a is Promise<Message> => a !== null);
    if (!answers.length) return { status: 202, body: null };
    const results = await Promise.all(answers);
    session.lastUsed = this.now();
    return { status: 200, body: batch ? results : results[0] };
  }

  private session(caller: BridgeCaller): Session {
    this.sweep();
    // Proved or not is part of the key: a session made for a proved
    // terminal is never used for a request that didn't prove it.
    const key = `${caller.terminalId ?? ""}\0${caller.verified ?? ""}\0${caller.session}`;
    let session = this.sessions.get(key);
    if (session) {
      // Most recently used last, for the size cap.
      this.sessions.delete(key);
    } else {
      const context: BridgeContext = {
        terminalId: caller.terminalId,
        api: this.deps.api(caller),
        memoryDelivered: caller.memoryDelivered,
        memoryBrief: () => this.readBrief(caller.memoryBriefFile),
        ...(this.deps.resolveToolPack ? { toolPack: this.deps.resolveToolPack(caller.verified ?? caller.terminalId) } : {}),
      };
      const server = (this.deps.createServer ?? createFeynestBridgeServer)(context);
      const transport = new RequestTransport();
      // Resolves at once: the transport's start does nothing.
      void server.connect(transport);
      session = { server, transport, terminalId: caller.terminalId, lastUsed: this.now() };
    }
    session.lastUsed = this.now();
    this.sessions.set(key, session);
    while (this.sessions.size > MAX_SESSIONS) {
      const [oldest] = this.sessions.keys();
      this.drop(oldest);
    }
    return session;
  }

  /**
   * The brief Feynest wrote for this agent at launch. Only Feynest's own brief
   * files in the temp folder are read: the path comes from the caller.
   */
  private readBrief(file: string | undefined): string | null {
    if (!file) return null;
    try {
      const dir = fs.realpathSync(this.deps.briefDir ?? os.tmpdir());
      const real = fs.realpathSync(file);
      if (path.dirname(real) !== dir || !path.basename(real).startsWith("feynest-memory-")) return null;
      return fs.readFileSync(real, "utf-8");
    } catch {
      return null;
    }
  }

  /** Drops the servers of a terminal that closed. */
  forgetTerminal(terminalId: string): void {
    for (const [key, session] of this.sessions) {
      if (session.terminalId === terminalId) this.drop(key);
    }
  }

  get sessionCount(): number {
    return this.sessions.size;
  }

  private sweep(): void {
    const cutoff = this.now() - BRIDGE_SESSION_IDLE_MS;
    for (const [key, session] of this.sessions) {
      if (session.lastUsed < cutoff) this.drop(key);
    }
  }

  private drop(key: string): void {
    const session = this.sessions.get(key);
    if (!session) return;
    this.sessions.delete(key);
    void session.server.close().catch(() => {});
  }

  close(): void {
    for (const key of [...this.sessions.keys()]) this.drop(key);
  }
}

/** The caller as the connector describes itself in its headers. */
export function bridgeCallerFrom(headers: Record<string, string | string[] | undefined>, verified: string | null): BridgeCaller {
  const one = (name: string) => {
    const v = headers[name];
    const s = Array.isArray(v) ? v[0] : v;
    return s?.trim() || undefined;
  };
  let brief = one("x-feynest-memory-brief");
  if (brief) {
    try {
      brief = decodeURIComponent(brief);
    } catch {
      brief = undefined;
    }
  }
  return {
    terminalId: one("x-feynest-terminal") ?? null,
    verified,
    session: one("x-feynest-bridge-session") ?? "default",
    ...(one("x-feynest-memory-delivered") ? { memoryDelivered: one("x-feynest-memory-delivered") } : {}),
    ...(brief ? { memoryBriefFile: brief } : {}),
  };
}

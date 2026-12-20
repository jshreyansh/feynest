/**
 * The Feynest relay: a Cloudflare Worker with one Durable Object (Room) per
 * Mac. See shared/relay-protocol.ts for what clients say, and README.md for
 * how to run your own.
 */

import { DurableObject } from "cloudflare:workers";
import { RELAY_PROTOCOL_VERSION } from "../../shared/relay-protocol";
import { apnsSender, type ApnsEnv } from "./apns";
import { ID_PATTERN } from "./crypto";
import { RoomCore, type Attachment, type RoomSocket, type RoomStorage } from "./core";

export interface Env extends ApnsEnv {
  ROOMS: DurableObjectNamespace<Room>;
}

const CONNECT = /^\/v1\/rooms\/([A-Za-z0-9_-]+)\/connect$/;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/" || url.pathname === "/v1/health") {
      return Response.json({ service: "feynest-relay", protocol: RELAY_PROTOCOL_VERSION, ok: true });
    }
    const match = CONNECT.exec(url.pathname);
    if (!match) return new Response("Not found", { status: 404 });
    const roomId = match[1]!;
    if (!ID_PATTERN.test(roomId)) return new Response("Bad room", { status: 400 });
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("Expected a WebSocket", { status: 426 });
    const stub = env.ROOMS.get(env.ROOMS.idFromName(roomId));
    const headers = new Headers(request.headers);
    headers.set("x-feynest-room", roomId);
    return stub.fetch(new Request(request.url, { headers, method: "GET" }));
  },
} satisfies ExportedHandler<Env>;

/** Keeps WebSockets with the hibernation API, so an idle room costs nothing. */
export class Room extends DurableObject<Env> {
  private core: RoomCore | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Keep-alive pings are answered without waking the room.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(request: Request): Promise<Response> {
    const roomId = request.headers.get("x-feynest-room") ?? "";
    if (!ID_PATTERN.test(roomId)) return new Response("Bad room", { status: 400 });
    if ((await this.ctx.storage.get<string>("roomId")) !== roomId) await this.ctx.storage.put("roomId", roomId);
    const open = this.ctx.getWebSockets();
    if (open.length >= 64) {
      // Too many sockets: drop ones that never said hello.
      for (const ws of open) if (!ws.deserializeAttachment()) ws.close(1013, "busy");
    }
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    await (await this.room()).message(wrap(ws), message);
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    await (await this.room()).closed(wrap(ws));
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await (await this.room()).closed(wrap(ws));
  }

  private async room(): Promise<RoomCore> {
    if (this.core) return this.core;
    const roomId = (await this.ctx.storage.get<string>("roomId")) ?? "";
    const storage: RoomStorage = {
      get: (key) => this.ctx.storage.get(key),
      put: (key, value) => this.ctx.storage.put(key, value),
      delete: (key) => this.ctx.storage.delete(key),
      list: (options) => this.ctx.storage.list(options),
    };
    this.core = new RoomCore(roomId, storage, () => this.ctx.getWebSockets().map(wrap), apnsSender(this.env), Date.now, (line) =>
      console.log(line),
    );
    return this.core;
  }
}

const wrapped = new WeakMap<WebSocket, RoomSocket>();

function wrap(ws: WebSocket): RoomSocket {
  let sock = wrapped.get(ws);
  if (!sock) {
    sock = {
      attachment: () => (ws.deserializeAttachment() as Attachment | null) ?? null,
      attach: (a) => ws.serializeAttachment(a),
      send: (text) => ws.send(text),
      close: (code, reason) => ws.close(code, reason),
    };
    wrapped.set(ws, sock);
  }
  return sock;
}

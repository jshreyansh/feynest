/** One request to the Feynest cloud: its reply envelope, checked, or a ProClientError. */

import crypto from "node:crypto";
import type { CloudErrorCodeV1 } from "../../shared/pro-account";
import { ProClientError } from "./error";

const TIMEOUT_MS = 20_000;
const MAX_REPLY_CHARS = 2_000_000;
const CODES: ReadonlySet<string> = new Set<CloudErrorCodeV1>([
  "unsupported_version",
  "unsupported_operation",
  "unauthenticated",
  "forbidden",
  "stale_epoch",
  "intent_expired",
  "conflict",
  "quota_exceeded",
  "provider_reauth",
  "retryable",
]);

export type CloudMethod = "GET" | "POST" | "DELETE";
export interface CloudRequest {
  method: CloudMethod;
  path: string;
  token?: string;
  body?: Record<string, unknown>;
}
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const badReply = () => new ProClientError("bad_reply", "The Feynest cloud sent an answer this version can't read.");

export class CloudApi {
  constructor(
    private readonly baseUrl: string,
    private readonly fetchImpl: FetchLike = (url, init) => fetch(url, init),
    private readonly timeoutMs = TIMEOUT_MS,
  ) {}

  /** `check` proves the shape the caller relies on; anything else is a bad reply. */
  async call<T>(request: CloudRequest, check: (body: Record<string, unknown>) => boolean): Promise<T> {
    const requestId = crypto.randomUUID();
    let status: number;
    let text: string;
    try {
      const response = await this.fetchImpl(`${this.baseUrl}${request.path}`, {
        method: request.method,
        headers: {
          accept: "application/json",
          "x-request-id": requestId,
          ...(request.token ? { authorization: `Bearer ${request.token}` } : {}),
          ...(request.body ? { "content-type": "application/json" } : {}),
        },
        ...(request.body ? { body: JSON.stringify(request.body) } : {}),
        // The token must never follow a redirect to another host.
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      status = response.status;
      text = await response.text();
    } catch {
      throw new ProClientError("offline", "Couldn't reach the Feynest cloud.");
    }
    if (text.length > MAX_REPLY_CHARS) throw badReply();
    let reply: unknown;
    try {
      reply = JSON.parse(text);
    } catch {
      // A proxy or an outage page, not the cloud itself.
      if (status >= 500) throw new ProClientError("offline", "The Feynest cloud isn't available right now.");
      throw badReply();
    }
    if (!isRecord(reply) || reply.schema !== "feynest/cloud/v1") throw badReply();
    if (reply.ok === true && status < 300 && isRecord(reply.body) && check(reply.body)) return reply.body as T;
    if (reply.ok === false && isRecord(reply.error) && typeof reply.error.code === "string" && CODES.has(reply.error.code)) {
      const message = typeof reply.error.message === "string" ? reply.error.message.slice(0, 500) : "";
      throw new ProClientError(reply.error.code as CloudErrorCodeV1, message);
    }
    throw badReply();
  }
}

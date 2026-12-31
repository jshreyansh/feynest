/**
 * Dedicated HTTP client for Feynest Bug Reporter cloud endpoints (§2.6–§2.8).
 *
 * Distinct from `pro-client/cloud-api.ts` because:
 *  - Publishing distinguishes definite 4xx refusals from uncertain outcomes
 *    (timeouts, network failures, 5xx, unreadable replies).
 *  - Preserves `retryAfterMs` / `Retry-After` headers.
 *  - Uploads raw binary PNGs with `Content-Length` to `artifacts-api`.
 */

import crypto from "node:crypto";
import type { RelatedIssue, ReportProblemCode } from "../../shared/bug-report";
import { cloudApiUrl } from "../pro-client/config";

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

const DEFAULT_API_URL = "https://api.feynest.si";
const DEFAULT_ARTIFACTS_URL = "https://artifacts.feynest.si";
const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_REPLY_BYTES = 1_000_000;

export interface BugReportCloudConfig {
  mode: "open" | "signed_in" | "text_only" | "closed";
  picturesEnabled: boolean;
  repository?: string;
}

export interface PowChallengeResponse {
  challengeId: string;
  salt: string;
  bits: number;
  expiresAt: number;
}

export interface ReservePayload {
  reportId: string;
  reportKey: string;
  title: string;
  body: string;
  labels: string[];
  asset?: {
    id: string;
    sha256: string;
    bytes: number;
    width: number;
    height: number;
  };
  contentHash: string;
  install?: {
    id: string;
    challengeId: string;
    nonce: string;
  };
}

export interface ReserveResponse {
  reportId: string;
  uploadTicket?: string;
  uploadUrl?: string;
  existing?: {
    state: "reserved" | "filing" | "filed" | "uncertain" | "rejected";
    issueNumber?: number;
    issueUrl?: string;
  };
}

export interface PublishResponse {
  state: "filed" | "uncertain" | "rejected";
  issueNumber?: number;
  issueUrl?: string;
  reason?: string;
}

export interface StatusResponse {
  state: "reserved" | "filing" | "filed" | "uncertain" | "rejected";
  issueNumber?: number;
  issueUrl?: string;
  reason?: string;
}

export type BugClientOutcome<T> =
  | { kind: "ok"; data: T }
  | { kind: "refused"; code: ReportProblemCode; message: string; retryAt?: number; status: number }
  | { kind: "uncertain"; code: ReportProblemCode; message: string; retryAt?: number };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseRetryAt(headers: Headers, bodyObj: Record<string, unknown> | null, nowMs: number): number | undefined {
  if (bodyObj && typeof bodyObj.retryAfterMs === "number" && Number.isFinite(bodyObj.retryAfterMs) && bodyObj.retryAfterMs > 0) {
    return nowMs + Math.round(bodyObj.retryAfterMs);
  }
  const raw = headers.get("retry-after");
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds > 0) {
    return nowMs + Math.round(seconds * 1000);
  }
  const parsedDate = Date.parse(raw);
  if (Number.isFinite(parsedDate) && parsedDate > nowMs) {
    return parsedDate;
  }
  return undefined;
}

function mapErrorCode(rawCode: unknown, status: number): ReportProblemCode {
  if (typeof rawCode === "string") {
    switch (rawCode) {
      case "lint_failed":
        return "lint_failed";
      case "rate_limited":
      case "quota_exceeded":
        return "rate_limited";
      case "feature_closed":
      case "closed":
        return "feature_closed";
      case "sign_in_required":
      case "unauthenticated":
        return "sign_in_required";
      case "pictures_disabled":
        return "pictures_disabled";
      case "invalid_challenge":
        return "invalid_challenge";
      case "approval_stale":
        return "approval_stale";
      default:
        break;
    }
  }
  if (status === 429) return "rate_limited";
  if (status === 401) return "sign_in_required";
  if (status === 503) return "feature_closed";
  if (status >= 400 && status < 500) return "server_refused";
  return "network_error";
}

function unwrapEnvelope(parsed: unknown): { ok: boolean; body: Record<string, unknown> | null; error: Record<string, unknown> | null } {
  if (!isRecord(parsed)) return { ok: false, body: null, error: null };
  if (parsed.schema === "feynest/cloud/v1") {
    if (parsed.ok === true && isRecord(parsed.body)) {
      return { ok: true, body: parsed.body, error: null };
    }
    if (parsed.ok === false && isRecord(parsed.error)) {
      return { ok: false, body: null, error: parsed.error };
    }
    return { ok: false, body: null, error: null };
  }
  // Plain JSON fallback for workers returning direct objects.
  if (isRecord(parsed.error)) {
    return { ok: false, body: null, error: parsed.error };
  }
  return { ok: true, body: parsed, error: null };
}

export class BugReportClient {
  readonly apiBaseUrl: string;
  readonly artifactsBaseUrl: string;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;
  private readonly now: () => number;

  constructor(opts?: {
    apiBaseUrl?: string;
    artifactsBaseUrl?: string;
    fetchImpl?: FetchLike;
    timeoutMs?: number;
    now?: () => number;
  }) {
    this.apiBaseUrl =
      cloudApiUrl(opts?.apiBaseUrl ?? process.env.FEYNEST_CLOUD_API_URL ?? DEFAULT_API_URL) ??
      DEFAULT_API_URL;
    this.artifactsBaseUrl =
      cloudApiUrl(opts?.artifactsBaseUrl ?? process.env.FEYNEST_ARTIFACTS_API_URL ?? DEFAULT_ARTIFACTS_URL) ??
      DEFAULT_ARTIFACTS_URL;
    this.fetchImpl = opts?.fetchImpl ?? ((url, init) => fetch(url, init));
    this.timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.now = opts?.now ?? Date.now;
  }

  private async requestJson<T>(
    method: "GET" | "POST",
    routePath: string,
    opts?: {
      token?: string | null;
      extraHeaders?: Record<string, string>;
      body?: Record<string, unknown>;
      parse: (body: Record<string, unknown>) => T | null;
    },
  ): Promise<BugClientOutcome<T>> {
    const requestId = crypto.randomUUID();
    let response: Response;
    let text: string;
    try {
      response = await this.fetchImpl(`${this.apiBaseUrl}${routePath}`, {
        method,
        headers: {
          accept: "application/json",
          "x-request-id": requestId,
          ...(opts?.token ? { authorization: `Bearer ${opts.token}` } : {}),
          ...(opts?.body ? { "content-type": "application/json" } : {}),
          ...(opts?.extraHeaders ?? {}),
        },
        ...(opts?.body ? { body: JSON.stringify(opts.body) } : {}),
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      text = await response.text();
    } catch {
      return {
        kind: "uncertain",
        code: "network_error",
        message: "Couldn't reach the Feynest bug report service.",
      };
    }

    if (text.length > MAX_REPLY_BYTES) {
      return {
        kind: "uncertain",
        code: "network_error",
        message: "Received an oversized reply from the Feynest service.",
      };
    }

    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      if (response.status >= 500) {
        return {
          kind: "uncertain",
          code: "network_error",
          message: "The Feynest bug report service is temporarily unavailable.",
          retryAt: parseRetryAt(response.headers, null, this.now()),
        };
      }
      return {
        kind: "refused",
        code: mapErrorCode(null, response.status),
        message: "The server returned an unreadable response.",
        status: response.status,
      };
    }

    const env = unwrapEnvelope(parsed);
    if (response.ok && env.ok && env.body && opts?.parse) {
      const value = opts.parse(env.body);
      if (value !== null) {
        return { kind: "ok", data: value };
      }
      return {
        kind: "uncertain",
        code: "network_error",
        message: "The server reply did not match the expected format.",
      };
    }

    const errObj = env.error ?? (isRecord(parsed) ? parsed : null);
    const retryAt = parseRetryAt(response.headers, errObj, this.now());
    const message =
      (errObj && typeof errObj.message === "string" && errObj.message.slice(0, 400)) ||
      (errObj && typeof errObj.error === "string" && errObj.error.slice(0, 400)) ||
      `Server responded with HTTP ${response.status}.`;
    const code = mapErrorCode(errObj?.code, response.status);

    if (response.status >= 500 || response.status === 408) {
      return { kind: "uncertain", code: "network_error", message, retryAt };
    }
    return { kind: "refused", code, message, retryAt, status: response.status };
  }

  async getConfig(token?: string | null): Promise<BugClientOutcome<BugReportCloudConfig>> {
    return this.requestJson("GET", "/v1/bug-reports/config", {
      token,
      parse: (b) => {
        const mode = b.mode;
        if (mode !== "open" && mode !== "signed_in" && mode !== "text_only" && mode !== "closed") return null;
        return {
          mode,
          picturesEnabled: Boolean(b.picturesEnabled ?? (mode === "open" || mode === "signed_in")),
          repository: typeof b.repository === "string" ? b.repository : undefined,
        };
      },
    });
  }

  async searchRelated(title: string, token?: string | null): Promise<BugClientOutcome<RelatedIssue[]>> {
    return this.requestJson("POST", "/v1/bug-reports/related", {
      token,
      body: { title },
      parse: (b) => {
        const list = b.issues ?? b.related;
        if (!Array.isArray(list)) return null;
        const out: RelatedIssue[] = [];
        for (const item of list.slice(0, 5)) {
          if (!isRecord(item)) continue;
          if (
            typeof item.number === "number" &&
            typeof item.title === "string" &&
            typeof item.url === "string" &&
            (item.state === "open" || item.state === "closed")
          ) {
            out.push({
              number: item.number,
              title: item.title,
              state: item.state,
              url: item.url,
              updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : "",
            });
          }
        }
        return out;
      },
    });
  }

  async requestChallenge(installId: string): Promise<BugClientOutcome<PowChallengeResponse>> {
    return this.requestJson("POST", "/v1/bug-reports/challenge", {
      body: { installId },
      parse: (b) => {
        if (
          typeof b.challengeId !== "string" ||
          typeof b.salt !== "string" ||
          typeof b.bits !== "number" ||
          !Number.isInteger(b.bits) ||
          b.bits < 0 ||
          b.bits > 28
        ) {
          return null;
        }
        return {
          challengeId: b.challengeId,
          salt: b.salt,
          bits: b.bits,
          expiresAt: typeof b.expiresAt === "number" ? b.expiresAt : this.now() + 300_000,
        };
      },
    });
  }

  async verifyCredit(handle: string, token: string): Promise<BugClientOutcome<{ verified: boolean; handle: string }>> {
    return this.requestJson("POST", "/v1/bug-reports/credit", {
      token,
      body: { handle },
      parse: (b) => {
        if (typeof b.verified !== "boolean" || typeof b.handle !== "string") return null;
        return { verified: b.verified, handle: b.handle };
      },
    });
  }

  async reserve(payload: ReservePayload, token?: string | null): Promise<BugClientOutcome<ReserveResponse>> {
    return this.requestJson("POST", "/v1/bug-reports", {
      token,
      body: payload as unknown as Record<string, unknown>,
      parse: (b) => {
        const reportId = typeof b.reportId === "string" ? b.reportId : payload.reportId;
        const upload = isRecord(b.upload) ? b.upload : null;
        const uploadTicket = typeof upload?.ticket === "string" ? upload.ticket : (typeof b.uploadTicket === "string" ? b.uploadTicket : undefined);
        const uploadUrl = typeof upload?.url === "string" ? upload.url : (typeof b.uploadUrl === "string" ? b.uploadUrl : undefined);
        let existing: ReserveResponse["existing"];
        if (isRecord(b.existing) && typeof b.existing.state === "string") {
          const st = b.existing.state;
          if (st === "reserved" || st === "filing" || st === "filed" || st === "uncertain" || st === "rejected") {
            existing = {
              state: st,
              issueNumber: typeof b.existing.issueNumber === "number" ? b.existing.issueNumber : undefined,
              issueUrl: typeof b.existing.issueUrl === "string" ? b.existing.issueUrl : undefined,
            };
          }
        }
        if (b.duplicate === true && typeof b.state === "string") {
          const st = b.state;
          if (st !== "reserved" && st !== "filing" && st !== "filed" && st !== "uncertain" && st !== "rejected") return null;
          existing = {
            state: st,
            issueNumber: typeof b.issueNumber === "number" ? b.issueNumber : undefined,
            issueUrl: typeof b.issueUrl === "string" ? b.issueUrl : undefined,
          };
        }
        return { reportId, uploadTicket, uploadUrl, existing };
      },
    });
  }

  async uploadAsset(
    assetId: string,
    pngBytes: Buffer,
    ticket: string,
    uploadUrl?: string,
  ): Promise<BugClientOutcome<{ uploaded: true }>> {
    const defaultUrl = `${this.artifactsBaseUrl}/v1/report-assets/${encodeURIComponent(assetId)}`;
    let targetUrl = defaultUrl;
    if (uploadUrl) {
      // Only allow upload URLs on our configured artifacts origin.
      try {
        const parsed = new URL(uploadUrl);
        const expected = new URL(this.artifactsBaseUrl);
        if (parsed.origin === expected.origin && parsed.pathname.startsWith("/v1/report-assets/")) {
          targetUrl = parsed.toString();
        }
      } catch {
        // Keep safe defaultUrl.
      }
    }

    let response: Response;
    let text: string;
    try {
      response = await this.fetchImpl(targetUrl, {
        method: "PUT",
        headers: {
          "content-type": "image/png",
          "content-length": String(pngBytes.byteLength),
          "x-upload-ticket": ticket,
        },
        body: new Uint8Array(pngBytes),
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      text = await response.text();
    } catch {
      return {
        kind: "uncertain",
        code: "network_error",
        message: "Timed out uploading the redacted picture.",
      };
    }

    if (response.ok) {
      return { kind: "ok", data: { uploaded: true } };
    }

    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    const env = unwrapEnvelope(parsed);
    const errObj = env.error ?? (isRecord(parsed) ? parsed : null);
    const message =
      (errObj && typeof errObj.message === "string" && errObj.message.slice(0, 400)) ||
      `Picture upload failed (HTTP ${response.status}).`;
    const code = mapErrorCode(errObj?.code, response.status);
    const retryAt = parseRetryAt(response.headers, errObj, this.now());

    if (response.status >= 500 || response.status === 408) {
      return { kind: "uncertain", code: "network_error", message, retryAt };
    }
    return { kind: "refused", code, message, retryAt, status: response.status };
  }

  async publish(
    reportId: string,
    reportKey: string,
    contentHash: string,
    token?: string | null,
  ): Promise<BugClientOutcome<PublishResponse>> {
    return this.requestJson("POST", `/v1/bug-reports/${encodeURIComponent(reportId)}/publish`, {
      token,
      body: { reportKey, contentHash },
      parse: (b) => {
        const st = b.state;
        if (st !== "filed" && st !== "uncertain" && st !== "rejected") return null;
        return {
          state: st,
          issueNumber: typeof b.issueNumber === "number" ? b.issueNumber : undefined,
          issueUrl: typeof b.issueUrl === "string" ? b.issueUrl : undefined,
          reason: typeof b.reason === "string" ? b.reason : undefined,
        };
      },
    });
  }

  async getStatus(
    reportId: string,
    reportKey: string,
    token?: string | null,
  ): Promise<BugClientOutcome<StatusResponse>> {
    return this.requestJson("GET", `/v1/bug-reports/${encodeURIComponent(reportId)}`, {
      token,
      extraHeaders: { "x-report-key": reportKey },
      parse: (b) => {
        const st = b.state;
        if (st !== "reserved" && st !== "filing" && st !== "filed" && st !== "uncertain" && st !== "rejected") {
          return null;
        }
        return {
          state: st,
          issueNumber: typeof b.issueNumber === "number" ? b.issueNumber : undefined,
          issueUrl: typeof b.issueUrl === "string" ? b.issueUrl : undefined,
          reason: typeof b.reason === "string" ? b.reason : undefined,
        };
      },
    });
  }

  async removePicture(
    reportId: string,
    reportKey: string,
    token?: string | null,
  ): Promise<BugClientOutcome<{ removed: boolean }>> {
    return this.requestJson("POST", `/v1/bug-reports/${encodeURIComponent(reportId)}/remove-picture`, {
      token,
      body: { reportKey },
      parse: (b) => ({ removed: Boolean(b.removed ?? true) }),
    });
  }
}

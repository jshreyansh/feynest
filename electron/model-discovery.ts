import {
  PROFILE_ID_RE,
  type ModelConnectionAuthMode,
  type ModelConnectionKind,
  type ResolvedModelConnection,
} from "../shared/harness-profiles";
import {
  parseDiscoveredModels,
  resolveModelDiscoveryEndpoint,
  type DiscoveredModel,
  type ModelDiscoveryProvider,
  type ModelDiscoveryRequest,
  type ModelDiscoveryResult,
} from "../shared/model-discovery";

/**
 * Main-process live model catalog fetcher (Phase 4B).
 *
 * Security invariants:
 * - Decrypted API keys stay strictly inside the main process.
 * - Error messages are scrubbed so an API key can never leak back to renderer.
 * - Fetch uses an explicit timeout and bounded payload cap.
 */

export interface DiscoveryConnectionResolver {
  resolveConnectionForDiscovery(connectionId: string): {
    connection: ResolvedModelConnection;
    presetId?: string;
  } | null;
}

interface CacheEntry {
  provider: ModelDiscoveryProvider;
  sourceUrl: string;
  models: DiscoveredModel[];
  fetchedAt: string;
  expiresAt: number;
}

const CACHE_TTL_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 9_000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const VALID_KINDS: ReadonlySet<string> = new Set(["multi", "anthropic", "openai"]);
const VALID_AUTH_MODES: ReadonlySet<string> = new Set(["api-key", "bearer", "none"]);

function scrubSecret(message: string, secret: string): string {
  if (!secret || secret.length < 6) return message;
  return message.split(secret).join("[redacted]");
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new Error("Model catalog response exceeded size limit.");
    }
    return text;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error("Model catalog response exceeded size limit.");
      }
      chunks.push(value);
    }
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8");
}

function friendlyFetchError(
  error: unknown,
  provider: ModelDiscoveryProvider,
  sourceUrl: string,
  secret: string,
): string {
  const raw = error instanceof Error ? error.message : String(error);
  const cause =
    error instanceof Error && error.cause instanceof Error ? error.cause.message : "";
  const combined = `${raw} ${cause}`.toLowerCase();

  if (combined.includes("abort") || combined.includes("timeout")) {
    return provider === "ollama"
      ? `Timed out reaching Ollama at ${sourceUrl}. Is Ollama running?`
      : `Timed out fetching models from ${sourceUrl}.`;
  }
  if (combined.includes("econnrefused") || combined.includes("fetch failed")) {
    if (provider === "ollama") {
      return `Could not reach Ollama at ${sourceUrl}. Make sure Ollama is running locally.`;
    }
    return `Could not reach ${sourceUrl}. Check the base URL and network connection.`;
  }
  return scrubSecret(raw, secret);
}

export class ModelDiscoveryService {
  private readonly cache = new Map<string, CacheEntry>();

  constructor(
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly nowMs: () => number = () => Date.now(),
  ) {}

  clearCache(connectionId?: string): void {
    if (!connectionId) {
      this.cache.clear();
      return;
    }
    for (const key of this.cache.keys()) {
      if (key.startsWith(`${connectionId}|`)) this.cache.delete(key);
    }
  }

  async discover(
    rawRequest: ModelDiscoveryRequest,
    resolver: DiscoveryConnectionResolver,
  ): Promise<ModelDiscoveryResult> {
    if (!rawRequest || typeof rawRequest !== "object") {
      return { ok: false, error: "Invalid model discovery request." };
    }

    let saved: { connection: ResolvedModelConnection; presetId?: string } | null = null;
    if (rawRequest.connectionId !== undefined) {
      if (typeof rawRequest.connectionId !== "string" || !PROFILE_ID_RE.test(rawRequest.connectionId)) {
        return { ok: false, error: "Invalid connection ID." };
      }
      saved = resolver.resolveConnectionForDiscovery(rawRequest.connectionId);
      if (!saved) {
        return { ok: false, error: "Saved connection not found." };
      }
    }

    const kind: ModelConnectionKind =
      rawRequest.kind && VALID_KINDS.has(rawRequest.kind)
        ? rawRequest.kind
        : (saved?.connection.kind ?? "openai");
    const authMode: ModelConnectionAuthMode =
      rawRequest.authMode && VALID_AUTH_MODES.has(rawRequest.authMode)
        ? rawRequest.authMode
        : (saved?.connection.authMode ?? "api-key");
    const presetId =
      typeof rawRequest.presetId === "string" && rawRequest.presetId.trim()
        ? rawRequest.presetId.trim()
        : saved?.presetId;
    const baseURL =
      typeof rawRequest.baseURL === "string" && rawRequest.baseURL.trim()
        ? rawRequest.baseURL.trim()
        : (saved?.connection.baseURL ?? "");
    const openaiBaseURL =
      typeof rawRequest.openaiBaseURL === "string" && rawRequest.openaiBaseURL.trim()
        ? rawRequest.openaiBaseURL.trim()
        : saved?.connection.openaiBaseURL;

    if (!baseURL) {
      return { ok: false, error: "Enter a Base URL first to load available models." };
    }

    const unsavedKey = typeof rawRequest.apiKey === "string" ? rawRequest.apiKey.trim() : "";
    const apiKey = unsavedKey || saved?.connection.apiKey || "";

    let endpoint;
    try {
      endpoint = resolveModelDiscoveryEndpoint({ presetId, kind, baseURL, openaiBaseURL });
    } catch (error) {
      return {
        ok: false,
        error: scrubSecret(error instanceof Error ? error.message : String(error), apiKey),
      };
    }

    const cacheKey = `${rawRequest.connectionId ?? "draft"}|${endpoint.provider}|${endpoint.url}|${Boolean(apiKey)}`;
    const now = this.nowMs();
    if (!rawRequest.forceRefresh && !unsavedKey) {
      const hit = this.cache.get(cacheKey);
      if (hit && hit.expiresAt > now) {
        return {
          ok: true,
          provider: hit.provider,
          sourceUrl: hit.sourceUrl,
          models: hit.models,
          fetchedAt: hit.fetchedAt,
          fromCache: true,
        };
      }
    }

    const headers: Record<string, string> = {
      Accept: "application/json",
    };

    if (endpoint.sendAuth && authMode !== "none") {
      if (endpoint.provider === "anthropic") {
        headers["anthropic-version"] = "2023-06-01";
        if (apiKey) {
          if (authMode === "bearer") headers.Authorization = `Bearer ${apiKey}`;
          else headers["x-api-key"] = apiKey;
        }
      } else if (apiKey) {
        headers.Authorization = `Bearer ${apiKey}`;
      }
    }

    let response: Response;
    try {
      response = await this.fetchImpl(endpoint.url, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch (error) {
      return {
        ok: false,
        error: friendlyFetchError(error, endpoint.provider, endpoint.url, apiKey),
      };
    }

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        return {
          ok: false,
          error: `Authentication failed (${response.status}). Check your API key.`,
        };
      }
      return {
        ok: false,
        error: `Endpoint returned HTTP ${response.status} from ${endpoint.url}.`,
      };
    }

    let payload: unknown;
    try {
      const text = await readBoundedText(response, MAX_RESPONSE_BYTES);
      payload = JSON.parse(text);
    } catch (error) {
      return {
        ok: false,
        error: scrubSecret(
          error instanceof Error ? error.message : "Endpoint did not return valid JSON.",
          apiKey,
        ),
      };
    }

    const models = parseDiscoveredModels(endpoint.provider, payload);
    const fetchedAt = new Date(this.nowMs()).toISOString();

    if (!unsavedKey) {
      this.cache.set(cacheKey, {
        provider: endpoint.provider,
        sourceUrl: endpoint.url,
        models,
        fetchedAt,
        expiresAt: this.nowMs() + CACHE_TTL_MS,
      });
    }

    return {
      ok: true,
      provider: endpoint.provider,
      sourceUrl: endpoint.url,
      models,
      fetchedAt,
      fromCache: false,
    };
  }
}

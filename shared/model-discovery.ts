import {
  canonicalPresetId,
  resolveConnectionOpenAiBaseURL,
  validateConnectionBaseURL,
  validateModelName,
  type ModelConnectionAuthMode,
  type ModelConnectionKind,
} from "./harness-profiles";

/**
 * Live Model Discovery (Phase 4B).
 *
 * Pure module — zero Node or Electron imports so renderer UI, Electron main
 * process, and unit tests all share one catalog contract, endpoint resolver,
 * provider parsers, and search/filter helpers.
 */

export type ModelDiscoveryProvider = "openrouter" | "ollama" | "anthropic" | "openai";

export interface DiscoveredModel {
  id: string;
  name: string;
  /** Short secondary detail (e.g. parameter size, family, or router summary). */
  description?: string;
  /** Context window size in tokens when reported by the provider. */
  contextLength?: number;
  /** True when the model is $0/$0, ends with `:free`, is `openrouter/free`, or runs locally. */
  isFree: boolean;
  /** True for local endpoints (e.g. Ollama). */
  isLocal?: boolean;
  /** Compact price or runtime badge (e.g. "Free", "Local · 8B", "$3/$15 /M"). */
  priceLabel?: string;
  /** Provider/family prefix extracted from model id (e.g. "anthropic", "qwen", "meta-llama"). */
  provider?: string;
}

export interface ModelDiscoveryRequest {
  /** Saved connection ID in main-process vault (reuses its URL & decrypted key). */
  connectionId?: string;
  /** Optional draft overrides when testing/browsing before saving in Settings. */
  presetId?: string;
  kind?: ModelConnectionKind;
  authMode?: ModelConnectionAuthMode;
  baseURL?: string;
  openaiBaseURL?: string;
  /** Optional unsaved key from Settings draft — stays strictly in transit to main for the fetch. */
  apiKey?: string;
  /** Bypass the short main-process cache and fetch fresh models. */
  forceRefresh?: boolean;
}

export type ModelDiscoveryResult =
  | {
      ok: true;
      provider: ModelDiscoveryProvider;
      sourceUrl: string;
      models: DiscoveredModel[];
      fetchedAt: string;
      fromCache?: boolean;
    }
  | {
      ok: false;
      error: string;
    };

export interface DiscoveryEndpoint {
  provider: ModelDiscoveryProvider;
  url: string;
  /** Whether the provider endpoint requires or benefits from sending credentials. */
  sendAuth: boolean;
}

const MAX_DISCOVERED_MODELS = 1500;
const BLOCKED_METADATA_HOSTS: ReadonlySet<string> = new Set([
  "169.254.169.254",
  "metadata.google.internal",
  "metadata.goog",
]);

function isOllamaHost(parsed: URL): boolean {
  const host = parsed.hostname.toLowerCase();
  if (parsed.port === "11434") return true;
  if (host === "ollama" || host.endsWith(".ollama.local")) return true;
  return false;
}

function isOpenRouterHost(parsed: URL): boolean {
  const host = parsed.hostname.toLowerCase();
  return host === "openrouter.ai" || host.endsWith(".openrouter.ai");
}

function validateSafeDiscoveryUrl(raw: string): URL {
  const normalized = validateConnectionBaseURL(raw);
  const parsed = new URL(normalized);
  if (parsed.username || parsed.password) {
    throw new Error("Base URL must not embed credentials.");
  }
  if (BLOCKED_METADATA_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error("Refusing to query link-local metadata host.");
  }
  return parsed;
}

/**
 * Resolves the model catalog URL & parser provider for a Model Connection.
 */
export function resolveModelDiscoveryEndpoint(input: {
  presetId?: string;
  kind: ModelConnectionKind;
  baseURL: string;
  openaiBaseURL?: string;
}): DiscoveryEndpoint {
  const canonicalPreset = canonicalPresetId(input.presetId);
  const parsedBase = validateSafeDiscoveryUrl(input.baseURL);

  if (canonicalPreset === "openrouter" || isOpenRouterHost(parsedBase)) {
    // OpenRouter's /api/v1/models catalog is public — users can browse :free
    // models even before pasting an API key.
    return {
      provider: "openrouter",
      url: "https://openrouter.ai/api/v1/models",
      sendAuth: false,
    };
  }

  if (canonicalPreset === "ollama" || isOllamaHost(parsedBase)) {
    const cleanPath = parsedBase.pathname
      .replace(/\/+$/, "")
      .replace(/\/(v1|api)$/i, "");
    return {
      provider: "ollama",
      url: `${parsedBase.origin}${cleanPath}/api/tags`,
      sendAuth: false,
    };
  }

  if (input.kind === "anthropic") {
    const cleanBase = parsedBase.toString().replace(/\/+$/, "");
    const url = /\/v1$/i.test(cleanBase)
      ? `${cleanBase}/models`
      : `${cleanBase}/v1/models`;
    return {
      provider: "anthropic",
      url,
      sendAuth: true,
    };
  }

  const openAiBase = resolveConnectionOpenAiBaseURL({
    baseURL: input.baseURL,
    openaiBaseURL: input.openaiBaseURL,
  });
  validateSafeDiscoveryUrl(openAiBase);
  const url = /\/models$/i.test(openAiBase) ? openAiBase : `${openAiBase}/models`;
  return {
    provider: "openai",
    url,
    sendAuth: true,
  };
}

function safeModelId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try {
    return validateModelName(raw) ?? null;
  } catch {
    return null;
  }
}

function extractProviderPrefix(modelId: string): string | undefined {
  const slash = modelId.indexOf("/");
  if (slash > 0) return modelId.slice(0, slash);
  const lower = modelId.toLowerCase();
  if (lower.startsWith("claude")) return "anthropic";
  if (lower.startsWith("gpt") || /^o[134](?:[-.]|$)/.test(lower)) return "openai";
  if (lower.startsWith("gemini")) return "google";
  if (lower.startsWith("deepseek")) return "deepseek";
  return undefined;
}

function parseNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function formatUsdPerMillion(perToken: number): string {
  const perM = perToken * 1_000_000;
  if (perM <= 0) return "$0";
  if (perM < 0.01) return "<$0.01";
  if (perM < 1) return `$${perM.toFixed(2).replace(/0$/, "")}`;
  if (perM < 10) return `$${perM.toFixed(2).replace(/\.?0+$/, "")}`;
  return `$${Math.round(perM)}`;
}

function formatOpenRouterPrice(
  pricing: unknown,
  isFree: boolean,
): string | undefined {
  if (isFree) return "Free";
  if (!pricing || typeof pricing !== "object") return undefined;
  const record = pricing as Record<string, unknown>;
  const prompt = parseNumber(record.prompt);
  const completion = parseNumber(record.completion);
  if (prompt === undefined || completion === undefined || prompt < 0 || completion < 0) {
    return undefined;
  }
  if (prompt === 0 && completion === 0) return "Free";
  return `${formatUsdPerMillion(prompt)}/${formatUsdPerMillion(completion)} /M`;
}

export const OPENROUTER_FREE_ROUTER_MODEL: DiscoveredModel = {
  id: "openrouter/free",
  name: "OpenRouter Free Router",
  description: "Automatically routes to an available free model",
  isFree: true,
  priceLabel: "Free",
  provider: "openrouter",
};

export function parseOpenRouterModels(payload: unknown): DiscoveredModel[] {
  const list =
    payload && typeof payload === "object" && Array.isArray((payload as { data?: unknown }).data)
      ? ((payload as { data: unknown[] }).data)
      : [];

  const parsed: DiscoveredModel[] = [];
  const seen = new Set<string>();
  let freeRouterEntry: DiscoveredModel | null = null;

  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const id = safeModelId(item.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const pricing = item.pricing as Record<string, unknown> | undefined;
    const promptCost = parseNumber(pricing?.prompt);
    const completionCost = parseNumber(pricing?.completion);
    const zeroPriced =
      promptCost !== undefined &&
      completionCost !== undefined &&
      promptCost === 0 &&
      completionCost === 0;
    const isFree = id === "openrouter/free" || id.endsWith(":free") || zeroPriced;
    const rawName = typeof item.name === "string" && item.name.trim() ? item.name.trim() : id;
    const contextLength =
      parseNumber(item.context_length) ??
      parseNumber((item.top_provider as Record<string, unknown> | undefined)?.context_length);

    const model: DiscoveredModel = {
      id,
      name: rawName,
      ...(contextLength && contextLength > 0 ? { contextLength: Math.round(contextLength) } : {}),
      isFree,
      priceLabel: formatOpenRouterPrice(pricing, isFree),
      provider: extractProviderPrefix(id),
    };

    if (id === "openrouter/free") {
      freeRouterEntry = {
        ...model,
        description: "Automatically routes to an available free model",
      };
    } else {
      parsed.push(model);
    }

    if (parsed.length >= MAX_DISCOVERED_MODELS - 1) break;
  }

  return [freeRouterEntry ?? OPENROUTER_FREE_ROUTER_MODEL, ...parsed];
}

function formatByteSize(bytes: number | undefined): string | undefined {
  if (!bytes || bytes <= 0) return undefined;
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(1).replace(/\.0$/, "")} GB`;
  const mb = bytes / (1024 * 1024);
  return `${Math.round(mb)} MB`;
}

export function parseOllamaModels(payload: unknown): DiscoveredModel[] {
  const list =
    payload && typeof payload === "object" && Array.isArray((payload as { models?: unknown }).models)
      ? ((payload as { models: unknown[] }).models)
      : [];

  const parsed: DiscoveredModel[] = [];
  const seen = new Set<string>();

  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const id = safeModelId(item.name ?? item.model);
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const details =
      item.details && typeof item.details === "object"
        ? (item.details as Record<string, unknown>)
        : undefined;
    const paramSize =
      typeof details?.parameter_size === "string" ? details.parameter_size.trim() : undefined;
    const quant =
      typeof details?.quantization_level === "string"
        ? details.quantization_level.trim()
        : undefined;
    const family = typeof details?.family === "string" ? details.family.trim() : undefined;
    const sizeText = formatByteSize(parseNumber(item.size));

    const metaParts = [paramSize, quant, sizeText].filter(Boolean);
    const priceLabel = paramSize ? `Local · ${paramSize}` : "Local";

    parsed.push({
      id,
      name: id,
      ...(metaParts.length > 0 ? { description: metaParts.join(" · ") } : {}),
      isFree: true,
      isLocal: true,
      priceLabel,
      provider: family ?? "ollama",
    });

    if (parsed.length >= MAX_DISCOVERED_MODELS) break;
  }

  return parsed;
}

export function parseAnthropicModels(payload: unknown): DiscoveredModel[] {
  const list =
    payload && typeof payload === "object" && Array.isArray((payload as { data?: unknown }).data)
      ? ((payload as { data: unknown[] }).data)
      : [];

  const parsed: DiscoveredModel[] = [];
  const seen = new Set<string>();

  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const id = safeModelId(item.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const name =
      typeof item.display_name === "string" && item.display_name.trim()
        ? item.display_name.trim()
        : id;
    parsed.push({
      id,
      name,
      isFree: false,
      provider: "anthropic",
    });
    if (parsed.length >= MAX_DISCOVERED_MODELS) break;
  }

  return parsed;
}

export function parseOpenAiModels(payload: unknown): DiscoveredModel[] {
  const list =
    payload && typeof payload === "object" && Array.isArray((payload as { data?: unknown }).data)
      ? ((payload as { data: unknown[] }).data)
      : Array.isArray(payload)
        ? payload
        : [];

  const parsed: DiscoveredModel[] = [];
  const seen = new Set<string>();

  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const id = safeModelId(item.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const owner = typeof item.owned_by === "string" && item.owned_by.trim() ? item.owned_by.trim() : undefined;
    const contextLength = parseNumber(item.context_length ?? item.context_window ?? item.max_model_len);
    const isFree = id.endsWith(":free");
    parsed.push({
      id,
      name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : id,
      ...(owner && owner !== "system" ? { description: owner } : {}),
      ...(contextLength && contextLength > 0 ? { contextLength: Math.round(contextLength) } : {}),
      isFree,
      ...(isFree ? { priceLabel: "Free" } : {}),
      provider: extractProviderPrefix(id) ?? owner,
    });
    if (parsed.length >= MAX_DISCOVERED_MODELS) break;
  }

  parsed.sort((a, b) => a.id.localeCompare(b.id));
  return parsed;
}

export function parseDiscoveredModels(
  provider: ModelDiscoveryProvider,
  payload: unknown,
): DiscoveredModel[] {
  switch (provider) {
    case "openrouter":
      return parseOpenRouterModels(payload);
    case "ollama":
      return parseOllamaModels(payload);
    case "anthropic":
      return parseAnthropicModels(payload);
    case "openai":
      return parseOpenAiModels(payload);
  }
}

export function formatContextLength(tokens: number | undefined): string | undefined {
  if (!tokens || !Number.isFinite(tokens) || tokens <= 0) return undefined;
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return `${m % 1 === 0 ? m.toFixed(0) : m.toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (tokens >= 1000) {
    return `${Math.round(tokens / 1000)}k`;
  }
  return `${Math.round(tokens)}`;
}

export function countFreeModels(models: readonly DiscoveredModel[]): number {
  let count = 0;
  for (const m of models) if (m.isFree) count += 1;
  return count;
}

/** True when a catalog has BOTH free and non-free models (e.g. OpenRouter), so a "Free only" toggle is useful. */
export function hasFreeFilterChoice(models: readonly DiscoveredModel[]): boolean {
  let hasFree = false;
  let hasPaid = false;
  for (const m of models) {
    if (m.isFree) hasFree = true;
    else hasPaid = true;
    if (hasFree && hasPaid) return true;
  }
  return false;
}

/**
 * Multi-token case-insensitive search + optional `:free` filter across discovered models.
 */
export function filterDiscoveredModels(
  models: readonly DiscoveredModel[],
  options: { query?: string; freeOnly?: boolean },
): DiscoveredModel[] {
  const tokens = (options.query ?? "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const freeOnly = Boolean(options.freeOnly);

  return models.filter((m) => {
    if (freeOnly && !m.isFree) return false;
    if (tokens.length === 0) return true;
    const haystack = `${m.id} ${m.name} ${m.provider ?? ""} ${m.description ?? ""}`.toLowerCase();
    return tokens.every((tok) => haystack.includes(tok));
  });
}

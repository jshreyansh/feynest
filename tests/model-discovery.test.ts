import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  OPENROUTER_FREE_ROUTER_MODEL,
  countFreeModels,
  filterDiscoveredModels,
  formatContextLength,
  hasFreeFilterChoice,
  parseAnthropicModels,
  parseOllamaModels,
  parseOpenAiModels,
  parseOpenRouterModels,
  resolveModelDiscoveryEndpoint,
} from "../shared/model-discovery.ts";
import { HarnessProfileStore, type SecretCipher } from "../electron/harness-profiles.ts";
import { ModelDiscoveryService } from "../electron/model-discovery.ts";
import { buildConnectionComposerModels } from "../src/toolbar/chat/composerSettingsModel.ts";

function fakeCipher(): SecretCipher {
  return {
    isAvailable: () => true,
    encrypt: (plaintext) => Buffer.from(`enc:${plaintext}`, "utf8").toString("base64"),
    decrypt: (blob) => Buffer.from(blob, "base64").toString("utf8").slice(4),
  };
}

function makeTempVault(): { store: HarnessProfileStore; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-discovery-"));
  const file = path.join(dir, "harness-profiles.json");
  return {
    store: new HarnessProfileStore(file, fakeCipher()),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

test("resolveModelDiscoveryEndpoint resolves OpenRouter, Ollama, Anthropic, and OpenAI endpoints and rejects unsafe URLs", () => {
  const openrouter = resolveModelDiscoveryEndpoint({
    presetId: "openrouter",
    kind: "multi",
    baseURL: "https://openrouter.ai/api",
    openaiBaseURL: "https://openrouter.ai/api/v1",
  });
  assert.deepEqual(openrouter, {
    provider: "openrouter",
    url: "https://openrouter.ai/api/v1/models",
    sendAuth: false,
  });

  const ollama = resolveModelDiscoveryEndpoint({
    presetId: "ollama",
    kind: "multi",
    baseURL: "http://localhost:11434/v1",
  });
  assert.deepEqual(ollama, {
    provider: "ollama",
    url: "http://localhost:11434/api/tags",
    sendAuth: false,
  });

  const anthropic = resolveModelDiscoveryEndpoint({
    presetId: "anthropic",
    kind: "anthropic",
    baseURL: "https://api.anthropic.com",
  });
  assert.deepEqual(anthropic, {
    provider: "anthropic",
    url: "https://api.anthropic.com/v1/models",
    sendAuth: true,
  });

  const openai = resolveModelDiscoveryEndpoint({
    presetId: "deepseek",
    kind: "openai",
    baseURL: "https://api.deepseek.com/v1",
  });
  assert.deepEqual(openai, {
    provider: "openai",
    url: "https://api.deepseek.com/v1/models",
    sendAuth: true,
  });

  assert.throws(
    () =>
      resolveModelDiscoveryEndpoint({
        kind: "openai",
        baseURL: "https://user:pass@example.com/v1",
      }),
    /credentials/i,
  );
  assert.throws(
    () =>
      resolveModelDiscoveryEndpoint({
        kind: "openai",
        baseURL: "http://169.254.169.254/latest",
      }),
    /metadata/i,
  );
  assert.throws(
    () =>
      resolveModelDiscoveryEndpoint({
        kind: "openai",
        baseURL: "file:///etc/passwd",
      }),
    /http/i,
  );
});

test("parseOpenRouterModels identifies :free and zero-priced models, formats pricing, and pins openrouter/free", () => {
  const models = parseOpenRouterModels({
    data: [
      {
        id: "anthropic/claude-sonnet-4",
        name: "Anthropic: Claude Sonnet 4",
        context_length: 200000,
        pricing: { prompt: "0.000003", completion: "0.000015" },
      },
      {
        id: "qwen/qwen3-coder:free",
        name: "Qwen: Qwen3 Coder (free)",
        context_length: 262144,
        pricing: { prompt: "0", completion: "0" },
      },
      {
        id: "meta-llama/llama-3.3-70b-instruct:free",
        name: "Meta: Llama 3.3 70B (free)",
        context_length: 131072,
      },
      {
        id: "bad\nmodel\0id",
        name: "Invalid",
      },
    ],
  });

  assert.equal(models[0].id, OPENROUTER_FREE_ROUTER_MODEL.id);
  assert.equal(models[0].isFree, true);
  assert.equal(models.length, 4);

  const claude = models.find((m) => m.id === "anthropic/claude-sonnet-4");
  assert.ok(claude);
  assert.equal(claude.isFree, false);
  assert.equal(claude.priceLabel, "$3/$15 /M");
  assert.equal(formatContextLength(claude.contextLength), "200k");

  const qwen = models.find((m) => m.id === "qwen/qwen3-coder:free");
  assert.ok(qwen);
  assert.equal(qwen.isFree, true);
  assert.equal(qwen.priceLabel, "Free");

  assert.equal(hasFreeFilterChoice(models), true);
  assert.equal(countFreeModels(models), 3);

  const freeQwen = filterDiscoveredModels(models, { query: "qwen coder", freeOnly: true });
  assert.deepEqual(
    freeQwen.map((m) => m.id),
    ["qwen/qwen3-coder:free"],
  );
});

test("parseOllamaModels, parseAnthropicModels, and parseOpenAiModels normalize catalogs cleanly", () => {
  const ollama = parseOllamaModels({
    models: [
      {
        name: "qwen3-coder:latest",
        size: 5 * 1024 * 1024 * 1024,
        details: { parameter_size: "7B", quantization_level: "Q4_K_M", family: "qwen3" },
      },
    ],
  });
  assert.equal(ollama.length, 1);
  assert.equal(ollama[0].id, "qwen3-coder:latest");
  assert.equal(ollama[0].isFree, true);
  assert.equal(ollama[0].isLocal, true);
  assert.equal(ollama[0].priceLabel, "Local · 7B");
  assert.equal(ollama[0].description, "7B · Q4_K_M · 5 GB");
  assert.equal(hasFreeFilterChoice(ollama), false);

  const anthropic = parseAnthropicModels({
    data: [{ id: "claude-sonnet-4-20250514", display_name: "Claude Sonnet 4" }],
  });
  assert.equal(anthropic[0].name, "Claude Sonnet 4");
  assert.equal(anthropic[0].provider, "anthropic");

  const openai = parseOpenAiModels({
    data: [
      { id: "gpt-4.1", owned_by: "openai", context_length: 1000000 },
      { id: "deepseek-chat", owned_by: "deepseek" },
    ],
  });
  assert.deepEqual(
    openai.map((m) => m.id),
    ["deepseek-chat", "gpt-4.1"],
  );
  assert.equal(formatContextLength(openai[1].contextLength), "1M");
});

test("buildConnectionComposerModels pins active custom model at top and formats discovered rows", () => {
  const discovered = parseOpenRouterModels({
    data: [
      {
        id: "qwen/qwen3-coder:free",
        name: "Qwen3 Coder",
        context_length: 262144,
        pricing: { prompt: "0", completion: "0" },
      },
    ],
  });
  const items = buildConnectionComposerModels("custom/my-model:free", discovered);
  assert.equal(items[0].id, "custom/my-model:free");
  assert.equal(items[0].isFree, true);
  assert.equal(items[1].id, "openrouter/free");
  assert.equal(items[2].id, "qwen/qwen3-coder:free");
  assert.equal(items[2].contextLabel, "262k");
});

test("ModelDiscoveryService caches responses, sends main-process decrypted auth, and scrubs secrets from errors", async () => {
  const { store, cleanup } = makeTempVault();
  try {
    const conn = store.saveConnection({
      name: "My OpenAI Gateway",
      presetId: "openai",
      kind: "openai",
      authMode: "api-key",
      baseURL: "https://api.example.test/v1",
      apiKey: "sk-super-secret-token-9999",
    });

    let calls = 0;
    let seenAuthHeader: string | null = null;
    const fakeFetch: typeof fetch = async (_url, init) => {
      calls += 1;
      const headers = init?.headers as Record<string, string> | undefined;
      seenAuthHeader = headers?.Authorization ?? null;
      return new Response(
        JSON.stringify({ data: [{ id: "gpt-5", owned_by: "openai" }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    let clock = 1_000_000;
    const service = new ModelDiscoveryService(fakeFetch, () => clock);

    const first = await service.discover({ connectionId: conn.id }, store);
    assert.equal(first.ok, true);
    if (first.ok) {
      assert.equal(first.fromCache, false);
      assert.equal(first.models.length, 1);
      assert.equal(first.models[0].id, "gpt-5");
    }
    assert.equal(seenAuthHeader, "Bearer sk-super-secret-token-9999");
    assert.equal(calls, 1);

    // Cached second call
    clock += 5_000;
    const second = await service.discover({ connectionId: conn.id }, store);
    assert.equal(second.ok, true);
    if (second.ok) assert.equal(second.fromCache, true);
    assert.equal(calls, 1);

    // Force refresh bypasses cache
    const refreshed = await service.discover({ connectionId: conn.id, forceRefresh: true }, store);
    assert.equal(refreshed.ok, true);
    if (refreshed.ok) assert.equal(refreshed.fromCache, false);
    assert.equal(calls, 2);

    // Secret scrubbing on unexpected error
    const failingService = new ModelDiscoveryService(async () => {
      throw new Error("Upstream failed with token sk-super-secret-token-9999");
    });
    const failed = await failingService.discover({ connectionId: conn.id }, store);
    assert.equal(failed.ok, false);
    if (!failed.ok) {
      assert.ok(!failed.error.includes("sk-super-secret-token-9999"));
      assert.ok(failed.error.includes("[redacted]"));
    }

    // Friendly Ollama connection refused error
    const ollamaOffline = new ModelDiscoveryService(async () => {
      const err = new Error("fetch failed");
      (err as Error & { cause?: Error }).cause = new Error("connect ECONNREFUSED 127.0.0.1:11434");
      throw err;
    });
    const ollamaRes = await ollamaOffline.discover(
      { presetId: "ollama", kind: "multi", authMode: "none", baseURL: "http://localhost:11434" },
      store,
    );
    assert.equal(ollamaRes.ok, false);
    if (!ollamaRes.ok) {
      assert.match(ollamaRes.error, /Ollama/i);
    }
  } finally {
    cleanup();
  }
});

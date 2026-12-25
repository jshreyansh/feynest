import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { ChatModeOption, ChatModelOption } from "../shared/chat-events";
import {
  defaultCapabilitiesFor,
  type AgentCapabilitySnapshot,
} from "../shared/agent-capabilities";

const BUILTIN_KEYS = ["claude", "codex", "antigravity", "opencode"] as const;

function sanitizeModels(models: unknown): ChatModelOption[] {
  if (!Array.isArray(models)) return [];
  const out: ChatModelOption[] = [];
  for (const item of models) {
    if (!item || typeof item !== "object") continue;
    const m = item as Record<string, unknown>;
    if (typeof m.id !== "string" || !m.id.trim() || typeof m.label !== "string" || !m.label.trim()) continue;
    out.push({
      id: m.id,
      label: m.label,
      ...(typeof m.short === "string" && m.short.trim() ? { short: m.short } : {}),
      ...(typeof m.description === "string" && m.description.trim() ? { description: m.description } : {}),
      efforts: Array.isArray(m.efforts) ? m.efforts.filter((e): e is string => typeof e === "string" && e.trim().length > 0) : [],
      ...(typeof m.defaultEffort === "string" && m.defaultEffort.trim() ? { defaultEffort: m.defaultEffort } : {}),
      ...(m.isDefault === true ? { isDefault: true } : {}),
    });
  }
  return out;
}

function sanitizeModes(modes: unknown): ChatModeOption[] {
  if (!Array.isArray(modes)) return [];
  const out: ChatModeOption[] = [];
  for (const item of modes) {
    if (!item || typeof item !== "object") continue;
    const m = item as Record<string, unknown>;
    if (typeof m.id !== "string" || !m.id.trim() || typeof m.label !== "string" || !m.label.trim()) continue;
    out.push({
      id: m.id,
      label: m.label,
      ...(typeof m.short === "string" && m.short.trim() ? { short: m.short } : {}),
      ...(typeof m.description === "string" && m.description.trim() ? { description: m.description } : {}),
    });
  }
  return out;
}

/**
 * Durable cache of the latest live model/effort/mode capabilities advertised by
 * each installed CLI or ACP server. Keeps Launch forms and non-app-server Cloud
 * drivers (such as Codex Cloud) synced with the user's real local catalog.
 */
export class AgentCapabilitiesCache {
  private entries = new Map<string, AgentCapabilitySnapshot>();
  private listeners = new Set<(snapshot: AgentCapabilitySnapshot) => void>();

  constructor(private readonly file: string) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      if (raw?.version !== 1 || !raw.agents || typeof raw.agents !== "object") return;
      for (const [key, value] of Object.entries(raw.agents as Record<string, unknown>)) {
        if (!value || typeof value !== "object") continue;
        const entry = value as Record<string, unknown>;
        const models = sanitizeModels(entry.models);
        const modes = sanitizeModes(entry.modes);
        if (models.length === 0 && modes.length === 0) continue;
        this.entries.set(key, {
          agentKey: key,
          models,
          modes,
          source: "live",
          updatedAt: typeof entry.updatedAt === "number" && Number.isFinite(entry.updatedAt) ? entry.updatedAt : null,
        });
      }
    } catch {
      // Missing or unreadable cache falls back cleanly to defaults.
    }
  }

  onChange(listener: (snapshot: AgentCapabilitySnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get(agentKey: string): AgentCapabilitySnapshot {
    const cached = this.entries.get(agentKey);
    return cached ? structuredClone(cached) : defaultCapabilitiesFor(agentKey);
  }

  list(): Record<string, AgentCapabilitySnapshot> {
    const keys = new Set<string>([...BUILTIN_KEYS, ...this.entries.keys()]);
    const out: Record<string, AgentCapabilitySnapshot> = {};
    for (const key of keys) out[key] = this.get(key);
    return out;
  }

  record(agentKey: string, models: readonly ChatModelOption[], modes: readonly ChatModeOption[]): AgentCapabilitySnapshot | null {
    const cleanModels = sanitizeModels(models);
    const cleanModes = sanitizeModes(modes);
    if (cleanModels.length === 0 && cleanModes.length === 0) return null;
    const prev = this.entries.get(agentKey);
    const snapshot: AgentCapabilitySnapshot = {
      agentKey,
      // Keep previously discovered modes/models if a restricted surface (like Cloud) only reports one half.
      models: cleanModels.length > 0 ? cleanModels : (prev?.models ?? []),
      modes: cleanModes.length > 0 ? cleanModes : (prev?.modes ?? []),
      source: "live",
      updatedAt: Date.now(),
    };
    this.entries.set(agentKey, snapshot);
    this.persist();
    for (const listener of this.listeners) listener(structuredClone(snapshot));
    return structuredClone(snapshot);
  }

  private persist(): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      const temp = `${this.file}.${randomUUID()}.tmp`;
      try {
        const agents = Object.fromEntries(this.entries.entries());
        fs.writeFileSync(temp, JSON.stringify({ version: 1, agents }), { mode: 0o600, flag: "wx" });
        fs.renameSync(temp, this.file);
      } finally {
        if (fs.existsSync(temp)) fs.unlinkSync(temp);
      }
    } catch {
      // Non-fatal: in-memory cache stays valid.
    }
  }
}

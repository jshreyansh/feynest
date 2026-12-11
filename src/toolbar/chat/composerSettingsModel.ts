import type { ChatModeOption, ChatModelOption } from "../../../shared/chat-events";
import type { ChatTranscript } from "../../../shared/chat-transcript";
import { formatContextLength, type DiscoveredModel } from "../../../shared/model-discovery";

/**
 * What the composer's model, effort and mode chips show: the agent's
 * offer, and the choice in use (its default when nothing's picked). Pure.
 */
export interface SettingsView {
  models: ChatModelOption[];
  model: ChatModelOption | null;
  efforts: string[];
  effort: string | null;
  modes: ChatModeOption[];
  mode: ChatModeOption | null;
  /** The mode the agent is still working in, when the one picked applies only from its next turn. */
  stillIn: ChatModeOption | null;
}

export function settingsView(t: Pick<ChatTranscript, "capabilities" | "settings">): SettingsView | null {
  if (!t.capabilities) return null;
  const { models, modes } = t.capabilities;
  const customModel: ChatModelOption | null =
    t.settings.model && !models.some((m) => m.id === t.settings.model)
      ? { id: t.settings.model, label: t.settings.model, short: t.settings.model, efforts: [] }
      : null;
  const effectiveModels = customModel ? [customModel, ...models] : models;
  const model = effectiveModels.find((m) => m.id === t.settings.model) ?? effectiveModels.find((m) => m.isDefault) ?? null;
  const efforts = model?.efforts ?? [];
  const effort = t.settings.effort && efforts.includes(t.settings.effort) ? t.settings.effort : (model?.defaultEffort ?? null);
  const mode = modes.find((m) => m.id === t.settings.mode) ?? null;
  const applied = t.settings.appliedMode;
  const stillIn = applied && mode && applied !== mode.id ? (modes.find((m) => m.id === applied) ?? null) : null;
  return { models: effectiveModels, model, efforts, effort, modes, mode, stillIn };
}

/** Whether an approval card can offer Auto: the agent has an Auto mode and the chat isn't in it. */
export function canSwitchToAuto(t: Pick<ChatTranscript, "capabilities" | "settings">): boolean {
  return !!t.capabilities?.modes.some((m) => m.id === "auto") && t.settings.mode !== "auto";
}

type EffortDict = {
  chat_effort_low: string;
  chat_effort_medium: string;
  chat_effort_high: string;
  chat_effort_xhigh: string;
  chat_effort_max: string;
  chat_effort_minimal: string;
  chat_effort_none: string;
};

export function effortLabel(effort: string, t: EffortDict): string {
  const known: Record<string, string> = {
    none: t.chat_effort_none,
    minimal: t.chat_effort_minimal,
    low: t.chat_effort_low,
    medium: t.chat_effort_medium,
    high: t.chat_effort_high,
    xhigh: t.chat_effort_xhigh,
    max: t.chat_effort_max,
  };
  return known[effort] ?? effort;
}

/** The settings menus' width, when there is room for it. */
export const MENU_WIDTH = 250;
/** Wider width for searchable live-discovered model catalogs. */
export const DISCOVERY_MENU_WIDTH = 304;

export interface ComposerDiscoveredModelItem {
  id: string;
  label: string;
  description?: string;
  isFree: boolean;
  priceLabel?: string;
  contextLabel?: string;
}

/**
 * Merges live-discovered connection models for a chat composer model menu.
 * Replaces built-in subscription models (which don't apply to OpenRouter/Ollama)
 * while keeping the currently active model selectable at the top if custom.
 */
export function buildConnectionComposerModels(
  currentModelId: string | null,
  discovered: readonly DiscoveredModel[],
): ComposerDiscoveredModelItem[] {
  const items: ComposerDiscoveredModelItem[] = [];
  const seen = new Set<string>();
  const activeId = currentModelId?.trim() || null;

  if (activeId && !discovered.some((m) => m.id === activeId)) {
    seen.add(activeId);
    items.push({
      id: activeId,
      label: activeId,
      isFree: activeId === "openrouter/free" || activeId.endsWith(":free"),
      ...(activeId === "openrouter/free" || activeId.endsWith(":free")
        ? { priceLabel: "Free" }
        : {}),
    });
  }

  for (const m of discovered) {
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    items.push({
      id: m.id,
      label: m.name,
      description: m.name !== m.id ? m.id : m.description,
      isFree: m.isFree,
      priceLabel: m.priceLabel,
      contextLabel: formatContextLength(m.contextLength),
    });
  }

  return items;
}

/**
 * The menu's left edge (from the chip's) and width: it opens from the chip
 * and slides left as far as it must to end inside the bounds, narrowing
 * only when the bounds are narrower than the menu.
 */
export function menuPlace(
  chipLeft: number,
  bounds: { left: number; right: number },
  preferredWidth: number = MENU_WIDTH,
): { left: number; width: number } {
  const width = Math.min(preferredWidth, Math.max(0, bounds.right - bounds.left));
  const start = Math.max(bounds.left, Math.min(chipLeft, bounds.right - width));
  return { left: start - chipLeft, width };
}

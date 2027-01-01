import { FALLBACK_DISABLED } from "../../../shared/chat-failure";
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

/** Each chat's mode before Plan first was turned on, for turning it off again. */
const beforePlan = new Map<string, string>();

/**
 * Plan first: the chat's own Plan mode, one click away. It holds no state of
 * its own, so it always says what the mode chip says. Null when the agent has
 * no Plan mode. `next` is the mode a click picks.
 */
export function planFirst(chatId: string, modes: readonly { id: string }[], mode: string | null): { on: boolean; next: string } | null {
  if (!modes.some((m) => m.id === "plan")) return null;
  if (mode !== "plan") {
    if (mode) beforePlan.set(chatId, mode);
    return { on: false, next: "plan" };
  }
  const before = beforePlan.get(chatId);
  const back = modes.find((m) => m.id === before) ?? modes.find((m) => m.id === "default") ?? modes.find((m) => m.id !== "plan" && !modeIsFullAccess(m.id));
  return back ? { on: true, next: back.id } : null;
}

/** Whether an approval card can offer Auto: the agent has an Auto mode and the chat isn't in it. */
export function canSwitchToAuto(t: Pick<ChatTranscript, "capabilities" | "settings">): boolean {
  return !!t.capabilities?.modes.some((m) => m.id === "auto") && t.settings.mode !== "auto";
}

export type EffortDict = {
  chat_effort_low: string;
  chat_effort_medium: string;
  chat_effort_high: string;
  chat_effort_xhigh: string;
  chat_effort_max: string;
  chat_effort_minimal: string;
  chat_effort_none: string;
};

function fallbackEffortLabel(effort: string): string {
  const trimmed = effort.trim();
  if (!trimmed) return effort;
  if (trimmed === trimmed.toLowerCase()) {
    return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
  }
  return trimmed;
}

export function effortLabel(effort: string, t: EffortDict): string {
  const known: Record<string, string> = {
    none: t.chat_effort_none,
    minimal: t.chat_effort_minimal,
    low: t.chat_effort_low,
    medium: t.chat_effort_medium,
    high: t.chat_effort_high,
    xhigh: t.chat_effort_xhigh,
    max: t.chat_effort_max,
    ultra: "Ultra",
  };
  return known[effort] ?? fallbackEffortLabel(effort);
}

/** Compact stop label for the stepped Thinking track and merged Model · Effort chip. */
export function effortShortLabel(effort: string, t: EffortDict): string {
  if (t.chat_effort_medium === "Medium") {
    const compact: Record<string, string> = {
      none: "Off",
      minimal: "Min",
      low: "Low",
      medium: "Med",
      high: "High",
      xhigh: "XHigh",
      max: "Max",
      ultra: "Ultra",
    };
    if (compact[effort]) return compact[effort];
  }
  return effortLabel(effort, t);
}

/** Whether the active model exposes any thinking/effort levels (false for e.g. Claude Haiku). */
export function hasThinkingLevels(efforts: readonly string[]): boolean {
  return efforts.length > 0;
}

/**
 * Selects the cleanest stepped-track presentation for `view.efforts`:
 * - `hidden`: 0 levels (e.g. Claude Haiku)
 * - `pills`: 1–4 levels (segmented pill stops: Low | Med | High | Max)
 * - `steps`: 5–7+ levels (stepped dot track so labels never squeeze/wrap)
 */
export function thinkingTrackLayout(efforts: readonly string[]): "hidden" | "pills" | "steps" {
  if (efforts.length === 0) return "hidden";
  return efforts.length <= 4 ? "pills" : "steps";
}

export interface MergedModelChipView {
  modelLabel: string;
  /** Compact effort word for `Model · Effort` at 420px+, or null when the model has no efforts. */
  effortShort: string | null;
  /** Full effort label for screen readers and tooltips, or null when none. */
  effortFull: string | null;
  ariaLabel: string;
}

/** Formats the merged Model + Thinking chip copy cleanly across narrow (<420px) and wide (420px+) layouts. */
export function formatMergedModelChip(
  view: Pick<SettingsView, "model" | "efforts" | "effort">,
  fallbackTitle: string,
  t: EffortDict,
): MergedModelChipView {
  const modelLabel = view.model ? (view.model.short ?? view.model.label) : fallbackTitle;
  const activeEffort = view.efforts.length > 0 && view.effort && view.efforts.includes(view.effort) ? view.effort : null;
  const effortShort = activeEffort ? effortShortLabel(activeEffort, t) : null;
  const effortFull = activeEffort ? effortLabel(activeEffort, t) : null;
  const ariaLabel = effortFull ? `${fallbackTitle}: ${modelLabel}, ${effortFull}` : `${fallbackTitle}: ${modelLabel}`;
  return { modelLabel, effortShort, effortFull, ariaLabel };
}

/** Short summary shown on the `"If unavailable ›"` drill-in row inside the Model popover. */
export function fallbackSummary(
  fallbackModel: string | null,
  models: readonly ChatModelOption[],
  labels: { auto: string; never: string },
): string {
  if (fallbackModel === null) return labels.auto;
  if (fallbackModel === FALLBACK_DISABLED) return labels.never;
  const matched = models.find((m) => m.id === fallbackModel);
  return matched ? (matched.short ?? matched.label) : fallbackModel;
}

/** Modes that allow the agent to act without asking: keep the open-lock icon subtly tinted `--status-err-ink`. */
export function modeIsFullAccess(mode: string | null): boolean {
  return mode === "full-access" || mode === "bypassPermissions";
}

/** The settings menus' width, when there is room for it. */
export const MENU_WIDTH = 284;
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

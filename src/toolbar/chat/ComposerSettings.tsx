import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { Check, ChevronLeft, ChevronRight, Cpu, RefreshCw, Search } from "lucide-react";
import { useT } from "../../i18n/useT";
import type { ChatTranscript } from "../../../shared/chat-transcript";
import {
  countFreeModels,
  filterDiscoveredModels,
  hasFreeFilterChoice,
} from "../../../shared/model-discovery";
import { configureChat } from "../../actions/managerChatMode";
import claudeModelIcon from "../../assets/model-icons/claude.png";
import openaiModelIcon from "../../assets/model-icons/openai.png";
import { useDismissLayer } from "../../components/ui/dismissStack";
import { useCustomAgentsStore } from "../../stores/customAgentsStore";
import { useHarnessProfilesStore } from "../../stores/harnessProfilesStore";
import { useProjectStore } from "../../stores/projectStore";
import { AGENT_ICON } from "../agentIcons";
import { FallbackModelPicker } from "./RecoveryControls";
import {
  DISCOVERY_MENU_WIDTH,
  MENU_WIDTH,
  buildConnectionComposerModels,
  effortLabel,
  effortShortLabel,
  fallbackSummary,
  formatMergedModelChip,
  hasThinkingLevels,
  menuPlace,
  modeIsFullAccess,
  planFirst,
  settingsView,
  thinkingTrackLayout,
} from "./composerSettingsModel";
import "./composerBar.css";

/**
 * The permission mode and merged model + thinking chip under the message box.
 * Each agent reports the models, thinking/effort levels, and modes it accepts;
 * changes apply from the next step (Claude switches immediately, Codex from
 * the next turn).
 *
 * Narrow widths (<420px) show `Model` and icon-only permissions; wide widths
 * reveal `Model · Effort` at 420px+ and the permission label (`Full access`)
 * at 520px+.
 */

type Item = { id: string; label: string; description?: string };

/**
 * Whose models the chip picks from: Claude's for Claude Code, ChatGPT's for
 * Codex, OpenCode's own mark for OpenCode, Antigravity's mark for Antigravity.
 */
const MODEL_ICON: Record<string, string> = {
  claude: claudeModelIcon,
  codex: openaiModelIcon,
  opencode: AGENT_ICON.opencode,
  antigravity: AGENT_ICON.antigravity,
};

/** Resolves the model's vendor mark when a multi-model harness runs another maker's model (T-95). */
function modelIconSrc(agent?: string, modelId?: string | null, customIconUrl?: string | null): string | undefined {
  const id = (modelId ?? "").toLowerCase();
  if (id.includes("claude")) return claudeModelIcon;
  if (id.includes("gpt") || /\bo[134](?:[-.]|$)/.test(id)) return openaiModelIcon;
  if (id.includes("gemini")) return AGENT_ICON.antigravity;
  if (agent && MODEL_ICON[agent]) return MODEL_ICON[agent];
  return customIconUrl || undefined;
}

function ModelIcon({
  agent,
  modelId,
  customIconUrl,
}: {
  agent?: string;
  modelId?: string | null;
  customIconUrl?: string | null;
}) {
  const src = modelIconSrc(agent, modelId, customIconUrl);
  if (src) {
    return (
      <img
        src={src}
        alt=""
        width={14}
        height={14}
        className="tc-cbar-prov-icon"
        draggable={false}
        aria-hidden="true"
      />
    );
  }
  return <Cpu size={14} strokeWidth={1.75} className="shrink-0" aria-hidden="true" />;
}

function ModeIcon({ mode }: { mode: string | null }) {
  const common = {
    width: 14,
    height: 14,
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.5,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (mode) {
    case "plan":
      return (
        <svg {...common}>
          <path d="M5.5 4h7.5M5.5 8h7.5M5.5 12h7.5M2.5 4h.5M2.5 8h.5M2.5 12h.5" />
        </svg>
      );
    case "acceptEdits":
    case "accept-edits":
      return (
        <svg {...common}>
          <path d="M3 13h3l7-7-3-3-7 7z" />
        </svg>
      );
    case "auto":
      return (
        <svg {...common}>
          <path d="M9 1.75L3.5 9h4l-1 5.25L12.5 7h-4z" />
        </svg>
      );
    case "read-only":
      return (
        <svg {...common}>
          <path d="M1.75 8S4 3.75 8 3.75 14.25 8 14.25 8 12 12.25 8 12.25 1.75 8 1.75 8z" />
          <circle cx="8" cy="8" r="1.75" />
        </svg>
      );
    case "full-access":
    case "bypassPermissions":
      return (
        <svg {...common}>
          <rect x="3" y="7.25" width="10" height="6.75" rx="1.5" />
          <path d="M5.5 7.25V5a2.5 2.5 0 014.8-1" />
        </svg>
      );
    default:
      return (
        <svg {...common}>
          <path d="M8 1.75l5.25 2v4c0 3.25-2.25 5.5-5.25 6.5-3-1-5.25-3.25-5.25-6.5v-4z" />
        </svg>
      );
  }
}

/**
 * Only a mode that lets the agent act without asking (`full-access` or
 * `bypassPermissions`) tints its open-lock icon `--status-err-ink` (A2 guardrail).
 */
export function modeWarns(mode: string | null): boolean {
  return modeIsFullAccess(mode);
}

function ModeChip({
  icon,
  label,
  title,
  items,
  selected,
  warn,
  badgeDot,
  onPick,
}: {
  icon: ReactNode;
  label: string;
  title: string;
  items: Item[];
  selected: string | null;
  warn: boolean;
  badgeDot: boolean;
  onPick: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState({ left: 0, width: MENU_WIDTH });
  const wrapRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useDismissLayer({
    open,
    onDismiss: () => setOpen(false),
    containerRef: menuRef,
    triggerRef,
    dismissOnOutsideClick: true,
    dismissOnEscape: true,
  });

  return (
    <span ref={wrapRef} className="relative inline-flex shrink-0">
      <button
        ref={triggerRef}
        type="button"
        className={`tc-cbar-chip shrink-0 ${warn ? "tc-cbar-chip--warn" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${title}: ${label}`}
        title={`${title}: ${label}`}
        onClick={() => {
          const chip = wrapRef.current?.getBoundingClientRect();
          const box = wrapRef.current?.closest("[data-composer-box]")?.getBoundingClientRect();
          if (chip) {
            setPlace(
              menuPlace(
                chip.left,
                box ? { left: box.left, right: box.right } : { left: 8, right: window.innerWidth - 8 },
              ),
            );
          }
          setOpen((v) => !v);
        }}
      >
        <span className="tc-cbar-chip-icon flex shrink-0 items-center">{icon}</span>
        {/* Full access & mode labels appear at 520px+ container width, icon-only below. */}
        <span className="whitespace-nowrap @max-[519px]:hidden">{label}</span>
        {badgeDot && (
          <span
            aria-hidden="true"
            className="hidden h-1.5 w-1.5 shrink-0 rounded-full @max-[559px]:inline-block"
            style={{ background: "var(--text-secondary)" }}
          />
        )}
      </button>

      {open && (
        <div
          ref={menuRef}
          role="menu"
          aria-label={title}
          className="tc-menu-pop tc-cbar-pop"
          style={{ left: place.left, width: place.width, maxWidth: "none" }}
        >
          <div className="tc-cbar-pop-title">{title}</div>
          <div className="tc-cbar-pop-list">
            {items.map((item) => {
              const itemWarns = modeWarns(item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={item.id === selected}
                  className="tc-menu-option !items-start"
                  onClick={() => {
                    setOpen(false);
                    onPick(item.id);
                  }}
                >
                  <span
                    className="mt-[2px] flex shrink-0 items-center"
                    style={{ color: itemWarns ? "var(--status-err-ink)" : "var(--text-secondary)" }}
                  >
                    <ModeIcon mode={item.id} />
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                    <span
                      className="w-full text-[length:var(--text-base)] leading-[1.35] [overflow-wrap:anywhere]"
                      style={{ color: itemWarns ? "var(--status-err-ink)" : "var(--text-primary)" }}
                    >
                      {item.label}
                    </span>
                    {item.description && (
                      <span className="tc-menu-option-detail w-full [overflow-wrap:anywhere]">{item.description}</span>
                    )}
                  </span>
                  <Check size={14} strokeWidth={1.75} aria-hidden="true" className="tc-menu-check mt-0.5" />
                </button>
              );
            })}
          </div>
        </div>
      )}
    </span>
  );
}

/**
 * Dynamic stepped Thinking / Effort track (supports 3–7 levels).
 * Cleanly returns null when `efforts.length === 0` (e.g. Claude Haiku).
 */
function ThinkingTrack({
  efforts,
  effort,
  onPick,
}: {
  efforts: readonly string[];
  effort: string | null;
  onPick: (effort: string) => void;
}) {
  const t = useT();
  const groupRef = useRef<HTMLDivElement>(null);
  const layout = thinkingTrackLayout(efforts);
  if (layout === "hidden") return null;

  const activeIdx = effort ? efforts.indexOf(effort) : -1;
  const currentLabel = effort ? effortLabel(effort, t) : t.chat_effort_default_short;

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (efforts.length === 0) return;
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      nextIdx = activeIdx < 0 ? 0 : (activeIdx + 1) % efforts.length;
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      nextIdx = activeIdx < 0 ? efforts.length - 1 : (activeIdx - 1 + efforts.length) % efforts.length;
    } else if (e.key === "Home") {
      nextIdx = 0;
    } else if (e.key === "End") {
      nextIdx = efforts.length - 1;
    }
    if (nextIdx === null) return;
    e.preventDefault();
    const target = efforts[nextIdx];
    onPick(target);
    requestAnimationFrame(() => {
      groupRef.current
        ?.querySelector<HTMLButtonElement>(`[data-effort-stop="${CSS.escape(target)}"]`)
        ?.focus();
    });
  };

  if (layout === "pills") {
    return (
      <div className="tc-thinking-box" data-thinking-track="pills">
        <div className="tc-thinking-head">
          <span className="tc-thinking-title">{t.chat_settings_effort}</span>
          <span className="tc-thinking-current">{currentLabel}</span>
        </div>
        <div
          ref={groupRef}
          role="radiogroup"
          aria-label={t.chat_settings_effort}
          className="tc-thinking-pills"
          onKeyDown={onKeyDown}
        >
          {efforts.map((level) => {
            const active = level === effort;
            const full = effortLabel(level, t);
            return (
              <button
                key={level}
                type="button"
                role="radio"
                aria-checked={active}
                data-effort-stop={level}
                tabIndex={active || (activeIdx < 0 && level === efforts[0]) ? 0 : -1}
                className="tc-thinking-pill"
                title={full}
                onClick={() => onPick(level)}
              >
                {effortShortLabel(level, t)}
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  // 5–7 effort stops: clean horizontal dot track with endpoints so labels never crowd.
  const fillRatio =
    activeIdx >= 0 && efforts.length > 1 ? activeIdx / (efforts.length - 1) : 0;

  return (
    <div className="tc-thinking-box" data-thinking-track="steps">
      <div className="tc-thinking-head">
        <span className="tc-thinking-title">{t.chat_settings_effort}</span>
        <span className="tc-thinking-current">{currentLabel}</span>
      </div>
      <div
        ref={groupRef}
        role="radiogroup"
        aria-label={t.chat_settings_effort}
        className="tc-thinking-steps"
        onKeyDown={onKeyDown}
      >
        <span
          className="tc-thinking-steps-fill"
          style={{ width: `calc((100% - 20px) * ${fillRatio})` }}
          aria-hidden="true"
        />
        {efforts.map((level, idx) => {
          const active = level === effort;
          const full = effortLabel(level, t);
          return (
            <button
              key={level}
              type="button"
              role="radio"
              aria-checked={active}
              aria-label={full}
              title={full}
              data-effort-stop={level}
              data-passed={activeIdx >= 0 && idx < activeIdx ? "true" : undefined}
              tabIndex={active || (activeIdx < 0 && idx === 0) ? 0 : -1}
              className="tc-thinking-dot"
              onClick={() => onPick(level)}
            />
          );
        })}
      </div>
      <div className="tc-thinking-ends" aria-hidden="true">
        <span>{effortShortLabel(efforts[0], t)}</span>
        <span>{effortShortLabel(efforts[efforts.length - 1], t)}</span>
      </div>
    </div>
  );
}

/**
 * Merged Model + Thinking chip:
 * - Shows `Model` below 420px and `Model · Effort` at 420px+.
 * - Main menu: Model list, dynamic stepped Thinking track (hidden when 0 levels),
 *   and `"If unavailable ›"` drill-in sub-view for `FallbackModelPicker`.
 */
function ModelThinkingChip({
  terminalId,
  transcript,
  agent,
  customIconUrl,
  models,
  selectedModelId,
  efforts,
  effort,
  title,
}: {
  terminalId: string;
  transcript: ChatTranscript;
  agent?: string;
  customIconUrl?: string | null;
  models: Item[];
  selectedModelId: string | null;
  efforts: readonly string[];
  effort: string | null;
  title: string;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [subview, setSubview] = useState<"main" | "fallback">("main");
  const [place, setPlace] = useState({ left: 0, width: MENU_WIDTH });
  const wrapRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useDismissLayer({
    open,
    onDismiss: () => setOpen(false),
    containerRef: menuRef,
    triggerRef,
    dismissOnOutsideClick: true,
    dismissOnEscape: true,
  });

  useEffect(() => {
    if (!open) setSubview("main");
  }, [open]);

  const view = settingsView(transcript);
  const chip = formatMergedModelChip(
    {
      model: view?.model ?? null,
      efforts: [...efforts],
      effort,
    },
    title,
    t,
  );
  const showFallback =
    (transcript.capabilities?.models.length ?? 0) >= 2 || Boolean(transcript.fallbackModel);
  const fallbackValue = fallbackSummary(
    transcript.fallbackModel,
    transcript.capabilities?.models ?? [],
    { auto: t.chat_settings_effort_default, never: t.cbar.off },
  );

  return (
    <span ref={wrapRef} className="relative inline-flex min-w-0 shrink">
      <button
        ref={triggerRef}
        type="button"
        className="tc-cbar-chip tc-cbar-chip--model"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={chip.ariaLabel}
        title={chip.ariaLabel}
        onClick={() => {
          const rect = wrapRef.current?.getBoundingClientRect();
          const box = wrapRef.current?.closest("[data-composer-box]")?.getBoundingClientRect();
          if (rect) {
            setPlace(
              menuPlace(
                rect.left,
                box ? { left: box.left, right: box.right } : { left: 8, right: window.innerWidth - 8 },
              ),
            );
          }
          setOpen((v) => !v);
        }}
      >
        <span className="flex shrink-0 items-center">
          <ModelIcon agent={agent} modelId={selectedModelId} customIconUrl={customIconUrl} />
        </span>
        <span className="min-w-0 truncate @max-[279px]:hidden">{chip.modelLabel}</span>
        {chip.effortShort && (
          <>
            <span className="tc-cbar-effort-sep @max-[419px]:hidden" aria-hidden="true">
              ·
            </span>
            <span className="tc-cbar-effort-word @max-[419px]:hidden">{chip.effortShort}</span>
          </>
        )}
      </button>

      {open && (
        <div
          ref={menuRef}
          role="menu"
          aria-label={subview === "fallback" ? t.chat_fallback_label : title}
          className="tc-menu-pop tc-cbar-pop"
          style={{ left: place.left, width: place.width, maxWidth: "none" }}
        >
          {subview === "main" ? (
            <>
              <div className="tc-cbar-pop-title">{title}</div>
              <div className="tc-cbar-pop-list">
                {models.map((item) => {
                  const isCurrent = item.id === selectedModelId;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={isCurrent}
                      className="tc-menu-option !items-start"
                      onClick={() => {
                        if (isCurrent) {
                          setOpen(false);
                          return;
                        }
                        void configureChat(terminalId, { model: item.id });
                        const picked = transcript.capabilities?.models.find((m) => m.id === item.id);
                        if (!picked || !hasThinkingLevels(picked.efforts)) {
                          setOpen(false);
                        }
                      }}
                    >
                      {modelIconSrc(agent, item.id, customIconUrl) && (
                        <span className="mt-[2px] flex shrink-0 items-center">
                          <ModelIcon agent={agent} modelId={item.id} customIconUrl={customIconUrl} />
                        </span>
                      )}
                      <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                        <span className="w-full text-[length:var(--text-base)] leading-[1.35] text-[var(--text-primary)] [overflow-wrap:anywhere]">
                          {item.label}
                        </span>
                        {item.description && (
                          <span className="tc-menu-option-detail w-full [overflow-wrap:anywhere]">{item.description}</span>
                        )}
                      </span>
                      <Check size={14} strokeWidth={1.75} aria-hidden="true" className="tc-menu-check mt-0.5" />
                    </button>
                  );
                })}
              </div>

              {hasThinkingLevels(efforts) && (
                <>
                  <div className="tc-cbar-pop-sep" />
                  <ThinkingTrack
                    efforts={efforts}
                    effort={effort}
                    onPick={(nextEffort) => void configureChat(terminalId, { effort: nextEffort })}
                  />
                </>
              )}

              {showFallback && (
                <>
                  <div className="tc-cbar-pop-sep" />
                  <button
                    type="button"
                    className="tc-cbar-drill"
                    onClick={() => setSubview("fallback")}
                  >
                    <span>{t.cbar.ifUnavailable}</span>
                    <span className="tc-cbar-drill-val">
                      <span className="truncate">{fallbackValue}</span>
                      <ChevronRight size={13} strokeWidth={1.75} className="shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
                    </span>
                  </button>
                </>
              )}
            </>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto px-1 pb-1 pt-0.5">
              <div className="tc-cbar-pop-head !px-0 !py-0">
                <button
                  type="button"
                  className="tc-cbar-back"
                  onClick={() => setSubview("main")}
                >
                  <ChevronLeft size={13} strokeWidth={1.75} aria-hidden="true" />
                  <span>{t.back}</span>
                </button>
                <span className="truncate text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]">
                  {t.cbar.ifUnavailable}
                </span>
              </div>
              <div className="px-1.5">
                <FallbackModelPicker terminalId={terminalId} transcript={transcript} compact />
              </div>
            </div>
          )}
        </div>
      )}
    </span>
  );
}

const MAX_COMPOSER_DISCOVERED = 100;

function ConnectionModelChip({
  terminalId,
  agent,
  customIconUrl,
  connectionId,
  connectionName,
  selectedModelId,
  fallbackItems,
  efforts,
  effort,
  title,
}: {
  terminalId: string;
  agent?: string;
  customIconUrl?: string | null;
  connectionId: string;
  connectionName: string;
  selectedModelId: string | null;
  fallbackItems: Item[];
  efforts: readonly string[];
  effort: string | null;
  title: string;
}) {
  const t = useT();
  const catalog = useHarnessProfilesStore((s) => s.catalogByConnection[connectionId] ?? null);
  const discoverModels = useHarnessProfilesStore((s) => s.discoverModels);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [freeOnly, setFreeOnly] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [place, setPlace] = useState({ left: 0, width: DISCOVERY_MENU_WIDTH });

  const wrapRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useDismissLayer({
    open,
    onDismiss: () => setOpen(false),
    containerRef: menuRef,
    triggerRef,
    dismissOnOutsideClick: true,
    dismissOnEscape: true,
  });

  const loadCatalog = async (forceRefresh: boolean) => {
    setLoading(true);
    setError(null);
    try {
      const result = await discoverModels({ connectionId, forceRefresh });
      if (!result.ok) setError(result.error);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    if (!catalog && !loading) {
      void loadCatalog(false);
    }
    const timer = window.setTimeout(() => searchRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, connectionId]);

  const discovered = catalog?.models ?? [];
  const showFreeToggle = useMemo(() => hasFreeFilterChoice(discovered), [discovered]);
  const freeCount = useMemo(() => countFreeModels(discovered), [discovered]);

  const filteredDiscovered = useMemo(
    () => filterDiscoveredModels(discovered, { query, freeOnly }),
    [discovered, query, freeOnly],
  );

  const mergedItems = useMemo(
    () =>
      discovered.length > 0
        ? buildConnectionComposerModels(
            query.trim() || freeOnly ? null : selectedModelId,
            filteredDiscovered,
          )
        : [],
    [discovered.length, filteredDiscovered, freeOnly, query, selectedModelId],
  );

  const visibleItems = mergedItems.slice(0, MAX_COMPOSER_DISCOVERED);
  const trimmedQuery = query.trim();
  const canPickCustomQuery =
    trimmedQuery.length > 0 &&
    !visibleItems.some((m) => m.id === trimmedQuery) &&
    !fallbackItems.some((m) => m.id === trimmedQuery);

  const matchedLabel =
    discovered.find((m) => m.id === selectedModelId)?.id ??
    fallbackItems.find((m) => m.id === selectedModelId)?.label ??
    selectedModelId ??
    title;

  const activeEffortShort =
    hasThinkingLevels(efforts) && effort && efforts.includes(effort)
      ? effortShortLabel(effort, t)
      : null;

  const pickModel = (id: string) => {
    setOpen(false);
    setQuery("");
    void configureChat(terminalId, { model: id });
  };

  return (
    <span ref={wrapRef} className="relative inline-flex min-w-0 shrink">
      <button
        ref={triggerRef}
        type="button"
        className="tc-cbar-chip tc-cbar-chip--model"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${title}: ${matchedLabel}`}
        title={`${title}: ${matchedLabel} (${connectionName})`}
        onClick={() => {
          const rect = wrapRef.current?.getBoundingClientRect();
          const box = wrapRef.current?.closest("[data-composer-box]")?.getBoundingClientRect();
          if (rect) {
            setPlace(
              menuPlace(
                rect.left,
                box ? { left: box.left, right: box.right } : { left: 8, right: window.innerWidth - 8 },
                DISCOVERY_MENU_WIDTH,
              ),
            );
          }
          setOpen((v) => !v);
        }}
      >
        <span className="flex shrink-0 items-center">
          <ModelIcon agent={agent} modelId={selectedModelId} customIconUrl={customIconUrl} />
        </span>
        <span className="min-w-0 truncate @max-[279px]:hidden">{matchedLabel}</span>
        {activeEffortShort && (
          <>
            <span className="tc-cbar-effort-sep @max-[419px]:hidden" aria-hidden="true">
              ·
            </span>
            <span className="tc-cbar-effort-word @max-[419px]:hidden">{activeEffortShort}</span>
          </>
        )}
      </button>

      {open && (
        <div
          ref={menuRef}
          role="menu"
          aria-label={t.cbar.modelsOf(connectionName)}
          className="tc-menu-pop tc-cbar-pop flex !max-h-[min(390px,64vh)] flex-col !overflow-hidden !p-0"
          style={{ left: place.left, width: place.width, maxWidth: "none" }}
        >
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--divider)] px-2.5 pb-1.5 pt-2">
            <span className="truncate text-[length:var(--text-xs)] font-medium text-[var(--text-secondary)]">{connectionName}</span>
            <div className="flex shrink-0 items-center gap-1">
              {showFreeToggle && (
                <button
                  type="button"
                  aria-pressed={freeOnly}
                  className="rounded-full px-2 py-0.5 text-[length:var(--text-tiny)] font-medium transition-colors duration-quick"
                  style={
                    freeOnly
                      ? {
                          background: "var(--status-ok-soft)",
                          color: "var(--status-ok-ink)",
                        }
                      : {
                          border: "1px solid var(--divider-strong)",
                          color: "var(--text-metadata)",
                        }
                  }
                  onClick={() => setFreeOnly((v) => !v)}
                >
                  {t.cbar.free(freeCount)}
                </button>
              )}
              <button
                type="button"
                aria-label={t.cbar.refreshModels}
                title={t.cbar.refreshModels}
                disabled={loading}
                className="flex h-6 w-6 items-center justify-center rounded-[var(--radius-ctrl)] text-[var(--text-metadata)] hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                onClick={() => void loadCatalog(true)}
              >
                <RefreshCw size={12} strokeWidth={1.75} className={loading ? "animate-spin" : ""} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 border-b border-[var(--divider)] px-2.5 py-1.5">
            <Search size={14} strokeWidth={1.75} className="shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
            <input
              ref={searchRef}
              type="text"
              aria-label={t.cbar.searchModels}
              placeholder={t.cbar.searchModels}
              className="min-w-0 flex-1 bg-transparent text-[length:var(--text-sm)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && trimmedQuery) {
                  e.preventDefault();
                  const first = visibleItems[0];
                  pickModel(first ? first.id : trimmedQuery);
                }
              }}
            />
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-1">
            {loading && discovered.length === 0 && (
              <div className="px-2.5 py-3 text-center text-[length:var(--text-sm)] text-[var(--text-metadata)]">
                {t.cbar.loadingModels}
              </div>
            )}

            {error && (
              <div
                className="mx-1 mb-1 rounded-[var(--radius-ctrl)] border border-[var(--divider)] px-2 py-1.5 text-[length:var(--text-xs)]"
                style={{ color: "var(--status-err-ink)" }}
              >
                {error}
              </div>
            )}

            {visibleItems.map((item) => (
              <button
                key={item.id}
                type="button"
                role="menuitemradio"
                aria-checked={item.id === selectedModelId}
                className="tc-menu-option !items-start"
                onClick={() => pickModel(item.id)}
              >
                {modelIconSrc(agent, item.id) && (
                  <span className="mt-[2px] flex shrink-0 items-center">
                    <ModelIcon agent={agent} modelId={item.id} />
                  </span>
                )}
                <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                  <span className="flex w-full items-center gap-1.5">
                    <span className="truncate text-[length:var(--text-base)] text-[var(--text-primary)]">
                      {item.label}
                    </span>
                    {item.priceLabel && (
                      <span
                        className="shrink-0 rounded-full px-1.5 text-[length:var(--text-tiny)] font-medium"
                        style={
                          item.isFree
                            ? {
                                background: "var(--status-ok-soft)",
                                color: "var(--status-ok-ink)",
                              }
                            : {
                                background: "var(--surface-inset)",
                                color: "var(--text-metadata)",
                              }
                        }
                      >
                        {item.priceLabel}
                      </span>
                    )}
                    {item.contextLabel && (
                      <span className="tc-mono shrink-0 text-[length:var(--text-tiny)] text-[var(--text-muted)]">
                        {item.contextLabel}
                      </span>
                    )}
                  </span>
                  {item.description && (
                    <span className="tc-menu-option-detail tc-mono w-full truncate text-[length:var(--text-xs)]">
                      {item.description}
                    </span>
                  )}
                </span>
                <Check size={14} strokeWidth={1.75} aria-hidden="true" className="tc-menu-check mt-0.5" />
              </button>
            ))}

            {!loading && discovered.length === 0 && fallbackItems.length > 0 && !trimmedQuery && (
              <>
                {fallbackItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={item.id === selectedModelId}
                    className="tc-menu-option !items-start"
                    onClick={() => pickModel(item.id)}
                  >
                    <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                      <span className="text-[length:var(--text-base)] text-[var(--text-primary)]">{item.label}</span>
                      {item.description && (
                        <span className="tc-menu-option-detail">{item.description}</span>
                      )}
                    </span>
                    <Check size={14} strokeWidth={1.75} aria-hidden="true" className="tc-menu-check mt-0.5" />
                  </button>
                ))}
              </>
            )}

            {canPickCustomQuery && (
              <button
                type="button"
                role="menuitem"
                className="tc-menu-option !items-center"
                onClick={() => pickModel(trimmedQuery)}
              >
                <span className="truncate text-[length:var(--text-sm)] text-[var(--text-secondary)]">
                  {t.cbar.useModel}{" "}
                  <span className="tc-mono text-[var(--text-primary)]">{trimmedQuery}</span>
                </span>
              </button>
            )}

            {!loading && discovered.length > 0 && visibleItems.length === 0 && !canPickCustomQuery && (
              <div className="px-2.5 py-2.5 text-center text-[length:var(--text-sm)] text-[var(--text-metadata)]">
                {t.cbar.noModels}
              </div>
            )}

            {mergedItems.length > MAX_COMPOSER_DISCOVERED && (
              <div className="px-2 py-1 text-center text-[length:var(--text-tiny)] text-[var(--text-muted)]">
                {t.cbar.showing(MAX_COMPOSER_DISCOVERED, mergedItems.length)}
              </div>
            )}
          </div>

          {hasThinkingLevels(efforts) && (
            <div className="shrink-0 border-t border-[var(--divider)] p-1">
              <ThinkingTrack
                efforts={efforts}
                effort={effort}
                onPick={(nextEffort) => void configureChat(terminalId, { effort: nextEffort })}
              />
            </div>
          )}
        </div>
      )}
    </span>
  );
}

export function ComposerSettings({
  terminalId,
  transcript,
  agent,
}: {
  terminalId: string;
  transcript: ChatTranscript;
  agent?: string;
}) {
  const t = useT();
  const profileId = useProjectStore((s) => {
    for (const project of s.projects) {
      for (const worktree of project.worktrees) {
        const term = worktree.terminals.find((item) => item.id === terminalId);
        if (term) return term.profileId ?? null;
      }
    }
    return null;
  });
  const customAgentId = useProjectStore((s) => {
    for (const project of s.projects) {
      for (const worktree of project.worktrees) {
        const term = worktree.terminals.find((item) => item.id === terminalId);
        if (term) return term.customAgentId ?? null;
      }
    }
    return null;
  });
  const customIconUrl = useCustomAgentsStore((s) =>
    customAgentId ? (s.agents.find((a) => a.id === customAgentId)?.iconUrl ?? null) : null,
  );
  const connection = useHarnessProfilesStore((s) => {
    if (!profileId) return null;
    const profile = s.profiles.find((p) => p.id === profileId);
    if (!profile?.connectionId) return null;
    return s.connections.find((c) => c.id === profile.connectionId) ?? null;
  });

  const view = settingsView(transcript);
  if (!view) return null;
  const modeId = view.mode?.id ?? null;
  const plan = planFirst(terminalId, view.modes, modeId);

  return (
    <span className="flex min-w-0 flex-1 items-center gap-0.5">
      {view.modes.length > 0 && (
        <ModeChip
          icon={<ModeIcon mode={modeId} />}
          label={view.mode ? (view.mode.short ?? view.mode.label) : t.chat_settings_mode}
          title={
            view.stillIn
              ? `${t.chat_settings_mode} (${t.chat_mode_next_turn})`
              : t.chat_settings_mode
          }
          items={view.modes}
          selected={modeId}
          warn={modeWarns(modeId)}
          badgeDot={Boolean(view.stillIn)}
          onPick={(id) => void configureChat(terminalId, { mode: id })}
        />
      )}
      {view.stillIn && (
        <span
          className="ml-0.5 shrink-0 whitespace-nowrap text-[length:var(--text-xs)] text-[var(--text-muted)] @max-[559px]:hidden"
          title={t.chat_mode_next_turn_title(view.stillIn.label)}
        >
          {t.chat_mode_next_turn}
        </span>
      )}
      {connection ? (
        <ConnectionModelChip
          terminalId={terminalId}
          agent={agent}
          customIconUrl={customIconUrl}
          connectionId={connection.id}
          connectionName={connection.name}
          selectedModelId={view.model?.id ?? transcript.settings.model ?? null}
          fallbackItems={view.models}
          efforts={view.efforts}
          effort={view.effort}
          title={t.chat_settings_model}
        />
      ) : (
        view.models.length > 0 && (
          <ModelThinkingChip
            terminalId={terminalId}
            transcript={transcript}
            agent={agent}
            customIconUrl={customIconUrl}
            models={view.models}
            selectedModelId={view.model?.id ?? null}
            efforts={view.efforts}
            effort={view.effort}
            title={t.chat_settings_model}
          />
        )
      )}
      {plan && (
        <button
          type="button"
          className="tc-cbar-chip tc-cbar-chip--plan shrink-0 @max-[459px]:hidden"
          aria-pressed={plan.on}
          title={plan.on ? t.chat_plan_first_on : t.chat_plan_first_off}
          onClick={() => void configureChat(terminalId, { mode: plan.next })}
        >
          {t.chat_plan_first}
        </button>
      )}
      <span className="min-w-1 flex-1" />
    </span>
  );
}

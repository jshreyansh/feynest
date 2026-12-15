import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { RefreshCw, Search } from "lucide-react";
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
import { useHarnessProfilesStore } from "../../stores/harnessProfilesStore";
import { useProjectStore } from "../../stores/projectStore";
import { AGENT_ICON } from "../agentIcons";
import { FallbackModelPicker } from "./RecoveryControls";
import {
  DISCOVERY_MENU_WIDTH,
  MENU_WIDTH,
  buildConnectionComposerModels,
  effortLabel,
  menuPlace,
  settingsView,
} from "./composerSettingsModel";

/**
 * The model, effort and mode for this chat, as small chips under the
 * message box. Each agent says what it offers when it starts (Claude's
 * models and permission modes; Codex's models and approval modes), so the
 * menus list only what that agent takes. A change applies from its next
 * step; Claude switches at once, Codex from the next turn.
 *
 * A chip shows an icon and a word or two; as the message box narrows the
 * words go (effort and mode first, then the model), so the row never wraps
 * or overflows. The box is the container these sizes are measured against.
 */

type Item = { id: string; label: string; description?: string };

function Chip({
  icon,
  label,
  title,
  items,
  selected,
  onPick,
  hideLabelClass,
  shrinkable = false,
  badgeDot = false,
  itemIcon,
  labelNode,
  footer,
}: {
  icon: ReactNode;
  label: string;
  title: string;
  items: Item[];
  selected: string | null;
  onPick: (id: string) => void;
  /** The container width under which only the icon shows. */
  hideLabelClass: string;
  /** Whether the chip label may ellipsize before collapsing to icon-only (true for long model names; false for short Mode/Effort labels so they never crush to a 1px sliver). */
  shrinkable?: boolean;
  /** Subtle indicator dot shown when a companion status text (e.g. "from next turn") is collapsed at narrow widths. */
  badgeDot?: boolean;
  /** Shown at the start of each item in the menu: the model chip's provider mark. */
  itemIcon?: ReactNode | ((item: Item) => ReactNode);
  /** What the chip says, when it's more than its label (the model with its effort). */
  labelNode?: ReactNode;
  /** Under the items: the effort switch in the model's menu. */
  footer?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  // Where the menu sits, against the chip: it stays inside the message
  // box, which a narrow chat cuts off at its edge.
  const [place, setPlace] = useState({ left: 0, width: MENU_WIDTH });
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);
  return (
    <span ref={ref} className={`relative inline-flex ${shrinkable ? "min-w-0 shrink" : "shrink-0"}`}>
      {/* No arrow: the chip itself is the control. It reads as one by its
          hover and open fill, the pointer, and the menu it opens above. */}
      <button
        type="button"
        className={`tc-sq-ctl flex h-7 cursor-pointer items-center gap-1.5 px-2 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] aria-expanded:bg-[var(--surface-hover)] aria-expanded:text-[var(--text-primary)] ${shrinkable ? "min-w-0 max-w-[190px]" : "shrink-0 whitespace-nowrap"}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${title}: ${label}`}
        title={`${title}: ${label}`}
        onClick={() => {
          const chip = ref.current?.getBoundingClientRect();
          const box = ref.current?.closest("[data-composer-box]")?.getBoundingClientRect();
          if (chip) setPlace(menuPlace(chip.left, box ? { left: box.left, right: box.right } : { left: 8, right: window.innerWidth - 8 }));
          setOpen((v) => !v);
        }}
      >
        <span className="flex shrink-0 items-center">{icon}</span>
        <span className={`${shrinkable ? "min-w-0 truncate" : "whitespace-nowrap"} ${hideLabelClass}`}>{labelNode ?? label}</span>
        {badgeDot && (
          <span
            aria-hidden="true"
            className="hidden h-1.5 w-1.5 shrink-0 rounded-full @max-[540px]:inline-block"
            style={{ background: "var(--cyan)" }}
          />
        )}
      </button>
      {open && (
        <div
          role="menu"
          aria-label={title}
          className="tc-menu-pop !absolute bottom-9 !max-h-[min(360px,60vh)]"
          style={{ left: place.left, width: place.width, maxWidth: "none" }}
        >
          <div className="tc-eyebrow px-2.5 pb-1 pt-0.5">{title}</div>
          {items.map((item) => (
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
              {/* Level with the name's line. */}
              {itemIcon && <span className="mt-[3px] flex shrink-0 items-center">{typeof itemIcon === "function" ? itemIcon(item) : itemIcon}</span>}
              <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                <span className="text-[13px] text-[var(--text-primary)]">{item.label}</span>
                {item.description && <span className="tc-menu-option-detail">{item.description}</span>}
              </span>
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="tc-menu-check mt-1">
                <path d="M3.5 8.5l3 3 6-7" />
              </svg>
            </button>
          ))}
          {footer}
        </div>
      )}
    </span>
  );
}

/**
 * Whose models the chip picks from: Claude's for Claude Code, ChatGPT's for
 * Codex, OpenCode's own mark for OpenCode. The agents' own marks stay as
 * they are elsewhere; this says where the model comes from.
 */
const MODEL_ICON: Record<string, string> = { claude: claudeModelIcon, codex: openaiModelIcon, opencode: AGENT_ICON.opencode, antigravity: AGENT_ICON.antigravity };

/** Resolves the model's vendor mark when a multi-model harness runs another maker's model (T-95). */
function modelIconSrc(agent?: string, modelId?: string | null): string | undefined {
  const id = (modelId ?? "").toLowerCase();
  if (id.includes("claude")) return claudeModelIcon;
  if (id.includes("gpt") || /\bo[134](?:[-.]|$)/.test(id)) return openaiModelIcon;
  if (id.includes("gemini")) return AGENT_ICON.antigravity;
  return agent ? MODEL_ICON[agent] : undefined;
}

function ModelIcon({ agent, modelId }: { agent?: string; modelId?: string | null }) {
  const src = modelIconSrc(agent, modelId);
  if (src) return <img src={src} alt="" width={13} height={13} className="h-[13px] w-[13px] shrink-0 object-contain" aria-hidden="true" />;
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 1.75l1.6 4.65L14.25 8 9.6 9.6 8 14.25 6.4 9.6 1.75 8 6.4 6.4z" />
    </svg>
  );
}

function ModeIcon({ mode }: { mode: string | null }) {
  const common = { width: 13, height: 13, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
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
 * The mode chip looks like the model and effort chips beside it: plain. Only
 * a mode that lets the agent do anything without asking marks its icon red.
 */
export function modeWarns(mode: string | null): boolean {
  return mode === "full-access" || mode === "bypassPermissions";
}

const MAX_COMPOSER_DISCOVERED = 100;

function ConnectionModelChip({
  terminalId,
  agent,
  connectionId,
  connectionName,
  selectedModelId,
  fallbackItems,
  title,
  hideLabelClass,
}: {
  terminalId: string;
  agent?: string;
  connectionId: string;
  connectionName: string;
  selectedModelId: string | null;
  fallbackItems: Item[];
  title: string;
  hideLabelClass: string;
}) {
  const catalog = useHarnessProfilesStore((s) => s.catalogByConnection[connectionId] ?? null);
  const discoverModels = useHarnessProfilesStore((s) => s.discoverModels);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [freeOnly, setFreeOnly] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [place, setPlace] = useState({ left: 0, width: DISCOVERY_MENU_WIDTH });

  const ref = useRef<HTMLSpanElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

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

  const pickModel = (id: string) => {
    setOpen(false);
    setQuery("");
    void configureChat(terminalId, { model: id });
  };

  return (
    <span ref={ref} className="relative inline-flex min-w-0 shrink">
      <button
        type="button"
        className="tc-sq-ctl flex h-7 min-w-0 max-w-[190px] cursor-pointer items-center gap-1.5 px-2 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] aria-expanded:bg-[var(--surface-hover)] aria-expanded:text-[var(--text-primary)]"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${title}: ${matchedLabel}`}
        title={`${title}: ${matchedLabel} (${connectionName})`}
        onClick={() => {
          const chip = ref.current?.getBoundingClientRect();
          const box = ref.current?.closest("[data-composer-box]")?.getBoundingClientRect();
          if (chip) {
            setPlace(
              menuPlace(
                chip.left,
                box ? { left: box.left, right: box.right } : { left: 8, right: window.innerWidth - 8 },
                DISCOVERY_MENU_WIDTH,
              ),
            );
          }
          setOpen((v) => !v);
        }}
      >
        <span className="flex shrink-0 items-center">
          <ModelIcon agent={agent} modelId={selectedModelId} />
        </span>
        <span className={`min-w-0 truncate ${hideLabelClass}`}>{matchedLabel}</span>
      </button>

      {open && (
        <div
          role="menu"
          aria-label={`${connectionName} models`}
          className="tc-menu-pop !absolute bottom-9 flex !max-h-[min(380px,62vh)] flex-col !overflow-hidden !p-0"
          style={{ left: place.left, width: place.width, maxWidth: "none" }}
        >
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] px-2.5 pb-1.5 pt-2">
            <span className="tc-eyebrow truncate">{connectionName}</span>
            <div className="flex shrink-0 items-center gap-1">
              {showFreeToggle && (
                <button
                  type="button"
                  aria-pressed={freeOnly}
                  className={`rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors duration-quick ${
                    freeOnly
                      ? "bg-[var(--green,#16a34a)]/18 text-[var(--green,#16a34a)] ring-1 ring-[var(--green,#16a34a)]/40"
                      : "border border-[var(--border)] text-[var(--text-metadata)] hover:border-[var(--border-hover)] hover:text-[var(--text-primary)]"
                  }`}
                  onClick={() => setFreeOnly((v) => !v)}
                >
                  Free ({freeCount})
                </button>
              )}
              <button
                type="button"
                aria-label="Refresh connection models"
                title="Refresh models"
                disabled={loading}
                className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-metadata)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                onClick={() => void loadCatalog(true)}
              >
                <RefreshCw size={11} className={loading ? "animate-spin" : ""} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 border-b border-[var(--border)] px-2.5 py-1.5">
            <Search size={12} className="shrink-0 text-[var(--text-faint)]" aria-hidden="true" />
            <input
              ref={searchRef}
              type="text"
              aria-label={`Search ${connectionName} models`}
              placeholder="Search or enter model ID…"
              className="min-w-0 flex-1 bg-transparent text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-faint)] outline-none"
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
              <div className="px-2.5 py-3 text-center text-[11.5px] text-[var(--text-metadata)]">
                Loading models…
              </div>
            )}

            {error && (
              <div className="mx-1 mb-1 rounded border border-[var(--border)] px-2 py-1.5 text-[11px] text-[var(--red)]">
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
                  <span className="mt-[3px] flex shrink-0 items-center">
                    <ModelIcon agent={agent} modelId={item.id} />
                  </span>
                )}
                <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                  <span className="flex w-full items-center gap-1.5">
                    <span className="truncate text-[12.5px] text-[var(--text-primary)]">{item.label}</span>
                    {item.priceLabel && (
                      <span
                        className={`shrink-0 rounded px-1 text-[9.5px] font-medium ${
                          item.isFree
                            ? "bg-[var(--green,#16a34a)]/15 text-[var(--green,#16a34a)]"
                            : "bg-[var(--surface)] text-[var(--text-metadata)]"
                        }`}
                      >
                        {item.priceLabel}
                      </span>
                    )}
                    {item.contextLabel && (
                      <span className="shrink-0 text-[10px] text-[var(--text-faint)]">
                        {item.contextLabel}
                      </span>
                    )}
                  </span>
                  {item.description && (
                    <span className="tc-menu-option-detail w-full truncate font-mono text-[10.5px]">
                      {item.description}
                    </span>
                  )}
                </span>
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="tc-menu-check mt-1">
                  <path d="M3.5 8.5l3 3 6-7" />
                </svg>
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
                      <span className="text-[12.5px] text-[var(--text-primary)]">{item.label}</span>
                      {item.description && <span className="tc-menu-option-detail">{item.description}</span>}
                    </span>
                    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="tc-menu-check mt-1">
                      <path d="M3.5 8.5l3 3 6-7" />
                    </svg>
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
                <span className="truncate text-[12px] text-[var(--text-secondary)]">
                  Use custom model <span className="font-mono text-[var(--text-primary)]">{trimmedQuery}</span>
                </span>
              </button>
            )}

            {!loading && discovered.length > 0 && visibleItems.length === 0 && !canPickCustomQuery && (
              <div className="px-2.5 py-2.5 text-center text-[11.5px] text-[var(--text-metadata)]">
                No matching models.
              </div>
            )}

            {mergedItems.length > MAX_COMPOSER_DISCOVERED && (
              <div className="px-2 py-1 text-center text-[10px] text-[var(--text-faint)]">
                Showing {MAX_COMPOSER_DISCOVERED} of {mergedItems.length} — type to filter
              </div>
            )}
          </div>
        </div>
      )}
    </span>
  );
}

export function ComposerSettings({ terminalId, transcript, agent }: { terminalId: string; transcript: ChatTranscript; agent?: string }) {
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
  const connection = useHarnessProfilesStore((s) => {
    if (!profileId) return null;
    const profile = s.profiles.find((p) => p.id === profileId);
    if (!profile?.connectionId) return null;
    return s.connections.find((c) => c.id === profile.connectionId) ?? null;
  });

  const view = settingsView(transcript);
  if (!view) return null;
  const modeId = view.mode?.id ?? null;
  return (
    <span className="flex min-w-0 flex-1 items-center gap-0.5">
      {view.modes.length > 0 && (
        <Chip
          icon={<span style={{ color: modeWarns(modeId) ? "var(--red)" : undefined }}><ModeIcon mode={modeId} /></span>}
          label={view.mode ? (view.mode.short ?? view.mode.label) : t.chat_settings_mode}
          title={view.stillIn ? `${t.chat_settings_mode} (${t.chat_mode_next_turn})` : t.chat_settings_mode}
          items={view.modes}
          selected={modeId}
          onPick={(id) => void configureChat(terminalId, { mode: id })}
          hideLabelClass="@max-[390px]:hidden"
          badgeDot={Boolean(view.stillIn)}
        />
      )}
      {view.stillIn && (
        <span className="ml-0.5 shrink-0 whitespace-nowrap text-[11px] text-[var(--text-muted)] @max-[540px]:hidden" title={t.chat_mode_next_turn_title(view.stillIn.label)}>
          {t.chat_mode_next_turn}
        </span>
      )}
      <span className="min-w-1 flex-1" />
      {connection ? (
        <ConnectionModelChip
          terminalId={terminalId}
          agent={agent}
          connectionId={connection.id}
          connectionName={connection.name}
          selectedModelId={view.model?.id ?? transcript.settings.model ?? null}
          fallbackItems={view.models}
          title={t.chat_settings_model}
          hideLabelClass="@max-[300px]:hidden"
        />
      ) : (
        view.models.length > 0 && (
          <Chip
            icon={<ModelIcon agent={agent} modelId={view.model?.id} />}
            itemIcon={(item) => modelIconSrc(agent, item.id) ? <ModelIcon agent={agent} modelId={item.id} /> : null}
            label={view.model ? (view.model.short ?? view.model.label) : t.chat_settings_model}
            title={t.chat_settings_model}
            items={view.models}
            selected={view.model?.id ?? null}
            onPick={(id) => void configureChat(terminalId, { model: id })}
            hideLabelClass="@max-[300px]:hidden"
            shrinkable
            footer={<FallbackModelPicker terminalId={terminalId} transcript={transcript} />}
          />
        )
      )}
      {view.efforts.length > 0 && (
        <Chip
          icon={<EffortIcon level={effortLevel(view.effort, view.efforts)} />}
          label={view.effort ? effortLabel(view.effort, t) : t.chat_effort_default_short}
          title={t.chat_settings_effort}
          items={view.efforts.map((e) => ({ id: e, label: effortLabel(e, t) }))}
          selected={view.effort}
          onPick={(id) => void configureChat(terminalId, { effort: id })}
          hideLabelClass="@max-[460px]:hidden"
        />
      )}
    </span>
  );
}

/** Four bars, as many filled as the effort is high; none for the agent's own default. */
function EffortIcon({ level }: { level: number }) {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
      {[0, 1, 2, 3].map((i) => (
        <rect key={i} x={1.5 + i * 3.5} y={11 - i * 2.5} width="2.4" height={3.5 + i * 2.5} rx="0.8" fill="currentColor" opacity={i < level ? 1 : 0.32} />
      ))}
    </svg>
  );
}

function effortLevel(effort: string | null, efforts: readonly string[]): number {
  const at = effort ? efforts.indexOf(effort) : -1;
  return at < 0 ? 0 : Math.max(1, Math.ceil(((at + 1) / efforts.length) * 4));
}

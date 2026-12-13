import { useEffect, useMemo, useState } from "react";
import { ArrowRight, ArrowRightLeft, Check, ChevronDown, RotateCcw, Search, Sparkles, Terminal, X } from "lucide-react";
import {
  buildHandoffBrief,
  collectHandoffTargets,
  pickDefaultHandoffTarget,
  type HandoffReason,
  type HandoffTarget,
} from "../../shared/chat-handoff";
import {
  executeChatHandoff,
  resolveHandoffSourceLabel,
  useChatHandoffStore,
} from "../actions/chatHandoff";
import { currentManagerId } from "../actions/managerSeat";
import { findTerminal } from "../actions/terminalLookup";
import { useAccountsStore } from "../stores/accountsStore";
import { useCustomAgentsStore } from "../stores/customAgentsStore";
import { useHarnessProfilesStore } from "../stores/harnessProfilesStore";
import { useManagerChatStore, useManagerTranscript } from "../stores/managerChatStore";
import { agentIcon } from "../toolbar/agentIcons";

function reasonBadge(reason: HandoffReason): { label: string; color: string } | null {
  switch (reason) {
    case "limit":
      return { label: "Usage limit", color: "var(--amber)" };
    case "error":
      return { label: "Recovered", color: "var(--red)" };
    case "context":
      return { label: "Large context", color: "var(--amber)" };
    case "manual":
      return null;
  }
}

function compactSubtitle(target: HandoffTarget): string {
  if (target.kind === "harness") return "Default CLI";
  return target.subtitle
    .replace(/\s*\((Claude|OpenAI)\s+API\)/gi, "")
    .replace(/\s*·\s*/g, " · ")
    .trim();
}

function TargetIcon({ target, size = "md" }: { target: HandoffTarget; size?: "sm" | "md" }) {
  const box = size === "sm" ? "h-4 w-4 rounded-[4px]" : "h-7 w-7 rounded-[8px]";
  const img = size === "sm" ? "h-3.5 w-3.5" : "h-4 w-4";
  if (target.iconUrl) {
    return (
      <span className={`inline-flex shrink-0 items-center justify-center bg-white/92 p-0.5 ${box}`}>
        <img src={target.iconUrl} alt="" className={`${img} object-contain`} draggable={false} />
      </span>
    );
  }
  const builtIn = agentIcon(target.terminalType);
  if (builtIn) {
    return (
      <span
        className={`inline-flex shrink-0 items-center justify-center ${
          size === "sm"
            ? box
            : `${box} bg-[color-mix(in_srgb,var(--text-primary)_5.5%,transparent)] ring-1 ring-inset ring-[color-mix(in_srgb,var(--border)_65%,transparent)]`
        }`}
      >
        <img src={builtIn} alt="" className={`${img} rounded-[3px] object-contain`} draggable={false} />
      </span>
    );
  }
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center bg-[color-mix(in_srgb,var(--text-primary)_5.5%,transparent)] text-[var(--text-muted)] ${box}`}
    >
      <Terminal size={size === "sm" ? 11 : 13} />
    </span>
  );
}

function SourceIcon({ terminalType }: { terminalType?: string }) {
  const builtIn = terminalType ? agentIcon(terminalType) : undefined;
  if (builtIn) {
    return <img src={builtIn} alt="" className="h-3.5 w-3.5 shrink-0 rounded-[3px] object-contain" draggable={false} />;
  }
  return <Terminal size={11} className="shrink-0 text-[var(--text-muted)]" />;
}

export function ChatHandoffModalHost() {
  const request = useChatHandoffStore((s) => s.request);
  const close = useChatHandoffStore((s) => s.close);
  if (!request) return null;
  return <ChatHandoffModal terminalId={request.terminalId} reason={request.reason} onClose={close} />;
}

function ChatHandoffModal({
  terminalId,
  reason,
  onClose,
}: {
  terminalId: string;
  reason: HandoffReason;
  onClose: () => void;
}) {
  const found = useMemo(() => findTerminal(terminalId), [terminalId]);
  const transcript = useManagerTranscript(terminalId);
  const queued = useManagerChatStore((s) => s.queues[terminalId]);
  const profiles = useHarnessProfilesStore((s) => s.profiles);
  const connections = useHarnessProfilesStore((s) => s.connections);
  const customAgents = useCustomAgentsStore((s) => s.agents);
  const accounts = useAccountsStore((s) => s.accounts);

  const isManager = currentManagerId() === terminalId;
  const sourceLabel = found ? resolveHandoffSourceLabel(found.terminal) : "Current chat";
  const sourceModel = transcript.settings.model ?? transcript.model ?? null;

  const targets = useMemo(
    () =>
      collectHandoffTargets({
        profiles,
        connections,
        customAgents,
        accounts,
        current: found
          ? {
              type: found.terminal.type,
              accountId: found.terminal.accountId,
              profileId: found.terminal.profileId,
              customAgentId: found.terminal.customAgentId,
            }
          : { type: "" },
      }),
    [profiles, connections, customAgents, accounts, found],
  );

  const defaultTarget = useMemo(() => pickDefaultHandoffTarget(targets, reason), [targets, reason]);
  const [selectedKey, setSelectedKey] = useState<string>(() => defaultTarget?.key ?? targets[0]?.key ?? "");
  const [query, setQuery] = useState("");
  const [takeOverManager, setTakeOverManager] = useState(isManager);
  const [launching, setLaunching] = useState(false);

  // Build deterministic brief once on open (or when switching manager toggle).
  const generated = useMemo(
    () =>
      buildHandoffBrief({
        sourceLabel,
        sourceModel,
        sourceTerminalId: terminalId,
        workspacePath: found?.worktree.path,
        isManager: isManager && takeOverManager,
        reason,
        transcript,
        queuedMessages: (queued ?? []).map((q) => q.text),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [terminalId, reason, takeOverManager],
  );

  const [brief, setBrief] = useState(generated.prompt);
  const [edited, setEdited] = useState(false);
  const [briefOpen, setBriefOpen] = useState(true);

  // Sync regenerated brief when manager toggle changes and user hasn't manually edited.
  useEffect(() => {
    if (!edited) setBrief(generated.prompt);
  }, [generated.prompt, edited]);

  // Keep selectedKey valid if targets list refreshes.
  useEffect(() => {
    if (!selectedKey && defaultTarget) setSelectedKey(defaultTarget.key);
  }, [selectedKey, defaultTarget]);

  const selectedTarget = useMemo(
    () => targets.find((t) => t.key === selectedKey) ?? defaultTarget ?? null,
    [targets, selectedKey, defaultTarget],
  );

  const filteredTargets = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return targets;
    return targets.filter(
      (t) =>
        t.label.toLowerCase().includes(q) ||
        t.subtitle.toLowerCase().includes(q) ||
        t.terminalType.toLowerCase().includes(q),
    );
  }, [targets, query]);

  const grouped = useMemo(() => {
    const accountItems = filteredTargets.filter((t) => t.kind === "account");
    const profileItems = filteredTargets.filter((t) => t.kind === "profile");
    const harnessItems = filteredTargets.filter((t) => t.kind === "harness");
    const customItems = filteredTargets.filter((t) => t.kind === "custom");
    return [
      { id: "account", title: "Sign-ins (new chat handoff)", items: accountItems },
      { id: "profile", title: "Profiles", items: profileItems },
      { id: "harness", title: "Built-in", items: harnessItems },
      { id: "custom", title: "ACP & Custom CLIs", items: customItems },
    ].filter((g) => g.items.length > 0);
  }, [filteredTargets]);

  const handleLaunch = async () => {
    if (!selectedTarget || launching) return;
    setLaunching(true);
    try {
      await executeChatHandoff({
        terminalId,
        target: selectedTarget,
        brief,
        takeOverManager,
      });
      onClose();
    } finally {
      setLaunching(false);
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        e.stopPropagation();
        void handleLaunch();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  });

  const badge = reasonBadge(reason);
  const statsParts = [
    generated.stats.userTurns > 0 ? `${generated.stats.userTurns} turn${generated.stats.userTurns === 1 ? "" : "s"}` : null,
    generated.stats.filesCount > 0 ? `${generated.stats.filesCount} file${generated.stats.filesCount === 1 ? "" : "s"}` : null,
    generated.stats.hasPlan ? "plan" : null,
    generated.stats.hasPendingPrompt ? "pending prompt" : null,
  ].filter(Boolean);

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center p-4"
      style={{ backgroundColor: "var(--scrim)", backdropFilter: "blur(3px)" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Continue in another harness"
        className="tc-float tc-enter-fade-up flex max-h-[86vh] w-full max-w-[568px] flex-col overflow-hidden"
        style={{
          borderRadius: 18,
          background: "color-mix(in srgb, var(--surface) 97%, var(--bg))",
          borderColor: "var(--border)",
        }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-5 pb-3.5 pt-4">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[14.5px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
                Continue in another harness
              </h2>
              {badge && (
                <span
                  className="rounded-full px-2 py-[2px] text-[10.5px] font-medium"
                  style={{
                    color: badge.color,
                    background: `color-mix(in srgb, ${badge.color} 12%, transparent)`,
                    border: `1px solid color-mix(in srgb, ${badge.color} 28%, transparent)`,
                  }}
                >
                  {badge.label}
                </span>
              )}
            </div>
            {/* Live source -> destination route */}
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--text-secondary)]">
              <span className="inline-flex max-w-[200px] items-center gap-1.5 rounded-md bg-[color-mix(in_srgb,var(--text-primary)_5%,transparent)] px-2 py-0.5 text-[var(--text-secondary)]">
                <SourceIcon terminalType={found?.terminal.type} />
                <span className="truncate">{sourceLabel}</span>
              </span>
              <ArrowRight size={11} className="shrink-0 text-[var(--text-muted)]" />
              {selectedTarget ? (
                <span className="inline-flex max-w-[240px] items-center gap-1.5 rounded-md bg-[color-mix(in_srgb,var(--accent)_13%,transparent)] px-2 py-0.5 font-medium text-[var(--text-primary)] ring-1 ring-inset ring-[color-mix(in_srgb,var(--accent)_28%,transparent)]">
                  <TargetIcon target={selectedTarget} size="sm" />
                  <span className="truncate">{selectedTarget.label}</span>
                </span>
              ) : (
                <span className="text-[var(--text-muted)]">Select destination</span>
              )}
            </div>
          </div>
          <button
            type="button"
            className="tc-rail-btn flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            onClick={onClose}
            aria-label="Close"
          >
            <X size={15} />
          </button>
        </div>

        <div className="h-px shrink-0 bg-[var(--border)] opacity-75" />

        {/* Body */}
        <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-5 py-4">
          {/* Destination Picker */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="tc-eyebrow">Destination</span>
              {targets.length > 6 && (
                <div className="relative w-44">
                  <Search size={11.5} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Filter…"
                    className="h-6 w-full rounded-full border border-[var(--border)] bg-[color-mix(in_srgb,var(--bg)_75%,transparent)] pl-7 pr-6 text-[11.5px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--border-hover)]"
                  />
                  {query && (
                    <button
                      type="button"
                      aria-label="Clear filter"
                      onClick={() => setQuery("")}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-full p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    >
                      <X size={10} />
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="flex max-h-[308px] flex-col gap-2.5 overflow-y-auto rounded-xl bg-[color-mix(in_srgb,var(--bg)_68%,transparent)] p-2 ring-1 ring-inset ring-[var(--border)]">
              {grouped.length === 0 ? (
                <div className="py-5 text-center text-[12px] text-[var(--text-muted)]">
                  No matching harnesses or profiles.
                </div>
              ) : (
                grouped.map((group) => (
                  <div key={group.id} className="flex flex-col gap-1">
                    <div className="px-1.5 pb-0.5 text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--text-muted)]">
                      {group.title}
                    </div>
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      {group.items.map((item) => {
                        const active = selectedTarget?.key === item.key;
                        return (
                          <button
                            key={item.key}
                            type="button"
                            onClick={() => setSelectedKey(item.key)}
                            aria-pressed={active}
                            className={`group flex items-center gap-2.5 rounded-[10px] border px-2.5 py-2 text-left transition-all duration-quick ${
                              item.isCurrent && !active ? "opacity-75 hover:opacity-100" : ""
                            }`}
                            style={{
                              borderColor: active
                                ? "color-mix(in srgb, var(--accent) 80%, transparent)"
                                : "color-mix(in srgb, var(--border) 80%, transparent)",
                              background: active
                                ? "color-mix(in srgb, var(--accent) 12%, var(--surface))"
                                : "color-mix(in srgb, var(--surface) 88%, transparent)",
                              boxShadow: active
                                ? "inset 0 1px 0 rgba(255,255,255,0.06)"
                                : "none",
                            }}
                          >
                            <TargetIcon target={item} />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-[12.5px] font-medium leading-tight text-[var(--text-primary)]">
                                  {item.label}
                                </span>
                                {item.isCurrent && (
                                  <span className="shrink-0 rounded-full bg-[color-mix(in_srgb,var(--text-primary)_8%,transparent)] px-1.5 py-[1px] text-[9.5px] font-medium text-[var(--text-muted)]">
                                    Current
                                  </span>
                                )}
                              </div>
                              <div className="mt-0.5 truncate text-[11px] leading-tight text-[var(--text-muted)]">
                                {compactSubtitle(item)}
                              </div>
                            </div>
                            <span
                              aria-hidden="true"
                              className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full transition-opacity duration-quick ${
                                active ? "opacity-100" : "opacity-0 group-hover:opacity-35"
                              }`}
                              style={
                                active
                                  ? { background: "var(--accent)", color: "var(--accent-foreground)" }
                                  : { border: "1px solid var(--border-hover)" }
                              }
                            >
                              {active && <Check size={10} strokeWidth={2.75} />}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Handoff Brief Card */}
          <div className="overflow-hidden rounded-xl border border-[var(--border)] bg-[color-mix(in_srgb,var(--bg)_78%,transparent)] transition-colors focus-within:border-[var(--border-hover)]">
            <div className="flex items-center justify-between gap-2 px-3 py-2">
              <button
                type="button"
                onClick={() => setBriefOpen((v) => !v)}
                aria-expanded={briefOpen}
                className="flex min-w-0 items-center gap-1.5 text-left"
              >
                <Sparkles size={12} className="shrink-0 text-[var(--text-secondary)]" />
                <span className="text-[11.5px] font-medium text-[var(--text-primary)]">
                  Handoff brief
                </span>
                <span className="truncate text-[11px] text-[var(--text-muted)]">
                  {statsParts.length > 0 ? `· ${statsParts.join(" · ")}` : "· Workspace context"}
                </span>
              </button>
              <div className="flex shrink-0 items-center gap-2">
                {edited && (
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                    onClick={() => {
                      setBrief(generated.prompt);
                      setEdited(false);
                    }}
                  >
                    <RotateCcw size={10.5} />
                    Reset
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setBriefOpen((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                >
                  {briefOpen ? "Hide" : "Edit"}
                  <ChevronDown
                    size={11}
                    className={`transition-transform duration-quick ${briefOpen ? "rotate-180" : ""}`}
                  />
                </button>
              </div>
            </div>
            {briefOpen && (
              <>
                <div className="h-px bg-[var(--border)] opacity-60" />
                <textarea
                  value={brief}
                  onChange={(e) => {
                    setBrief(e.target.value);
                    setEdited(true);
                  }}
                  rows={5}
                  aria-label="Handoff brief"
                  className="block w-full resize-none bg-transparent px-3 py-2.5 font-mono text-[11.5px] leading-[1.55] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
                />
                <div className="flex items-center justify-between border-t border-[color-mix(in_srgb,var(--border)_55%,transparent)] bg-[color-mix(in_srgb,var(--surface)_40%,transparent)] px-3 py-1.5 text-[10.5px] text-[var(--text-muted)]">
                  <span>Built locally from this chat&apos;s transcript — no extra API call</span>
                  <span>Editable</span>
                </div>
              </>
            )}
          </div>

          {/* Manager Seat Toggle */}
          {isManager && (
            <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-[var(--border)] bg-[color-mix(in_srgb,var(--bg)_65%,transparent)] px-3 py-2 text-[12px] text-[var(--text-secondary)] hover:border-[var(--border-hover)]">
              <input
                type="checkbox"
                checked={takeOverManager}
                onChange={(e) => setTakeOverManager(e.target.checked)}
                className="h-3.5 w-3.5 rounded accent-[var(--accent)]"
              />
              <span>Take over the workdesk Manager seat</span>
            </label>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 border-t border-[var(--border)] bg-[color-mix(in_srgb,var(--bg)_35%,transparent)] px-5 py-3">
          <span className="truncate whitespace-nowrap text-[11.5px] text-[var(--text-muted)]">
            Original chat stays open
          </span>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              className="tc-rail-btn h-8 shrink-0 whitespace-nowrap rounded-[9px] border border-[var(--border)] px-3 text-[12px] text-[var(--text-secondary)] hover:border-[var(--border-hover)] hover:text-[var(--text-primary)]"
              onClick={onClose}
              disabled={launching}
            >
              Cancel
            </button>
            <button
              type="button"
              className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[9px] bg-[var(--text-primary)] px-3.5 text-[12px] font-medium text-[var(--bg)] transition-opacity hover:opacity-90 disabled:opacity-45"
              onClick={() => void handleLaunch()}
              disabled={!selectedTarget || launching}
            >
              <ArrowRightLeft size={12.5} className="shrink-0" />
              <span className="max-w-[235px] truncate">
                {launching
                  ? "Opening…"
                  : selectedTarget
                    ? `Continue in ${selectedTarget.label}`
                    : "Continue"}
              </span>
              {!launching && (
                <kbd className="ml-0.5 rounded bg-[color-mix(in_srgb,var(--bg)_16%,transparent)] px-1 py-[1px] font-sans text-[10px] font-normal text-[color-mix(in_srgb,var(--bg)_78%,transparent)]">
                  ⌘↵
                </kbd>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

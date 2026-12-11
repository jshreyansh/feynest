import { useEffect, useMemo, useState } from "react";
import { ArrowRightLeft, RotateCcw, Search, Sparkles, Terminal, X } from "lucide-react";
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
import { useCustomAgentsStore } from "../stores/customAgentsStore";
import { useHarnessProfilesStore } from "../stores/harnessProfilesStore";
import { useManagerChatStore, useManagerTranscript } from "../stores/managerChatStore";
import { agentIcon } from "../toolbar/agentIcons";

function reasonBadge(reason: HandoffReason): { label: string; color: string } | null {
  switch (reason) {
    case "limit":
      return { label: "Usage limit reached", color: "var(--amber)" };
    case "error":
      return { label: "Recovered from error", color: "var(--red)" };
    case "context":
      return { label: "Large context", color: "var(--amber)" };
    case "manual":
      return null;
  }
}

function TargetIcon({ target }: { target: HandoffTarget }) {
  if (target.iconUrl) {
    return (
      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-white/90 p-0.5">
        <img src={target.iconUrl} alt="" className="h-4 w-4 object-contain" />
      </span>
    );
  }
  const builtIn = agentIcon(target.terminalType);
  if (builtIn) {
    return <img src={builtIn} alt="" className="h-4 w-4 shrink-0 object-contain" />;
  }
  return <Terminal size={14} className="shrink-0 text-[var(--text-muted)]" />;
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

  const isManager = currentManagerId() === terminalId;
  const sourceLabel = found ? resolveHandoffSourceLabel(found.terminal) : "Current chat";
  const sourceModel = transcript.settings.model ?? transcript.model ?? null;

  const targets = useMemo(
    () =>
      collectHandoffTargets({
        profiles,
        connections,
        customAgents,
        current: found
          ? {
              type: found.terminal.type,
              profileId: found.terminal.profileId,
              customAgentId: found.terminal.customAgentId,
            }
          : { type: "" },
      }),
    [profiles, connections, customAgents, found],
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
    const profileItems = filteredTargets.filter((t) => t.kind === "profile");
    const harnessItems = filteredTargets.filter((t) => t.kind === "harness");
    const customItems = filteredTargets.filter((t) => t.kind === "custom");
    return [
      { id: "profile", title: "Profiles", items: profileItems },
      { id: "harness", title: "Built-in Harnesses", items: harnessItems },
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
    generated.stats.hasPlan ? "plan included" : null,
    generated.stats.hasPendingPrompt ? "pending request included" : null,
  ].filter(Boolean);

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Continue in another harness"
        className="tc-float flex max-h-[86vh] w-full max-w-[580px] flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] px-5 py-4">
          <div className="flex min-w-0 items-start gap-2.5">
            <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--bg)] text-[var(--text-primary)]">
              <ArrowRightLeft size={14} />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
                  Continue in another harness
                </h2>
                {badge && (
                  <span
                    className="rounded-full px-2 py-0.5 text-[10.5px] font-medium"
                    style={{
                      color: badge.color,
                      background: `color-mix(in srgb, ${badge.color} 12%, transparent)`,
                      border: `1px solid color-mix(in srgb, ${badge.color} 30%, transparent)`,
                    }}
                  >
                    {badge.label}
                  </span>
                )}
              </div>
              <p className="mt-0.5 truncate text-[12px] text-[var(--text-muted)]">
                From {sourceLabel}
                {sourceModel ? ` · ${sourceModel}` : ""}
              </p>
            </div>
          </div>
          <button
            type="button"
            className="tc-rail-btn flex h-7 w-7 shrink-0 items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            onClick={onClose}
            aria-label="Close"
          >
            <X size={15} />
          </button>
        </div>

        {/* Body */}
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
          {/* Target Picker */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--text-muted)]">
                Target harness or profile
              </span>
              {targets.length > 6 && (
                <div className="relative w-48">
                  <Search size={12} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Filter targets…"
                    className="h-7 w-full rounded-md border border-[var(--border)] bg-[var(--bg)] pl-7 pr-2 text-[11.5px] text-[var(--text-primary)] outline-none focus:border-[var(--border-hover)]"
                  />
                </div>
              )}
            </div>

            <div className="flex max-h-[210px] flex-col gap-3 overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--bg)] p-2.5">
              {grouped.length === 0 ? (
                <div className="py-4 text-center text-[12px] text-[var(--text-muted)]">
                  No matching harnesses or profiles.
                </div>
              ) : (
                grouped.map((group) => (
                  <div key={group.id} className="flex flex-col gap-1">
                    <div className="px-1 text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--text-muted)]">
                      {group.title}
                    </div>
                    <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                      {group.items.map((item) => {
                        const active = selectedTarget?.key === item.key;
                        return (
                          <button
                            key={item.key}
                            type="button"
                            onClick={() => setSelectedKey(item.key)}
                            className="flex items-center gap-2.5 rounded-lg border px-2.5 py-2 text-left transition-colors"
                            style={{
                              borderColor: active ? "var(--accent)" : "var(--border)",
                              background: active
                                ? "color-mix(in srgb, var(--accent) 10%, transparent)"
                                : "var(--surface)",
                            }}
                          >
                            <TargetIcon target={item} />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-[12.5px] font-medium text-[var(--text-primary)]">
                                  {item.label}
                                </span>
                                {item.isCurrent && (
                                  <span className="shrink-0 rounded bg-[var(--border)] px-1.5 py-0.5 text-[9.5px] text-[var(--text-muted)]">
                                    Current
                                  </span>
                                )}
                              </div>
                              <div className="truncate text-[11px] text-[var(--text-muted)]">
                                {item.subtitle}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Handoff Brief Preview & Edit */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Sparkles size={12} className="text-[var(--text-muted)]" />
                <span className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--text-muted)]">
                  Handoff brief
                </span>
                {statsParts.length > 0 && (
                  <span className="text-[11px] text-[var(--text-muted)]">
                    · {statsParts.join(" · ")}
                  </span>
                )}
              </div>
              {edited && (
                <button
                  type="button"
                  className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  onClick={() => {
                    setBrief(generated.prompt);
                    setEdited(false);
                  }}
                >
                  <RotateCcw size={11} />
                  Reset
                </button>
              )}
            </div>
            <textarea
              value={brief}
              onChange={(e) => {
                setBrief(e.target.value);
                setEdited(true);
              }}
              rows={7}
              aria-label="Handoff brief"
              className="w-full resize-y rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3 font-mono text-[11.5px] leading-relaxed text-[var(--text-primary)] outline-none focus:border-[var(--border-hover)]"
            />
            <span className="text-[11px] text-[var(--text-muted)]">
              Built instantly from this chat&apos;s transcript (no extra API call). Edit anything above before launching.
            </span>
          </div>

          {/* Manager Seat Toggle */}
          {isManager && (
            <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[12px] text-[var(--text-secondary)]">
              <input
                type="checkbox"
                checked={takeOverManager}
                onChange={(e) => setTakeOverManager(e.target.checked)}
                className="accent-[var(--accent)]"
              />
              <span>Take over the workdesk Manager seat (uncheck to open as a standalone chat)</span>
            </label>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 border-t border-[var(--border)] px-5 py-3">
          <span className="text-[11.5px] text-[var(--text-muted)]">
            Original chat stays open for reference.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="tc-rail-btn h-8 border border-[var(--border)] px-3 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              onClick={onClose}
              disabled={launching}
            >
              Cancel
            </button>
            <button
              type="button"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--text-primary)] px-3.5 text-[12px] font-medium text-[var(--bg)] transition-opacity hover:opacity-90 disabled:opacity-45"
              onClick={() => void handleLaunch()}
              disabled={!selectedTarget || launching}
            >
              <ArrowRightLeft size={13} />
              {launching
                ? "Opening…"
                : selectedTarget
                  ? `Continue in ${selectedTarget.label}`
                  : "Continue"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

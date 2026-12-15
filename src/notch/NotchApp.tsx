import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  computeNotchShapeMetrics,
  NOTCH_SHADOW_BLUR,
  NOTCH_SHADOW_OFFSET_Y,
  NOTCH_WING_MIN_WIDTH,
  type NotchAgentSummary,
  type NotchDrawerTab,
  type NotchJumpTarget,
  type NotchMiniChatMessage,
  type NotchMiniChatThread,
  type NotchSnapshot,
} from "../../shared/notch-island";
import { PendingCard } from "./PendingCard";
import {
  BrandBadge,
  DOCK_ART,
  harnessAccentColor,
  humanizeToolName,
  IconBack,
  IconChatBubble,
  IconChevron,
  IconClose,
  IconCrown,
  IconFolder,
  IconGauge,
  IconOpenExternal,
  IconRefresh,
  IconSendArrow,
  NotchMarkdown,
  NotchOrbit,
  resolveHarnessIcon,
  stripMarkdownInline,
} from "./notchVisuals";

const NotchEar: React.FC<{ side: "left" | "right"; size: number }> = ({ side, size }) => (
  <svg
    className="notch-ear"
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    aria-hidden="true"
  >
    {side === "left" ? (
      <path d="M16 0H0C8.837 0 16 7.163 16 16V0Z" fill="#000000" />
    ) : (
      <path d="M0 0H16C7.163 0 0 7.163 0 16V0Z" fill="#000000" />
    )}
  </svg>
);

const PingDot: React.FC = () => <span className="notch-ping" aria-hidden="true" />;

function formatResetRelative(iso?: string): string {
  if (!iso) return "";
  const ms = Date.parse(iso) - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return "resetting soon";
  const mins = Math.round(ms / 60_000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  if (hrs < 24) return rem > 0 ? `${hrs}h ${rem}m` : `${hrs}h`;
  const days = Math.floor(hrs / 24);
  return `${days}d ${hrs % 24}h`;
}

function usageBarColor(pct: number): string {
  if (pct >= 92) return "var(--n-coral)";
  if (pct >= 75) return "var(--n-brass)";
  return "var(--n-sage)";
}

type GroupedThreadItem =
  | { kind: "message"; msg: NotchMiniChatMessage }
  | { kind: "tools"; id: string; tools: NotchMiniChatMessage[] };

function groupChatMessages(messages: NotchMiniChatMessage[]): GroupedThreadItem[] {
  const out: GroupedThreadItem[] = [];
  for (const m of messages) {
    if (m.role === "tool") {
      const prev = out[out.length - 1];
      if (prev && prev.kind === "tools") {
        prev.tools.push(m);
      } else {
        out.push({ kind: "tools", id: m.id, tools: [m] });
      }
    } else {
      out.push({ kind: "message", msg: m });
    }
  }
  return out;
}

const ToolActivityGroup: React.FC<{ tools: NotchMiniChatMessage[] }> = ({ tools }) => {
  const [open, setOpen] = useState(false);
  const hasRunning = tools.some((t) => t.toolStatus === "running");
  const hasError = tools.some((t) => t.toolStatus === "error");
  const labels = tools.map((t) => humanizeToolName(t.toolName));
  const summary =
    labels.length === 1
      ? labels[0]
      : `${labels.length} steps · ${labels.slice(0, 2).join(", ")}${labels.length > 2 ? "…" : ""}`;

  return (
    <div className="n-tool-group">
      <button
        type="button"
        className="n-tool-toggle"
        onClick={() => setOpen((v) => !v)}
      >
        <IconChevron open={open} size={9} />
        {hasRunning ? (
          <NotchOrbit size={15} />
        ) : (
          <span
            className={`notch-dot ${hasError ? "notch-dot--coral" : "notch-dot--sage"}`}
          />
        )}
        <span>{summary}</span>
      </button>
      {open && (
        <div className="n-tool-list">
          {tools.map((t) => (
            <span
              key={t.id}
              className={`n-tool-chip ${t.toolStatus === "error" ? "n-tool-chip--err" : "n-tool-chip--ok"}`}
            >
              <span
                className={`notch-dot ${
                  t.toolStatus === "running"
                    ? "notch-dot--brass"
                    : t.toolStatus === "error"
                      ? "notch-dot--coral"
                      : "notch-dot--sage"
                }`}
              />
              {humanizeToolName(t.toolName)}
            </span>
          ))}
        </div>
      )}
    </div>
  );
};

export const NotchApp: React.FC = () => {
  const [snapshot, setSnapshot] = useState<NotchSnapshot | null>(null);
  const [peekIndex, setPeekIndex] = useState(0);

  // Active chat thread (Direct Manager Chat or Agent Mini-Chat)
  const [chatThread, setChatThread] = useState<NotchMiniChatThread | null>(null);
  const [chatDraft, setChatDraft] = useState("");
  const [sendingChat, setSendingChat] = useState(false);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const api = window.feynest?.notch;
    if (!api) return;
    let alive = true;
    void api.getSnapshot().then((initial) => {
      if (alive && initial) setSnapshot(initial);
    });
    const unsub = api.onState((next) => {
      setSnapshot(next);
    });
    return () => {
      alive = false;
      unsub();
    };
  }, []);

  useEffect(() => {
    const len = snapshot?.pending.length ?? 0;
    if (len === 0) setPeekIndex(0);
    else if (peekIndex >= len) setPeekIndex(len - 1);
  }, [snapshot?.pending.length, peekIndex]);

  const activeChatTerminalId =
    snapshot?.surface === "drawer"
      ? snapshot.miniChatTerminalId ||
        (snapshot.activeTab === "manager"
          ? snapshot.managerTerminalId ||
            snapshot.agents.find((a) => a.isManager)?.terminalId ||
            snapshot.agents.find((a) => a.mode === "chat")?.terminalId ||
            null
          : null)
      : null;

  const activeChatAgent: NotchAgentSummary | null = useMemo(() => {
    if (!snapshot || !activeChatTerminalId) return null;
    return snapshot.agents.find((a) => a.terminalId === activeChatTerminalId) ?? null;
  }, [snapshot, activeChatTerminalId]);

  useEffect(() => {
    if (!activeChatTerminalId) {
      setChatThread(null);
      return;
    }
    let alive = true;
    void window.feynest.notch?.getMiniChat(activeChatTerminalId).then((thread) => {
      if (alive) setChatThread(thread);
    });
    return () => {
      alive = false;
    };
  }, [activeChatTerminalId, snapshot?.updatedAt]);

  useEffect(() => {
    if (chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    }
  }, [chatThread?.messages.length, chatThread?.tailLines.length, activeChatTerminalId]);

  const [switchUndo, setSwitchUndo] = useState<{
    previousDefaultId: string;
    message: string;
  } | null>(null);
  const switchUndoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleNotchSwitchAccount = useCallback(async (accountId: string) => {
    const res = await window.feynest.notch?.switchAccount?.(accountId);
    if (res?.ok && res.previousDefaultId && res.newLabel) {
      if (switchUndoTimerRef.current) clearTimeout(switchUndoTimerRef.current);
      const harnessName =
        res.harness === "claude"
          ? "Claude"
          : res.harness === "codex"
            ? "Codex"
            : res.harness === "antigravity"
              ? "Antigravity"
              : "Agent";
      setSwitchUndo({
        previousDefaultId: res.previousDefaultId,
        message:
          res.harness === "antigravity"
            ? `Active Antigravity sign-in → ${res.newLabel}`
            : `New ${harnessName} launches → ${res.newLabel} (running chats unchanged)`,
      });
      switchUndoTimerRef.current = setTimeout(() => {
        setSwitchUndo(null);
      }, 5000);
    }
  }, []);

  const handleNotchUndoSwitch = useCallback(async () => {
    if (!switchUndo) return;
    const prevId = switchUndo.previousDefaultId;
    if (switchUndoTimerRef.current) clearTimeout(switchUndoTimerRef.current);
    setSwitchUndo(null);
    await window.feynest.notch?.switchAccount?.(prevId);
  }, [switchUndo]);

  useEffect(() => {
    return () => {
      if (switchUndoTimerRef.current) clearTimeout(switchUndoTimerRef.current);
    };
  }, []);

  const setInteractiveFocus = useCallback((focused: boolean) => {
    void window.feynest.notch?.setInteractiveFocus(focused);
  }, []);

  const jumpTo = useCallback((target: NotchJumpTarget) => {
    void window.feynest.notch?.jump(target);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!snapshot || snapshot.surface === "hidden") return;
      if (e.key === "Escape") {
        e.preventDefault();
        if (snapshot.miniChatTerminalId) {
          void window.feynest.notch?.setMiniChat(null);
        } else if (snapshot.surface === "peek") {
          void window.feynest.notch?.dismissPeek();
        } else {
          void window.feynest.notch?.setExpanded(false);
        }
        return;
      }

      if (e.metaKey && !e.shiftKey && !e.altKey) {
        const key = e.key.toLowerCase();
        const activePending =
          snapshot.surface === "peek"
            ? snapshot.pending[peekIndex] ?? snapshot.pending[0]
            : snapshot.activeTab === "inbox"
              ? snapshot.pending[0]
              : null;

        if (activePending?.kind === "chat_approval" && (key === "y" || key === "a" || key === "n")) {
          e.preventDefault();
          const decision =
            key === "y" ? "allow_once" : key === "a" ? "allow_always" : "deny";
          void window.feynest.notch?.resolveApproval({
            terminalId: activePending.terminalId,
            requestId: activePending.requestId,
            decision,
          });
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [snapshot, peekIndex]);

  const handleSendChat = async () => {
    const tid = activeChatTerminalId;
    const text = chatDraft.trim();
    if (!tid || !text || sendingChat) return;
    setSendingChat(true);
    try {
      const ok = await window.feynest.notch?.sendReply(tid, text);
      if (ok) {
        setChatDraft("");
        const updated = await window.feynest.notch?.getMiniChat(tid);
        if (updated) setChatThread(updated);
      }
    } finally {
      setSendingChat(false);
    }
  };

  // Suppress CSS morph transition for 1 frame whenever switching displays or notch mode
  const [suppressAnim, setSuppressAnim] = useState(false);
  const prevDisplayKeyRef = useRef<string | null>(null);
  const displayKey = snapshot
    ? `${snapshot.geometry.displayId}:${snapshot.geometry.hasNotch ? "1" : "0"}:${snapshot.geometry.source}`
    : null;

  useEffect(() => {
    if (!displayKey) return;
    if (prevDisplayKeyRef.current !== null && prevDisplayKeyRef.current !== displayKey) {
      setSuppressAnim(true);
      let raf2 = 0;
      const raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => setSuppressAnim(false));
      });
      prevDisplayKeyRef.current = displayKey;
      return () => {
        cancelAnimationFrame(raf1);
        if (raf2) cancelAnimationFrame(raf2);
      };
    }
    prevDisplayKeyRef.current = displayKey;
    return undefined;
  }, [displayKey]);

  const groupedMessages = useMemo(
    () => (chatThread ? groupChatMessages(chatThread.messages) : []),
    [chatThread],
  );

  if (!snapshot || snapshot.surface === "hidden") {
    return null;
  }

  const { geometry, surface, agents, pending, usage, runningCount, urgentCount } = snapshot;
  const hasNotch = geometry.hasNotch;
  const hasActivity = runningCount > 0 || urgentCount > 0;
  const metrics = computeNotchShapeMetrics(geometry, surface, hasActivity);
  const compactRightWing = hasNotch && metrics.wingWidth < NOTCH_WING_MIN_WIDTH;
  const pillOrbitSize = metrics.bandHeight <= 26 ? 17 : metrics.bandHeight <= 29 ? 19 : 21;
  const isPill = surface === "pill";
  const isPeek = surface === "peek";
  const isDrawer = surface === "drawer";

  const selectTab = (tab: NotchDrawerTab) => {
    void window.feynest.notch?.setTab(tab);
  };

  const openFromPill = () => {
    void window.feynest.notch?.setExpanded(true, "manager");
  };

  const activePeekItem = pending[peekIndex] ?? pending[0];
  const showingSubMiniChat = isDrawer && Boolean(snapshot.miniChatTerminalId);

  // Deduplicated mini brand logos for the resting pill wings (up to 2 active agents)
  const pillLogos = (() => {
    const seen = new Set<string>();
    const list: string[] = [];
    const ordered = agents.filter((a) => a.status === "running" || a.status === "needs_you");
    const source = ordered.length > 0 ? ordered : agents;
    for (const a of source) {
      const icon = resolveHarnessIcon(a.harness);
      if (!seen.has(icon)) {
        seen.add(icon);
        list.push(icon);
      }
      if (list.length >= 2) break;
    }
    return list;
  })();

  const activeAgents = agents.filter((a) => a.status === "running" || a.status === "needs_you");
  const idleAgents = agents.filter((a) => a.status !== "running" && a.status !== "needs_you");

  const renderAgentLane = (agent: NotchAgentSummary) => (
    <div
      key={agent.terminalId}
      className={`notch-agent-row ${agent.status === "needs_you" ? "notch-agent-row--urgent" : ""}`}
      data-notch-agent={agent.terminalId}
      onClick={() => {
        void window.feynest.notch?.setMiniChat(agent.terminalId);
        setInteractiveFocus(true);
      }}
    >
      <BrandBadge
        src={resolveHarnessIcon(agent.harness)}
        tint={harnessAccentColor(agent.harness)}
        size={30}
        live={agent.status === "running"}
        urgent={agent.status === "needs_you"}
      />

      <div className="notch-agent-meta">
        <div className="notch-agent-title-line">
          <span className="notch-agent-name">{agent.name}</span>
          {agent.isManager && (
            <span className="notch-tag notch-tag--manager">
              <IconCrown size={10} /> Manager
            </span>
          )}
          {agent.harnessLabel.toLowerCase() !== agent.name.toLowerCase() && (
            <span className="notch-tag">{agent.harnessLabel}</span>
          )}
          {agent.folder && (
            <span className="notch-tag">
              <IconFolder size={10} /> {agent.folder}
            </span>
          )}
        </div>
        <div className="notch-agent-status">
          {stripMarkdownInline(agent.statusLine)}
        </div>
      </div>

      <div className="notch-row-actions" onClick={(e) => e.stopPropagation()}>
        {agent.status === "needs_you" ? (
          <PingDot />
        ) : agent.status === "running" ? (
          <NotchOrbit size={17} />
        ) : null}
        <button
          type="button"
          className="notch-btn notch-btn--ghost"
          title="Open Chat"
          onClick={() => {
            void window.feynest.notch?.setMiniChat(agent.terminalId);
            setInteractiveFocus(true);
          }}
        >
          <IconChatBubble size={12} /> Chat
        </button>
        <button
          type="button"
          className="notch-icon-btn"
          title="Jump to Node in Feynest"
          onClick={() => jumpTo({ kind: "terminal", terminalId: agent.terminalId })}
        >
          <IconOpenExternal size={12} />
        </button>
      </div>
    </div>
  );

  return (
    <div
      className={`notch-canvas ${suppressAnim ? "notch-no-anim" : ""}`}
      style={
        {
          "--n-shadow-y": `${NOTCH_SHADOW_OFFSET_Y}px`,
          "--n-shadow-blur": `${NOTCH_SHADOW_BLUR}px`,
        } as React.CSSProperties
      }
    >
      <div
        className={[
          "notch-island-outer",
          !isPill ? "notch-island-outer--lifted" : "",
          !hasNotch ? "notch-island-outer--external" : "",
        ].filter(Boolean).join(" ")}
        style={{
          marginTop: metrics.topOffset,
          transform: metrics.canvasOffsetX ? `translateX(${metrics.canvasOffsetX}px)` : undefined,
        }}
      >
        <NotchEar side="left" size={metrics.earSize} />

        <div
          className={[
            "notch-island",
            "notch-island--top-flush",
            hasNotch ? "notch-island--notched" : "notch-island--external",
            `notch-island--${surface}`,
          ].join(" ")}
          style={{
            width: metrics.bodyWidth,
            height: metrics.height,
          }}
          data-notch-surface={isPill ? (hasNotch ? "pill-notched" : "pill-external") : surface}
          data-notch-source={geometry.source}
          data-notch-display={geometry.displayId}
          onClick={isPill ? openFromPill : undefined}
        >
          {/* ========== TOP BEZEL BAND (Flush at y = 0; flanks physical camera cutout on notched displays) ========== */}
          <div
            className={`notch-band ${isDrawer ? "notch-band--drawer" : ""}`}
            style={{ height: metrics.bandHeight }}
            role={isDrawer ? "tablist" : undefined}
          >
            {isPill && (
              <>
                <div className="notch-wing notch-wing--left">
                  {hasActivity ? (
                    <span className="n-pill-metric">
                      {runningCount > 0 && pillLogos.length === 1 ? (
                        <>
                          <NotchOrbit icon={pillLogos[0]} size={pillOrbitSize} />
                          <span>{runningCount}</span>
                        </>
                      ) : (
                        <>
                          {pillLogos.length > 0 && (
                            <span className="n-mini-logo-stack">
                              {pillLogos.map((src) => (
                                <span key={src} className="n-mini-logo">
                                  <img src={src} alt="" draggable={false} />
                                </span>
                              ))}
                            </span>
                          )}
                          {runningCount > 0 && (
                            <>
                              <NotchOrbit size={15} />
                              <span>{runningCount}</span>
                            </>
                          )}
                        </>
                      )}
                    </span>
                  ) : pillLogos.length > 0 ? (
                    <span className="n-mini-logo n-mini-logo--quiet">
                      <img src={pillLogos[0]} alt="" draggable={false} />
                    </span>
                  ) : (
                    <span className="n-quiet-crown">
                      <IconCrown size={11} />
                    </span>
                  )}
                </div>

                {metrics.cutoutWidth > 0 && (
                  <div className="notch-cutout" style={{ width: metrics.cutoutWidth }} />
                )}

                <div className="notch-wing notch-wing--right">
                  {urgentCount > 0 ? (
                    <span className="n-pill-metric n-pill-metric--brass">
                      <PingDot />
                      <span>{urgentCount}</span>
                    </span>
                  ) : !hasNotch && agents.length > 0 ? (
                    <span className="n-pill-metric n-pill-metric--muted">
                      {agents.length}
                    </span>
                  ) : (
                    <span className="n-quiet-pip" />
                  )}
                </div>
              </>
            )}

            {isPeek && (
              <>
                <div className="notch-wing notch-wing--left">
                  <BrandBadge
                    src={
                      activePeekItem?.kind === "browser_ask"
                        ? DOCK_ART.browser
                        : activePeekItem?.kind === "task_ask"
                          ? DOCK_ART.task
                          : resolveHarnessIcon(activePeekItem?.harness)
                    }
                    tint={
                      activePeekItem?.kind === "browser_ask"
                        ? "rgba(108, 196, 176, 0.14)"
                        : activePeekItem?.kind === "task_ask"
                          ? "rgba(224, 183, 91, 0.14)"
                          : harnessAccentColor(activePeekItem?.harness)
                    }
                    size={20}
                  />
                  <span
                    style={{
                      fontSize: 12.5,
                      fontWeight: 600,
                      color: "var(--n-ink)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {activePeekItem?.kind === "task_ask"
                      ? `Task T-${activePeekItem.taskNumber}`
                      : activePeekItem?.agentName ?? "Agent"}
                  </span>
                </div>

                {metrics.cutoutWidth > 0 && (
                  <div className="notch-cutout" style={{ width: metrics.cutoutWidth }} />
                )}

                <div className="notch-wing notch-wing--right">
                  {metrics.wingWidth >= 140 && (
                    <span style={{ fontSize: 11.5, fontWeight: 600, color: "var(--n-brass)" }}>
                      Needs you
                    </span>
                  )}
                  <PingDot />
                  {pending.length > 1 && (
                    <span className="notch-cap-badge" style={{ marginLeft: 2 }}>
                      {peekIndex + 1}/{pending.length}
                    </span>
                  )}
                  <button
                    type="button"
                    className="notch-icon-btn"
                    onClick={() => void window.feynest.notch?.dismissPeek()}
                    title="Dismiss (Esc)"
                  >
                    <IconClose />
                  </button>
                </div>
              </>
            )}

            {isDrawer && (
              hasNotch ? (
                <>
                  <div className="notch-wing notch-wing--left">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={!showingSubMiniChat && snapshot.activeTab === "manager"}
                      className={`notch-cap-tab ${!showingSubMiniChat && snapshot.activeTab === "manager" ? "notch-cap-tab--active" : ""}`}
                      onClick={() => selectTab("manager")}
                    >
                      <IconCrown size={11} className="n-tab-crown" />
                      Manager
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={showingSubMiniChat || snapshot.activeTab === "agents"}
                      className={`notch-cap-tab ${showingSubMiniChat || snapshot.activeTab === "agents" ? "notch-cap-tab--active" : ""}`}
                      onClick={() => selectTab("agents")}
                    >
                      Agents
                      {agents.length > 0 && (
                        <span className="notch-cap-badge">{agents.length}</span>
                      )}
                    </button>
                  </div>

                  <div className="notch-cutout" style={{ width: metrics.cutoutWidth }} />

                  <div className="notch-wing notch-wing--right">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={!showingSubMiniChat && snapshot.activeTab === "inbox"}
                      className={`notch-cap-tab ${!showingSubMiniChat && snapshot.activeTab === "inbox" ? "notch-cap-tab--active" : ""}`}
                      onClick={() => selectTab("inbox")}
                    >
                      Inbox
                      {urgentCount > 0 && (
                        <span className="notch-cap-badge notch-cap-badge--warn">{urgentCount}</span>
                      )}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={!showingSubMiniChat && snapshot.activeTab === "usage"}
                      aria-label="Usage"
                      title="Usage"
                      className={`notch-cap-tab ${!showingSubMiniChat && snapshot.activeTab === "usage" ? "notch-cap-tab--active" : ""}`}
                      onClick={() => selectTab("usage")}
                    >
                      <IconGauge size={11} />
                      {!compactRightWing && " Usage"}
                    </button>
                    {!compactRightWing && <span className="n-bezel-sep" />}
                    <button
                      type="button"
                      className="notch-icon-btn"
                      onClick={() => jumpTo({ kind: "workdesk" })}
                      title="Bring Feynest to front"
                    >
                      <IconOpenExternal />
                    </button>
                    <button
                      type="button"
                      className="notch-icon-btn"
                      onClick={() => void window.feynest.notch?.setExpanded(false)}
                      title="Collapse (Esc)"
                    >
                      <IconClose />
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="notch-wing notch-wing--left">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={!showingSubMiniChat && snapshot.activeTab === "manager"}
                      className={`notch-cap-tab ${!showingSubMiniChat && snapshot.activeTab === "manager" ? "notch-cap-tab--active" : ""}`}
                      onClick={() => selectTab("manager")}
                    >
                      <IconCrown size={11} className="n-tab-crown" /> Manager
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={showingSubMiniChat || snapshot.activeTab === "agents"}
                      className={`notch-cap-tab ${showingSubMiniChat || snapshot.activeTab === "agents" ? "notch-cap-tab--active" : ""}`}
                      onClick={() => selectTab("agents")}
                    >
                      Agents
                      {agents.length > 0 && <span className="notch-cap-badge">{agents.length}</span>}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={!showingSubMiniChat && snapshot.activeTab === "inbox"}
                      className={`notch-cap-tab ${!showingSubMiniChat && snapshot.activeTab === "inbox" ? "notch-cap-tab--active" : ""}`}
                      onClick={() => selectTab("inbox")}
                    >
                      Inbox
                      {urgentCount > 0 && (
                        <span className="notch-cap-badge notch-cap-badge--warn">{urgentCount}</span>
                      )}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={!showingSubMiniChat && snapshot.activeTab === "usage"}
                      className={`notch-cap-tab ${!showingSubMiniChat && snapshot.activeTab === "usage" ? "notch-cap-tab--active" : ""}`}
                      onClick={() => selectTab("usage")}
                    >
                      Usage
                    </button>
                  </div>
                  <div className="notch-wing notch-wing--right" style={{ flex: "none" }}>
                    <button
                      type="button"
                      className="notch-icon-btn"
                      onClick={() => jumpTo({ kind: "workdesk" })}
                      title="Open Feynest"
                    >
                      <IconOpenExternal />
                    </button>
                    <button
                      type="button"
                      className="notch-icon-btn"
                      onClick={() => void window.feynest.notch?.setExpanded(false)}
                      title="Collapse (Esc)"
                    >
                      <IconClose />
                    </button>
                  </div>
                </>
              )
            )}
          </div>

          {/* ========== PEEK BODY (Direct-on-OLED Sikemux style — zero nested boxes!) ========== */}
          {isPeek && activePeekItem && (
            <div className="n-peek-stage">
              <PendingCard
                item={activePeekItem}
                compact
                onFocusInput={setInteractiveFocus}
                onJump={jumpTo}
              />
            </div>
          )}

          {/* ========== DRAWER STAGE ========== */}
          {isDrawer && (
            <div className="notch-content">
              {(showingSubMiniChat || snapshot.activeTab === "manager") ? (
                <div
                  className="notch-chat-wrap"
                  data-notch-view={showingSubMiniChat ? "mini-chat" : "manager-chat"}
                >
                  {activeChatTerminalId ? (
                    <>
                      <div className="notch-chat-subbar">
                        <div className="n-chat-identity">
                          {showingSubMiniChat && (
                            <button
                              type="button"
                              className="notch-icon-btn"
                              onClick={() => void window.feynest.notch?.setMiniChat(null)}
                              title="Back to Agents"
                            >
                              <IconBack />
                            </button>
                          )}
                          <BrandBadge
                            src={resolveHarnessIcon(chatThread?.harness ?? activeChatAgent?.harness)}
                            tint={harnessAccentColor(chatThread?.harness ?? activeChatAgent?.harness)}
                            size={28}
                            live={Boolean(chatThread?.running)}
                          />
                          <div className="n-chat-id-text">
                            <div className="n-chat-title-row">
                              <span className="notch-agent-name">
                                {chatThread?.agentName ?? activeChatAgent?.name ?? "Workdesk Manager"}
                              </span>
                              {!showingSubMiniChat && (
                                <span className="notch-tag notch-tag--manager">
                                  <IconCrown size={9.5} /> Manager
                                </span>
                              )}
                              {chatThread?.mode === "terminal" && (
                                <span className="notch-tag">CLI</span>
                              )}
                            </div>
                            <div className="n-chat-subline">
                              <span className={`n-status-pill ${chatThread?.running ? "" : "n-status-pill--idle"}`}>
                                {chatThread?.running ? (
                                  <>
                                    <NotchOrbit size={16} /> Working
                                  </>
                                ) : (
                                  <>
                                    <span className="notch-dot notch-dot--sage" /> Ready
                                  </>
                                )}
                              </span>
                              {snapshot.activeWorkdeskName && (
                                <span>· {snapshot.activeWorkdeskName}</span>
                              )}
                              {activeChatAgent?.folder && (
                                <span>· {activeChatAgent.folder}</span>
                              )}
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          className="notch-btn notch-btn--ghost"
                          onClick={() => jumpTo({ kind: "terminal", terminalId: activeChatTerminalId })}
                        >
                          <IconOpenExternal /> Open in Feynest
                        </button>
                      </div>

                      {!showingSubMiniChat && urgentCount > 0 && (
                        <button
                          type="button"
                          className="notch-inbox-strip"
                          onClick={() => selectTab("inbox")}
                        >
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                            <PingDot />
                            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {urgentCount} {urgentCount === 1 ? "item" : "items"} waiting for you
                              {pending[0]?.kind === "task_ask"
                                ? ` · T-${pending[0].taskNumber}: ${pending[0].text}`
                                : pending[0]?.kind === "chat_approval"
                                  ? ` · ${pending[0].agentName}: ${pending[0].headline}`
                                  : ""}
                            </span>
                          </span>
                          <span style={{ fontWeight: 600, flexShrink: 0 }}>Review →</span>
                        </button>
                      )}

                      <div className="notch-chat-messages" ref={chatScrollRef}>
                        {chatThread?.mode === "terminal" ? (
                          chatThread.tailLines.length > 0 ? (
                            <div className="n-terminal-well" style={{ maxHeight: "none", flex: 1 }}>
                              {chatThread.tailLines.join("\n")}
                            </div>
                          ) : (
                            <div className="notch-empty">No recent terminal output yet.</div>
                          )
                        ) : groupedMessages.length > 0 ? (
                          groupedMessages.map((entry) => {
                            if (entry.kind === "tools") {
                              return <ToolActivityGroup key={entry.id} tools={entry.tools} />;
                            }
                            const m = entry.msg;
                            if (m.role === "user") {
                              return (
                                <div key={m.id} className="n-msg-user">
                                  {m.text}
                                </div>
                              );
                            }
                            return (
                              <div key={m.id} className="n-msg-assistant">
                                <NotchMarkdown text={m.text} />
                              </div>
                            );
                          })
                        ) : (
                          <div className="notch-empty">
                            <BrandBadge
                              src={resolveHarnessIcon(chatThread?.harness ?? activeChatAgent?.harness)}
                              tint={harnessAccentColor(chatThread?.harness ?? activeChatAgent?.harness)}
                              size={36}
                            />
                            <div style={{ fontWeight: 600, color: "var(--n-ink)", marginTop: 2 }}>
                              {chatThread?.agentName ?? "Workdesk Manager"} is ready
                            </div>
                            <div style={{ fontSize: 12, maxWidth: 360 }}>
                              Talk to your Manager from anywhere on your Mac — no window switching needed.
                            </div>
                          </div>
                        )}
                      </div>

                      <div className="notch-composer-shell">
                        <div className="notch-composer">
                          <input
                            type="text"
                            className="notch-composer-input"
                            placeholder={
                              chatThread?.mode === "terminal"
                                ? `Send input to ${chatThread.agentName}…`
                                : `Message ${chatThread?.agentName ?? "Manager"}…`
                            }
                            value={chatDraft}
                            onFocus={() => setInteractiveFocus(true)}
                            onChange={(e) => setChatDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && !e.shiftKey) {
                                e.preventDefault();
                                void handleSendChat();
                              }
                            }}
                          />
                          <button
                            type="button"
                            className="n-send-circle"
                            disabled={sendingChat || !chatDraft.trim()}
                            onClick={() => void handleSendChat()}
                            title="Send (Enter)"
                          >
                            <IconSendArrow />
                          </button>
                        </div>
                      </div>
                    </>
                  ) : (
                    <div className="notch-empty">
                      <IconCrown size={24} className="n-tab-crown" />
                      <div style={{ fontWeight: 600, color: "var(--n-ink)" }}>
                        No active Manager yet
                      </div>
                      <div style={{ fontSize: 12, maxWidth: 360 }}>
                        Assign a Manager on your Feynest workdesk or open any agent — its live conversation appears right here.
                      </div>
                      <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
                        <button
                          type="button"
                          className="notch-btn notch-btn--primary"
                          onClick={() => jumpTo({ kind: "workdesk" })}
                        >
                          <IconOpenExternal /> Open Feynest
                        </button>
                        {agents.length > 0 && (
                          <button
                            type="button"
                            className="notch-btn"
                            onClick={() => selectTab("agents")}
                          >
                            View {agents.length} Agents
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="notch-body-scroll">
                  {/* TAB: AGENTS */}
                  {snapshot.activeTab === "agents" && (
                    agents.length === 0 ? (
                      <div className="notch-empty">
                        <BrandBadge src={DOCK_ART.claude} tint="rgba(217, 119, 87, 0.14)" size={36} />
                        <div style={{ fontWeight: 600, color: "var(--n-ink)" }}>
                          No active agents right now
                        </div>
                        <div style={{ fontSize: 12, maxWidth: 380 }}>
                          Start Claude, Codex, OpenCode, Antigravity, any ACP agent, or a Custom CLI in Feynest — it will appear here automatically.
                        </div>
                        <button
                          type="button"
                          className="notch-btn notch-btn--primary"
                          onClick={() => jumpTo({ kind: "workdesk" })}
                        >
                          <IconOpenExternal /> Open Feynest
                        </button>
                      </div>
                    ) : (
                      <>
                        {activeAgents.length > 0 && (
                          <>
                            <div className="n-eyebrow">
                              <span>Active · {activeAgents.length}</span>
                            </div>
                            {activeAgents.map(renderAgentLane)}
                          </>
                        )}
                        {idleAgents.length > 0 && (
                          <>
                            <div className="n-eyebrow" style={{ marginTop: activeAgents.length > 0 ? 4 : 0 }}>
                              <span>Ready · {idleAgents.length}</span>
                            </div>
                            {idleAgents.map(renderAgentLane)}
                          </>
                        )}
                      </>
                    )
                  )}

                  {/* TAB: INBOX */}
                  {snapshot.activeTab === "inbox" && (
                    pending.length === 0 ? (
                      <div className="notch-empty">
                        <div style={{ fontWeight: 600, color: "var(--n-ink)" }}>All clear</div>
                        <div style={{ fontSize: 12, maxWidth: 380 }}>
                          Tool approvals, agent questions, Custom CLI prompts, Browser asks, and Task questions appear here.
                        </div>
                      </div>
                    ) : (
                      pending.map((item) => (
                        <PendingCard
                          key={item.id}
                          item={item}
                          onFocusInput={setInteractiveFocus}
                          onJump={jumpTo}
                        />
                      ))
                    )
                  )}

                  {/* TAB: USAGE (TopDawg Branded Cards) */}
                  {snapshot.activeTab === "usage" && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                      <div className="n-eyebrow">
                        <span>Active provider quotas</span>
                        <button
                          type="button"
                          className="notch-btn notch-btn--ghost"
                          onClick={() => void window.feynest.notch?.refreshUsage()}
                        >
                          <IconRefresh /> Refresh
                        </button>
                      </div>

                      {switchUndo && (
                        <div
                          role="status"
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                            padding: "6px 10px",
                            borderRadius: 10,
                            background: "rgba(255,255,255,0.08)",
                            border: "1px solid rgba(255,255,255,0.14)",
                            fontSize: 11,
                            color: "var(--n-ink)",
                          }}
                        >
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {switchUndo.message}
                          </span>
                          <button
                            type="button"
                            className="notch-btn notch-btn--ghost"
                            style={{ padding: "2px 7px", fontSize: 10.5, fontWeight: 600 }}
                            onClick={() => void handleNotchUndoSwitch()}
                          >
                            Undo
                          </button>
                        </div>
                      )}

                      {usage.length === 0 ? (
                        <div className="notch-empty">
                          <div style={{ fontWeight: 600, color: "var(--n-ink)" }}>
                            No quota telemetry yet
                          </div>
                          <div style={{ fontSize: 12 }}>
                            Click Refresh to fetch Claude, Codex &amp; Antigravity limits, or start an agent turn.
                          </div>
                        </div>
                      ) : (
                        <div className="notch-usage-grid">
                          {usage.map((row) => (
                            <div key={row.id} className="notch-usage-card">
                              <div className="n-usage-head">
                                <div className="n-usage-brand">
                                  <BrandBadge
                                    src={resolveHarnessIcon(row.harness)}
                                    tint={harnessAccentColor(row.harness)}
                                    size={24}
                                  />
                                  <span
                                    style={{
                                      fontWeight: 600,
                                      fontSize: 12.2,
                                      color: "var(--n-ink)",
                                      overflow: "hidden",
                                      textOverflow: "ellipsis",
                                      whiteSpace: "nowrap",
                                    }}
                                  >
                                    {row.label}
                                  </span>
                                </div>
                                <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                                  {row.canSwitchDefault && row.accountId && (
                                    row.isDefault ? (
                                      <span
                                        style={{
                                          fontSize: 9.8,
                                          fontWeight: 600,
                                          padding: "2px 6px",
                                          borderRadius: 999,
                                          background: "rgba(212, 162, 78, 0.16)",
                                          color: "#e5b869",
                                        }}
                                      >
                                        Default
                                      </span>
                                    ) : (
                                      <button
                                        type="button"
                                        className="notch-btn notch-btn--ghost"
                                        style={{ padding: "2px 6px", fontSize: 10 }}
                                        title="Use for new launches (running chats stay bound)"
                                        onClick={() => void handleNotchSwitchAccount(row.accountId!)}
                                      >
                                        Use next
                                      </button>
                                    )
                                  )}
                                  {row.stale && (
                                    <span
                                      className="notch-tag"
                                      style={{
                                        background: "rgba(228, 226, 223, 0.08)",
                                        color: "var(--n-ink-2)",
                                      }}
                                      title="Live quota fetch failed; showing last cached snapshot"
                                    >
                                      Cached
                                    </span>
                                  )}
                                  <span
                                    className={`notch-tag ${
                                      row.status === "limited"
                                        ? "notch-tag--coral"
                                        : row.status === "warning"
                                          ? "notch-tag--amber"
                                          : "notch-tag--sage"
                                    }`}
                                  >
                                    {row.status === "limited"
                                      ? "Limited"
                                      : row.status === "warning"
                                        ? "Near limit"
                                        : "OK"}
                                  </span>
                                </div>
                              </div>
                              {row.windows.map((win, idx) => {
                                const pct = Math.max(0, Math.min(100, Math.round(win.usedPercent ?? 0)));
                                const label =
                                  win.label ||
                                  (win.kind === "session"
                                    ? "5h window"
                                    : win.kind === "weekly"
                                      ? "7d window"
                                      : win.kind === "monthly"
                                        ? "Monthly"
                                        : win.window || "Limit");
                                return (
                                  <div key={`${row.id}:${idx}`} style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 11.2 }}>
                                      <span style={{ color: "var(--n-ink-2)" }}>{label}</span>
                                      <span style={{ color: "var(--n-ink)", fontFamily: "var(--n-mono)", fontSize: 11 }}>
                                        {win.spend
                                          ? `$${win.spend.usedUsd.toFixed(2)} / $${win.spend.limitUsd.toFixed(2)}`
                                          : `${pct}%`}
                                        {win.resetsAt ? (
                                          <span style={{ color: "var(--n-ink-3)", marginLeft: 6 }}>
                                            {formatResetRelative(win.resetsAt)}
                                          </span>
                                        ) : null}
                                      </span>
                                    </div>
                                    <div className="notch-meter-track">
                                      <div
                                        className="notch-meter-fill"
                                        style={{
                                          width: `${pct}%`,
                                          background: usageBarColor(pct),
                                        }}
                                      />
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        <NotchEar side="right" size={metrics.earSize} />
      </div>
    </div>
  );
};

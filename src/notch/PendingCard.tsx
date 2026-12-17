import React, { useState } from "react";
import type { ChatAnswers } from "../../shared/chat-events";
import type { NotchJumpTarget, NotchPendingItem } from "../../shared/notch-island";
import {
  BrandBadge,
  DOCK_ART,
  harnessAccentColor,
  humanizeToolName,
  IconOpenExternal,
  IconShield,
  resolveHarnessIcon,
} from "./notchVisuals";

interface PendingCardProps {
  item: NotchPendingItem;
  compact?: boolean;
  onFocusInput: (focused: boolean) => void;
  onJump: (target: NotchJumpTarget) => void;
}

/**
 * Feynest-native Ask & Approval Trays for every agent & surface:
 * - Built-in & Generic ACP tool approvals (`chat_approval`)
 * - Multi-question option trays (`chat_question`)
 * - Custom CLI & terminal-mode prompts (`terminal_prompt`)
 * - Browser big-step permission asks (`browser_ask`)
 * - Workdesk Task questions & approvals (`task_ask`)
 */
export const PendingCard: React.FC<PendingCardProps> = ({
  item,
  compact = false,
  onFocusInput,
  onJump,
}) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (item.kind === "chat_approval") {
    const resolve = async (decision: "allow_once" | "allow_always" | "deny") => {
      if (busy) return;
      setBusy(true);
      setError(null);
      try {
        const res = await window.feynest.notch?.resolveApproval({
          terminalId: item.terminalId,
          requestId: item.requestId,
          decision,
        });
        if (res && !res.ok && res.reason === "not_sent") {
          setError("That didn't reach the agent. Try again or open the chat.");
        } else if (res && !res.ok && res.reason === "invalid") {
          setError("The agent couldn't take that answer.");
        }
      } catch {
        setError("That didn't reach the agent. Try again or open the chat.");
      } finally {
        setBusy(false);
      }
    };

    const isShell = /bash|shell|command|exec|terminal/i.test(item.toolName);

    return (
      <div className="n-ask-tray n-ask-tray--urgent" data-notch-pending={item.id}>
        <div className="n-ask-head">
          <div className="n-ask-head-left">
            <BrandBadge
              src={resolveHarnessIcon(item.harness)}
              tint={harnessAccentColor(item.harness)}
              size={28}
              urgent
            />
            <div className="n-ask-head-meta">
              <div className="n-ask-eyebrow-row">
                <span className="n-ask-kind">{humanizeToolName(item.toolName)}</span>
                <span className="n-ask-source">· {item.agentName}</span>
              </div>
              {!isShell && <div className="n-ask-title">{item.headline}</div>}
            </div>
          </div>
          <button
            type="button"
            className="notch-icon-btn"
            onClick={() => onJump({ kind: "terminal", terminalId: item.terminalId })}
            title="Jump to agent in Feynest"
            aria-label="Jump to agent in Feynest"
          >
            <IconOpenExternal />
          </button>
        </div>

        {(isShell || item.preview) && (
          <div className="n-ask-body">
            {isShell && (
              <div className="n-terminal-well">
                <span className="n-terminal-prefix">$</span>
                {item.headline}
              </div>
            )}
            {item.preview && (
              <div className="n-terminal-well" style={{ color: "var(--n-ink-2)" }}>
                {item.preview}
              </div>
            )}
          </div>
        )}

        <div className="n-ask-foot">
          <button
            type="button"
            className="notch-btn notch-btn--primary"
            disabled={busy}
            onClick={() => void resolve("allow_once")}
          >
            Allow <span className="notch-kbd">⌘Y</span>
          </button>
          <button
            type="button"
            className="notch-btn"
            disabled={busy}
            onClick={() => void resolve("allow_always")}
          >
            Always <span className="notch-kbd">⌘A</span>
          </button>
          <button
            type="button"
            className="notch-btn notch-btn--deny"
            disabled={busy}
            onClick={() => void resolve("deny")}
            style={{ marginLeft: "auto" }}
          >
            Deny <span className="notch-kbd">⌘N</span>
          </button>
        </div>
        {error && <div className="n-ask-error">{error}</div>}
      </div>
    );
  }

  if (item.kind === "chat_question") {
    return (
      <ChatQuestionCard
        item={item}
        compact={compact}
        onFocusInput={onFocusInput}
        onJump={onJump}
      />
    );
  }

  if (item.kind === "terminal_prompt") {
    return (
      <TerminalPromptCard
        item={item}
        onFocusInput={onFocusInput}
        onJump={onJump}
      />
    );
  }

  if (item.kind === "browser_ask") {
    const answer = async (choice: "once" | "site" | "task" | "deny") => {
      if (busy) return;
      setBusy(true);
      try {
        await window.feynest.notch?.answerBrowser({ askId: item.askId, answer: choice });
      } finally {
        setBusy(false);
      }
    };

    let host = item.url;
    try {
      host = new URL(item.url).hostname.replace(/^www\./, "") || item.url;
    } catch {
      // Keep raw string
    }

    return (
      <div className="n-ask-tray n-ask-tray--urgent" data-notch-pending={item.id}>
        <div className="n-ask-head">
          <div className="n-ask-head-left">
            <BrandBadge
              src={DOCK_ART.browser}
              tint="rgba(108, 196, 176, 0.14)"
              size={28}
              urgent
            />
            <div className="n-ask-head-meta">
              <div className="n-ask-eyebrow-row">
                <span className="n-ask-kind n-ask-kind--browser" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                  <IconShield size={11} /> Browser
                </span>
                <span className="n-ask-source">· {item.agentName}</span>
                {host && <span className="notch-tag">{host}</span>}
                {item.riskKind && <span className="notch-tag notch-tag--amber">{item.riskKind}</span>}
              </div>
              <div className="n-ask-title">{item.what}</div>
            </div>
          </div>
          <button
            type="button"
            className="notch-icon-btn"
            onClick={() => onJump({ kind: "browser", cardId: item.cardId })}
            title="Jump to browser in Feynest"
            aria-label="Jump to browser in Feynest"
          >
            <IconOpenExternal />
          </button>
        </div>

        <div className="n-ask-foot">
          <button
            type="button"
            className="notch-btn notch-btn--primary"
            disabled={busy}
            onClick={() => void answer("once")}
          >
            Allow once
          </button>
          {item.allowSite && (
            <button
              type="button"
              className="notch-btn"
              disabled={busy}
              onClick={() => void answer("site")}
            >
              Allow on {host || "site"}
            </button>
          )}
          <button
            type="button"
            className="notch-btn notch-btn--deny"
            disabled={busy}
            onClick={() => void answer("deny")}
            style={{ marginLeft: "auto" }}
          >
            Deny
          </button>
        </div>
      </div>
    );
  }

  return <TaskAskCard item={item} onFocusInput={onFocusInput} onJump={onJump} />;
};

const ChatQuestionCard: React.FC<{
  item: Extract<NotchPendingItem, { kind: "chat_question" }>;
  compact: boolean;
  onFocusInput: (focused: boolean) => void;
  onJump: (target: NotchJumpTarget) => void;
}> = ({ item, compact, onFocusInput, onJump }) => {
  const [activeIdx, setActiveIdx] = useState(0);
  const [selected, setSelected] = useState<Record<string, string[]>>({});
  const [customText, setCustomText] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const q = item.questions[activeIdx] ?? item.questions[0];
  if (!q) return null;

  const chosen = selected[q.id] ?? [];

  const toggleOption = (label: string) => {
    setSelected((prev) => {
      const cur = prev[q.id] ?? [];
      if (q.multiSelect) {
        const next = cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label];
        return { ...prev, [q.id]: next };
      }
      return { ...prev, [q.id]: [label] };
    });
  };

  const submit = async () => {
    if (busy) return;
    const answers: ChatAnswers = {};
    for (const question of item.questions) {
      const picks = [...(selected[question.id] ?? [])];
      const typed = (customText[question.id] ?? "").trim();
      if (typed) picks.push(typed);
      if (picks.length > 0) answers[question.id] = picks;
    }
    if (Object.keys(answers).length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const res = await window.feynest.notch?.answerQuestion({
        terminalId: item.terminalId,
        requestId: item.requestId,
        answers,
      });
      if (res && !res.ok && res.reason === "not_sent") {
        setError("That didn't reach the agent. Your answer is still here, so you can try again.");
      } else if (res && !res.ok && res.reason === "invalid") {
        setError(
          res.problem === "too_long"
            ? "That answer is too long to send. Shorten it and try again."
            : res.problem === "too_many"
              ? "Too many choices selected. Remove some and try again."
              : "The agent couldn't take that answer.",
        );
      }
    } catch {
      setError("That didn't reach the agent. Your answer is still here, so you can try again.");
    } finally {
      setBusy(false);
    }
  };

  const skip = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await window.feynest.notch?.answerQuestion({
        terminalId: item.terminalId,
        requestId: item.requestId,
        answers: null,
      });
      if (res && !res.ok && res.reason === "not_sent") {
        setError("That didn't reach the agent. Try again or open the chat.");
      }
    } catch {
      setError("That didn't reach the agent. Try again or open the chat.");
    } finally {
      setBusy(false);
    }
  };

  const canSubmit = item.questions.some(
    (question) =>
      (selected[question.id]?.length ?? 0) > 0 || (customText[question.id] ?? "").trim().length > 0,
  );

  return (
    <div className="n-ask-tray n-ask-tray--urgent" data-notch-pending={item.id}>
      <div className="n-ask-head">
        <div className="n-ask-head-left">
          <BrandBadge
            src={resolveHarnessIcon(item.harness)}
            tint={harnessAccentColor(item.harness)}
            size={28}
            urgent
          />
          <div className="n-ask-head-meta">
            <div className="n-ask-eyebrow-row">
              <span className="n-ask-kind n-ask-kind--question">Question</span>
              <span className="n-ask-source">· {item.agentName}</span>
            </div>
            <div className="n-ask-title">{q.question}</div>
          </div>
        </div>
        <button
          type="button"
          className="notch-icon-btn"
          onClick={() => onJump({ kind: "terminal", terminalId: item.terminalId })}
          title="Jump to agent in Feynest"
          aria-label="Jump to agent in Feynest"
        >
          <IconOpenExternal />
        </button>
      </div>

      <div className="n-ask-body">
        {item.questions.length > 1 && (
          <div className="notch-q-tabs">
            {item.questions.map((question, idx) => (
              <button
                key={question.id}
                type="button"
                className={`notch-q-tab ${idx === activeIdx ? "notch-q-tab--active" : ""}`}
                onClick={() => setActiveIdx(idx)}
              >
                {question.header || `Step ${idx + 1}`}
              </button>
            ))}
          </div>
        )}

        {q.options && q.options.length > 0 && (
          <div className="n-ask-options" role={q.multiSelect ? "group" : "radiogroup"}>
            {q.options.slice(0, compact ? 3 : 6).map((opt, idx) => {
              const isSel = chosen.includes(opt.label);
              return (
                <button
                  key={opt.label}
                  type="button"
                  role={q.multiSelect ? "checkbox" : "radio"}
                  aria-checked={isSel}
                  className={`n-ask-option ${isSel ? "n-ask-option--selected" : ""}`}
                  onClick={() => toggleOption(opt.label)}
                >
                  <span className={`n-ask-radio ${q.multiSelect ? "n-ask-radio--multi" : ""}`}>
                    {isSel && (
                      <svg width="9" height="9" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M2.5 6.2 5 8.7 9.5 3.5" />
                      </svg>
                    )}
                  </span>
                  <span className="n-ask-option-text">
                    <span className="n-ask-option-label">
                      <span>{opt.label}</span>
                      {opt.recommended && (
                        <span className="notch-tag notch-tag--amber">Recommended</span>
                      )}
                    </span>
                    {opt.description && !compact && (
                      <span className="n-ask-option-desc">{opt.description}</span>
                    )}
                  </span>
                  {idx < 9 && <span className="n-kbd-chip">{idx + 1}</span>}
                </button>
              );
            })}
          </div>
        )}

        {(!q.options || q.allowOther) && (
          <input
            type={q.secret ? "password" : "text"}
            className="notch-input"
            placeholder={q.options ? "Or write another answer…" : "Type your answer…"}
            value={customText[q.id] ?? ""}
            onFocus={() => onFocusInput(true)}
            onChange={(e) => setCustomText((prev) => ({ ...prev, [q.id]: e.target.value }))}
            onKeyDown={(e) => {
              if (e.key === "Enter" && canSubmit) {
                e.preventDefault();
                void submit();
              }
            }}
          />
        )}
      </div>

      <div className="n-ask-foot">
        <button
          type="button"
          className="notch-btn notch-btn--primary"
          disabled={busy || !canSubmit}
          onClick={() => void submit()}
        >
          Send answer
        </button>
        <button
          type="button"
          className="notch-btn notch-btn--ghost"
          disabled={busy}
          onClick={() => void skip()}
          style={{ marginLeft: "auto" }}
        >
          Skip
        </button>
      </div>
      {error && <div className="n-ask-error">{error}</div>}
    </div>
  );
};

const TerminalPromptCard: React.FC<{
  item: Extract<NotchPendingItem, { kind: "terminal_prompt" }>;
  onFocusInput: (focused: boolean) => void;
  onJump: (target: NotchJumpTarget) => void;
}> = ({ item, onFocusInput, onJump }) => {
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);

  const send = async (text: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await window.feynest.notch?.answerTerminal(item.terminalId, text);
      setReply("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="n-ask-tray n-ask-tray--urgent" data-notch-pending={item.id}>
      <div className="n-ask-head">
        <div className="n-ask-head-left">
          <BrandBadge
            src={resolveHarnessIcon(item.harness)}
            tint={harnessAccentColor(item.harness)}
            size={28}
            urgent
          />
          <div className="n-ask-head-meta">
            <div className="n-ask-eyebrow-row">
              <span className="n-ask-kind">CLI Prompt</span>
              <span className="n-ask-source">· {item.agentName}</span>
            </div>
            <div className="n-ask-title">Waiting for terminal input</div>
          </div>
        </div>
        <button
          type="button"
          className="notch-icon-btn"
          onClick={() => onJump({ kind: "terminal", terminalId: item.terminalId })}
          title="Jump to agent in Feynest"
          aria-label="Jump to agent in Feynest"
        >
          <IconOpenExternal />
        </button>
      </div>

      {item.tailLines.length > 0 && (
        <div className="n-ask-body">
          <div className="n-terminal-well">{item.tailLines.join("\n")}</div>
        </div>
      )}

      <div className="n-ask-foot">
        <button
          type="button"
          className="notch-btn notch-btn--primary"
          disabled={busy}
          onClick={() => void send("y")}
        >
          Yes (y)
        </button>
        <button
          type="button"
          className="notch-btn notch-btn--deny"
          disabled={busy}
          onClick={() => void send("n")}
        >
          No (n)
        </button>
        <input
          type="text"
          className="notch-input"
          style={{ flex: 1, minWidth: 140, height: 29, padding: "0 10px" }}
          placeholder="Or type reply + Enter…"
          value={reply}
          onFocus={() => onFocusInput(true)}
          onChange={(e) => setReply(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && reply.trim()) {
              e.preventDefault();
              void send(reply.trim());
            }
          }}
        />
      </div>
    </div>
  );
};

const TaskAskCard: React.FC<{
  item: Extract<NotchPendingItem, { kind: "task_ask" }>;
  onFocusInput: (focused: boolean) => void;
  onJump: (target: NotchJumpTarget) => void;
}> = ({ item, onFocusInput, onJump }) => {
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async (text: string) => {
    if (busy || !text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await window.feynest.notch?.answerTask({
        workdesk: item.workdesk,
        taskId: item.taskId,
        requestId: item.requestId,
        text: text.trim(),
      });
      if (res?.ok) {
        setReply("");
      } else {
        setError(res?.error || "Couldn't submit reply — open the task in Feynest to respond.");
      }
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : "Couldn't submit reply — open the task in Feynest to respond.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="n-ask-tray" data-notch-pending={item.id}>
      <div className="n-ask-head">
        <div className="n-ask-head-left">
          <BrandBadge
            src={DOCK_ART.task}
            tint="rgba(224, 183, 91, 0.14)"
            size={28}
          />
          <div className="n-ask-head-meta">
            <div className="n-ask-eyebrow-row">
              <span className="n-ask-kind n-ask-kind--task">Task T-{item.taskNumber}</span>
              <span className="n-ask-source">· {item.taskTitle}</span>
            </div>
            <div className="n-ask-title">{item.text}</div>
            {item.why && <div className="n-ask-why">{item.why}</div>}
          </div>
        </div>
        <button
          type="button"
          className="notch-icon-btn"
          onClick={() =>
            onJump({ kind: "task", workdesk: item.workdesk, taskId: item.taskId })
          }
          title="Jump to task in Feynest"
          aria-label="Jump to task in Feynest"
        >
          <IconOpenExternal />
        </button>
      </div>

      {item.options && item.options.length > 0 ? (
        <div className="n-ask-body">
          <div className="n-ask-options">
            {item.options.map((opt, idx) => (
              <button
                key={opt}
                type="button"
                className="n-ask-option"
                disabled={busy}
                onClick={() => void send(opt)}
              >
                <span className="n-ask-radio" />
                <span className="n-ask-option-text">
                  <span className="n-ask-option-label">{opt}</span>
                </span>
                {idx < 9 && <span className="n-kbd-chip">{idx + 1}</span>}
              </button>
            ))}
          </div>
        </div>
      ) : item.requestKind === "approve" ? (
        <div className="n-ask-foot">
          <button
            type="button"
            className="notch-btn notch-btn--primary"
            disabled={busy}
            onClick={() => void send("Approved")}
          >
            Approve
          </button>
          <button
            type="button"
            className="notch-btn notch-btn--deny"
            disabled={busy}
            onClick={() => void send("Declined")}
            style={{ marginLeft: "auto" }}
          >
            Decline
          </button>
        </div>
      ) : (
        <div className="n-ask-foot">
          <input
            type="text"
            className="notch-input"
            style={{ flex: 1, height: 29, padding: "0 10px" }}
            placeholder="Reply to task…"
            value={reply}
            onFocus={() => onFocusInput(true)}
            onChange={(e) => setReply(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && reply.trim()) {
                e.preventDefault();
                void send(reply);
              }
            }}
          />
          <button
            type="button"
            className="notch-btn notch-btn--primary"
            disabled={busy || !reply.trim()}
            onClick={() => void send(reply)}
          >
            Send
          </button>
        </div>
      )}
      {error && <div className="n-ask-error">{error}</div>}
    </div>
  );
};

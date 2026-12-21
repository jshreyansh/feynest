import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeftRight, ArrowRight, ArrowUpRight, Check, Plus, X } from "lucide-react";
import { Dropdown, Segmented } from "../components/ui/parts";
import { useDismissLayer } from "../components/ui/dismissStack";
import {
  defaultConnectionType,
  isTwoWay,
  resolveConnectionType,
} from "../../shared/connection-types";
import {
  MAX_WIRE_PURPOSE_LENGTH,
  nodeContract,
  type Ability,
} from "../../shared/node-contracts";
import {
  flipConnectionInScene,
  setConnectionBrowserAccessInScene,
  setConnectionNoteModeInScene,
  setConnectionPlainInScene,
  setConnectionPurposeInScene,
  setConnectionTwoWayInScene,
  setConnectionTypeInScene,
  addRuleInScene,
  removeRuleInScene,
  setConnectionRoleInScene,
  setConnectionTrackingInScene,
} from "../actions/sceneConnectionActions";
import { WIRE_ROLES, isWireRole } from "../../shared/wire-tracking";
import { rulesOffered, type RuleTrigger } from "../../shared/wire-rules";
import type { ConnectionData } from "../stores/connectionStore";
import type { WireMessage } from "../stores/bridgeActivityStore";
import { abilitiesFor, endpointRole } from "./wireEnds";
import { sendChoices, sendOverWire } from "./wireSend";
import type { PayloadKind } from "../../shared/node-contracts";
import type { ConnectionEndpoint } from "../stores/connectionStore";
import { useT } from "../i18n/useT";

/**
 * Everything about one wire, opened by clicking it or its label.
 *
 * It answers "what does this wire do?" before offering anything to change:
 * the first lines say, in words, what each end can do to the other, worked
 * out from the nodes (shared/node-contracts.ts). Below that, the few things
 * the user decides: what the wire is for, whether it is live or just a link,
 * a read-only limit for a browser, which way it runs, and whether an agent's
 * finished replies are passed on automatically.
 *
 * Same surface and dismissal contract as ContextMenu: viewport flip, Escape
 * and click-away close it.
 */

interface Props {
  /** Screen coordinates of whatever opened it. */
  x: number;
  y: number;
  connection: ConnectionData;
  /** What the two ends are called, in the wire's direction. */
  fromName: string;
  toName: string;
  /** Newest first. */
  recent: WireMessage[];
  nameOf: (endpoint: WireMessage["source"]) => string;
  onClose: () => void;
}

const VIEWPORT_MARGIN = 8;

const ROW =
  "w-full px-3 py-1.5 text-left text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--fill-hover)] disabled:opacity-45 disabled:hover:bg-transparent transition-colors duration-quick rounded-[var(--radius-ctrl)]";

export function WirePanel({ x, y, connection, fromName, toName, recent, nameOf, onClose }: Props) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  const [purpose, setPurpose] = useState(connection.purpose ?? "");
  const [sendStatus, setSendStatus] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [sending, setSending] = useState(false);

  const type = resolveConnectionType(connection);
  const plain = type === "relates-to";
  const twoWay = isTwoWay(connection);
  const fromRole = endpointRole(connection.from);
  const toRole = endpointRole(connection.to);
  const forward = abilitiesFor(connection, connection.from);
  const backward = abilitiesFor(connection, connection.to);
  const bothStart = nodeContract(fromRole).startsThings && nodeContract(toRole).startsThings;
  const browserHead = toRole === "browser" && nodeContract(fromRole).startsThings;
  const readOnly = connection.limits?.browser === "read";
  const noteIntoAgent = (fromRole === "note" || fromRole === "task") && toRole === "agent";
  const agentToAgent = fromRole === "agent" && toRole === "agent";
  const tracking = connection.track ?? "auto";
  const reread = connection.noteMode === "reread";
  const replyRule =
    fromRole === "agent" && toRole === "browser"
      ? ("sends-replies-to" as const)
      : fromRole === "agent" && (toRole === "note" || toRole === "task")
        ? ("writes-to" as const)
        : null;

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const rect = node.getBoundingClientRect();
    let nx = x;
    let ny = y;
    if (nx + rect.width + VIEWPORT_MARGIN > window.innerWidth) {
      nx = Math.max(VIEWPORT_MARGIN, window.innerWidth - rect.width - VIEWPORT_MARGIN);
    }
    if (ny + rect.height + VIEWPORT_MARGIN > window.innerHeight) {
      ny = Math.max(VIEWPORT_MARGIN, window.innerHeight - rect.height - VIEWPORT_MARGIN);
    }
    setPos({ x: nx, y: ny });
  }, [x, y]);

  // Shared dismissStack registration: Escape closes only the topmost layer
  // and clicking inside a portaled Dropdown opened from WirePanel will never
  // dismiss WirePanel.
  useDismissLayer({
    open: true,
    onDismiss: onClose,
    containerRef: ref,
    dismissOnOutsideClick: true,
    dismissOnEscape: true,
  });

  // Typed purpose is saved when the panel goes away by any route, so
  // clicking off it never loses what was written.
  const purposeRef = useRef(purpose);
  purposeRef.current = purpose;
  useEffect(
    () => () => {
      if ((purposeRef.current.trim() || undefined) !== (connection.purpose ?? undefined)) {
        setConnectionPurposeInScene(connection.id, purposeRef.current);
      }
    },
    [connection.id, connection.purpose],
  );

  const describe = (node: string, other: string, abilities: Ability[], role: typeof fromRole, canSend: boolean) => {
    if (!nodeContract(role).startsThings) {
      return (canSend ? t.connection_starts_nothing_send : t.connection_starts_nothing).replace("{node}", node);
    }
    if (abilities.length === 0) return null;
    const words = abilities.map((ability) => t[`connection_ability_${ability}` as const]);
    const list =
      words.length > 1
        ? `${words.slice(0, -1).join(t.connection_can_join)}${t.connection_can_last}${words[words.length - 1]}`
        : words[0];
    return t.connection_can.replace("{node}", node).replace("{list}", list).replace("{other}", other);
  };

  // What each end can send to the other right now, tail first.
  const sends: Array<{ from: ConnectionEndpoint; other: string; payload: PayloadKind }> = plain
    ? []
    : [
        ...sendChoices(connection, connection.from).map((payload) => ({ from: connection.from, other: toName, payload })),
        ...sendChoices(connection, connection.to).map((payload) => ({ from: connection.to, other: fromName, payload })),
      ];
  const sendLabel = (payload: PayloadKind, other: string, toBrowser: boolean) => {
    const template =
      payload === "page" ? t.connection_send_page
      : payload === "selection" ? t.connection_send_selection
      : payload === "url" ? (toBrowser ? t.connection_send_url_open : t.connection_send_url)
      : t.connection_send_text;
    return template.replace("{other}", other);
  };
  const send = async (from: ConnectionEndpoint, other: string, payload: PayloadKind) => {
    setSending(true);
    setSendStatus(null);
    const outcome = await sendOverWire(connection, from, payload);
    setSending(false);
    if (!outcome.ok) setSendStatus({ tone: "error", text: t.connection_send_failed.replace("{detail}", outcome.detail) });
    else if (outcome.queued) {
      setSendStatus({
        tone: "ok",
        text: t.connection_send_queued.replace("{other}", other).replace("{n}", String(outcome.waiting ?? 1)),
      });
    } else setSendStatus({ tone: "ok", text: t.connection_send_sent });
  };

  // Rules: what is on the wire, and what else the two ends allow.
  const rules = plain ? [] : (connection.rules ?? []);
  const offered = rulesOffered(fromRole, toRole, plain).filter(
    (o) => !rules.some((r) => r.when === o.when && r.at === o.at),
  );
  const ruleSentence = (when: RuleTrigger, at: "from" | "to") => {
    const event = at === "from" ? fromName : toName;
    const other = at === "from" ? toName : fromName;
    const template = when === "turn_finished" ? t.connection_rule_turn_finished : t.connection_rule_console_error;
    return template.replace("{event}", event).replace("{other}", other);
  };

  const forwardLine = plain
    ? null
    : describe(fromName, toName, forward, fromRole, sends.some((s) => s.from === connection.from));
  const backwardLine =
    plain || !twoWay ? null : describe(toName, fromName, backward, toRole, sends.some((s) => s.from === connection.to));

  return createPortal(
    <div
      ref={ref}
      data-scene-box-select-block
      role="dialog"
      aria-label={t.connection_panel_aria}
      className="tc-float fixed z-[var(--z-inspector)] max-h-[min(560px,80vh)] overflow-y-auto py-1.5"
      style={{
        left: pos.x,
        top: pos.y,
        width: 304,
        borderRadius: 18,
        fontFamily: "var(--font-sans)",
      }}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div
        className="flex items-center gap-1.5 px-3.5 pb-2 pt-1 border-b border-[var(--divider)] text-[12px] font-medium text-[var(--text-primary)]"
        title={`${fromName} ${twoWay ? "⇄" : "→"} ${toName}`}
      >
        <span className="min-w-0 truncate">{fromName}</span>
        <span className="shrink-0 text-[var(--text-muted)]" aria-hidden="true">
          {twoWay ? <ArrowLeftRight size={13} strokeWidth={1.8} /> : <ArrowRight size={13} strokeWidth={1.8} />}
        </span>
        <span className="min-w-0 truncate">{toName}</span>
      </div>

      <div className="px-3.5 py-2 text-[12px] leading-snug text-[var(--text-secondary)] flex flex-col gap-1" data-testid="wire-does">
        {plain ? (
          <span className="text-[var(--text-muted)]">{t.connection_plain_note}</span>
        ) : (
          <>
            {forwardLine && <span>{forwardLine}</span>}
            {backwardLine && <span>{backwardLine}</span>}
          </>
        )}
      </div>

      <label className="block px-3.5 pb-2.5">
        <span className="tc-eyebrow block mb-1.5">
          {t.connection_purpose_label}
        </span>
        <input
          value={purpose}
          maxLength={MAX_WIRE_PURPOSE_LENGTH}
          placeholder={t.connection_purpose_placeholder}
          aria-label={t.connection_purpose_label}
          className="tc-input"
          data-size="sm"
          onChange={(event) => setPurpose(event.target.value.slice(0, MAX_WIRE_PURPOSE_LENGTH))}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              onClose();
            }
          }}
        />
      </label>

      <div className="px-3.5 pb-2">
        <Segmented
          as="radio"
          fill
          label={t.connection_panel_aria}
          value={plain ? "plain" : "live"}
          options={[
            { value: "live", label: t.connection_live },
            { value: "plain", label: t.connection_plain },
          ]}
          onChange={(next) => setConnectionPlainInScene(connection.id, next === "plain")}
        />
      </div>

      {!plain && browserHead && (
        <div className="px-3.5 pb-2">
          <Segmented
            as="radio"
            fill
            label="Browser access"
            value={readOnly ? "read" : "drive"}
            options={[
              { value: "drive", label: t.connection_access_drive },
              { value: "read", label: t.connection_access_read },
            ]}
            onChange={(next) => setConnectionBrowserAccessInScene(connection.id, next)}
          />
        </div>
      )}

      {!plain && noteIntoAgent && (
        <>
          <div className="px-3.5 pb-2">
            <Segmented
              as="radio"
              fill
              label="Note mode"
              value={reread ? "reread" : "send"}
              options={[
                { value: "send", label: t.connection_note_send },
                { value: "reread", label: t.connection_note_reread },
              ]}
              onChange={(next) => setConnectionNoteModeInScene(connection.id, next)}
            />
          </div>
          {reread && (
            <div className="px-3.5 pb-2 -mt-1 text-[11px] leading-snug text-[var(--text-muted)]">
              {t.connection_note_reread_hint}
            </div>
          )}
        </>
      )}

      {!plain && agentToAgent && (
        <div className="px-3.5 pb-2 flex flex-col gap-1.5">
          <label className="flex items-center justify-between gap-2 text-[12px] text-[var(--text-secondary)]">
            <span>{t.connection_role_label.replace("{other}", toName)}</span>
            <Dropdown
              label={t.connection_role_label.replace("{other}", toName)}
              value={connection.role ?? ""}
              options={[{ value: "", label: t.connection_role_none }, ...WIRE_ROLES.map((role) => ({ value: role as string, label: role }))]}
              onChange={(next) => setConnectionRoleInScene(connection.id, isWireRole(next) ? next : null)}
            />
          </label>
          <span className="tc-eyebrow">{t.connection_track_label}</span>
        </div>
      )}
      {!plain && agentToAgent && (
        <>
          <div className="px-3.5 pb-2">
            <Segmented
              as="radio"
              fill
              label={t.connection_track_label}
              value={tracking}
              options={[
                { value: "off", label: t.connection_track_off },
                { value: "auto", label: t.connection_track_auto },
                { value: "always", label: t.connection_track_always },
              ]}
              onChange={(mode) => setConnectionTrackingInScene(connection.id, mode)}
            />
          </div>
          <div className="px-3.5 pb-2 -mt-1 text-[11px] leading-snug text-[var(--text-muted)]">
            {(tracking === "auto"
              ? t.connection_track_hint_auto
              : tracking === "always"
                ? t.connection_track_hint_always
                : t.connection_track_hint_off
            ).replace("{other}", toName)}
          </div>
        </>
      )}

      {!plain && replyRule && (
        <div className="px-1.5">
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={type === replyRule}
            className={ROW}
            onClick={() =>
              setConnectionTypeInScene(
                connection.id,
                type === replyRule
                  ? defaultConnectionType(connection.from.kind, connection.to.kind)
                  : replyRule,
              )
            }
          >
            <span className="flex items-center justify-between gap-3">
              <span>{replyRule === "sends-replies-to" ? t.connection_reply_rule_browser : t.connection_reply_rule_note}</span>
              <span className={type === replyRule ? "text-[var(--text-primary)]" : "text-[var(--text-muted)]"}>
                {type === replyRule ? <Check size={13} strokeWidth={2.2} aria-hidden="true" /> : null}
              </span>
            </span>
          </button>
        </div>
      )}

      {(rules.length > 0 || offered.length > 0) && (
        <div className="mt-1 pt-1.5 border-t border-[var(--divider)]" data-testid="wire-rules">
          <div className="tc-eyebrow px-3.5 pb-1">
            {t.connection_rules_heading}
          </div>
          {rules.map((rule) => (
            <div key={rule.id} className="px-3.5 py-1.5 flex items-start justify-between gap-2 text-[12px]">
              <span className="text-[var(--text-secondary)] leading-snug">
                {ruleSentence(rule.when, rule.at)}
                <span className="block text-[11px] text-[var(--text-muted)]">
                  {rule.consent === "always" ? t.connection_rule_always : t.connection_rule_asks}
                </span>
              </span>
              <button
                type="button"
                aria-label={t.connection_rule_remove}
                title={t.connection_rule_remove}
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-ctrl)] text-[var(--text-muted)] hover:bg-[var(--status-err-soft)] hover:text-[var(--status-err-ink)]"
                onClick={() => removeRuleInScene(connection.id, rule.id)}
              >
                <X size={12} strokeWidth={1.8} aria-hidden="true" />
              </button>
            </div>
          ))}
          {offered.map((o) => (
            <div key={`${o.when}:${o.at}`} className="px-1.5">
              <button
                type="button"
                className={`${ROW} flex items-center gap-1.5`}
                onClick={() => addRuleInScene(connection.id, o.when, o.at)}
              >
                <Plus size={12} strokeWidth={1.8} className="shrink-0" aria-hidden="true" />
                <span className="min-w-0 truncate">{ruleSentence(o.when, o.at)}</span>
              </button>
            </div>
          ))}
        </div>
      )}

      {sends.length > 0 && (
        <div className="mt-1 pt-1.5 border-t border-[var(--divider)]">
          <div className="tc-eyebrow px-3.5 pb-1">
            {t.connection_send_heading}
          </div>
          {sends.map(({ from, other, payload }) => {
            const toBrowser = (from === connection.from ? toRole : fromRole) === "browser";
            return (
              <div key={`${from.kind}:${from.id}:${payload}`} className="px-1.5">
                <button
                  type="button"
                  className={`${ROW} flex items-center gap-1.5`}
                  disabled={sending}
                  onClick={() => void send(from, other, payload)}
                >
                  <ArrowUpRight size={12} strokeWidth={1.8} className="shrink-0" aria-hidden="true" />
                  <span className="min-w-0 truncate">{sendLabel(payload, other, toBrowser)}</span>
                </button>
              </div>
            );
          })}
          {sendStatus && (
            <div
              role="status"
              className={`px-3.5 pb-1.5 pt-1 text-[11px] leading-snug ${
                sendStatus.tone === "error" ? "text-[var(--status-err-ink)]" : "text-[var(--status-ok-ink)]"
              }`}
            >
              {sendStatus.text}
            </div>
          )}
        </div>
      )}

      <div className="mt-1 pt-1.5 border-t border-[var(--divider)] px-1.5">
        <button
          type="button"
          className={`${ROW} flex items-center gap-1.5`}
          disabled={twoWay}
          onClick={() => {
            flipConnectionInScene(connection.id);
            onClose();
          }}
        >
          <ArrowLeftRight size={12} strokeWidth={1.8} className="shrink-0" aria-hidden="true" />
          <span>{t.connection_flip}</span>
        </button>
        {bothStart && (
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={twoWay}
            className={ROW}
            onClick={() => setConnectionTwoWayInScene(connection.id, !twoWay)}
          >
            <span className="flex items-center justify-between gap-3">
              <span className="flex items-center gap-1.5">
                <ArrowLeftRight size={12} strokeWidth={1.8} className="shrink-0" aria-hidden="true" />
                <span>{t.connection_two_way}</span>
              </span>
              <span className={twoWay ? "text-[var(--text-primary)]" : "text-[var(--text-muted)]"}>
                {twoWay ? <Check size={13} strokeWidth={2.2} aria-hidden="true" /> : null}
              </span>
            </span>
          </button>
        )}
      </div>

      {recent.length > 0 && (
        <div className="mt-1 pt-1.5 border-t border-[var(--divider)] px-3.5 py-1">
          <div className="tc-eyebrow mb-1">
            {t.connection_recent_heading}
          </div>
          {recent.map((message) => (
            <div key={message.requestId} className="text-[11px] leading-snug py-0.5 truncate" title={message.preview ?? ""}>
              <span className="text-[var(--text-muted)]">
                {nameOf(message.source)} → {nameOf(message.target)}:
              </span>{" "}
              <span className={message.status === "failed" ? "text-[var(--status-err-ink)]" : "text-[var(--text-secondary)]"}>
                {message.preview ?? "—"}
                {message.status === "failed" ? ` · ${t.connection_message_failed}` : ""}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>,
    document.body,
  );
}

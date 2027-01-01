import { useEffect, useRef, useState, type RefObject } from "react";
import { MessageSquare } from "lucide-react";
import { pinNote, pinPointAt, type PinContext, type PinPoint } from "../../shared/browser-pin";
import { sendPinnedComment } from "../actions/sendPinnedComment";
import { findTerminal } from "../actions/terminalLookup";
import { useDismissLayer } from "../components/ui/dismissStack";
import { Button, TextArea } from "../components/ui/parts";
import { useT } from "../i18n/useT";
import { useNotificationStore } from "../stores/notificationStore";
import { TERMINAL_TYPE_CONFIG } from "../terminal/terminalTypeConfig";

/** In the tile's header, on pages this computer serves. */
export function PinCommentButton({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  const t = useT();
  return (
    <button
      type="button"
      className="tc-br-btn"
      data-browser-pin=""
      aria-pressed={on}
      aria-label={t.browser_pin}
      title={t.browser_pin_hint}
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
    >
      <MessageSquare size={14} strokeWidth={1.75} aria-hidden="true" />
    </button>
  );
}

/**
 * Over the page while a comment is being pinned: it takes the click, so the
 * page never does. Then a small box at the spot, for the words. What's at the
 * spot is read when it's clicked, so a page that changes meanwhile doesn't
 * change what the comment is about.
 */
export function BrowserPinLayer({ cardId, url, spawnedBy, onPick, onClose }: { cardId: string; url: string; spawnedBy?: string; onPick?: () => void; onClose: () => void }) {
  const t = useT();
  const layer = useRef<HTMLDivElement>(null);
  const [spot, setSpot] = useState<{ point: PinPoint; url: string; context: PinContext | null } | null>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useDismissLayer({ open: true, onDismiss: onClose, containerRef: layer });

  const pick = async (point: PinPoint) => {
    onPick?.();
    setSpot({ point, url, context: null });
    const result = await window.feynest.browser.pinContext(cardId, point).catch(() => ({ ok: false as const, reason: "failed" as const }));
    if (!alive.current) return;
    if (result.ok) {
      // Another spot, or Esc, since: that one's answer isn't wanted.
      setSpot((now) => (now?.point === point ? { ...now, context: result.context } : now));
      return;
    }
    useNotificationStore.getState().notify("warn", t.browser_pin_refused[result.reason]);
    setSpot((now) => (now?.point === point ? null : now));
  };

  const send = async () => {
    const context = spot?.context;
    if (!context || !text.trim() || sending) return;
    setSending(true);
    const opener = spawnedBy ? findTerminal(spawnedBy)?.terminal : null;
    const name = opener && !opener.chatMode ? opener.customTitle?.trim() || TERMINAL_TYPE_CONFIG[opener.type]?.label || opener.title : undefined;
    const picture = context.picture ? new File([new Uint8Array(context.picture)], t.browser_pin_picture, { type: "image/png" }) : null;
    const taken = await sendPinnedComment(
      pinNote(t.browser_pin_note, text, context, name),
      spawnedBy,
      { sent: t.browser_pin_sent, copied: t.browser_pin_copied, failed: t.browser_pin_failed },
      { chatOnly: true, picture },
    );
    if (taken) onClose();
    else if (alive.current) setSending(false);
  };

  return (
    <div
      ref={layer}
      className="tc-br-pin"
      data-picking={spot ? undefined : ""}
      onMouseDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        if (spot || e.target !== e.currentTarget) return;
        const point = pinPointAt({ x: e.clientX, y: e.clientY }, e.currentTarget.getBoundingClientRect());
        if (point) void pick(point);
      }}
    >
      {!spot && (
        <div className="tc-br-pin-hint" role="status">
          {t.browser_pin_pick}
        </div>
      )}
      {spot && (
        <PinBox
          layer={layer}
          spot={spot.point}
          ready={!!spot.context}
          moved={spot.url !== url}
          about={spot.context?.element?.selector ?? null}
          text={text}
          onText={setText}
          sending={sending}
          onSend={() => void send()}
          onBack={() => setSpot(null)}
        />
      )}
    </div>
  );
}

function PinBox({ layer, spot, ready, moved, about, text, onText, sending, onSend, onBack }: {
  layer: RefObject<HTMLDivElement | null>;
  spot: PinPoint;
  ready: boolean;
  moved: boolean;
  about: string | null;
  text: string;
  onText: (text: string) => void;
  sending: boolean;
  onSend: () => void;
  onBack: () => void;
}) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  // Esc goes back to choosing a spot; what's typed stays.
  useDismissLayer({ open: true, onDismiss: onBack, containerRef: box, canDismiss: () => !sending });
  const right = spot.fx > 0.5;
  const up = spot.fy > 0.5;
  return (
    <>
      <span className="tc-br-pin-dot" style={{ left: `${spot.fx * 100}%`, top: `${spot.fy * 100}%` }} aria-hidden="true" />
      <div
        ref={box}
        role="dialog"
        aria-label={t.browser_pin}
        className="tc-br-pin-box"
        style={{
          ...(right ? { right: `max(8px, ${(1 - spot.fx) * 100}%)` } : { left: `max(8px, ${spot.fx * 100}%)` }),
          ...(up ? { bottom: `calc(${(1 - spot.fy) * 100}% + 12px)` } : { top: `calc(${spot.fy * 100}% + 12px)` }),
        }}
        onKeyDown={(e) => {
          // The canvas listens globally for single-key shortcuts.
          if (e.key !== "Escape") e.stopPropagation();
        }}
      >
        <TextArea
          autoFocus
          rows={3}
          value={text}
          aria-label={t.browser_pin_placeholder}
          placeholder={t.browser_pin_placeholder}
          onChange={(e) => onText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              onSend();
            }
          }}
        />
        {moved && <p className="tc-br-pin-note">{t.browser_pin_moved}</p>}
        <div className="tc-br-pin-foot">
          <span className="tc-br-pin-about" title={about ?? undefined}>{ready ? about ?? "" : t.browser_pin_reading}</span>
          <Button size="sm" tone="quiet" disabled={sending} onClick={onBack}>{t.browser_pin_back}</Button>
          <Button size="sm" tone="primary" disabled={!ready || !text.trim() || sending} onClick={onSend}>{t.browser_pin_send}</Button>
        </div>
      </div>
    </>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { KeyRound, Lock, User, X } from "lucide-react";
import {
  extractExactOriginSite,
  type BrowserAutofillMatch,
  type LoginFieldAnchorRect,
  type PendingSaveLoginOffer,
} from "../../shared/browser-logins";
import { getBrowserWebview } from "../canvas/browserWebviewRegistry";
import { Button, IconButton } from "../components/ui/parts";
import { useTileAsks } from "./browserDriving";

const POPOVER_W = 304;
const EDGE_PAD = 12;

interface PopoverPlacement {
  left?: number;
  right?: number;
  top: number;
  side: "below" | "above" | "corner";
  caretLeft?: number;
}

/**
 * Computes where to anchor the autofill popover inside the browser tile:
 * - Directly below the username/password input when its viewport rect is known.
 * - Flips above the input if there isn't enough room below.
 * - Falls back to top-right corner when the login form is inside a cross-origin
 *   iframe or off-screen (never spanning full-width over the top DrivenBar pill).
 */
function computeAutofillPlacement(
  anchor: LoginFieldAnchorRect | undefined,
  containerW: number,
  containerH: number,
  rowCount: number,
): PopoverPlacement {
  const estHeight = 68 + Math.min(rowCount, 3) * 48;
  if (!anchor || containerW <= 0 || containerH <= 0) {
    return { right: EDGE_PAD, top: EDGE_PAD, side: "corner" };
  }
  const scaleX = anchor.viewportWidth > 0 ? containerW / anchor.viewportWidth : 1;
  const scaleY = anchor.viewportHeight > 0 ? containerH / anchor.viewportHeight : 1;
  const fx = anchor.x * scaleX;
  const fy = anchor.y * scaleY;
  const fw = anchor.width * scaleX;
  const fh = anchor.height * scaleY;

  // If the field is scrolled out of the visible viewport, fall back to the top-right corner.
  if (fy + fh < 0 || fy > containerH || fx + fw < 0 || fx > containerW) {
    return { right: EDGE_PAD, top: EDGE_PAD, side: "corner" };
  }

  const width = Math.min(POPOVER_W, Math.max(220, containerW - EDGE_PAD * 2));
  const left = Math.max(EDGE_PAD, Math.min(fx, containerW - width - EDGE_PAD));
  const belowTop = fy + fh + 8;
  const hasRoomBelow = belowTop + estHeight <= containerH - EDGE_PAD;
  const aboveTop = fy - estHeight - 8;

  let top: number;
  let side: "below" | "above";
  if (hasRoomBelow || aboveTop < EDGE_PAD) {
    top = Math.min(belowTop, Math.max(EDGE_PAD, containerH - estHeight - EDGE_PAD));
    side = "below";
  } else {
    top = Math.max(EDGE_PAD, aboveTop);
    side = "above";
  }
  const targetCenter = fx + Math.min(fw, 48) / 2;
  const caretLeft = Math.max(18, Math.min(width - 18, targetCenter - left));
  return { left: Math.round(left), top: Math.round(top), side, caretLeft: Math.round(caretLeft) };
}

/**
 * Quiet, native-feel credential popovers inside a managed browser tile:
 * 1. Save login card (top-right sheet, never colliding with DrivenBar).
 * 2. Field-anchored autofill popover directly under/above the username or
 *    password input (main types directly; password never crosses into React).
 */
export function BrowserLoginBar({
  cardId,
  url,
  loading,
}: {
  cardId: string;
  url: string;
  loading: boolean;
}) {
  const asks = useTileAsks(cardId);
  const anchorRef = useRef<HTMLDivElement>(null);
  const [saveOffer, setSaveOffer] = useState<PendingSaveLoginOffer | null>(null);
  const [autofill, setAutofill] = useState<BrowserAutofillMatch | null>(null);
  const [dismissedUrl, setDismissedUrl] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [bounds, setBounds] = useState<{ w: number; h: number }>({ w: 0, h: 0 });

  const measureParent = useCallback(() => {
    const parent = anchorRef.current?.parentElement;
    if (!parent) return;
    const w = parent.clientWidth;
    const h = parent.clientHeight;
    setBounds((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
  }, []);

  useEffect(() => {
    measureParent();
    const parent = anchorRef.current?.parentElement;
    if (!parent || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measureParent);
    ro.observe(parent);
    return () => ro.disconnect();
  }, [measureParent]);

  // Listen for main-process offer-to-save events belonging to this tile.
  useEffect(() => {
    const api = window.feynest?.browserLogins;
    if (!api?.onSaveOffer) return;
    return api.onSaveOffer((offer) => {
      let ownWebContentsId: number | null = null;
      try {
        ownWebContentsId = getBrowserWebview(cardId)?.getWebContentsId() ?? null;
      } catch {
        ownWebContentsId = null;
      }
      const matchesCard = Boolean(offer.cardId && offer.cardId === cardId);
      const matchesWc = offer.webContentsId !== undefined && ownWebContentsId !== null && offer.webContentsId === ownWebContentsId;
      if (matchesCard || matchesWc) {
        setSaveOffer(offer);
        setStatusMsg(null);
      }
    });
  }, [cardId]);

  const probeAutofill = useCallback(async (): Promise<void> => {
    const origin = extractExactOriginSite(url);
    if (loading || !origin || dismissedUrl === url) return;
    const api = window.feynest?.browserLogins;
    if (!api?.matchesForPage) return;
    const match = await api.matchesForPage(cardId).catch(() => null);
    measureParent();
    if (match && match.logins.length > 0) {
      setAutofill(match);
    } else {
      setAutofill(null);
    }
  }, [cardId, url, loading, dismissedUrl, measureParent]);

  // Probe after navigation settles and clear stale save offers on cross-site nav.
  useEffect(() => {
    setAutofill(null);
    setStatusMsg(null);
    const origin = extractExactOriginSite(url);
    setSaveOffer((prev) => {
      if (!prev) return null;
      return origin && origin.site === prev.site ? prev : null;
    });
    if (loading || !origin || dismissedUrl === url) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      if (!cancelled) void probeAutofill();
    }, 650);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [cardId, url, loading, dismissedUrl, probeAutofill]);

  // Re-probe after user clicks inside the browser tile so SPA login modals
  // (e.g. clicking "Log in" without changing URL) anchor right under the fields.
  useEffect(() => {
    const origin = extractExactOriginSite(url);
    if (loading || !origin || dismissedUrl === url) return;
    const parent = anchorRef.current?.parentElement;
    if (!parent) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleProbe = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void probeAutofill();
      }, 450);
    };
    parent.addEventListener("pointerup", scheduleProbe, true);
    return () => {
      if (timer) clearTimeout(timer);
      parent.removeEventListener("pointerup", scheduleProbe, true);
    };
  }, [url, loading, dismissedUrl, probeAutofill]);

  const placement = useMemo(
    () => computeAutofillPlacement(autofill?.anchorRect, bounds.w, bounds.h, autofill?.logins.length ?? 0),
    [autofill, bounds.w, bounds.h],
  );

  // Invisible anchor stays mounted so we can measure the tile wrapper and listen for modal clicks.
  const sentinel = <div ref={anchorRef} className="pointer-events-none absolute inset-0" aria-hidden="true" />;

  // Never compete with an active agent ask dialog on the tile.
  if (asks.length > 0) return sentinel;

  if (saveOffer) {
    return (
      <>
        {sentinel}
        <div
          className="absolute top-3 right-3 z-[var(--z-popover)] w-[min(312px,calc(100%-24px))] rounded-[var(--radius-card)] border border-[var(--control-border)] bg-[var(--surface-pane)] p-3.5 text-[var(--text-primary)]"
          style={{ boxShadow: "var(--shadow-elev-2)" }}
          onMouseDown={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
          data-browser-save-offer=""
          role="dialog"
          aria-label="Save login"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-ctrl)] border border-[var(--divider)] bg-[var(--surface-inset)] text-[var(--text-primary)]">
                <KeyRound size={15} strokeWidth={1.8} aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <div className="text-[13px] font-semibold leading-tight text-[var(--text-primary)]">
                  Save login?
                </div>
                <div className="tc-mono mt-0.5 truncate text-[11.5px] text-[var(--text-secondary)]">
                  {saveOffer.site}
                </div>
              </div>
            </div>
            <IconButton
              label="Dismiss save login"
              size="sm"
              disabled={busy}
              onClick={async () => {
                await window.feynest?.browserLogins?.dismissSaveOffer(saveOffer.offerId);
                setSaveOffer(null);
              }}
            >
              <X size={14} strokeWidth={1.8} aria-hidden="true" />
            </IconButton>
          </div>

          <div className="mt-3 rounded-[var(--radius-ctrl)] border border-[var(--divider)] bg-[var(--surface-inset)] px-3 py-2">
            <div className="flex items-center gap-2 min-w-0">
              <User size={13} strokeWidth={1.75} className="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
              <span className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                {saveOffer.username}
              </span>
            </div>
            <div className="mt-1 flex items-center gap-1.5 text-[11px] text-[var(--text-metadata)]">
              <Lock size={11} strokeWidth={1.75} className="shrink-0" aria-hidden="true" />
              <span>Encrypted in your Mac Keychain</span>
            </div>
          </div>

          <div className="mt-3 flex items-center justify-between gap-2">
            <Button
              size="sm"
              tone="quiet"
              disabled={busy}
              onClick={async () => {
                await window.feynest?.browserLogins?.neverSaveOffer(saveOffer.offerId);
                setSaveOffer(null);
              }}
            >
              Never
            </Button>
            <div className="flex items-center gap-1.5">
              <Button
                size="sm"
                tone="quiet"
                disabled={busy}
                onClick={async () => {
                  await window.feynest?.browserLogins?.dismissSaveOffer(saveOffer.offerId);
                  setSaveOffer(null);
                }}
              >
                Not now
              </Button>
              <Button
                size="sm"
                tone="primary"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await window.feynest?.browserLogins?.acceptSaveOffer(saveOffer.offerId);
                    setSaveOffer(null);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Save
              </Button>
            </div>
          </div>
        </div>
      </>
    );
  }

  if (autofill && autofill.logins.length > 0) {
    const posStyle: React.CSSProperties = {
      top: placement.top,
      ...(placement.left !== undefined ? { left: placement.left } : { right: placement.right ?? EDGE_PAD }),
      width: `min(${POPOVER_W}px, calc(100% - ${EDGE_PAD * 2}px))`,
      boxShadow: "var(--shadow-elev-2)",
    };
    return (
      <>
        {sentinel}
        <div
          className="absolute z-[var(--z-popover)] rounded-[var(--radius-card)] border border-[var(--control-border)] bg-[var(--surface-pane)] p-2 text-[var(--text-primary)]"
          style={posStyle}
          onMouseDown={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
          data-browser-autofill-bar=""
          data-autofill-anchor={placement.side}
          role="dialog"
          aria-label={`Saved logins for ${autofill.site}`}
        >
          {placement.side !== "corner" && placement.caretLeft !== undefined && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute h-2.5 w-2.5 rotate-45 border-[var(--control-border)] bg-[var(--surface-pane)]"
              style={
                placement.side === "below"
                  ? { top: -5, left: placement.caretLeft - 5, borderTopWidth: 1, borderLeftWidth: 1 }
                  : { bottom: -5, left: placement.caretLeft - 5, borderBottomWidth: 1, borderRightWidth: 1 }
              }
            />
          )}

          <div className="flex items-center justify-between gap-2 px-1.5 pb-1.5">
            <div className="flex items-center gap-1.5 min-w-0">
              <KeyRound size={13} strokeWidth={1.85} className="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
              <span className="shrink-0 whitespace-nowrap text-[11.5px] font-medium text-[var(--text-secondary)]">Saved login</span>
              <span className="text-[11px] text-[var(--text-metadata)]" aria-hidden="true">·</span>
              <span className="tc-mono truncate text-[11.5px] text-[var(--text-metadata)]">{autofill.site}</span>
            </div>
            <IconButton
              label="Dismiss autofill"
              size="sm"
              onClick={() => {
                setDismissedUrl(url);
                setAutofill(null);
              }}
            >
              <X size={13} strokeWidth={1.8} aria-hidden="true" />
            </IconButton>
          </div>

          <div className="flex flex-col gap-1">
            {autofill.logins.slice(0, 3).map((login, idx) => (
              <button
                key={login.id}
                type="button"
                disabled={busy}
                className="group flex w-full items-center gap-2.5 rounded-[var(--radius-ctrl)] border border-transparent bg-[var(--surface-inset)] px-2.5 py-2 text-left transition-colors hover:border-[var(--control-border)] hover:bg-[var(--fill-hover)] disabled:opacity-50"
                onClick={async () => {
                  setBusy(true);
                  setStatusMsg(null);
                  try {
                    const res = await window.feynest?.browserLogins?.fillForPerson(cardId, login.id);
                    if (res?.ok) {
                      setAutofill(null);
                    } else if (res?.error) {
                      setStatusMsg(res.error);
                    }
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[var(--divider)] bg-[var(--surface-card)] text-[var(--text-secondary)] group-hover:text-[var(--text-primary)]">
                  <User size={13} strokeWidth={1.8} aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium leading-tight text-[var(--text-primary)]">
                    {login.username}
                  </span>
                  {login.label && (
                    <span className="mt-0.5 block truncate text-[11.5px] leading-tight text-[var(--text-secondary)]">
                      {login.label}
                    </span>
                  )}
                </span>
                <span
                  className={
                    idx === 0
                      ? "shrink-0 rounded-[var(--radius-pill)] bg-[var(--accent)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--accent-foreground)]"
                      : "shrink-0 rounded-[var(--radius-pill)] border border-[var(--control-border)] bg-[var(--surface-card)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--text-primary)]"
                  }
                >
                  {busy ? "Filling..." : "Fill"}
                </span>
              </button>
            ))}
          </div>

          {statusMsg && (
            <p role="alert" className="mt-1.5 px-1.5 text-[11.5px] leading-snug text-[var(--status-err-ink)]">
              {statusMsg}
            </p>
          )}
        </div>
      </>
    );
  }

  return sentinel;
}

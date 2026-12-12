import { useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { PickerPopover } from "../agents/AgentPicker";
import { getBrowserWebview } from "../canvas/browserWebviewRegistry";
import { useT } from "../i18n/useT";
import { useBrowserCardStore } from "../stores/browserCardStore";
import { useBrowserTabStateStore, useBrowserTabState } from "../stores/browserTabStateStore";
import { useChromeSyncStore } from "../stores/chromeSyncStore";
import { useIdentityStore } from "../stores/identityStore";
import { useNotificationStore } from "../stores/notificationStore";
import { useWorkdeskViewStore } from "../stores/workdeskViewStore";
import { BrowserLevelPanel, BrowserLevelShieldIcon, useEffectiveBrowserLevel } from "./BrowserLevelPicker";
import { openBrowserRecord } from "./BrowserRecord";
import { openBrowserNodeFind, resetBrowserNodeZoom, stepBrowserNodeZoom } from "./browserNodeCommands";
import { DEFAULT_BROWSER_ZOOM, clampBrowserZoom, formatBrowserZoom } from "./pageZoom";

/**
 * A browser node's ⋯ menu: the parts of Chrome's menu that matter on a
 * workdesk. Zoom, agent permission level, find, print, mute, the page's link,
 * the page in your own browser, recent downloads, developer tools, and syncing
 * logins from Chrome. Closing lives outside as a direct × button on the bar.
 */
export function BrowserNodeMenu({ cardId, connected }: { cardId: string; connected: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<"main" | "level">("main");
  const button = useRef<HTMLButtonElement>(null);
  const card = useBrowserCardStore((s) => s.cards[cardId]);
  const tab = useBrowserTabState(cardId);
  const downloads = useBrowserTabStateStore((s) => s.downloads);
  const syncing = useChromeSyncStore((s) => s.syncing);
  const hasImportedProfile = useIdentityStore((s) => Object.values(s.identities).some((i) => i.provenance?.source === "chrome"));
  const inGrid = useWorkdeskViewStore((s) => s.mode === "grid");
  const { level: agentLevel, label: agentLevelLabel } = useEffectiveBrowserLevel(cardId);

  if (!card) return null;
  const zoom = clampBrowserZoom(card.pageZoom ?? DEFAULT_BROWSER_ZOOM);
  const webview = () => getBrowserWebview(cardId) ?? null;
  const closeMenu = () => {
    setOpen(false);
    setView("main");
  };
  const run = (fn: () => void) => () => {
    closeMenu();
    fn();
  };

  return (
    <div className="shrink-0" onMouseDown={(e) => e.stopPropagation()}>
      <button
        ref={button}
        type="button"
        className="tc-br-btn"
        aria-label={t.browser_menu}
        title={t.browser_menu}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setView("main");
          setOpen((v) => !v);
        }}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <circle cx="8" cy="3.5" r="1.3" />
          <circle cx="8" cy="8" r="1.3" />
          <circle cx="8" cy="12.5" r="1.3" />
        </svg>
      </button>
      {open && button.current && (
        <PickerPopover
          anchor={button.current}
          align="right"
          role="menu"
          width={view === "level" ? 340 : 276}
          label={view === "level" ? t.browser_level_title : t.browser_menu}
          onClose={(refocus) => {
            closeMenu();
            if (refocus) button.current?.focus();
          }}
        >
          {view === "level" ? (
            <div className="max-h-[min(600px,78vh)] overflow-y-auto">
              <div className="flex items-center gap-1.5 border-b border-[var(--border)] px-2 pb-1.5 pt-0.5">
                <button
                  type="button"
                  className="tc-rail-btn inline-flex h-6 w-6 shrink-0 items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  aria-label={t.browser_menu}
                  onClick={() => setView("main")}
                >
                  <ChevronLeft size={14} strokeWidth={1.8} aria-hidden="true" />
                </button>
                <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-[var(--text-primary)]">
                  {t.browser_level_title}
                </span>
              </div>
              <BrowserLevelPanel cardId={cardId} />
            </div>
          ) : (
            <>
              <button
                type="button"
                role="menuitem"
                data-pick=""
                data-browser-level-menu-trigger=""
                className="tc-rail-btn flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[13px] text-[var(--text-primary)]"
                title={t.browser_level_button(agentLevelLabel)}
                onClick={() => setView("level")}
              >
                <span className={agentLevel === "full" ? "text-[var(--amber)]" : "text-[var(--text-secondary)]"}>
                  <BrowserLevelShieldIcon level={agentLevel} />
                </span>
                <span className="min-w-0 flex-1 truncate">{t.browser_level_menu_label}</span>
                <span className={`max-w-[116px] shrink-0 truncate text-[11px] ${agentLevel === "full" ? "text-[var(--amber)]" : "text-[var(--text-muted)]"}`}>
                  {agentLevelLabel}
                </span>
                <ChevronRight size={13} strokeWidth={1.7} className="shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
              </button>
              <Divider />
          {!connected && (
            <>
              <div className="flex items-center gap-1 px-2.5 py-1 text-[13px] text-[var(--text-primary)]">
                <span className="flex-1">{t.browser_menu_zoom}</span>
                <RoundButton label={t.browser_menu_zoom_out} onClick={() => stepBrowserNodeZoom(cardId, "out")}>
                  <path d="M3.5 8h9" />
                </RoundButton>
                <button
                  type="button"
                  className="tc-mono w-12 rounded py-0.5 text-center text-[12px] tabular-nums text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  title={t.browser_menu_zoom_reset}
                  onClick={() => resetBrowserNodeZoom(cardId)}
                >
                  {formatBrowserZoom(zoom)}
                </button>
                <RoundButton label={t.browser_menu_zoom_in} onClick={() => stepBrowserNodeZoom(cardId, "in")}>
                  <path d="M3.5 8h9M8 3.5v9" />
                </RoundButton>
                {!inGrid && (
                  <>
                    <span className="mx-1 h-5 w-px bg-[var(--border)]" aria-hidden="true" />
                    <RoundButton
                      label={t.browser_menu_full_size}
                      onClick={() => {
                        setOpen(false);
                        useWorkdeskViewStore.getState().showGrid({ kind: "browser", id: cardId });
                      }}
                    >
                      <path d="M3 6V3h3M13 6V3h-3M3 10v3h3M13 10v3h-3" />
                    </RoundButton>
                  </>
                )}
              </div>
              <Divider />
              <Item label={t.browser_menu_find} hint="⌘F" onClick={run(() => openBrowserNodeFind(cardId))} />
              <Item label={t.browser_menu_print} onClick={run(() => webview()?.print())} />
              <Item
                label={tab.muted ? t.browser_menu_unmute : t.browser_menu_mute}
                onClick={run(() => setBrowserNodeMuted(cardId, !tab.muted))}
              />
              <Divider />
            </>
          )}
          <Item
            label={t.browser_menu_copy_link}
            onClick={run(() => {
              void navigator.clipboard.writeText(card.url);
              useNotificationStore.getState().notify("info", t.browser_menu_link_copied);
            })}
          />
          <Item label={t.browser_menu_open_default} onClick={run(() => void window.feynest.browser.openInDefaultBrowser(card.url))} />
          {!connected && downloads.length > 0 && (
            <>
              <Divider />
              <div className="tc-eyebrow px-2.5 pb-0.5 pt-1">{t.browser_menu_downloads}</div>
              {downloads.map((d) => (
                <Item
                  key={d.revealToken}
                  label={d.filename}
                  hint={t.browser_menu_show_in_finder}
                  onClick={run(() => void window.feynest.browser.revealDownload(d.revealToken))}
                />
              ))}
            </>
          )}
          {!connected && (
            <>
              <Divider />
              {hasImportedProfile && (
                <Item
                  label={syncing ? t.browser_chrome_sync_running : t.browser_menu_sync_chrome}
                  disabled={syncing}
                  onClick={run(() => void useChromeSyncStore.getState().sync("manual"))}
                />
              )}
              <Item label={t.browser_menu_devtools} onClick={run(() => webview()?.openDevTools())} />
              <Item label={t.browser_menu_actions} onClick={run(() => openBrowserRecord(cardId))} />
            </>
          )}
            </>
          )}
        </PickerPopover>
      )}
    </div>
  );
}

export function setBrowserNodeMuted(cardId: string, muted: boolean): void {
  const wv = getBrowserWebview(cardId);
  if (!wv) return;
  try {
    wv.setAudioMuted(muted);
    useBrowserTabStateStore.getState().set(cardId, { muted });
  } catch {
    // Not attached yet: nothing is playing to mute.
  }
}

function Item({ label, hint, onClick, disabled, danger }: { label: string; hint?: string; onClick: () => void; disabled?: boolean; danger?: boolean }) {
  return (
    <button
      type="button"
      role="menuitem"
      data-pick=""
      disabled={disabled}
      className={`tc-rail-btn flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[13px] disabled:opacity-50 ${danger ? "text-[var(--red)]" : "text-[var(--text-primary)]"}`}
      onClick={onClick}
    >
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {hint && <span className="shrink-0 text-[11px] text-[var(--text-muted)]">{hint}</span>}
    </button>
  );
}

function RoundButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {children}
      </svg>
    </button>
  );
}

function Divider() {
  return <div className="mx-1 my-1 h-px bg-[var(--border)]" />;
}

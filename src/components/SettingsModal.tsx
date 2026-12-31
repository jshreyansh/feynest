import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useBodyScrollLock } from "../hooks/useBodyScrollLock";
import { useT } from "../i18n/useT";
import { useAccountsStore } from "../stores/accountsStore";
import { useProStore } from "../stores/proStore";
import {
  useSettingsModalStore,
  type SettingsPage,
  type SettingsSubpage,
} from "../stores/settingsModalStore";
import {
  eventToShortcut,
  useShortcutStore,
  type ShortcutMap,
} from "../stores/shortcutStore";
import { PlanAccountSettings } from "./PlanAccountSettings";
import { AdvancedPage } from "./settings/AdvancedPage";
import { AgentsPage } from "./settings/AgentsPage";
import { AppearancePage } from "./settings/AppearancePage";
import { BrowserPage } from "./settings/BrowserPage";
import { GeneralPage } from "./settings/GeneralPage";
import { NotificationsPage } from "./settings/NotificationsPage";
import { PhoneAlwaysOnPage } from "./settings/PhoneAlwaysOnPage";
import { SearchResultsView } from "./settings/SearchResultsView";
import { RAIL_NAV_PAGES, SettingsRail } from "./settings/SettingsRail";
import { ShortcutsPage } from "./settings/ShortcutsPage";
import { SignInsPage } from "./settings/SignInsPage";
import { searchSettings, type SettingsSearchItem } from "./settings/settingsSearch";
import { SettingsPageHeader } from "./settings/settingsShared";
import { focusInitialDialogTarget, trapDialogTabKey } from "./ui/ConfirmDialog";
import { isTargetInsideLayerOrAbove, useDismissLayer } from "./ui/dismissStack";

/** Search entries that point at a whole section rather than a row of the same id. */
const SECTION_OF_RESULT: Record<string, string> = {
  "notifications-notch": "notch-island",
  "appearance-font-family": "appearance-font",
  "shortcuts-next-needs-me": "shortcut-nextNeedsMe",
};

/** Brings a picked search result into view and marks it for a moment. */
function revealSetting(shell: HTMLElement | null, id: string) {
  const target = CSS.escape(SECTION_OF_RESULT[id] ?? id);
  const el = shell?.querySelector<HTMLElement>(`[data-setting-id="${target}"], [data-settings-section="${target}"]`);
  if (!el) return;
  el.scrollIntoView({ block: "center" });
  el.animate(
    [{ backgroundColor: "var(--fill-selected)" }, { backgroundColor: "var(--fill-selected)", offset: 0.5 }, { backgroundColor: "transparent" }],
    { duration: 1400, easing: "ease-out" },
  );
}

interface Props {
  onClose: () => void;
}

const RAIL_ORDER: readonly SettingsPage[] = ["account", ...RAIL_NAV_PAGES];

export function SettingsModal({ onClose }: Props) {
  useBodyScrollLock(true);
  const t = useT();

  const initialTab = useSettingsModalStore((s) => s.initialTab);
  const initialSubpage = useSettingsModalStore((s) => s.initialSubpage);
  const navigationSeq = useSettingsModalStore((s) => s.navigationSeq);

  const [page, setPage] = useState<SettingsPage>(initialTab);
  const [subpage, setSubpage] = useState<SettingsSubpage>(initialSubpage);
  const [searchQuery, setSearchQuery] = useState("");
  const [appVersion, setAppVersion] = useState<string | null>(null);

  const { shortcuts, setShortcut } = useShortcutStore();
  const [recordingKey, setRecordingKey] = useState<keyof ShortcutMap | null>(null);
  const [conflicts, setConflicts] = useState<Set<keyof ShortcutMap>>(new Set());

  const backdropRef = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const previouslyFocused = useRef<HTMLElement | null>(null);

  const dismissLayerId = useDismissLayer({
    open: true,
    onDismiss: onClose,
    containerRef: shellRef,
    canDismiss: () => !recordingKey,
  });

  // Escape cancels active shortcut recording before closing Settings.
  useDismissLayer({
    open: Boolean(recordingKey),
    onDismiss: () => setRecordingKey(null),
    containerRef: shellRef,
  });

  // Sync deep links if openSettings(...) is called again while mounted.
  useEffect(() => {
    setPage(initialTab);
    setSubpage(initialSubpage);
    setSearchQuery("");
  }, [initialTab, initialSubpage, navigationSeq]);

  // Populate rail status indicators (version, Pro account card, Sign-ins attention dot).
  useEffect(() => {
    window.feynest?.updater
      ?.getVersion()
      .then(setAppVersion)
      .catch(() => setAppVersion(null));

    const pro = useProStore.getState();
    if (!pro.state && !pro.loading) void pro.load();

    const accounts = useAccountsStore.getState();
    if (!accounts.loaded && !accounts.refreshing) void accounts.load();
  }, []);

  // Restore focus on close and move initial focus into the active rail target.
  useEffect(() => {
    previouslyFocused.current = document.activeElement as HTMLElement | null;
    requestAnimationFrame(() => {
      const first = shellRef.current?.querySelector<HTMLElement>(
        '[data-rail-active="true"]',
      );
      if (shellRef.current) {
        focusInitialDialogTarget(
          shellRef.current,
          first as HTMLButtonElement | null,
        );
      }
    });
    return () => {
      previouslyFocused.current?.focus?.();
    };
  }, []);

  const selectPage = useCallback((nextPage: SettingsPage) => {
    setPage(nextPage);
    setSubpage(null);
    setSearchQuery("");
    setRecordingKey(null);
  }, []);

  const handlePickSearchResult = useCallback((item: SettingsSearchItem) => {
    setPage(item.page);
    setSubpage(item.subpage);
    setSearchQuery("");
    setRecordingKey(null);
    requestAnimationFrame(() => revealSetting(shellRef.current, item.id));
  }, []);

  const handleReportProblem = useCallback(() => {
    window.dispatchEvent(new CustomEvent("feynest:open-bug-report"));
    onClose();
  }, [onClose]);

  const searchResults = useMemo(
    () => searchSettings(searchQuery),
    [searchQuery],
  );
  const isSearching = searchQuery.trim().length > 0;

  // Capture-phase keyboard handling:
  //   1. Shortcut recording absorbs keystrokes while active.
  //   2. Tab/Shift+Tab traps focus inside the dialog shell.
  //   3. Up/Down arrows cycle rail items when a rail item has focus.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (recordingKey) {
        e.preventDefault();
        e.stopPropagation();
        const shortcut = eventToShortcut(e);
        if (!shortcut) return;
        const conflicting = Object.entries(shortcuts).find(
          ([k, v]) => k !== recordingKey && v && v === shortcut,
        );
        if (conflicting) {
          setConflicts(
            new Set([recordingKey, conflicting[0] as keyof ShortcutMap]),
          );
          window.setTimeout(() => setConflicts(new Set()), 2000);
          setRecordingKey(null);
          return;
        }
        setShortcut(recordingKey, shortcut);
        setConflicts(new Set());
        setRecordingKey(null);
        return;
      }

      const shell = shellRef.current;
      if (!shell) return;
      if (
        document.activeElement instanceof Node &&
        shell.contains(document.activeElement)
      ) {
        trapDialogTabKey(shell, e);
      } else if (
        !isTargetInsideLayerOrAbove(dismissLayerId, document.activeElement)
      ) {
        trapDialogTabKey(shell, e);
      }

      const active = document.activeElement as HTMLElement | null;
      if (active?.dataset.railItem === "true") {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const idx = RAIL_ORDER.indexOf(page);
          const nextIdx =
            e.key === "ArrowDown"
              ? (idx + 1) % RAIL_ORDER.length
              : (idx - 1 + RAIL_ORDER.length) % RAIL_ORDER.length;
          const nextPage = RAIL_ORDER[nextIdx];
          selectPage(nextPage);
          requestAnimationFrame(() => {
            const nextEl = shell.querySelector<HTMLElement>(
              `[data-rail-tab="${nextPage}"]`,
            );
            nextEl?.focus();
          });
        }
      }
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [recordingKey, shortcuts, setShortcut, page, selectPage, dismissLayerId]);

  const handleBackdropClick = useCallback(
    (e: React.MouseEvent) => {
      if (e.target === backdropRef.current && !recordingKey) onClose();
    },
    [onClose, recordingKey],
  );

  const paneKey = isSearching ? "search" : `${page}:${subpage ?? "root"}`;

  return createPortal(
    <div
      ref={backdropRef}
      className="tc-modal-backdrop tc-enter-fade"
      onClick={handleBackdropClick}
      role="dialog"
      aria-modal="true"
      aria-label={t.settings}
    >
      <div
        ref={shellRef}
        className="tc-modal-dialog tc-enter-fade-up mx-4 flex h-[85vh] w-full max-w-4xl flex-col overflow-hidden"
        style={{ minHeight: 540 }}
      >
        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          <SettingsRail
            activePage={page}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            onSelectPage={selectPage}
            onReportProblem={handleReportProblem}
            appVersion={appVersion}
          />

          <main
            key={paneKey}
            className="tc-enter-fade-quick flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--surface-pane)]"
          >
            {isSearching ? (
              <SearchResultsView
                query={searchQuery}
                results={searchResults}
                onPick={handlePickSearchResult}
                onClear={() => setSearchQuery("")}
                onClose={onClose}
              />
            ) : page === "account" ? (
              <div className="flex min-h-0 flex-1 flex-col">
                <SettingsPageHeader
                  title={t.pro.title}
                  subtitle={t.pro.subtitle}
                  onClose={onClose}
                />
                <div className="st-embed flex-1 overflow-y-auto px-6 py-5">
                  <PlanAccountSettings />
                </div>
              </div>
            ) : page === "general" && subpage === "shortcuts" ? (
              <ShortcutsPage
                recordingKey={recordingKey}
                onRecordKey={setRecordingKey}
                conflicts={conflicts}
                onClearConflicts={() => setConflicts(new Set())}
                onBack={() => {
                  setRecordingKey(null);
                  setSubpage(null);
                }}
                onClose={onClose}
              />
            ) : page === "general" && subpage === "advanced" ? (
              <AdvancedPage
                onBack={() => setSubpage(null)}
                onClose={onClose}
              />
            ) : page === "general" ? (
              <GeneralPage
                onOpenShortcuts={() => setSubpage("shortcuts")}
                onOpenAdvanced={() => setSubpage("advanced")}
                onReportProblem={handleReportProblem}
                appVersion={appVersion}
                onClose={onClose}
              />
            ) : page === "appearance" ? (
              <AppearancePage onClose={onClose} />
            ) : page === "notifications" ? (
              <NotificationsPage onClose={onClose} />
            ) : page === "agent" ? (
              <AgentsPage onClose={onClose} />
            ) : page === "sign-ins" ? (
              <SignInsPage onClose={onClose} />
            ) : page === "browser" ? (
              <BrowserPage onClose={onClose} />
            ) : (
              <PhoneAlwaysOnPage
                initialSection={subpage === "host" ? "host" : "phone"}
                onClose={onClose}
              />
            )}
          </main>
        </div>
      </div>
    </div>,
    document.body,
  );
}

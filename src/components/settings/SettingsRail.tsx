import { type ComponentType } from "react";
import {
  Bell,
  Cpu,
  Flag,
  Globe,
  KeyRound,
  Settings,
  Smartphone,
  Sun,
  User,
} from "lucide-react";
import { useT } from "../../i18n/useT";
import { useAccountsStore } from "../../stores/accountsStore";
import { useProStore } from "../../stores/proStore";
import type { SettingsPage } from "../../stores/settingsModalStore";
import { SearchInput } from "../ui/parts";
import { UpdateStatusLine } from "./settingsShared";

export const RAIL_NAV_PAGES: readonly SettingsPage[] = [
  "general",
  "appearance",
  "notifications",
  "agent",
  "sign-ins",
  "browser",
  "phone",
];

interface NavItemConfig {
  id: SettingsPage;
  icon: ComponentType<{ size?: number; strokeWidth?: number; className?: string; "aria-hidden"?: boolean }>;
  labelKey:
    | "settings_general"
    | "settings_appearance"
    | "settings_notifications"
    | "settings_agents"
    | "settings_sign_ins"
    | "settings_browser"
    | "settings_phone_always_on";
  gapBefore?: boolean;
}

/** Each page's icon, shared with the search results. */
export const PAGE_ICONS: Record<SettingsPage, NavItemConfig["icon"]> = {
  account: User,
  general: Settings,
  appearance: Sun,
  notifications: Bell,
  agent: Cpu,
  "sign-ins": KeyRound,
  browser: Globe,
  phone: Smartphone,
};

const NAV_ITEMS: readonly NavItemConfig[] = [
  { id: "general", icon: PAGE_ICONS["general"], labelKey: "settings_general" },
  { id: "appearance", icon: PAGE_ICONS["appearance"], labelKey: "settings_appearance" },
  { id: "notifications", icon: PAGE_ICONS["notifications"], labelKey: "settings_notifications" },
  { id: "agent", icon: PAGE_ICONS["agent"], labelKey: "settings_agents", gapBefore: true },
  { id: "sign-ins", icon: PAGE_ICONS["sign-ins"], labelKey: "settings_sign_ins" },
  { id: "browser", icon: PAGE_ICONS["browser"], labelKey: "settings_browser" },
  { id: "phone", icon: PAGE_ICONS["phone"], labelKey: "settings_phone_always_on", gapBefore: true },
];

function providerDisplayName(provider: string | undefined): string {
  if (provider === "apple") return "Apple";
  if (provider === "google") return "Google";
  if (provider === "github") return "GitHub";
  return "Feynest";
}

export function SettingsRail({
  activePage,
  searchQuery,
  onSearchChange,
  onSelectPage,
  onReportProblem,
  appVersion,
}: {
  activePage: SettingsPage;
  searchQuery: string;
  onSearchChange: (next: string) => void;
  onSelectPage: (page: SettingsPage) => void;
  onReportProblem: () => void;
  appVersion: string | null;
}) {
  const t = useT();
  const proState = useProStore((s) => s.state);
  const accounts = useAccountsStore((s) => s.accounts);

  const account = proState?.account ?? null;
  const summary = proState?.summary ?? null;
  const currentDevice = proState?.devices?.find((d) => d.current);

  const accountTitle = account
    ? currentDevice?.name || providerDisplayName(account.identities[0]?.provider)
    : t.settings_account_signed_out;

  const isProActive = summary?.status === "active" || summary?.status === "cancelled_active";
  const accountSubtitle = !account
    ? t.pro.proName
    : isProActive
      ? t.pro.proName
      : summary?.status === "grace" || summary?.status === "billing_issue"
        ? t.pro.status[summary.status]
        : t.pro.freePlan;

  const accountNeedsAttention = Boolean(
    summary?.status === "grace" ||
      summary?.status === "billing_issue" ||
      proState?.refundedRenewing ||
      account?.enrollment === "untrusted",
  );

  const signInsNeedAttention = accounts.some(
    (a) => a.status === "expired" || a.status === "signed_out",
  );

  const avatarChar = account ? accountTitle.trim().charAt(0).toUpperCase() || "F" : null;
  const accountActive = activePage === "account" && !searchQuery.trim();

  return (
    <aside
      aria-label={t.settings_sections}
      className="flex w-[224px] shrink-0 flex-col justify-between border-r border-[var(--divider)] bg-[var(--surface-inset)] p-2.5"
    >
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
        <SearchInput
          value={searchQuery}
          onChange={onSearchChange}
          placeholder={t.settings_search_placeholder}
          aria-label={t.settings_search_placeholder}
          size="sm"
        />

        {/* Top Account Card */}
        <button
          type="button"
          data-rail-item="true"
          data-rail-tab="account"
          data-rail-active={accountActive ? "true" : "false"}
          aria-current={accountActive ? "page" : undefined}
          onClick={() => onSelectPage("account")}
          className="pro-tile"
        >
          <span className="pro-tile-art" aria-hidden="true" />
          <span className="pro-tile-row">
          <span
            aria-hidden="true"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--surface-card)] border border-[var(--divider-strong)] text-[length:var(--text-sm)] font-semibold text-[var(--text-primary)]"
          >
            {avatarChar ? avatarChar : <User size={13} strokeWidth={1.75} />}
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-[length:var(--text-base)] font-medium leading-snug text-[var(--text-primary)]">
              {accountTitle}
            </span>
            <span className="truncate text-[length:var(--text-xs)] leading-snug text-[var(--text-metadata)]">
              {accountSubtitle}
            </span>
          </span>
          {accountNeedsAttention && (
            <span
              className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-warn)]"
              role="img"
              aria-label={t.settings_action_needed}
            />
          )}
          {proState && !accountNeedsAttention && (!account || summary?.status === "free") && <span className="pro-tile-get">{t.pro.railGet}</span>}
          </span>
        </button>

        {/* 7 Icon-Led Navigation Items (zero group headings, zero noisy chips) */}
        <nav className="flex flex-col gap-0.5 pt-0.5" aria-label={t.settings}>
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activePage === item.id && !searchQuery.trim();
            const showDot = item.id === "sign-ins" && signInsNeedAttention;
            const label = t[item.labelKey];
            return (
              <div key={item.id}>
                {item.gapBefore && <div className="h-2" aria-hidden="true" />}
                <button
                  type="button"
                  data-rail-item="true"
                  data-rail-tab={item.id}
                  data-rail-active={active ? "true" : "false"}
                  aria-current={active ? "page" : undefined}
                  className={`tc-settings-rail-item justify-between gap-2 !pl-2.5 !pr-2.5 ${
                    active ? "is-active" : ""
                  }`}
                  onClick={() => onSelectPage(item.id)}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Icon
                      size={15}
                      strokeWidth={1.75}
                      className="shrink-0 opacity-80"
                      aria-hidden={true}
                    />
                    <span className="truncate text-left">{label}</span>
                  </span>
                  {showDot && (
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-warn)]"
                      role="img"
                      aria-label={t.settings_action_needed}
                    />
                  )}
                </button>
              </div>
            );
          })}
        </nav>
      </div>

      {/* Footer: Report a problem + Version / Update status */}
      <div className="mt-2 flex shrink-0 flex-col border-t border-[var(--divider)] pt-2">
        <button
          type="button"
          className="tc-settings-rail-item justify-start gap-2.5 !pl-2.5 !pr-2.5"
          onClick={onReportProblem}
        >
          <Flag size={15} strokeWidth={1.75} className="shrink-0 opacity-80" aria-hidden="true" />
          <span className="truncate text-left">{t.settings_report_problem}</span>
        </button>
        <UpdateStatusLine appVersion={appVersion} />
      </div>
    </aside>
  );
}

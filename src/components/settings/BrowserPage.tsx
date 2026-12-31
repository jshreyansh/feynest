import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Globe, Hand, History, Lock, MessageSquareText, MousePointer2, Users } from "lucide-react";
import type { BrowserObservationSummary } from "../../../shared/browser-observation";
import { useT } from "../../i18n/useT";
import { useChatInputOverrideStore } from "../../stores/chatInputOverrideStore";
import { useIdentityManagerStore } from "../../stores/identityManagerStore";
import { useIdentityStore } from "../../stores/identityStore";
import { useNotificationStore } from "../../stores/notificationStore";
import { usePreferencesStore } from "../../stores/preferencesStore";
import { agentIcon } from "../../toolbar/agentIcons";
import { BrowserLoginsSettings } from "../BrowserLoginsSettings";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Button } from "../ui/parts";
import {
  MarkTile,
  OnOffSwitch,
  SettingsPageHeader,
  SettingsSection,
} from "./settingsShared";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

function BrowserActivityCard() {
  const t = useT();
  const notify = useNotificationStore((s) => s.notify);
  const [summary, setSummary] = useState<BrowserObservationSummary | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [erasing, setErasing] = useState(false);

  const refresh = useCallback(() => {
    window.feynest?.browser
      ?.observationSummary?.()
      .then(setSummary)
      .catch(() => setSummary({ profiles: [], totalEntries: 0, totalBytes: 0 }));
  }, []);

  useEffect(refresh, [refresh]);

  const entries = summary?.totalEntries ?? 0;
  const detail =
    entries === 0
      ? t.browser_activity_none
      : t.browser_activity_summary(
          String(entries),
          formatBytes(summary?.totalBytes ?? 0),
        );

  const handleErase = useCallback(async () => {
    setErasing(true);
    try {
      await window.feynest?.browser?.clearObservations?.();
      notify("info", t.browser_activity_erased);
    } catch (error) {
      notify("warn", error instanceof Error ? error.message : String(error));
    } finally {
      setErasing(false);
      setConfirming(false);
      refresh();
    }
  }, [notify, refresh, t]);

  return (
    <>
      <ControlCard
        settingId="browser-activity"
        icon={<History size={16} strokeWidth={1.75} />}
        label={t.browser_activity_label}
        description={t.browser_activity_desc}
        value={entries === 0 ? t.browser_activity_none : detail}
      >
        <Button
          size="sm"
          tone="quiet"
          disabled={entries === 0}
          className="hover:!text-[var(--status-err-ink)]"
          onClick={() => setConfirming(true)}
        >
          {t.browser_activity_erase}
        </Button>
      </ControlCard>
      <ConfirmDialog
        open={confirming}
        title={t.browser_activity_confirm_title}
        body={t.browser_activity_confirm_body(
          String(entries),
          formatBytes(summary?.totalBytes ?? 0),
        )}
        confirmLabel={t.browser_activity_confirm}
        busyLabel={t.browser_activity_erasing}
        busy={erasing}
        confirmTone="danger"
        onCancel={() => setConfirming(false)}
        onConfirm={() => void handleErase()}
      />
    </>
  );
}

/** Something the browser keeps, how much of it there is, and what you can do about it. */
function ControlCard({
  settingId,
  icon,
  label,
  description,
  value,
  title,
  children,
}: {
  settingId: string;
  icon: ReactNode;
  label: string;
  description: string;
  value: string;
  title?: string;
  children: ReactNode;
}) {
  return (
    <div className="st-card gap-3 p-3.5" data-setting-id={settingId}>
      <MarkTile name={label}>{icon}</MarkTile>
      <div className="flex flex-1 flex-col gap-1">
        <span className="st-card-title">{label}</span>
        <span className="text-[length:var(--text-sm)] tabular-nums text-[var(--text-secondary)]" title={title || undefined}>{value}</span>
        <span className="tc-meta text-pretty">{description}</span>
      </div>
      <div className="flex">{children}</div>
    </div>
  );
}

/** The top toolbar, with or without its browser button. */
function ToolbarPicture({ on }: { on: boolean }) {
  return (
    <span className="flex h-9 w-[104px] shrink-0 items-center justify-end gap-1.5 rounded-[var(--radius-ctrl)] border border-[var(--divider)] bg-[var(--surface-inset)] px-2" aria-hidden="true">
      <span className="st-bar mr-auto w-7" />
      <span className="h-5 w-5 rounded-[5px] bg-[var(--fill-pressed)]" />
      <span className={`grid h-5 w-5 place-items-center rounded-[5px] ${on ? "bg-[var(--accent)] text-[var(--accent-foreground)]" : "border border-dashed border-[var(--control-border)]"}`}>
        {on && <Globe size={12} strokeWidth={1.75} />}
      </span>
    </span>
  );
}

/** A page an agent is working in, and which of its steps wait for you. */
function Posture() {
  const t = useT();
  const lanes = [
    { title: t.sv.postureFree, items: t.sv.postureFreeItems, icon: <MousePointer2 size={13} strokeWidth={1.75} />, ink: "var(--status-ok-ink)" },
    { title: t.sv.postureAsk, items: t.sv.postureAskItems, icon: <Hand size={13} strokeWidth={1.75} />, ink: "var(--status-warn-ink)" },
    { title: t.sv.postureLock, items: t.sv.postureLockItems, icon: <Lock size={13} strokeWidth={1.75} />, ink: "var(--text-primary)" },
  ];
  return (
    <div className="st-card">
      <div className="bg-[var(--surface-inset)] px-10 pt-5" aria-hidden="true">
        <div className="overflow-hidden rounded-t-[10px] border border-b-0 border-[var(--divider-strong)] bg-[var(--surface-card)]">
          <div className="flex h-8 items-center gap-3 border-b border-[var(--divider)] px-3">
            <span className="flex gap-1">{[0, 1, 2].map((i) => <span key={i} className="h-[6px] w-[6px] rounded-full bg-[var(--control-border)]" />)}</span>
            <span className="flex h-5 flex-1 items-center gap-1.5 rounded-full bg-[var(--surface-inset)] px-2.5 text-[length:var(--text-tiny)] text-[var(--text-secondary)]">
              <Lock size={9} strokeWidth={2} /> mail.example.com
            </span>
            <img src={agentIcon("claude")} alt="" className="h-4 w-4 object-contain" />
          </div>
          <div className="flex items-end justify-between gap-6 px-4 pb-4 pt-3.5">
            <div className="flex flex-1 flex-col gap-2">
              <span className="st-bar w-2/5" /><span className="st-bar w-4/5" /><span className="st-bar w-3/5" />
            </div>
            <div className="flex items-center gap-2.5">
              <span className="rounded-[var(--radius-ctrl)] bg-[var(--status-warn-soft)] px-2.5 py-1 text-[length:var(--text-xs)] text-[var(--status-warn-ink)]">{t.sv.postureAsking}</span>
              <span className="rounded-[7px] bg-[var(--accent)] px-2.5 py-1 text-[length:var(--text-xs)] font-medium text-[var(--accent-foreground)] outline outline-2 outline-offset-2 outline-[var(--status-warn)]">{t.sv.postureButton}</span>
            </div>
          </div>
        </div>
      </div>
      <div className="grid grid-cols-3 divide-x divide-[var(--divider)] border-t border-[var(--divider)]">
        {lanes.map((lane) => (
          <div key={lane.title} className="flex flex-col gap-2 px-4 py-3.5">
            <span className="flex items-center gap-1.5 text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]">
              <span style={{ color: lane.ink }} aria-hidden="true">{lane.icon}</span>{lane.title}
            </span>
            <ul className="flex flex-col gap-1">
              {lane.items.map((item) => <li key={item} className="tc-meta">{item}</li>)}
            </ul>
          </div>
        ))}
      </div>
      <p className="tc-meta border-t border-[var(--divider)] px-4 py-2.5">{t.sv.postureSub}</p>
    </div>
  );
}

export function BrowserPage({ onClose }: { onClose: () => void }) {
  const t = useT();
  const browserEnabled = usePreferencesStore((s) => s.browserEnabled);
  const setBrowserEnabled = usePreferencesStore((s) => s.setBrowserEnabled);
  const identities = useIdentityStore((s) => s.identities);
  const profiles = Object.values(identities);
  const chatInputOverrides = useChatInputOverrideStore((s) => s.overrides);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SettingsPageHeader
        title={t.settings_browser}
        subtitle={t.settings_browser_subtitle}
        onClose={onClose}
      />
      <div className="flex flex-1 flex-col gap-6 overflow-y-auto px-6 py-5">
        <SettingsSection title={t.sv.postureTitle} sectionId="browser-controls">
          <Posture />
        </SettingsSection>

        <SettingsSection title={t.sv.browserKeeps}>
          <div className="st-card st-option-row !gap-4 !px-4 !py-3" data-setting-id="browser-toggle">
            <ToolbarPicture on={browserEnabled} />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="st-card-title">{t.browser_toggle}</span>
              <span className="tc-meta text-pretty">{t.browser_toggle_desc}</span>
            </div>
            <OnOffSwitch value={browserEnabled} label={t.browser_toggle} onChange={setBrowserEnabled} />
          </div>

          <div className="st-grid st-grid-3">
            <ControlCard
              settingId="browser-profiles"
              icon={<Users size={16} strokeWidth={1.75} />}
              label={t.browser_profiles_label}
              description={t.browser_profiles_desc}
              value={profiles.length === 0 ? t.sv.profilesNone : t.sv.profilesCount(profiles.length)}
              title={profiles.map((p) => p.name).join(", ")}
            >
              <Button
                size="sm"
                tone="neutral"
                onClick={() => {
                  // Settings closes first so two dialogs never stack.
                  onClose();
                  useIdentityManagerStore.getState().openManager();
                }}
              >
                {t.browser_profiles_manage}
              </Button>
            </ControlCard>

            <BrowserActivityCard />

            <ControlCard
              settingId="browser-chat-boxes"
              icon={<MessageSquareText size={16} strokeWidth={1.75} />}
              label={t.browser_chat_boxes_label}
              description={t.browser_chat_boxes_desc}
              value={chatInputOverrides.length === 0 ? t.browser_chat_boxes_none : t.browser_chat_boxes_count(String(chatInputOverrides.length))}
              title={chatInputOverrides.map((o) => o.host).join(", ")}
            >
              <Button
                size="sm"
                tone="quiet"
                disabled={chatInputOverrides.length === 0}
                onClick={() => {
                  const store = useChatInputOverrideStore.getState();
                  for (const override of [...store.overrides]) {
                    store.forget(override.host);
                  }
                }}
              >
                {t.browser_chat_boxes_forget}
              </Button>
            </ControlCard>
          </div>
        </SettingsSection>

        <div className="st-embed" data-settings-section="browser-logins"><BrowserLoginsSettings /></div>
      </div>
    </div>
  );
}

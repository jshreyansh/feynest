import { useState, type ReactNode } from "react";
import { BellOff } from "lucide-react";
import { computeNotchVisibility, type NotchPrefs } from "../../../shared/notch-island";
import feynestMark from "../../assets/feynest-mark.png";
import { agentIcon } from "../../toolbar/agentIcons";
import { useT } from "../../i18n/useT";
import { usePreferencesStore } from "../../stores/preferencesStore";
import { Button, Segmented } from "../ui/parts";
import { DisplayArt, IslandArt } from "./settingsArt";
import {
  FeynestTile,
  isMac,
  OnOffSwitch,
  OptionCards,
  SettingsGroup,
  SettingsPageHeader,
  SettingsRow,
  SettingsSection,
} from "./settingsShared";

type AlertKind = "waiting" | "needsYou" | "finished" | "workersFinished" | "failed";
type AttentionPrefs = Record<AlertKind, boolean>;

/**
 * A small Mac showing what each alert looks like. It follows the switches below,
 * and the Notch Island uses the same rules as the real one.
 */
function AttentionStage({
  kind,
  prefs,
  notch,
  here,
  onHere,
}: {
  kind: AlertKind;
  prefs: AttentionPrefs;
  notch: NotchPrefs;
  here: boolean;
  onHere: (next: boolean) => void;
}) {
  const t = useT();
  const on = kind === "workersFinished" ? prefs.finished && prefs.workersFinished : prefs[kind];
  const urgent = kind === "waiting" || kind === "needsYou";
  const agent = t.sv.stageAgent;
  const [title, line] = {
    waiting: [t["attention.waitingTitle"](agent), t["attention.waitingLine"]],
    needsYou: [t["attention.needsYouTitle"](t.sv.stageTask), t["attention.needsYouLine"]],
    finished: [t["attention.finishedTitle"](agent), t["attention.finishedLine"]],
    workersFinished: [t["attention.finishedTitle"]("Codex"), t["attention.finishedLine"]],
    failed: [t["attention.failedTitle"](agent), t["attention.failedLine"]],
  }[kind];
  const surface = isMac
    ? computeNotchVisibility({
        prefs: notch,
        mainWindowFocused: here,
        hasRunningAgents: urgent,
        urgentCount: urgent ? 1 : 0,
        expanded: false,
        peeking: kind === "waiting",
        forceVisible: false,
      })
    : "hidden";
  const icon = agentIcon(kind === "workersFinished" ? "codex" : "claude");

  return (
    <div className="st-stage" data-attention-stage={kind}>
      <div className="st-desk" role="img" aria-label={`${t.sv.stageLabel}: ${on ? title : t.sv.stageOff}`}>
        <div className="st-desk-menu">
          <span className="h-[7px] w-[7px] rounded-full bg-[var(--text-secondary)]" />
          <span className="st-bar w-7" />
          <span className="st-bar w-5" />
          <span className="st-bar w-5" />
          <span className="st-bar ml-auto w-9" />
        </div>
        <div className="st-desk-win">
          {here ? (
            <div className="flex h-full">
              <div className="flex w-[22%] flex-col gap-1.5 border-r border-[var(--divider)] bg-[var(--surface-pane)] p-2.5">
                <span className="st-bar w-3/5" /><span className="st-bar w-full" /><span className="st-bar w-4/5" />
              </div>
              <div className="grid flex-1 grid-cols-3 gap-2 p-2.5">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="st-mini-tile flex flex-col gap-1.5 p-2"><span className="st-bar w-1/2" /><span className="st-bar w-4/5" /><span className="st-bar w-3/5" /></div>
                ))}
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-2 p-4 pt-5">
              <span className="st-bar w-1/3" /><span className="st-bar w-3/5" /><span className="st-bar w-1/2" /><span className="st-bar w-2/3" /><span className="st-bar w-2/5" />
            </div>
          )}
        </div>
        <div className="st-notch" data-theme="dark" data-surface={surface}>
          <div className="st-notch-bar">
            <span className="flex items-center gap-1.5"><img src={feynestMark} alt="" className="h-3 w-3" />{urgent ? "" : t.sv.stageWorking}</span>
            {urgent && <span className="text-[var(--status-warn-ink)]">{t.sv.stageWaiting}</span>}
          </div>
          {surface === "peek" && (
            <div className="flex items-center gap-2 px-3 pb-2.5 pt-1 text-[length:var(--text-tiny)]">
              <img src={icon} alt="" className="h-4 w-4 object-contain" />
              <span className="min-w-0 flex-1 truncate">{line}</span>
              <span className="rounded-full bg-[var(--fill-pressed)] px-2 py-0.5">{t.sv.stageDeny}</span>
              <span className="rounded-full bg-[var(--accent)] px-2 py-0.5 text-[var(--accent-foreground)]">{t.sv.stageAllow}</span>
            </div>
          )}
        </div>
        <div key={`${kind}${on}${here}`} className="st-banner tc-enter-fade-quick" data-off={on ? undefined : ""}>
          {on ? (
            <>
              <img src={icon} alt="" className="h-5 w-5 shrink-0 object-contain" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[length:var(--text-xs)] font-semibold text-[var(--text-primary)]">{title}</span>
                <span className="truncate text-[length:var(--text-tiny)] text-[var(--text-secondary)]">{line}</span>
              </span>
            </>
          ) : (
            <>
              <BellOff size={14} strokeWidth={1.75} className="mx-1 shrink-0" />
              <span className="text-[length:var(--text-xs)]">{t.sv.stageOff}</span>
            </>
          )}
        </div>
        <div className="st-desk-dock">
          <span className="st-desk-app" /><span className="st-desk-app" />
          <span className="st-desk-app !bg-transparent"><FeynestTile size={20} />{urgent && <span className="st-badge">1</span>}</span>
          <span className="st-desk-app" /><span className="st-desk-app" />
        </div>
      </div>
      <div className="flex items-center justify-between gap-4 border-t border-[var(--divider)] bg-[var(--surface-card)] px-4 py-2.5">
        <span className="tc-meta text-pretty">{t.sv.stageDock}</span>
        <Segmented
          as="tabs"
          label={t.sv.stageLabel}
          value={here ? "here" : "away"}
          options={[
            { value: "away", label: t.sv.stageAway },
            { value: "here", label: t.sv.stageHere },
          ]}
          onChange={(v) => onHere(v === "here")}
        />
      </div>
    </div>
  );
}

/** A question, then its answers as pictures. */
function Choice({ label, description, children }: { label: string; description: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 px-4 pb-4 pt-3.5">
      <div className="flex flex-col gap-0.5">
        <span className="tc-body-sm">{label}</span>
        <span className="tc-meta text-pretty">{description}</span>
      </div>
      {children}
    </div>
  );
}

export function NotificationsPage({ onClose }: { onClose: () => void }) {
  const t = useT();
  const { attentionPrefs, setAttentionPrefs, notchPrefs, setNotchPrefs } =
    usePreferencesStore();
  const [kind, setKind] = useState<AlertKind>("waiting");
  const [here, setHere] = useState(false);
  const rows: ReadonlyArray<{ kind: AlertKind }> = [
    { kind: "waiting" },
    { kind: "needsYou" },
    { kind: "finished" },
    // Only means something while the one above is on.
    ...(attentionPrefs.finished ? [{ kind: "workersFinished" as const }] : []),
    { kind: "failed" },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SettingsPageHeader title={t.settings_notifications} onClose={onClose} />
      <div className="flex flex-1 flex-col gap-6 overflow-y-auto px-6 py-5">
        {/* All 5 Attention Switches */}
        <SettingsSection
          title={t.settings_alerts}
          subtitle={t["attention.settingsHint"]}
          sectionId="notifications-attention"
        >
          <AttentionStage kind={kind} prefs={attentionPrefs} notch={notchPrefs} here={here} onHere={setHere} />
          <SettingsGroup>
            {rows.map((row) => (
              <div
                key={row.kind}
                className="st-row"
                data-shown={kind === row.kind ? "" : undefined}
                onPointerEnter={() => setKind(row.kind)}
                onFocus={() => setKind(row.kind)}
              >
                <SettingsRow
                  label={t[`attention.${row.kind}`]}
                  description={row.kind === "workersFinished" ? t["attention.workersFinishedHint"] : undefined}
                  indent={row.kind === "workersFinished"}
                >
                  <OnOffSwitch
                    value={attentionPrefs[row.kind]}
                    label={t[`attention.${row.kind}`]}
                    onChange={(on) => setAttentionPrefs({ [row.kind]: on })}
                  />
                </SettingsRow>
              </div>
            ))}
          </SettingsGroup>
        </SettingsSection>

        {/* Notch Island (macOS) with ALL 5 Sub-Controls */}
        {isMac && (
          <SettingsSection
            title={t.notch_settings.title}
            subtitle={t.notch_settings.subtitle}
            sectionId="notch-island"
          >
            <SettingsGroup>
              <SettingsRow
                label={t.notch_settings.enable}
                description={t.notch_settings.enableDesc}
              >
                <OnOffSwitch
                  value={notchPrefs.enabled}
                  label={t.notch_settings.enable}
                  onChange={(enabled) => setNotchPrefs({ enabled })}
                />
              </SettingsRow>

              {notchPrefs.enabled && (
                <>
                  <Choice label={t.notch_settings.showOn} description={t.notch_settings.showOnDesc}>
                    <OptionCards
                      label={t.notch_settings.showOnAria}
                      value={notchPrefs.displayMode}
                      columns={4}
                      artHeight={76}
                      options={[
                        { value: "auto", label: t.notch_settings.auto, art: <DisplayArt mode="auto" /> },
                        { value: "primary", label: t.notch_settings.main, art: <DisplayArt mode="primary" /> },
                        { value: "builtin", label: t.notch_settings.builtin, art: <DisplayArt mode="builtin" /> },
                        { value: "cursor", label: t.notch_settings.mouse, art: <DisplayArt mode="cursor" /> },
                      ]}
                      onChange={(displayMode) => setNotchPrefs({ displayMode })}
                    />
                  </Choice>

                  <Choice label={t.notch_settings.active} description={t.notch_settings.activeDesc}>
                    <OptionCards
                      label={t.notch_settings.activeAria}
                      value={notchPrefs.presenceMode}
                      artHeight={76}
                      options={[
                        { value: "auto-silent", label: t.notch_settings.silent, hint: t.sv.islandSilent, art: <IslandArt here bar={false} /> },
                        { value: "urgent-only", label: t.notch_settings.urgent, hint: t.sv.islandUrgent, art: <IslandArt bar dot /> },
                        { value: "always", label: t.notch_settings.always, hint: t.sv.islandAlways, art: <IslandArt here bar /> },
                      ]}
                      onChange={(presenceMode) => setNotchPrefs({ presenceMode })}
                    />
                  </Choice>

                  {notchPrefs.presenceMode === "auto-silent" && (
                    <Choice label={t.notch_settings.idle} description={t.notch_settings.idleDesc}>
                      <OptionCards
                        label={t.notch_settings.idleAria}
                        value={notchPrefs.idleBehavior}
                        columns={2}
                        artHeight={76}
                        options={[
                          { value: "always-bar", label: t.notch_settings.rest, art: <IslandArt bar /> },
                          { value: "running-only", label: t.notch_settings.running, art: <IslandArt bar={false} /> },
                        ]}
                        onChange={(idleBehavior) => setNotchPrefs({ idleBehavior })}
                      />
                    </Choice>
                  )}

                  <SettingsRow
                    label={t.notch_settings.peek}
                    description={t.notch_settings.peekDesc}
                  >
                    <OnOffSwitch
                      value={notchPrefs.urgentPeek}
                      label={t.notch_settings.peek}
                      onChange={(urgentPeek) => setNotchPrefs({ urgentPeek })}
                    />
                  </SettingsRow>

                  <SettingsRow
                    label={t.notch_settings.preview}
                    description={t.notch_settings.previewDesc}
                  >
                    <Button
                      size="sm"
                      tone="neutral"
                      data-notch-preview-btn=""
                      onClick={() => void window.feynest?.notch?.preview()}
                    >
                      {t.notch_settings.toggle}
                    </Button>
                  </SettingsRow>
                </>
              )}
            </SettingsGroup>
          </SettingsSection>
        )}
      </div>
    </div>
  );
}

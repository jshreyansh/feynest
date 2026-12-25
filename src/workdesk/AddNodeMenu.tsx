import { useRef, useState } from "react";
import { useT } from "../i18n/useT";
import { addBrowser, addCloudTerminal, addNote, addTask, addTerminal } from "../actions/dockActions";
import { NewAgentTiles, PickerHeading, PickerPopover } from "../agents/AgentPicker";
import { AgentLaunchOptions, CloudAgentList, LaunchTargetPicker, shouldShowLaunchOptions } from "../agents/AgentLaunchOptions";
import { DockIcon, dockEntry, workerFolders, type DockEntry, type WorkerFolder } from "../toolbar/dockEntries";
import { selectEnabledProfiles, useHarnessProfilesStore } from "../stores/harnessProfilesStore";
import { isProfileHarnessId, type HarnessProfile } from "../../shared/harness-profiles";
import type { CustomAgentRecord } from "../../shared/custom-agents";
import { useIdentityStore } from "../stores/identityStore";
import { useNotificationStore } from "../stores/notificationStore";
import type { OpenNode } from "../stores/workdeskViewStore";
import type { TerminalType } from "../types";
import { useBrowserCardStore } from "../stores/browserCardStore";
import { useIdentityManagerStore } from "../stores/identityManagerStore";
import { orderedBrowserProfiles } from "./browserProfileModel";
import { isGuestProfile, profileSwatch } from "../browser/profileColor";

/**
 * The + at the start of the workdesk view's tabs: add an agent (which one),
 * a terminal, a browser (in which profile), a task or a note. What's added
 * opens in its tab.
 */

type Step = "root" | "agent" | "browsers" | "new";

interface PendingAgentLaunch {
  entry: DockEntry;
  label: string;
  folders: WorkerFolder[];
  profiles: HarnessProfile[];
  pinnedProfile?: HarnessProfile;
  customAgent?: CustomAgentRecord;
}

function ProfileAvatar({ id, name, compact = false }: { id: string; name: string; compact?: boolean }) {
  const swatch = profileSwatch(id);
  const size = compact ? "h-[26px] w-[26px] text-[11.5px]" : "h-[30px] w-[30px] text-[12.5px]";
  return (
    <span
      aria-hidden="true"
      className={`inline-flex ${size} shrink-0 items-center justify-center rounded-full font-semibold`}
      style={
        isGuestProfile(id)
          ? { border: "1.5px dashed var(--text-muted)", color: "var(--text-muted)" }
          : {
              background: swatch.soft,
              color: swatch.color,
              boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${swatch.color} 52%, transparent)`,
            }
      }
    >
      {isGuestProfile(id) ? "" : (name.trim()[0] ?? "?").toUpperCase()}
    </span>
  );
}

function Row({ onClick, children, more }: { onClick: () => void; children: React.ReactNode; more?: boolean }) {
  return (
    <button
      type="button"
      role="menuitem"
      data-pick=""
      className="tc-ap-row"
      onClick={onClick}
    >
      {children}
      {more && (
        <svg className="ml-auto text-[var(--text-muted)]" width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 3l5 5-5 5" />
        </svg>
      )}
    </button>
  );
}

export function AddNodeMenu({ onAdded, vertical = false, onOpenChange }: { onAdded: (node: OpenNode) => void; vertical?: boolean; onOpenChange?: (open: boolean) => void }) {
  const t = useT();
  const [open, updateOpen] = useState(false);
  const setOpen = (next: boolean) => { updateOpen(next); onOpenChange?.(next); };
  const [step, setStep] = useState<Step>("root");
  const [pendingAgent, setPendingAgent] = useState<PendingAgentLaunch | null>(null);
  const [pickingFolder, setPickingFolder] = useState(false);
  /** Where the next agent runs; opening the menu starts at Local. */
  const [target, setTarget] = useState<"local" | "cloud">("local");
  const ref = useRef<HTMLDivElement>(null);
  const allHarnessProfiles = useHarnessProfilesStore((s) => s.profiles);
  const identities = useIdentityStore((s) => s.identities);
  const activeIdentityId = useIdentityStore((s) => s.activeIdentityId);
  const cards = useBrowserCardStore((s) => s.cards);
  const [profileName, setProfileName] = useState("");
  const done = (node: OpenNode | null) => {
    setOpen(false);
    setPendingAgent(null);
    setPickingFolder(false);
    if (node) onAdded(node);
    else useNotificationStore.getState().notify("warn", t.workdesk_add_no_project);
  };
  const terminal = (
    type: TerminalType,
    profile?: HarnessProfile,
    customAgent?: CustomAgentRecord,
    where?: { projectId: string; worktreeId: string },
    accountId?: string,
  ) => {
    const id = addTerminal(
      customAgent ? "custom" : type,
      where,
      customAgent
        ? { customAgentId: customAgent.id, title: customAgent.name, role: customAgent.name }
        : profile
          ? { profileId: profile.id, title: profile.label, role: profile.label }
          : accountId
            ? { accountId }
            : undefined,
    );
    done(id ? { kind: "terminal", id } : null);
  };
  const pickAgentOrTerminal = (
    entry: DockEntry,
    profile?: HarnessProfile,
    customAgent?: CustomAgentRecord,
  ) => {
    const folders = workerFolders();
    const harnessProfiles =
      !profile && !customAgent && entry.group === "agents" && isProfileHarnessId(entry.terminalType)
        ? selectEnabledProfiles(allHarnessProfiles, entry.terminalType)
        : [];
    if (
      shouldShowLaunchOptions({
        folders,
        profiles: harnessProfiles,
        pinnedProfile: profile,
        customAgent,
        harnessId: entry.terminalType,
      })
    ) {
      setPendingAgent({
        entry,
        label: customAgent ? customAgent.name : profile ? profile.label : entry.label(t),
        folders,
        profiles: harnessProfiles,
        pinnedProfile: profile,
        customAgent,
      });
      setPickingFolder(false);
      setStep("agent");
      return;
    }
    if (customAgent || entry.terminalType) {
      terminal(entry.terminalType ?? "custom", profile, customAgent);
    }
  };
  // Its folder and what its vendor takes are asked for before it starts.
  const pickCloudAgent = (entry: DockEntry) => {
    const folders = workerFolders();
    if (folders.length === 0) return done(null);
    setPendingAgent({
      entry,
      label: entry.label(t),
      folders,
      profiles: isProfileHarnessId(entry.terminalType) ? selectEnabledProfiles(allHarnessProfiles, entry.terminalType) : [],
    });
    setPickingFolder(false);
    setStep("agent");
  };
  const shell = dockEntry("shell");
  const browser = dockEntry("browser");
  const task = dockEntry("task");
  const note = dockEntry("note");
  const profiles = orderedBrowserProfiles(Object.values(identities), Object.values(cards), activeIdentityId);
  const openProfile = (id?: string) => done({ kind: "browser", id: addBrowser(id) });
  const createProfile = () => {
    if (!profileName.trim()) return;
    openProfile(useIdentityStore.getState().createIdentity(profileName));
  };
  const allProfiles = (
    <button
      type="button"
      role="menuitem"
      data-pick=""
      className="ml-auto shrink-0 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent)]"
      onClick={() => setStep("browsers")}
    >
      {t.workdesk_add_all_profiles(profiles.length)} ›
    </button>
  );

  return (
    <div ref={ref} className="relative shrink-0">
      <button
        type="button"
        className="tc-rail-btn flex h-[30px] w-[30px] items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)]"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t.workdesk_add}
        title={t.workdesk_add}
        onClick={() => {
          setStep("root");
          setTarget("local");
          setPendingAgent(null);
          setPickingFolder(false);
          setProfileName("");
          setOpen(!open);
        }}
      >
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          <path d="M8 3v10M3 8h10" />
        </svg>
      </button>
      {open && ref.current && (
        <PickerPopover
          anchor={ref.current}
          role="menu"
          label={t.workdesk_add}
          width={344}
          beside={vertical}
          sideAnchor={vertical ? ref.current.closest("nav") : undefined}
          align={vertical ? "left" : "right"}
          onClose={(refocus) => {
            setOpen(false);
            setPendingAgent(null);
            setPickingFolder(false);
            if (refocus) ref.current?.querySelector("button")?.focus();
          }}
          onEscape={() => {
            if (step === "agent" && pickingFolder) {
              setPickingFolder(false);
              return true;
            }
            if (step !== "root") {
              setStep("root");
              setPendingAgent(null);
              return true;
            }
            return false;
          }}
        >
          {step !== "root" && (
            <div className="tc-ap-subhead">
              <button
                type="button"
                role="menuitem"
                data-pick=""
                aria-label="Back"
                className="tc-ap-back"
                onClick={() => {
                  if (step === "new") setStep("browsers");
                  else {
                    setStep("root");
                    setPendingAgent(null);
                    setPickingFolder(false);
                  }
                }}
              >
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M10 3.5L5.5 8 10 12.5" />
                </svg>
              </button>
              {step === "agent" && pendingAgent && (
                pendingAgent.customAgent?.iconUrl ? (
                  <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] bg-white/92 p-0.5">
                    <img src={pendingAgent.customAgent.iconUrl} alt="" className="h-4 w-4 object-contain" draggable={false} />
                  </span>
                ) : !pendingAgent.customAgent ? (
                  <DockIcon art={pendingAgent.entry.art} scale={0.72} />
                ) : null
              )}
              <span className="min-w-0 flex-1 truncate text-[13px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
                {step === "agent"
                  ? (pendingAgent?.label ?? t.workdesk_add_agent)
                  : step === "new"
                    ? t["identity.manager.newIdentity"]
                    : t.workdesk_add_browser_profile}
              </span>
            </div>
          )}
          {step === "root" && (
            <>
              <div className="px-1.5 pb-2 pt-0.5">
                <LaunchTargetPicker value={target} onChange={(next) => setTarget(next === "cloud" ? "cloud" : "local")} />
              </div>
              <PickerHeading>{t.workdesk_add_agent}</PickerHeading>
              {target === "cloud" ? <CloudAgentList onPick={pickCloudAgent} /> : <NewAgentTiles role="menuitem" actionLabel={t.nav_new_chat_with} onPick={(entry, profile, customAgent) => pickAgentOrTerminal(entry, profile, customAgent)} />}
              <div className="tc-ap-rule" />
              {profiles.length > 1 ? <>
                <PickerHeading trailing={allProfiles}>{t.dock_browser}</PickerHeading>
                <div className="tc-ap-tiles" data-pick-row="">
                  {profiles.slice(0, 4).map((profile) => <button key={profile.id} type="button" role="menuitem" data-pick="" className="tc-ap-tile" title={profile.name} aria-label={t.workdesk_add_open_profile(profile.name)} onClick={() => openProfile(profile.id)}><ProfileAvatar id={profile.id} name={profile.name} /><span>{profile.name}</span></button>)}
                </div>
                <div className="tc-ap-rule" />
              </> : <>
                <div className="flex items-center">
                  <Row onClick={() => profiles.length ? openProfile(profiles[0].id) : setStep("new")}>
                    <span className="tc-ap-mark"><DockIcon art={browser.art} scale={0.7} /></span>
                    {t.dock_browser}<span className="ml-auto truncate text-[11.5px] font-normal text-[var(--text-muted)]">{profiles[0]?.name ?? t["identity.manager.newIdentity"]}</span>
                  </Row>
                  {allProfiles}
                </div>
                <div className="tc-ap-rule" />
              </>}
              <div className="tc-ap-actions" data-pick-row="">
                <button
                  type="button"
                  role="menuitem"
                  data-pick=""
                  className="tc-ap-action"
                  onClick={() => pickAgentOrTerminal(shell)}
                >
                  <DockIcon art={shell.art} scale={0.56} />
                  <span className="truncate">{t.dock_terminal}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  data-pick=""
                  className="tc-ap-action"
                  onClick={() => {
                    setOpen(false);
                    addTask();
                  }}
                >
                  <DockIcon art={task.art} scale={0.56} />
                  <span className="truncate">{t.dock_task}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  data-pick=""
                  className="tc-ap-action"
                  onClick={() => {
                    setOpen(false);
                    done({ kind: "note", id: addNote() });
                  }}
                >
                  <DockIcon art={note.art} scale={0.56} />
                  <span className="truncate">{t.dock_note}</span>
                </button>
              </div>
            </>
          )}
          {step === "agent" && pendingAgent && (
            <AgentLaunchOptions
              label={pendingAgent.label}
              entry={pendingAgent.entry}
              folders={pendingAgent.folders}
              profiles={pendingAgent.profiles}
              pinnedProfile={pendingAgent.pinnedProfile}
              customAgent={pendingAgent.customAgent}
              pickingFolder={pickingFolder}
              onPickingFolderChange={setPickingFolder}
              initialTarget={target}
              onTargetChange={setTarget}
              onLaunchCloud={(folder, provider, input, accountId) => {
                setOpen(false);
                setPendingAgent(null);
                // It says why itself when it doesn't start.
                void addCloudTerminal(provider, folder, { input, accountId }).then((id) => {
                  if (id) onAdded({ kind: "terminal", id });
                });
              }}
              onLaunch={(folder, chosenProfile, accountId) =>
                terminal(
                  pendingAgent.customAgent ? "custom" : (pendingAgent.entry.terminalType ?? "shell"),
                  chosenProfile ?? pendingAgent.pinnedProfile,
                  pendingAgent.customAgent,
                  folder,
                  accountId,
                )
              }
            />
          )}
          {step === "browsers" && <>
            <div className="tc-ap-list">
            {profiles.map((profile) => (
              <Row key={profile.id} onClick={() => openProfile(profile.id)}>
                <ProfileAvatar id={profile.id} name={profile.name} compact />
                <span className="truncate">{profile.name}</span>
                {profile.id === activeIdentityId && <span className="tc-ap-badge ml-auto">{t.workdesk_add_default_profile}</span>}
              </Row>
            ))}
            </div>
            <div className="tc-ap-rule" />
            <Row onClick={() => setStep("new")}><span className="tc-ap-mark">+</span>{t["identity.manager.newIdentity"]}…</Row>
            <Row onClick={() => { setOpen(false); useIdentityManagerStore.getState().openManager(); }}>{t.browser_identity_manage}</Row>
          </>}
          {step === "new" && <div className="flex flex-col gap-2 p-2">
            <label className="flex flex-col gap-1.5 text-[12px] text-[var(--text-secondary)]">{t.workdesk_add_profile_name}
              <input autoFocus value={profileName} onChange={(e) => setProfileName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); createProfile(); } }} className="tc-sq-ctl h-9 bg-[var(--bg)] px-2 text-[13px] text-[var(--text-primary)]" />
            </label>
            <span className="text-[12px] text-[var(--text-muted)]">{t["identity.manager.newIdentityHint"]}</span>
            <button type="button" role="menuitem" data-pick="" disabled={!profileName.trim()} className="tc-ap-row justify-center bg-[var(--surface-hover)] disabled:opacity-40" onClick={createProfile}>{t.workdesk_add_create_profile}</button>
          </div>}
        </PickerPopover>
      )}
    </div>
  );
}

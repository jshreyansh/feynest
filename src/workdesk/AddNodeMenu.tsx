import { useRef, useState } from "react";
import { useT } from "../i18n/useT";
import { addBrowser, addNote, addTask, addTerminal } from "../actions/dockActions";
import { NewAgentTiles, PickerHeading, PickerPopover } from "../agents/AgentPicker";
import { DockIcon, dockEntry } from "../toolbar/dockEntries";
import { useIdentityStore } from "../stores/identityStore";
import { useNotificationStore } from "../stores/notificationStore";
import type { OpenNode } from "../stores/workdeskViewStore";
import type { TerminalType } from "../types";
import type { HarnessProfile } from "../../shared/harness-profiles";
import type { CustomAgentRecord } from "../../shared/custom-agents";
import { useBrowserCardStore } from "../stores/browserCardStore";
import { useIdentityManagerStore } from "../stores/identityManagerStore";
import { orderedBrowserProfiles } from "./browserProfileModel";
import { isGuestProfile, profileSwatch } from "../browser/profileColor";

/**
 * The + at the start of the workdesk view's tabs: add an agent (which one),
 * a terminal, a browser (in which profile), a task or a note. What's added
 * opens in its tab.
 */

type Step = "root" | "browsers" | "new";

function ProfileAvatar({ id, name }: { id: string; name: string }) {
  const swatch = profileSwatch(id);
  return <span aria-hidden="true" className="inline-flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full text-[14px] font-semibold" style={isGuestProfile(id) ? { border: "1.5px dashed var(--text-muted)", color: "var(--text-muted)" } : { background: swatch.soft, color: swatch.color, boxShadow: `inset 0 0 0 1px ${swatch.color}` }}>{isGuestProfile(id) ? "" : (name.trim()[0] ?? "?").toUpperCase()}</span>;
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
  const ref = useRef<HTMLDivElement>(null);
  const identities = useIdentityStore((s) => s.identities);
  const activeIdentityId = useIdentityStore((s) => s.activeIdentityId);
  const cards = useBrowserCardStore((s) => s.cards);
  const [profileName, setProfileName] = useState("");
  const done = (node: OpenNode | null) => {
    setOpen(false);
    if (node) onAdded(node);
    else useNotificationStore.getState().notify("warn", t.workdesk_add_no_project);
  };
  const terminal = (type: TerminalType, profile?: HarnessProfile, customAgent?: CustomAgentRecord) => {
    const id = addTerminal(
      customAgent ? "custom" : type,
      undefined,
      customAgent
        ? { customAgentId: customAgent.id, title: customAgent.name, role: customAgent.name }
        : profile
          ? { profileId: profile.id, title: profile.label, role: profile.label }
          : undefined,
    );
    done(id ? { kind: "terminal", id } : null);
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
  const allProfiles = <button type="button" role="menuitem" data-pick="" className="ml-auto shrink-0 whitespace-nowrap rounded-md px-1.5 py-1 text-[12px] hover:bg-[var(--surface-hover)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent)]" onClick={() => setStep("browsers")}>{t.workdesk_add_all_profiles(profiles.length)} ›</button>;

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
          width={336}
          beside={vertical}
          sideAnchor={vertical ? ref.current.closest("nav") : undefined}
          align={vertical ? "left" : "right"}
          onClose={(refocus) => {
            setOpen(false);
            if (refocus) ref.current?.querySelector("button")?.focus();
          }}
          onEscape={() => {
            if (step !== "root") setStep("root");
            return step !== "root";
          }}
        >
          {step !== "root" && (
            <button
              type="button"
              role="menuitem"
              data-pick=""
              className="tc-eyebrow tc-rail-btn mb-1 flex h-7 w-full items-center gap-1.5 px-2 hover:text-[var(--text-primary)]"
              onClick={() => setStep(step === "new" ? "browsers" : "root")}
            >
              <svg width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M10 3L5 8l5 5" />
              </svg>
              {t.workdesk_add_browser_profile}
            </button>
          )}
          {step === "root" && (
            <>
              <PickerHeading>{t.workdesk_add_agent}</PickerHeading>
              <NewAgentTiles role="menuitem" actionLabel={t.nav_new_chat_with} onPick={(entry, profile, customAgent) => (customAgent || entry.terminalType) && terminal(entry.terminalType ?? "custom", profile, customAgent)} />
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
                    <span className="tc-ap-mark"><DockIcon art={browser.art} scale={0.75} /></span>
                    {t.dock_browser}<span className="ml-auto truncate text-[12px] text-[var(--text-metadata)]">{profiles[0]?.name ?? t["identity.manager.newIdentity"]}</span>
                  </Row>
                  {allProfiles}
                </div>
                <div className="tc-ap-rule" />
              </>}
              <Row onClick={() => terminal("shell")}>
                <span className="tc-ap-mark">
                  <DockIcon art={shell.art} scale={0.7} />
                </span>
                {t.dock_terminal}
              </Row>
              <Row
                onClick={() => {
                  setOpen(false);
                  addTask();
                }}
              >
                <span className="tc-ap-mark">
                  <DockIcon art={task.art} scale={0.7} />
                </span>
                {t.dock_task}
              </Row>
              <Row
                onClick={() => {
                  setOpen(false);
                  done({ kind: "note", id: addNote() });
                }}
              >
                <span className="tc-ap-mark">
                  <DockIcon art={note.art} scale={0.7} />
                </span>
                {t.dock_note}
              </Row>
            </>
          )}
          {step === "browsers" && <>
            <div className="tc-ap-list">
            {profiles.map((profile) => (
              <Row key={profile.id} onClick={() => openProfile(profile.id)}>
                <ProfileAvatar id={profile.id} name={profile.name} />
                <span className="truncate">{profile.name}</span>
                {profile.id === activeIdentityId && <span className="ml-auto text-[11px] text-[var(--text-muted)]">{t.workdesk_add_default_profile}</span>}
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

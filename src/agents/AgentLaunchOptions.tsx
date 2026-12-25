import { useState, type KeyboardEvent, type ReactNode } from "react";
import { Check, ChevronDown } from "lucide-react";
import {
  isAccountHarnessId,
  pickBestAccountForHarness,
  type AccountView,
} from "../../shared/accounts";
import type { CustomAgentRecord } from "../../shared/custom-agents";
import type { HarnessProfile, ModelConnectionView } from "../../shared/harness-profiles";
import { useAccountsStore } from "../stores/accountsStore";
import { useHarnessProfilesStore } from "../stores/harnessProfilesStore";
import { useProjectStore } from "../stores/projectStore";
import { DOCK_ENTRIES, useDockAvailability, type DockEntry, type WorkerFolder } from "../toolbar/dockEntries";
import { isCloudVendor, supportsVendorCloud, type CloudVendor } from "../../shared/execution-target";
import { canOfferCloud, type CloudLaunchInput } from "../stores/cloudExecutionStore";
import { Checkbox, Field, Segmented, TextInput } from "../components/ui/parts";
import { useT } from "../i18n/useT";
import { AgentOption, PickerHeading, compactConnectionName } from "./AgentPicker";

export function FolderRowGlyph() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.3 1.5H12.5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5V4.5Z" />
    </svg>
  );
}

function LaunchArrow() {
  return (
    <svg
      className="tc-ap-arrow"
      width="12"
      height="12"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3.5 8h9M8.5 4l4 4-4 4" />
    </svg>
  );
}

export function defaultWorkerFolder(folders: readonly WorkerFolder[]): WorkerFolder | undefined {
  const { focusedProjectId, focusedWorktreeId } = useProjectStore.getState();
  return (
    folders.find((f) => f.projectId === focusedProjectId && f.worktreeId === focusedWorktreeId) ??
    folders[0]
  );
}

export function workerFolderKey(folder: WorkerFolder): string {
  return `${folder.projectId}:${folder.worktreeId}`;
}

/**
 * Whether starting this agent/tool should show the Folder × Profile chooser
 * instead of launching immediately in 1 click.
 */
export function shouldShowLaunchOptions(opts: {
  folders: readonly WorkerFolder[];
  profiles: readonly HarnessProfile[];
  pinnedProfile?: HarnessProfile;
  customAgent?: CustomAgentRecord;
  harnessId?: string;
}): boolean {
  if (opts.folders.length === 0) return false;
  if (opts.pinnedProfile || opts.customAgent) {
    return opts.folders.length > 1;
  }
  const hasMultipleAccounts =
    isAccountHarnessId(opts.harnessId) &&
    useAccountsStore.getState().accounts.filter((a) => a.harness === opts.harnessId).length > 1;
  return opts.folders.length > 1 || opts.profiles.length > 0 || hasMultipleAccounts;
}

export type LaunchTarget = "local" | "worktree" | "cloud";

/** The popover walks its rows with the arrow keys; inside this they pick a segment. */
function OwnArrowKeys({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={className}
      onKeyDown={(e: KeyboardEvent) => {
        if (e.key.startsWith("Arrow")) e.stopPropagation();
      }}
    >
      {children}
    </div>
  );
}

/** Local | Worktree | Cloud; Worktree only where the caller can make one. */
export function LaunchTargetPicker({
  value,
  onChange,
  worktree = false,
  localLabel,
  fill = true,
}: {
  value: LaunchTarget;
  onChange: (next: LaunchTarget) => void;
  worktree?: boolean;
  localLabel?: string;
  fill?: boolean;
}) {
  const t = useT();
  return (
    <OwnArrowKeys>
      <Segmented<LaunchTarget>
        as="radio"
        fill={fill}
        label={t.cloud_target}
        value={value}
        onChange={onChange}
        options={[
          { value: "local", label: <span className="block max-w-[130px] truncate">{localLabel ?? t.cloud_local}</span>, title: localLabel },
          ...(worktree ? [{ value: "worktree" as const, label: t.cloud_worktree }] : []),
          { value: "cloud", label: t.cloud_cloud },
        ]}
      />
    </OwnArrowKeys>
  );
}

/** The built-in agents whose vendor hosts Cloud sessions. */
const cloudEntries = () => DOCK_ENTRIES.filter((e) => e.group === "agents" && supportsVendorCloud(e.terminalType));

function CloudAgentRow({ entry, onPick }: { entry: DockEntry; onPick: (entry: DockEntry) => void }) {
  const t = useT();
  const { missing, title } = useDockAvailability(entry);
  const name = entry.label(t);
  return (
    <AgentOption
      role="menuitem"
      type={entry.terminalType ?? entry.id}
      name={name}
      detail={missing ? t.agent_not_installed : undefined}
      affordance="next"
      disabled={missing}
      title={missing ? (title ?? t.agent_not_installed) : t.cloud_start(name)}
      onPick={() => onPick(entry)}
    />
  );
}

/** The agents to pick from once Cloud is chosen; the caller asks for the rest next. */
export function CloudAgentList({ onPick }: { onPick: (entry: DockEntry) => void }) {
  return (
    <div className="tc-ap-list">
      {cloudEntries().map((entry) => (
        <CloudAgentRow key={entry.id} entry={entry} onPick={onPick} />
      ))}
    </div>
  );
}

/** What one vendor takes before a Cloud launch, and the row that starts it. */
export function CloudLaunchForm({ entry, onLaunch }: { entry: DockEntry; onLaunch: (provider: CloudVendor, input: CloudLaunchInput) => void }) {
  const t = useT();
  const { missing, title } = useDockAvailability(entry);
  const [ref, setRef] = useState("");
  const [bundle, setBundle] = useState(false);
  const provider = entry.terminalType;
  if (!isCloudVendor(provider)) return null;
  const name = entry.label(t);
  const refLabel = provider === "codex" ? t.cloud_environment : t.cloud_project;
  const launch = () => {
    if (missing) return;
    onLaunch(
      provider,
      provider === "claude" ? { useLocalBundle: bundle } : provider === "codex" ? { environmentId: ref } : { projectRef: ref },
    );
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="px-1.5">
        {provider === "claude" ? (
          <Checkbox checked={bundle} onChange={setBundle} label={t.cloud_bundle} />
        ) : (
          <Field label={refLabel} htmlFor="cloud-launch-ref">
            <TextInput
              id="cloud-launch-ref"
              size="sm"
              value={ref}
              placeholder={t.cloud_blank_default}
              onChange={(e) => setRef(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  launch();
                }
              }}
            />
          </Field>
        )}
      </div>
      <p className="px-1.5 text-[11px] leading-snug text-[var(--text-muted)]">{t.cloud_launch_note}</p>
      <AgentOption
        first
        role="menuitem"
        type={provider}
        name={t.cloud_start(name)}
        detail={missing ? t.agent_not_installed : undefined}
        affordance="launch"
        disabled={missing}
        title={missing ? (title ?? t.agent_not_installed) : undefined}
        onPick={launch}
      />
    </div>
  );
}

/** Cloud from one folder, where no agent is picked yet: which vendor, then its form. */
export function CloudLaunchPanel({ onLaunch }: { onLaunch: (provider: CloudVendor, input: CloudLaunchInput) => void }) {
  const t = useT();
  const entries = cloudEntries();
  const [id, setId] = useState(entries[0].id);
  const entry = entries.find((e) => e.id === id) ?? entries[0];
  return (
    <div className="flex flex-col gap-2">
      <OwnArrowKeys className="px-1.5">
        <Segmented
          as="radio"
          fill
          label={t.cloud_agent}
          value={entry.id}
          onChange={setId}
          options={entries.map((e) => ({ value: e.id, label: e.label(t) }))}
        />
      </OwnArrowKeys>
      <CloudLaunchForm key={entry.id} entry={entry} onLaunch={onLaunch} />
    </div>
  );
}

/**
 * Shared Folder × Profile launch chooser used consistently across:
 * - Left Rail pinned agents (`LeftRail.tsx`)
 * - Grid mode `+` menu (`AddNodeMenu.tsx`)
 * - All Nodes / ⌘P main tray (`NodeTray.tsx`)
 */
export function AgentLaunchOptions({
  label,
  entry,
  folders,
  profiles,
  pinnedProfile,
  customAgent,
  pickingFolder: controlledPickingFolder,
  onPickingFolderChange,
  onLaunch,
  initialTarget = "local",
  onLaunchCloud,
}: {
  label: string;
  entry: DockEntry;
  folders: readonly WorkerFolder[];
  profiles: readonly HarnessProfile[];
  pinnedProfile?: HarnessProfile;
  customAgent?: CustomAgentRecord;
  pickingFolder?: boolean;
  onPickingFolderChange?: (open: boolean) => void;
  onLaunch: (folder: WorkerFolder, profile?: HarnessProfile, accountId?: string) => void;
  /** Which side the chooser opens on, where Cloud is offered. */
  initialTarget?: "local" | "cloud";
  /** Offers Cloud for the agents that have it; without it the chooser is local only. */
  onLaunchCloud?: (folder: WorkerFolder, provider: CloudVendor, input: CloudLaunchInput, accountId?: string) => void;
}) {
  const [target, setTarget] = useState<LaunchTarget>(initialTarget);
  const offersCloud =
    !!onLaunchCloud && canOfferCloud({ type: entry.terminalType, hasCustomAgent: !!customAgent, hasProfile: !!pinnedProfile });
  const inCloud = offersCloud && target === "cloud";
  const targetPicker = offersCloud ? (
    <div className="px-1.5 pb-2">
      <LaunchTargetPicker value={target} onChange={setTarget} />
    </div>
  ) : null;
  const connections = useHarnessProfilesStore((s) => s.connections);
  const allAccounts = useAccountsStore((s) => s.accounts);
  const folderDefaults = useAccountsStore((s) => s.folderDefaults);
  const setDefaultAccount = useAccountsStore((s) => s.setDefault);
  const connectionById = new Map<string, ModelConnectionView>(connections.map((c) => [c.id, c]));
  const activeFolder = defaultWorkerFolder(folders) ?? folders[0];
  const [selectedFolderKey, setSelectedFolderKey] = useState<string>(() =>
    activeFolder ? workerFolderKey(activeFolder) : "",
  );
  const selectedFolderForDefaults =
    folders.find((f) => workerFolderKey(f) === selectedFolderKey) ?? activeFolder;
  const projects = useProjectStore((s) => s.projects);
  const selectedProjectPath = selectedFolderForDefaults
    ? projects.find((p) => p.id === selectedFolderForDefaults.projectId)?.path
    : undefined;
  const harnessAccounts: AccountView[] =
    !pinnedProfile && !customAgent && isAccountHarnessId(entry.terminalType)
      ? allAccounts.filter((a) => a.harness === entry.terminalType)
      : [];
  const folderBoundAccountId =
    selectedProjectPath && isAccountHarnessId(entry.terminalType)
      ? folderDefaults[selectedProjectPath]?.[entry.terminalType]
      : undefined;
  const defaultHarnessAccount =
    (folderBoundAccountId ? harnessAccounts.find((a) => a.id === folderBoundAccountId) : undefined) ??
    harnessAccounts.find((a) => a.isDefault) ??
    harnessAccounts[0];
  const bestHeadroomAccount =
    harnessAccounts.length > 1 && isAccountHarnessId(entry.terminalType)
      ? pickBestAccountForHarness(harnessAccounts, entry.terminalType)
      : null;
  const [selectedAccountId, setSelectedAccountId] = useState<string>("");
  const effectiveAccount =
    (selectedAccountId ? harnessAccounts.find((a) => a.id === selectedAccountId) : undefined) ??
    defaultHarnessAccount;
  const showAccountChooser = harnessAccounts.length > 1;

  const [uncontrolledPicking, setUncontrolledPicking] = useState(false);

  const pickingFolder = controlledPickingFolder ?? uncontrolledPicking;
  const setPickingFolder = (next: boolean) => {
    if (onPickingFolderChange) onPickingFolderChange(next);
    else setUncontrolledPicking(next);
  };

  const selectedFolder = folders.find((f) => workerFolderKey(f) === selectedFolderKey) ?? activeFolder;
  const activeKey = activeFolder ? workerFolderKey(activeFolder) : "";
  const showProfileChooser = !pinnedProfile && !customAgent && (profiles.length > 0 || showAccountChooser);

  // Antigravity has one sign-in at a time, so a different one is switched to first.
  const withAccount = (launch: (accountId?: string) => void) => {
    if (entry.terminalType === "antigravity" && effectiveAccount && !effectiveAccount.isDefault) {
      void setDefaultAccount(effectiveAccount.id, "Launcher").then((res) => {
        if (res.ok) launch(effectiveAccount.id);
      });
      return;
    }
    launch(effectiveAccount?.id);
  };

  if ((showProfileChooser || inCloud) && selectedFolder) {
    return (
      <div className="flex flex-col">
        {targetPicker}
        <PickerHeading>Workspace</PickerHeading>
        {folders.length > 1 ? (
          <>
            <button
              type="button"
              role="menuitem"
              data-pick=""
              aria-expanded={pickingFolder}
              className="tc-ap-workspace"
              onClick={() => setPickingFolder(!pickingFolder)}
            >
              <span className="inline-flex shrink-0 text-[var(--text-secondary)]">
                <FolderRowGlyph />
              </span>
              <span className="min-w-0 flex-1 truncate font-medium text-[var(--text-primary)]">
                {selectedFolder.label}
              </span>
              <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-[var(--text-muted)]">
                {pickingFolder ? "Done" : "Change"}
                <ChevronDown
                  size={12}
                  className={`transition-transform duration-quick ${pickingFolder ? "rotate-180" : ""}`}
                />
              </span>
            </button>
            {pickingFolder && (
              <div className="tc-ap-list mt-1.5 rounded-[10px] border border-[var(--border)] bg-[color-mix(in_srgb,var(--bg)_78%,transparent)] p-1">
                {folders.map((folder) => {
                  const key = workerFolderKey(folder);
                  const isSelected = key === workerFolderKey(selectedFolder);
                  const isActive = key === activeKey;
                  return (
                    <button
                      key={key}
                      type="button"
                      role="menuitem"
                      data-pick=""
                      className={`tc-ap-row min-h-[32px] rounded-[7px] px-2 py-1 ${
                        isSelected ? "bg-[color-mix(in_srgb,var(--accent)_11%,transparent)]" : ""
                      }`}
                      onClick={() => {
                        setSelectedFolderKey(key);
                        setPickingFolder(false);
                      }}
                    >
                      <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center text-[var(--text-muted)]">
                        <FolderRowGlyph />
                      </span>
                      <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-[var(--text-primary)]">
                        {folder.label}
                      </span>
                      {isActive && !isSelected && (
                        <span className="tc-ap-badge">Active</span>
                      )}
                      {isSelected && (
                        <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center text-[var(--accent)]">
                          <Check size={12} strokeWidth={2.5} />
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </>
        ) : (
          <div className="tc-ap-workspace">
            <span className="inline-flex shrink-0 text-[var(--text-muted)]">
              <FolderRowGlyph />
            </span>
            <span className="min-w-0 flex-1 truncate font-medium text-[var(--text-secondary)]">
              {selectedFolder.label}
            </span>
          </div>
        )}

        {showAccountChooser && (
          <div className="mt-2.5">
            <PickerHeading>
              {entry.terminalType === "antigravity"
                ? "Active Antigravity sign-in (1 active at a time)"
                : "Sign-in (for this new chat)"}
            </PickerHeading>
            <div className="tc-ap-list rounded-[10px] border border-[var(--border)] bg-[color-mix(in_srgb,var(--bg)_78%,transparent)] p-1">
              {harnessAccounts.map((acct) => {
                const isSelected = effectiveAccount?.id === acct.id;
                const pct = acct.quota ? Math.round(acct.quota.fiveHour.utilization * 100) : null;
                return (
                  <div
                    key={acct.id}
                    className={`flex items-center justify-between gap-2 rounded-[7px] px-2 py-1.5 ${
                      isSelected ? "bg-[color-mix(in_srgb,var(--accent)_11%,transparent)]" : ""
                    }`}
                  >
                    <button
                      type="button"
                      role="menuitem"
                      data-pick=""
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      onClick={() => {
                        setSelectedAccountId(acct.id);
                        if (entry.terminalType === "antigravity" && !acct.isDefault) {
                          void setDefaultAccount(acct.id, "Launcher");
                        }
                      }}
                    >
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${
                          acct.status === "signed_out" || acct.status === "expired" || acct.status === "rate_limited"
                            ? "bg-red-400"
                            : acct.status === "near_limit"
                              ? "bg-amber-400"
                              : "bg-emerald-400"
                        }`}
                      />
                      <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-[var(--text-primary)]">
                        {acct.label}
                        {acct.orgName && acct.orgName !== acct.label ? (
                          <span className="ml-1 font-normal text-[var(--text-muted)]">
                            · {acct.orgName}
                          </span>
                        ) : null}
                      </span>
                      {bestHeadroomAccount?.id === acct.id && (
                        <span className="shrink-0 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[9.5px] font-medium text-emerald-400">
                          Best
                        </span>
                      )}
                      {folderBoundAccountId === acct.id && (
                        <span className="shrink-0 rounded bg-[color-mix(in_srgb,var(--accent)_15%,transparent)] px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--accent)]">
                          Folder
                        </span>
                      )}
                      {pct !== null && (
                        <span className="shrink-0 font-mono text-[10.5px] text-[var(--text-muted)]">
                          {pct}%
                        </span>
                      )}
                    </button>
                    {acct.isDefault ? (
                      <span className="tc-ap-badge">Default</span>
                    ) : (
                      <button
                        type="button"
                        className="rounded px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]"
                        title="Set as default for future launches (running chats stay bound)"
                        onClick={() => void setDefaultAccount(acct.id, "Launcher")}
                      >
                        ★ Default
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div className="mt-2.5">
          <PickerHeading>Launch</PickerHeading>
          {inCloud ? (
            <CloudLaunchForm
              entry={entry}
              onLaunch={(provider, input) => withAccount((accountId) => onLaunchCloud?.(selectedFolder, provider, input, accountId))}
            />
          ) : <AgentOption
            first
            role="menuitem"
            type={entry.terminalType ?? entry.id}
            name={label}
            badge={showAccountChooser && effectiveAccount ? effectiveAccount.label : "Default"}
            detail={
              showAccountChooser && effectiveAccount?.email
                ? effectiveAccount.email
                : "Built-in CLI"
            }
            affordance="launch"
            onPick={() => withAccount((accountId) => onLaunch(selectedFolder, undefined, accountId))}
          />}
        </div>

        {!inCloud && profiles.length > 0 && (
          <div className="mt-2">
            <PickerHeading>Profiles</PickerHeading>
            <div className="tc-ap-list">
              {profiles.map((profile) => {
                const connection = profile.connectionId ? connectionById.get(profile.connectionId) : undefined;
                const boundAcct = profile.accountId
                  ? allAccounts.find((a) => a.id === profile.accountId)
                  : undefined;
                const detailParts = [
                  compactConnectionName(connection?.name),
                  profile.defaultModel ?? connection?.defaultModel,
                  !connection && boundAcct ? `Sign-in: ${boundAcct.label}` : undefined,
                ].filter(Boolean);
                return (
                  <AgentOption
                    key={profile.id}
                    role="menuitem"
                    type={profile.harnessId}
                    name={profile.label}
                    detail={detailParts.length > 0 ? detailParts.join(" · ") : "Custom profile"}
                    accentDot
                    affordance="launch"
                    onPick={() => onLaunch(selectedFolder, profile)}
                  />
                );
              })}
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col">
      {targetPicker}
      <PickerHeading>Choose workspace</PickerHeading>
      <div className="tc-ap-list">
        {folders.map((folder, index) => {
          const key = workerFolderKey(folder);
          const isActive = key === activeKey;
          return (
            <button
              key={key}
              type="button"
              role="menuitem"
              data-pick=""
              data-first={index === 0 ? "" : undefined}
              className="tc-ap-row min-h-[36px]"
              onClick={() => onLaunch(folder)}
            >
              <span className="tc-ap-mark text-[var(--text-secondary)]">
                <FolderRowGlyph />
              </span>
              <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">{folder.label}</span>
              {isActive && <span className="tc-ap-badge">Active</span>}
              <LaunchArrow />
            </button>
          );
        })}
      </div>
    </div>
  );
}

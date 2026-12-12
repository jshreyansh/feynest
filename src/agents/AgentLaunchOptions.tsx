import { useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import type { CustomAgentRecord } from "../../shared/custom-agents";
import type { HarnessProfile, ModelConnectionView } from "../../shared/harness-profiles";
import { useHarnessProfilesStore } from "../stores/harnessProfilesStore";
import { useProjectStore } from "../stores/projectStore";
import type { DockEntry, WorkerFolder } from "../toolbar/dockEntries";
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
}): boolean {
  if (opts.folders.length === 0) return false;
  if (opts.pinnedProfile || opts.customAgent) {
    return opts.folders.length > 1;
  }
  return opts.folders.length > 1 || opts.profiles.length > 0;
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
}: {
  label: string;
  entry: DockEntry;
  folders: readonly WorkerFolder[];
  profiles: readonly HarnessProfile[];
  pinnedProfile?: HarnessProfile;
  customAgent?: CustomAgentRecord;
  pickingFolder?: boolean;
  onPickingFolderChange?: (open: boolean) => void;
  onLaunch: (folder: WorkerFolder, profile?: HarnessProfile) => void;
}) {
  const connections = useHarnessProfilesStore((s) => s.connections);
  const connectionById = new Map<string, ModelConnectionView>(connections.map((c) => [c.id, c]));
  const activeFolder = defaultWorkerFolder(folders) ?? folders[0];
  const [selectedFolderKey, setSelectedFolderKey] = useState<string>(() =>
    activeFolder ? workerFolderKey(activeFolder) : "",
  );
  const [uncontrolledPicking, setUncontrolledPicking] = useState(false);

  const pickingFolder = controlledPickingFolder ?? uncontrolledPicking;
  const setPickingFolder = (next: boolean) => {
    if (onPickingFolderChange) onPickingFolderChange(next);
    else setUncontrolledPicking(next);
  };

  const selectedFolder = folders.find((f) => workerFolderKey(f) === selectedFolderKey) ?? activeFolder;
  const activeKey = activeFolder ? workerFolderKey(activeFolder) : "";
  const showProfileChooser = !pinnedProfile && !customAgent && profiles.length > 0;

  if (showProfileChooser && selectedFolder) {
    return (
      <div className="flex flex-col">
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

        <div className="mt-2.5">
          <PickerHeading>Launch</PickerHeading>
          <AgentOption
            first
            role="menuitem"
            type={entry.terminalType ?? entry.id}
            name={label}
            badge="Default"
            detail="Built-in CLI"
            affordance="launch"
            onPick={() => onLaunch(selectedFolder)}
          />
        </div>

        <div className="mt-2">
          <PickerHeading>Profiles</PickerHeading>
          <div className="tc-ap-list">
            {profiles.map((profile) => {
              const connection = profile.connectionId ? connectionById.get(profile.connectionId) : undefined;
              const detailParts = [
                compactConnectionName(connection?.name),
                profile.defaultModel ?? connection?.defaultModel,
                profile.homeDir ? "Isolated account" : undefined,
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
      </div>
    );
  }

  return (
    <div className="flex flex-col">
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

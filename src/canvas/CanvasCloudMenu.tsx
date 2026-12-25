import { useState } from "react";
import { isProfileHarnessId } from "../../shared/harness-profiles";
import { launchCloudTerminal } from "../actions/cloudLaunch";
import { openNewAgentAsSet } from "../actions/managerChatMode";
import { createTerminalInScene } from "../actions/terminalSceneActions";
import { AgentLaunchOptions, CloudAgentList } from "../agents/AgentLaunchOptions";
import { LaunchStepHeader, PickerHeading, PickerPopover } from "../agents/AgentPicker";
import { useT } from "../i18n/useT";
import { selectEnabledProfiles, useHarnessProfilesStore } from "../stores/harnessProfilesStore";
import { useNotificationStore } from "../stores/notificationStore";
import { CLOUD_LABEL } from "../toolbar/chat/CloudSessionBar";
import { workerFolders, type DockEntry } from "../toolbar/dockEntries";

export interface CanvasCloudPoint {
  clientX: number;
  clientY: number;
  flowX: number;
  flowY: number;
}

/** "Start in Cloud..." from the canvas: which agent, then its options; the tile lands where the canvas was pressed. */
export function CanvasCloudMenu({ point, onClose }: { point: CanvasCloudPoint; onClose: () => void }) {
  const t = useT();
  const allProfiles = useHarnessProfilesStore((s) => s.profiles);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [entry, setEntry] = useState<DockEntry | null>(null);
  const [pickingFolder, setPickingFolder] = useState(false);
  const { notify } = useNotificationStore.getState();
  const position = { x: point.flowX, y: point.flowY };

  const pick = (next: DockEntry) => {
    if (workerFolders().length === 0) {
      notify("warn", t.workdesk_add_no_project);
      onClose();
      return;
    }
    setEntry(next);
  };
  const back = () => {
    setEntry(null);
    setPickingFolder(false);
  };

  return (
    <>
      <span ref={setAnchor} aria-hidden="true" className="pointer-events-none fixed h-0 w-0" style={{ left: point.clientX, top: point.clientY }} />
      {anchor && (
        <PickerPopover
          anchor={anchor}
          label={t.cloud_start_here}
          width={344}
          onClose={onClose}
          onEscape={() => {
            if (pickingFolder) setPickingFolder(false);
            else if (entry) back();
            else return false;
            return true;
          }}
        >
          {entry ? (
            <>
              <LaunchStepHeader entry={entry} label={entry.label(t)} onBack={back} />
              <AgentLaunchOptions
                label={entry.label(t)}
                entry={entry}
                folders={workerFolders()}
                profiles={isProfileHarnessId(entry.terminalType) ? selectEnabledProfiles(allProfiles, entry.terminalType) : []}
                pickingFolder={pickingFolder}
                onPickingFolderChange={setPickingFolder}
                initialTarget="cloud"
                onLaunchCloud={(folder, provider, input, accountId) => {
                  onClose();
                  void launchCloudTerminal(provider, folder, { input, accountId, position }).then((created) => {
                    if (created) notify("info", t.worker_started(CLOUD_LABEL[provider], folder.label));
                  });
                }}
                onLaunch={(folder, profile, accountId) => {
                  onClose();
                  if (!entry.terminalType) return;
                  const created = createTerminalInScene({
                    projectId: folder.projectId,
                    worktreeId: folder.worktreeId,
                    type: entry.terminalType,
                    position,
                    ...(profile ? { profileId: profile.id, title: profile.label, role: profile.label } : accountId ? { accountId } : {}),
                  });
                  openNewAgentAsSet(created.id);
                }}
              />
            </>
          ) : (
            <>
              <PickerHeading>{t.cloud_agent}</PickerHeading>
              <CloudAgentList onPick={pick} />
            </>
          )}
        </PickerPopover>
      )}
    </>
  );
}

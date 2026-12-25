import { useEffect, useMemo, useRef, useState } from "react";
import { listAgentAdapters } from "../../shared/agent-adapters";
import { isProfileHarnessId } from "../../shared/harness-profiles";
import { managerCandidates, managerHome, seatManager, startCloudManager, startManager } from "../actions/managerSeat";
import { useT } from "../i18n/useT";
import { useAgentAvailabilityStore } from "../stores/agentAvailabilityStore";
import { useProjectStore } from "../stores/projectStore";
import { canOfferCloud } from "../stores/cloudExecutionStore";
import { selectEnabledProfiles, useHarnessProfilesStore } from "../stores/harnessProfilesStore";
import { AgentLaunchOptions } from "../agents/AgentLaunchOptions";
import { AgentOption, LaunchStepHeader, NewAgentTiles, PickerHeading, arrowKeys } from "../agents/AgentPicker";
import { agentNames, agentsIn } from "../tasks/agentNames";
import { workerFolders, type DockEntry, type WorkerFolder } from "./dockEntries";

export const MANAGER_AGENTS = listAgentAdapters().filter((adapter) => !adapter.retired);

/** Whether an agent's CLI was looked for and not found. Unknown counts as available. */
export function useMissingAgents(): (type: string) => string | null {
  const detections = useAgentAvailabilityStore((s) => s.byId);
  return (type) => {
    const detection = detections[type];
    return detection !== undefined && !detection.installed ? (detection.reason ?? "") : null;
  };
}

/** Every folder a manager could start in, the one it would start in by itself first. */
function managerFolders(): WorkerFolder[] {
  const home = managerHome();
  const isHome = (f: WorkerFolder) => f.projectId === home?.projectId && f.worktreeId === home.worktreeId;
  return workerFolders().sort((a, b) => Number(isHome(b)) - Number(isHome(a)));
}

/**
 * Who could run this workdesk: agents already on it (they keep their chat),
 * then a new one of each installed kind. The one list, wherever a manager is
 * chosen: the Assign control, the Manager panel, handing the seat on. An agent
 * that can also run in its vendor's Cloud asks where first.
 */
export function AssignMenu({ managerId, onPicked }: { managerId: string | null; onPicked?: () => void }) {
  const t = useT();
  const projects = useProjectStore((s) => s.projects);
  const running = useMemo(() => managerCandidates(projects, managerId), [projects, managerId]);
  const names = useMemo(() => agentNames(agentsIn(projects)), [projects]);
  const allProfiles = useHarnessProfilesStore((s) => s.profiles);
  const [chosen, setChosen] = useState<{ entry: DockEntry; folders: WorkerFolder[] } | null>(null);
  const [pickingFolder, setPickingFolder] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const stepped = useRef(false);
  // What was pressed is gone after a step, and the focus with it; Escape needs it here.
  useEffect(() => {
    if (!stepped.current) {
      stepped.current = true;
      return;
    }
    if (ref.current?.contains(document.activeElement)) return;
    (ref.current?.querySelector<HTMLElement>("[data-pick][data-first]") ?? ref.current?.querySelector<HTMLElement>("[data-pick]:not([aria-disabled='true'])"))?.focus();
  }, [chosen]);
  const back = () => {
    setChosen(null);
    setPickingFolder(false);
  };

  if (chosen) {
    const { entry, folders } = chosen;
    const label = entry.label(t);
    return (
      <div
        ref={ref}
        role="group"
        aria-label={label}
        className="p-1"
        onKeyDown={(e) => {
          if (e.key !== "Escape") return arrowKeys(e);
          // One step back, not out of the menu.
          e.stopPropagation();
          if (pickingFolder) setPickingFolder(false);
          else back();
        }}
      >
        <LaunchStepHeader entry={entry} label={label} onBack={back} />
        <AgentLaunchOptions
          label={label}
          entry={entry}
          folders={folders}
          profiles={isProfileHarnessId(entry.terminalType) ? selectEnabledProfiles(allProfiles, entry.terminalType) : []}
          pickingFolder={pickingFolder}
          onPickingFolderChange={setPickingFolder}
          cloudNote={t.cloud_manager_note}
          onLaunch={({ projectId, worktreeId }, profile, accountId) => {
            const started =
              entry.terminalType &&
              startManager(entry.terminalType, {
                projectId,
                worktreeId,
                ...(profile ? { profileId: profile.id, title: profile.label, role: profile.label } : accountId ? { accountId } : {}),
              });
            if (started) onPicked?.();
          }}
          onLaunchCloud={({ projectId, worktreeId }, provider, input, accountId) => {
            // It says why itself when it doesn't start.
            void startCloudManager(provider, { projectId, worktreeId, input, accountId });
            onPicked?.();
          }}
        />
      </div>
    );
  }

  return (
    <div ref={ref} role="menu" aria-label={t.project_chat_assign} onKeyDown={arrowKeys}>
      {running.length > 0 && (
        <>
          <PickerHeading>{t.assign_running}</PickerHeading>
          {running.map((c) => (
            <AgentOption
              key={c.id}
              role="menuitem"
              type={c.type}
              name={names.get(c.id) ?? MANAGER_AGENTS.find((a) => a.id === c.type)?.displayName ?? c.type}
              detail={`${c.where} · ${t.assign_keeps_chat}`}
              onPick={() => {
                seatManager(c.id);
                onPicked?.();
              }}
            />
          ))}
          <div className="tc-ap-rule" />
        </>
      )}
      <PickerHeading>{t.assign_new}</PickerHeading>
      <NewAgentTiles
        role="menuitem"
        actionLabel={t.tb.newAgent}
        onPick={(entry, profile, customAgent) => {
          if (canOfferCloud({ type: entry.terminalType, hasCustomAgent: !!customAgent, hasProfile: !!profile })) {
            const folders = managerFolders();
            if (folders.length > 0) return setChosen({ entry, folders });
          }
          const targetType = customAgent ? "custom" : entry.terminalType;
          if (
            targetType &&
            startManager(
              targetType,
              customAgent
                ? { customAgentId: customAgent.id, title: customAgent.name, role: customAgent.name }
                : profile
                  ? { profileId: profile.id, title: profile.label, role: profile.label }
                  : undefined,
            )
          ) {
            onPicked?.();
          }
        }}
      />
    </div>
  );
}

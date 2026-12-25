import { useCloudHydration } from "../../stores/cloudExecutionStore";
import { useHandoffHydration, useHandoffStore } from "../../stores/handoffStore";
import { agentIcon } from "../agentIcons";
import { BringToMacDialog } from "./BringToMacDialog";
import { LeavingDeskModal } from "./LeavingDeskModal";
import { MoveToCloudDialog } from "./MoveToCloudDialog";

/** The handoff dialogs, mounted once; any surface opens one through the store. */
export function HandoffDialogsHost() {
  useHandoffHydration();
  useCloudHydration();
  const moveTarget = useHandoffStore((s) => s.moveTarget);
  const bringTarget = useHandoffStore((s) => s.bringTarget);
  const leavingDeskOpen = useHandoffStore((s) => s.leavingDeskOpen);
  const { closeMove, closeBring, closeLeavingDesk } = useHandoffStore.getState();
  return (
    <>
      {leavingDeskOpen && <LeavingDeskModal onClose={closeLeavingDesk} resolveIcon={agentIcon} />}
      {/* After the list, so one opened from it sits on top. Keyed, so a draft never moves to another chat. */}
      {moveTarget && <MoveToCloudDialog key={moveTarget.terminalId} target={moveTarget} onClose={closeMove} />}
      {bringTarget && <BringToMacDialog key={bringTarget.terminalId} target={bringTarget} onClose={closeBring} />}
    </>
  );
}

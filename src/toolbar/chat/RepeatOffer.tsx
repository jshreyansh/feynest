import { useState } from "react";
import { titleFromRequest } from "../../../shared/repeat-requests";
import { findTerminal } from "../../actions/terminalLookup";
import { Button } from "../../components/ui/parts";
import { useT } from "../../i18n/useT";
import { useCanvasRegistryStore } from "../../stores/canvasRegistryStore";
import { useRepeatOfferStore } from "../../stores/repeatOfferStore";
import { NewScheduleModal } from "../../tasks/NewScheduleModal";

/** One line in the dock when the person keeps asking for the same thing. Nothing is made until they save it. */
export function RepeatOffer({ terminalId }: { terminalId: string }) {
  const t = useT();
  const offer = useRepeatOfferStore((s) => s.byChat[terminalId]);
  const here = useCanvasRegistryStore((s) => s.activeCanvasId === offer?.workdeskId);
  const [making, setMaking] = useState(false);
  if (!offer || !here) return null;
  const settle = () => useRepeatOfferStore.getState().settle(terminalId);
  return (
    <div className="tc-behind tc-dock-repeat" role="status">
      <span className="tc-dock-repeat-text">{t.repeat_offer(offer.times)}</span>
      <Button onClick={() => setMaking(true)}>{t.repeat_offer_make}</Button>
      <Button tone="quiet" onClick={settle}>
        {t.repeat_offer_no}
      </Button>
      {making && (
        <NewScheduleModal
          folder={findTerminal(terminalId)?.project.path}
          initial={{ title: titleFromRequest(offer.prompt), prompt: offer.prompt }}
          onClose={() => setMaking(false)}
          onSaved={settle}
        />
      )}
    </div>
  );
}

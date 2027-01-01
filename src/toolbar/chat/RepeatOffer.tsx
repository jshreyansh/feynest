import { useState } from "react";
import { titleFromRequest } from "../../../shared/repeat-requests";
import { findTerminal } from "../../actions/terminalLookup";
import { Button } from "../../components/ui/parts";
import { useT } from "../../i18n/useT";
import { useCanvasRegistryStore } from "../../stores/canvasRegistryStore";
import { useRepeatOfferStore } from "../../stores/repeatOfferStore";
import { NewScheduleModal } from "../../tasks/NewScheduleModal";

interface ScheduleDraft {
  prompt: string;
  folder?: string;
}

/** One line in the dock when the person keeps asking for the same thing. Nothing is made until they save it. */
export function RepeatOffer({ terminalId, hidden = false }: { terminalId: string; hidden?: boolean }) {
  const t = useT();
  const offer = useRepeatOfferStore((s) => s.byChat[terminalId]);
  const here = useCanvasRegistryStore((s) => s.activeCanvasId === offer?.workdeskId);
  // Hold the open schedule draft independently of `hidden` and `here` so an arriving
  // secret ask or a workdesk switch never closes the modal or loses typed edits.
  const [draft, setDraft] = useState<ScheduleDraft | null>(null);
  const showBanner = !hidden && !!offer && here;
  if (!showBanner && !draft) return null;
  const settle = () => useRepeatOfferStore.getState().settle(terminalId);
  return (
    <>
      {showBanner && offer && (
        <div className="tc-behind tc-dock-repeat" role="status">
          <span className="tc-dock-repeat-text">{t.repeat_offer(offer.times)}</span>
          <span className="tc-dock-repeat-actions">
            <Button onClick={() => setDraft({ prompt: offer.prompt, folder: findTerminal(terminalId)?.project.path })}>
              {t.repeat_offer_make}
            </Button>
            <Button tone="quiet" onClick={settle}>
              {t.repeat_offer_no}
            </Button>
          </span>
        </div>
      )}
      {draft && (
        <NewScheduleModal
          folder={draft.folder}
          initial={{ title: titleFromRequest(draft.prompt), prompt: draft.prompt }}
          onClose={() => setDraft(null)}
          onSaved={() => {
            setDraft(null);
            settle();
          }}
        />
      )}
    </>
  );
}

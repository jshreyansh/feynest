import { useEffect } from "react";
import { titleFromRequest } from "../../../shared/repeat-requests";
import { findTerminal } from "../../actions/terminalLookup";
import { Button } from "../../components/ui/parts";
import { useT } from "../../i18n/useT";
import { useCanvasRegistryStore } from "../../stores/canvasRegistryStore";
import { useRepeatOfferStore, type RepeatScheduleDraft } from "../../stores/repeatOfferStore";
import { NewScheduleModal } from "../../tasks/NewScheduleModal";

function RepeatScheduleModal({ draft }: { draft: RepeatScheduleDraft }) {
  return (
    <NewScheduleModal
      folder={draft.folder}
      initial={{ title: titleFromRequest(draft.prompt), prompt: draft.prompt }}
      onClose={() => useRepeatOfferStore.getState().closeDraft()}
      onSaved={() => {
        useRepeatOfferStore.getState().closeDraft();
        useRepeatOfferStore.getState().settleOffer(draft.workdeskId, draft.key);
      }}
    />
  );
}

/** Mounted once at app root so switching workdesks or unmounting a dock never destroys an open schedule draft. */
export function RepeatOfferScheduleHost() {
  const draft = useRepeatOfferStore((s) => s.draft);
  useEffect(() => {
    useRepeatOfferStore.getState().setHostMounted(true);
    return () => useRepeatOfferStore.getState().setHostMounted(false);
  }, []);
  if (!draft) return null;
  return <RepeatScheduleModal draft={draft} />;
}

/** One line in the dock when the person keeps asking for the same thing. Nothing is made until they save it. */
export function RepeatOffer({ terminalId, hidden = false }: { terminalId: string; hidden?: boolean }) {
  const t = useT();
  const offer = useRepeatOfferStore((s) => s.byChat[terminalId]);
  const draft = useRepeatOfferStore((s) => s.draft);
  const hostMounted = useRepeatOfferStore((s) => s.hostMounted);
  const here = useCanvasRegistryStore((s) => s.activeCanvasId === offer?.workdeskId);
  const showBanner = !hidden && !!offer && here;
  const fallbackDraft = !hostMounted && draft?.chatId === terminalId ? draft : null;
  if (!showBanner && !fallbackDraft) return null;
  const settle = () => useRepeatOfferStore.getState().settle(terminalId);
  return (
    <>
      {showBanner && offer && (
        <div className="tc-behind tc-dock-repeat" role="status">
          <span className="tc-dock-repeat-text">{t.repeat_offer(offer.times)}</span>
          <span className="tc-dock-repeat-actions">
            <Button
              onClick={() =>
                useRepeatOfferStore.getState().openDraft({
                  chatId: terminalId,
                  workdeskId: offer.workdeskId,
                  key: offer.key,
                  prompt: offer.prompt,
                  folder: findTerminal(terminalId)?.project.path,
                })
              }
            >
              {t.repeat_offer_make}
            </Button>
            <Button tone="quiet" onClick={settle}>
              {t.repeat_offer_no}
            </Button>
          </span>
        </div>
      )}
      {fallbackDraft && <RepeatScheduleModal draft={fallbackDraft} />}
    </>
  );
}

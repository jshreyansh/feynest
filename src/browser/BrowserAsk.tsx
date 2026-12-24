import { useState } from "react";
import { NEVER_OFF, approvalHost, type AskPreview, type BrowserAnswer, type BrowserAsk } from "../../shared/browser-permission";
import { findTerminal } from "../actions/terminalLookup";
import { AskButton, AskFoot, AskHead } from "../components/ask/AskCard";
import { useT } from "../i18n/useT";
import { useBrowserCardStore } from "../stores/browserCardStore";
import { useCanvasPageStore } from "../stores/canvasPageStore";
import { useWorkdeskViewStore } from "../stores/workdeskViewStore";
import { ago } from "../tasks/taskWords";
import { useNow } from "../tasks/useNow";
import { TERMINAL_TYPE_CONFIG } from "../terminal/terminalTypeConfig";
import { flyToBounds } from "../utils/panToTerminal";
import { answerBrowserAsk, useBrowserDrivingStore, useTileAsks } from "./browserDriving";

type Dict = ReturnType<typeof useT>;

/**
 * An agent asking before a step in a browser tile (shared/browser-permission.ts
 * BrowserAsk; main waits in electron/browser-service.ts askPerson): who, what,
 * where, what will happen (what goes with the step, and the page with where it
 * lands), and Allow once / for this task / always on this site / Don't allow.
 * Shown on the tile and in Needs you; an answer in either takes it from both.
 * Only the asking agent waits. Main says which answers an ask offers.
 */

/** The asking agent's tile name, as its terminal shows it. */
export function askerName(actor: string, t: Pick<Dict, "browser_driven_agent">): string {
  const id = actor.startsWith("terminal:") ? actor.slice("terminal:".length) : null;
  const found = id ? findTerminal(id) : null;
  return found ? found.terminal.customTitle?.trim() || TERMINAL_TYPE_CONFIG[found.terminal.type]?.label || found.terminal.title : t.browser_driven_agent;
}

/** The page's site, as the person knows it: "mail.google.com". */
export function askHost(url: string): string {
  try {
    const u = new URL(url);
    return u.host || u.protocol.replace(/:$/, "");
  } catch {
    return url;
  }
}

/** Why it asks: what the step would do, or that the level asks for every change. */
export function askReason(ask: BrowserAsk, t: Pick<Dict, "browser_ask_kind" | "browser_ask_level">): string {
  return (ask.kind && t.browser_ask_kind[ask.kind]) || t.browser_ask_level[ask.level] || "";
}

/** Brings the tile into view: open in the grid, or flown to on the canvas. */
export function showBrowserTile(cardId: string): void {
  const card = useBrowserCardStore.getState().cards[cardId];
  if (!card) return;
  const view = useWorkdeskViewStore.getState();
  if (view.mode === "grid") view.setOpenNode({ kind: "browser", id: cardId });
  else {
    useCanvasPageStore.getState().close();
    flyToBounds(card.x, card.y, card.w, card.h);
  }
}

/** Steps shown before the list folds. */
const STEPS_SHOWN = 3;

function Steps({ steps }: { steps: string[] }) {
  const t = useT();
  const long = steps.length > STEPS_SHOWN;
  const [open, setOpen] = useState(!long);
  const shown = open ? steps : steps.slice(0, STEPS_SHOWN);
  return (
    <div className="px-3 pb-2 pl-[46px]">
      <ol className="tc-br-ask-steps">
        {shown.map((s, i) => (
          <li key={i}>{s}</li>
        ))}
      </ol>
      {long && (
        <button type="button" className="mt-1 text-[12px] text-[var(--text-metadata)] hover:text-[var(--text-primary)] hover:underline" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? t.browser_ask_steps_hide : t.browser_ask_steps_show(steps.length)}
        </button>
      )}
    </div>
  );
}

/** How tall the picture of the page is: enough for the button and what's around it. */
const SHOT_H = 132;

/** What will happen: the fields the step sends, and the page with a ring where the click lands. */
function Preview({ preview }: { preview: AskPreview }) {
  const t = useT();
  const { fields, shot } = preview;
  return (
    <div className="px-3 pb-2 pl-[46px]">
      {fields && fields.length > 0 && (
        <dl className="tc-br-ask-fields" data-ask-fields="">
          {fields.map((f, i) => (
            <div key={i}>
              <dt>{f.kind === "to" ? t.browser_ask_to : f.label || "—"}</dt>
              <dd className={f.kind === "code" ? "tc-mono" : undefined}>{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {shot && (
        <div className="tc-br-ask-shot" data-ask-shot="" role="img" aria-label={t.browser_ask_shot} style={{ height: shot.mark ? SHOT_H : undefined }}>
          {shot.mark ? (
            // The picture moved so the spot is in the middle, without showing past its edges.
            <div
              className="absolute"
              style={{
                width: shot.width,
                height: shot.height,
                left: `clamp(calc(100% - ${shot.width}px), calc(50% - ${shot.mark.x}px), 0px)`,
                top: `clamp(${SHOT_H - shot.height}px, ${SHOT_H / 2 - shot.mark.y}px, 0px)`,
              }}
            >
              <img src={`data:image/jpeg;base64,${shot.data}`} alt="" width={shot.width} height={shot.height} draggable={false} />
              <span className="tc-br-ask-ring" style={{ left: shot.mark.x - 16, top: shot.mark.y - 16 }} />
            </div>
          ) : (
            <img src={`data:image/jpeg;base64,${shot.data}`} alt="" className="block max-h-[160px] w-full object-contain object-top" draggable={false} />
          )}
        </div>
      )}
    </div>
  );
}

/** One ask, answered here. `onTile`: on its own tile, which needs no way to it. `inline`: inside the composer dock, which provides its own frame. */
export function BrowserAskCard({ ask, onTile = false, more = 0, inline = false }: { ask: BrowserAsk; onTile?: boolean; /** Others waiting behind it on the tile. */ more?: number; inline?: boolean }) {
  const t = useT();
  const now = useNow();
  const busy = useBrowserDrivingStore((s) => !!s.answering[ask.id]);
  const [gone, setGone] = useState(false);
  const name = askerName(ask.actor, t);
  const answer = async (how: BrowserAnswer) => {
    const taken = await answerBrowserAsk(ask.id, how).catch(() => false);
    // Main tells the window the new list; a false here means it ended before the answer got there.
    if (!taken) setGone(true);
  };
  return (
    <div className={inline ? "overflow-hidden" : "tc-sq-card overflow-hidden border border-[var(--border)] bg-[var(--surface)]"}>
      <AskHead kind="permission" label={t.browser_ask_label(name)} title={ask.what} meta={ago(new Date(ask.at).toISOString(), now)} />
      <p className="px-3 pb-2 pl-[46px] text-[12.5px] leading-snug text-[var(--text-secondary)] [overflow-wrap:anywhere]">
        {askReason(ask, t)}
        {ask.url && <span className="tc-mono ml-1 text-[11.5px] text-[var(--text-metadata)]">· {askHost(ask.url)}</span>}
      </p>
      {ask.mismatch && (
        <p className="tc-br-ask-mismatch mx-3 mb-2 ml-[46px]" data-ask-mismatch="">
          {t.browser_ask_mismatch(ask.mismatch)}
        </p>
      )}
      {ask.steps && ask.steps.length > 1 && <Steps steps={ask.steps} />}
      {ask.preview && <Preview preview={ask.preview} />}
      {gone ? (
        <p className="border-t border-[var(--border)] px-3 py-2.5 text-[12.5px] text-[var(--text-metadata)]">{t.browser_ask_gone}</p>
      ) : (
        <AskFoot>
          <AskButton tone="primary" data-ask-allow="" disabled={busy} onClick={() => void answer("once")}>
            {t.browser_ask_allow}
          </AskButton>
          <AskButton data-ask-deny="" disabled={busy} onClick={() => void answer("deny")}>
            {t.browser_ask_deny}
          </AskButton>
          {!onTile && (
            <AskButton tone="quiet" className="ml-auto" onClick={() => showBrowserTile(ask.cardId)}>
              {t.browser_ask_show_tile}
            </AskButton>
          )}
          {onTile && <span className="ml-auto min-w-0 truncate text-[11.5px] text-[var(--text-metadata)]">{more > 0 ? t.browser_ask_more(more) : t.browser_ask_waits(name)}</span>}
        </AskFoot>
      )}
      {!gone && <Longer ask={ask} name={name} busy={busy} onAnswer={(how) => void answer(how)} />}
    </div>
  );
}

/** On the tile, over the top of its page: the oldest ask, and how many more wait. */
export function BrowserAskBar({ cardId }: { cardId: string }) {
  const asks = useTileAsks(cardId);
  if (!asks.length) return null;
  return (
    // data-browser-ask and the buttons' data-ask-allow / data-ask-deny are what tests/browser-e2e clicks.
    <div className="tc-br-ask" data-browser-ask={asks[0].id} role="alertdialog" aria-live="polite" onMouseDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
      <BrowserAskCard key={asks[0].id} ask={asks[0]} onTile more={asks.length - 1} />
    </div>
  );
}

/** In Needs you: one card for each ask, on any tile. */
export function BrowserAskWaitCard({ ask }: { ask: BrowserAsk }) {
  return (
    <div className="tc-tk-request" data-browser-ask-card={ask.id}>
      <BrowserAskCard ask={ask} />
    </div>
  );
}

/**
 * The answers that last longer than once, when main offers them: this agent's
 * task on this site, or any agent always on this site. For paying and password
 * changes it says why there are none.
 */
function Longer({ ask, name, busy, onAnswer }: { ask: BrowserAsk; name: string; busy: boolean; onAnswer: (how: BrowserAnswer) => void }) {
  const t = useT();
  const offers = ask.answers ?? ["once", "deny"];
  const host = approvalHost(ask.url) ?? askHost(ask.url);
  if (!offers.includes("task") && !offers.includes("site")) {
    if (ask.kind === "sign_in") {
      return <p className="px-3 pb-2.5 text-[11.5px] leading-snug text-[var(--text-metadata)]">This sign-in asks every time and requires Touch ID (or Mac confirmation) before typing.</p>;
    }
    return ask.kind && NEVER_OFF.has(ask.kind) ? <p className="px-3 pb-2.5 text-[11.5px] leading-snug text-[var(--text-metadata)]">{t.browser_ask_once_only}</p> : null;
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5 px-3 pb-2.5">
      <span className="text-[11.5px] text-[var(--text-metadata)]">{t.browser_ask_or_allow}</span>
      {offers.includes("task") && (
        <AskButton data-ask-task="" disabled={busy} title={t.browser_ask_task_detail(name, host)} onClick={() => onAnswer("task")}>
          {t.browser_ask_task}
        </AskButton>
      )}
      {offers.includes("site") && (
        <AskButton data-ask-site="" disabled={busy} title={t.browser_ask_site_detail(host)} onClick={() => onAnswer("site")}>
          {t.browser_ask_site(host)}
        </AskButton>
      )}
    </div>
  );
}

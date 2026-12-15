import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { BarChart3, Columns2, PanelTop, Pin, PinOff, File, History, Terminal, StickyNote, ListTodo, Star } from "lucide-react";
import { useT } from "../i18n/useT";
import { useWorkdeskViewStore, tabKey } from "../stores/workdeskViewStore";
import { agentIcon } from "../toolbar/agentIcons";
import { AddNodeMenu } from "./AddNodeMenu";
import { BrowserTabIcon, BrowserTabSound } from "./BrowserTabIcon";
import { GridViewIcon } from "./viewIcons";
import { TAB_GAP, TAB_MIN_WIDTH, TAB_RAIL_WIDTH, TAB_WIDTH } from "./overviewModel";
import { useNavigationPreview } from "./useNavigationPreview";
import { JobCount } from "../toolbar/chat/JobBar";
import { useChatDockStore } from "../stores/chatDockStore";
import { useManagerChatStore } from "../stores/managerChatStore";
import type { TabCard, TerminalCard } from "./workdeskModel";

/**
 * A terminal tab's dot: amber when it needs you, cyan while it works. A chat
 * is read from its own stream, as its tab is: its telemetry hears only what
 * hooks say, and a chat's Codex may send none (T-81).
 */
function TabState({ card }: { card: TerminalCard }) {
  const state = useManagerChatStore((s) => {
    const chat = card.chatMode ? s.transcripts[card.id] : undefined;
    if (!chat) return card.state;
    if (chat.approvals.length || chat.questions.length || chat.failure || chat.problem) return "attention";
    return chat.running ? "active" : card.state === "attention" ? "attention" : "idle";
  });
  if (state !== "active" && state !== "attention") return null;
  return <span className="tc-nav-state" style={{ background: state === "attention" ? "var(--amber)" : "var(--cyan)" }} />;
}

export function WorkdeskNavigation({ cards, active, close, width, reserved }: {
  cards: TabCard[]; active: TabCard | null; close: (card: TabCard) => void; width: number; reserved: number;
}) {
  const t = useT();
  const orientation = useWorkdeskViewStore(s => s.tabOrientation);
  const pinned = useWorkdeskViewStore(s => s.tabsPinned);
  const setNavigation = useWorkdeskViewStore(s => s.setNavigation);
  const select = useWorkdeskViewStore(s => s.setOpenNode);
  // The manager's chat is in the docked panel: open there, you're looking at it.
  const chatShown = useChatDockStore(s => s.open);
  const vertical = orientation === "vertical";
  const nav = useRef<HTMLElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  // + sits right after the last tab; only once tabs scroll under it does it need a backing.
  const [overflowing, setOverflowing] = useState(false);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => setOverflowing(vertical ? el.scrollHeight > el.clientHeight + 1 : el.scrollWidth > el.clientWidth + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    if (strip.current) observer.observe(strip.current);
    return () => observer.disconnect();
  }, [vertical, cards.length]);
  const [adding, setAdding] = useState(false);
  const preview = useNavigationPreview(nav);
  const docked = pinned && reserved > TAB_RAIL_WIDTH;
  const expanded = vertical && (docked || preview.visible || adding);
  useEffect(() => {
    const selected = strip.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    selected?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active?.kind, active?.id, cards.length, orientation]);
  const button = "tc-nav-control";
  let lastStarredIndex = -1;
  for (let i = 0; i < cards.length; i++) {
    const c = cards[i];
    if (c.kind === "terminal" && c.starred) lastStarredIndex = i;
  }
  const hasStarDivider = lastStarredIndex >= 0 && lastStarredIndex < cards.length - 1;
  return (
    <nav ref={nav} aria-label={t.nav_tabs} className={`tc-workdesk-navigation ${vertical ? "is-vertical" : "is-horizontal"} ${expanded ? "is-expanded" : ""} ${overflowing ? "is-overflowing" : ""}`}
      style={{ width: vertical ? (expanded ? width : reserved) : undefined } as CSSProperties}
      {...preview.events}
      onKeyDown={e => {
        if (e.key === "Escape" && vertical && !docked) {
          e.preventDefault(); e.stopPropagation();
          nav.current?.querySelector<HTMLButtonElement>('[data-overview]')?.focus();
          preview.dismiss();
        }
      }}>
      <div className="tc-nav-start">
        <button type="button" data-overview className={button} title={t.workdesk_overview} aria-label={t.workdesk_overview} aria-pressed={!active} onClick={() => select(null)}>
          <GridViewIcon size={16} /><span className="tc-nav-name">{t.nav_overview}</span>
        </button>
        <button type="button" className={`${button} tc-nav-layout`} title={vertical ? t.nav_horizontal : t.nav_vertical} aria-label={vertical ? t.nav_horizontal : t.nav_vertical} onClick={() => { setNavigation(vertical ? "horizontal" : "vertical"); preview.reset(); }}>
          {vertical ? <PanelTop size={16} /> : <Columns2 size={16} />}<span className="tc-nav-name">{vertical ? t.nav_horizontal : t.nav_vertical}</span>
        </button>
        {vertical && expanded && <button type="button" className={`${button} tc-nav-pin`} title={pinned ? t.nav_unpin : t.nav_pin} aria-label={pinned ? t.nav_unpin : t.nav_pin} aria-pressed={pinned} onClick={() => { setNavigation(orientation, !pinned); if (pinned) preview.dismiss(); }}>{pinned ? <PinOff size={14} /> : <Pin size={14} />}</button>}
      </div>
      <div ref={scroller} className="tc-nav-scroll">
      {/* Top tabs share one width: full size while they fit, then shrink together to the minimum, then scroll. */}
      <div ref={strip} className="tc-nav-tabs" role="tablist" aria-label={t.nav_tabs} aria-orientation={vertical ? "vertical" : "horizontal"}
        style={vertical ? undefined : { flexBasis: cards.length * (TAB_WIDTH + TAB_GAP), minWidth: cards.length * (TAB_MIN_WIDTH + TAB_GAP) }}
        onKeyDown={e => {
          const keys = vertical ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
          if (![...keys, "Home", "End"].includes(e.key)) return;
          const tabs = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
          const at = tabs.indexOf(document.activeElement as HTMLButtonElement);
          if (at < 0 || !tabs.length) return;
          e.preventDefault();
          const next = e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : (at + (e.key === keys[0] ? -1 : 1) + tabs.length) % tabs.length;
          tabs[next].focus(); tabs[next].click();
        }}>
        {cards.map((card, index) => {
          const selected = card === active;
          const starred = card.kind === "terminal" && card.starred === true;
          const label = card.kind === "terminal" ? card.label : card.title;
          const description = card.kind === "terminal" ? `${label}\n${card.title} · ${card.subtitle}` : card.kind === "browser" ? `${label}\n${card.url}` : card.kind === "file" || card.kind === "session" ? `${label}\n${card.id}` : label;
          const icon = card.kind === "terminal" && card.isAgent ? agentIcon(card.type) : card.kind === "session" && card.agent ? agentIcon(card.agent) : null;
          return <Fragment key={tabKey(card)}>
            <div className="tc-nav-tab" data-selected={selected || undefined} data-starred={starred || undefined}>
              <button type="button" role="tab" tabIndex={selected || (!active && index === 0) ? 0 : -1} aria-selected={selected} aria-label={label} title={description} className="tc-nav-tab-select" onClick={() => select({ kind: card.kind, id: card.id })}>
                <span className="tc-nav-icon">{icon ? <img src={icon} alt="" draggable={false} /> : card.kind === "browser" ? <BrowserTabIcon cardId={card.id} favicon={card.favicon} /> : card.kind === "note" ? <StickyNote size={14} /> : card.kind === "tasks" ? <ListTodo size={14} /> : card.kind === "usage" ? <BarChart3 size={14} /> : card.kind === "session" ? <History size={14} /> : card.kind === "file" || card.kind === "tool" ? <File size={14} /> : <Terminal size={14} />}</span>
                <span className="tc-nav-name">{label}</span>
                {starred && <Star size={10} fill="currentColor" strokeWidth={1.8} className="tc-nav-star" aria-hidden="true" />}
                {card.kind === "browser" && <BrowserTabSound cardId={card.id} className="tc-nav-sound" />}
                {/* A chat's own background jobs, while you're not looking at it (T-3). */}
                {card.kind === "terminal" && card.chatMode && !selected && !(card.isManager && chatShown) && <JobCount terminalId={card.id} />}
                {card.kind === "terminal" && <TabState card={card} />}
              </button>
              <button type="button" className="tc-nav-close" tabIndex={selected ? 0 : -1} aria-label={card.kind === "note" ? t.workdesk_tab_hide(label) : t.workdesk_tab_close(label)} onClick={() => close(card)}>×</button>
            </div>
            {hasStarDivider && index === lastStarredIndex && (
              <div className="tc-nav-star-divider" role="separator" aria-orientation={vertical ? "horizontal" : "vertical"} />
            )}
          </Fragment>;
        })}
      </div>
      <div className="tc-nav-add">
        <AddNodeMenu vertical={vertical} onOpenChange={setAdding} onAdded={node => select(node)} />
      </div>
      </div>
    </nav>
  );
}

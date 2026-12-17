import { BarChart3, File, History, ListTodo, StickyNote, Terminal } from "lucide-react";
import { agentIcon } from "../toolbar/agentIcons";
import { BrowserTabIcon } from "./BrowserTabIcon";
import type { TabCard } from "./workdeskModel";

/** A tab's icon, in the strip and on its panel while it's carried. */
export function TabIcon({ card }: { card: TabCard }) {
  const icon = card.kind === "terminal" && card.isAgent ? agentIcon(card.type) : card.kind === "session" && card.agent ? agentIcon(card.agent) : null;
  return (
    <span className="tc-nav-icon">
      {icon ? <img src={icon} alt="" draggable={false} />
        : card.kind === "browser" ? <BrowserTabIcon cardId={card.id} favicon={card.favicon} />
        : card.kind === "note" ? <StickyNote size={14} />
        : card.kind === "tasks" ? <ListTodo size={14} />
        : card.kind === "usage" ? <BarChart3 size={14} />
        : card.kind === "session" ? <History size={14} />
        : card.kind === "file" || card.kind === "tool" ? <File size={14} />
        : <Terminal size={14} />}
    </span>
  );
}

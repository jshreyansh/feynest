import { parseFolderToolId, type FolderToolKind } from "../actions/folderTools";
import { PebbleIcon, finderIconName, type PebbleName } from "../icons/pebbles/PebbleIcon";
import { agentIcon } from "../toolbar/agentIcons";
import { BrowserTabIcon } from "./BrowserTabIcon";
import type { TabCard } from "./workdeskModel";

/** Each folder tool's Pebble (Activity is the workdesk-wide Memory). */
export const TOOL_ICON: Record<FolderToolKind, PebbleName> = {
  files: "files",
  changes: "changes",
  history: "history",
  memory: "memory",
  activity: "memory",
  artifacts: "artifacts",
};

/** The Pebble for a tab that isn't an agent or a browser: its strip icon and its page heading's. */
export function tabPebble(card: TabCard): PebbleName {
  return card.kind === "note" ? "note"
    : card.kind === "tasks" ? "tasks"
    : card.kind === "usage" ? "usage"
    : card.kind === "session" ? "history"
    : card.kind === "file" ? finderIconName(card.title, false)
    : card.kind === "tool" ? TOOL_ICON[parseFolderToolId(card.id)?.kind ?? "files"]
    : "terminal";
}

/** A tab's icon, in the strip and on its panel while it's carried. Agents keep their own logos. */
export function TabIcon({ card }: { card: TabCard }) {
  const icon = card.kind === "terminal" && card.isAgent ? agentIcon(card.type) : card.kind === "session" && card.agent ? agentIcon(card.agent) : null;
  const pebble = tabPebble(card);
  return (
    <span className="tc-nav-icon">
      {icon ? <img src={icon} alt="" draggable={false} />
        : card.kind === "browser" ? <BrowserTabIcon cardId={card.id} favicon={card.favicon} />
        : <PebbleIcon name={pebble} size={15} still={card.kind === "file"} />}
    </span>
  );
}

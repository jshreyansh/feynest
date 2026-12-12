import { parseFeynestLink, type ParsedFeynestLink } from "../../../shared/canvas-guide";
import { addBrowserCardToScene } from "../../actions/sceneCardActions";
import { visibleCanvasCenter } from "../../actions/dockActions";
import { focusCanvasNode } from "../../board/canvasGuide";
import { useBrowserCardStore } from "../../stores/browserCardStore";
import { useChatDockStore } from "../../stores/chatDockStore";
import { flyToBounds } from "../../utils/panToTerminal";

/** The raw href a click in chat text landed on, if any. */
function linkHrefAt(target: EventTarget | null): string {
  const el = target instanceof Element ? target : null;
  return el?.closest("a[href]")?.getAttribute("href") ?? "";
}

/** The web address a click in chat text landed on, if it was a web link. */
export function webLinkAt(target: EventTarget | null): string | null {
  const href = linkHrefAt(target);
  return /^https?:\/\//i.test(href) ? href : null;
}

/** An internal Feynest canvas jump link (`feynest://focus/<id>` or `feynest://open/<id>`). */
export function feynestLinkAt(target: EventTarget | null): ParsedFeynestLink | null {
  return parseFeynestLink(linkHrefAt(target));
}

/**
 * A link in chat opens as a browser tile you can use (address bar, back,
 * your profile), not in place of the app. Full screen gives way to the
 * docked chat so the tile can be seen, and the canvas flies to it.
 */
export function openWebLink(url: string): void {
  const chat = useChatDockStore.getState();
  if (chat.open && chat.placement === "full") chat.setPlacement("dock");
  const id = addBrowserCardToScene(visibleCanvasCenter(), url, "user");
  requestAnimationFrame(() => {
    const card = useBrowserCardStore.getState().cards[id];
    if (card) flyToBounds(card.x, card.y, card.w, card.h);
  });
}

/**
 * Click handler for chat text:
 * - `feynest://focus/<id>` / `feynest://open/<id>` / `feynest://note/<id>` jump straight to that canvas item.
 * - `http(s)://` links open as browser tiles.
 * True when it handled the click.
 */
export function handleChatLinkClick(e: { target: EventTarget | null; preventDefault: () => void }): boolean {
  const internal = feynestLinkAt(e.target);
  if (internal) {
    e.preventDefault();
    focusCanvasNode({
      id: internal.id,
      kind: internal.kind,
      mode: internal.action === "open" ? "open" : "canvas",
    });
    return true;
  }
  const url = webLinkAt(e.target);
  if (!url) return false;
  e.preventDefault();
  openWebLink(url);
  return true;
}

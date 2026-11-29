import { addBrowserCardToScene } from "../../actions/sceneCardActions";
import { visibleCanvasCenter } from "../../actions/dockActions";
import { useBrowserCardStore } from "../../stores/browserCardStore";
import { useChatDockStore } from "../../stores/chatDockStore";
import { flyToBounds } from "../../utils/panToTerminal";

/** The web address a click in chat text landed on, if it was a web link. */
export function webLinkAt(target: EventTarget | null): string | null {
  const el = target instanceof Element ? target : null;
  const href = el?.closest("a[href]")?.getAttribute("href") ?? "";
  return /^https?:\/\//i.test(href) ? href : null;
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

/** Click handler for chat text: web links open as tiles. True when it handled the click. */
export function handleChatLinkClick(e: { target: EventTarget | null; preventDefault: () => void }): boolean {
  const url = webLinkAt(e.target);
  if (!url) return false;
  e.preventDefault();
  openWebLink(url);
  return true;
}

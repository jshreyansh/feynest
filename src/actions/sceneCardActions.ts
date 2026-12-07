import {
  useBrowserCardStore,
  type BrowserCardData,
} from "../stores/browserCardStore";
import { useSelectionStore } from "../stores/selectionStore";
import { usePreferencesStore } from "../stores/preferencesStore";
import { useIdentityStore } from "../stores/identityStore";
import { DEFAULT_IDENTITY_ID } from "../types/workspace";
import { recordDecision } from "../capture";
import type { CaptureActor } from "../../shared/capture";
import { removeConnectionsInvolving } from "../stores/connectionStore";
import { tileDropped, tileGone } from "../board/boardMembership";
import { CARD_PREFIX } from "../board/boardTargets";
import { normalizeBrowserNodeBinding } from "../../shared/browser-controller";
import type { ConnectedBrowserConnection, ConnectedTabBinding } from "../../shared/browser-connection";

const DEFAULT_BROWSER_URL = "https://google.com";

/** In the board section it opened in, if any. */
function joinSection(id: string): string {
  const card = useBrowserCardStore.getState().cards[id];
  if (card) tileDropped(`${CARD_PREFIX}${id}`, card);
  return id;
}

function removeCardSelection(cardId: string) {
  useSelectionStore.setState((state) => ({
    selectedItems: state.selectedItems.filter(
      (item) => item.type !== "card" || item.cardId !== cardId,
    ),
  }));
}

export function createBrowserCardInScene(
  url: string,
  position?: { x: number; y: number },
  /**
   * Which profile the tile opens as. Omitted means "whatever the user is
   * currently working as", which is right for a person clicking Browser and
   * wrong for an agent: an agent's profile is a permission decision resolved
   * by shared/browser-agent-profiles.ts before it ever reaches here, so that
   * path passes the answer in explicitly rather than inheriting the UI's.
   */
  identityId?: string,
): string {
  const resolved = identityId ?? useIdentityStore.getState().activeIdentityId;
  useIdentityStore.getState().markOpened(resolved);
  return joinSection(useBrowserCardStore.getState().addCard(url, resolved, position));
}

/**
 * Entry point for every UI surface that lets a user add a browser tile
 * (right-click menu, command palette, add-node dock). `browserEnabled`
 * stays opt-in by default — a `<webview>` is a real Chromium process per
 * tile — but clicking "Browser" anywhere is itself the opt-in signal, so
 * this flips the preference on rather than requiring a separate trip to
 * Settings first.
 */
export function addBrowserCardToScene(
  position?: { x: number; y: number },
  url: string = DEFAULT_BROWSER_URL,
  /**
   * Who opened it. Defaults to the user because every path except the agent's
   * spawn_browser tool is a person clicking something — the dock, the canvas
   * context menu, the command palette.
   */
  by: CaptureActor = "user",
  /** Resolved profile for agent spawns; see createBrowserCardInScene. */
  identityId?: string,
): string {
  if (!usePreferencesStore.getState().browserEnabled) {
    usePreferencesStore.getState().setBrowserEnabled(true);
  }
  const id = createBrowserCardInScene(url, position, identityId);
  if (by !== "user" && by !== "system") {
    useBrowserCardStore.getState().updateCard(id, { spawnedBy: by });
  }
  // Recorded here rather than at the call sites, the same way terminals are
  // recorded inside createTerminalInScene. Sitting only on the agent's path
  // meant a browser you opened yourself appeared in the record from nowhere —
  // its close entry had no matching spawn — and the whole record read as
  // though the agent created everything and you created nothing.
  recordDecision({
    kind: "spawn",
    node: `browser:${id}`,
    by,
    parent: by === "user" ? null : by,
    detail: url,
  });
  return id;
}

/**
 * A page in a browser tile opened a window, and it lands on the canvas instead
 * of in the user's real browser.
 *
 * Two things make it a popup rather than just another tile. It inherits the
 * opener's profile, so the new page opens as the same signed-in person — a
 * popup that arrived signed out would be worse than the ejection it replaces.
 * And it is recorded with the opener as its parent, which is the cross-node
 * structure the decision record exists to hold: "this tab came from that one"
 * is exactly what a transcript of either page alone can never say.
 */
export function addPopupBrowserCardToScene(options: {
  url: string;
  identityId: string;
  sourceCardId: string | null;
  position?: { x: number; y: number };
}): string {
  const { url, identityId, sourceCardId, position } = options;
  const id = joinSection(useBrowserCardStore.getState().addCard(url, identityId, position));
  recordDecision({
    kind: "spawn",
    node: `browser:${id}`,
    // The user clicked the link. The page merely relayed it.
    by: "user",
    parent: sourceCardId ? `browser:${sourceCardId}` : null,
    detail: url,
  });
  return id;
}

export function addConnectedBrowserCardToScene(
  binding: ConnectedTabBinding,
  connection: ConnectedBrowserConnection,
  position?: { x: number; y: number },
): string {
  const id = joinSection(useBrowserCardStore.getState().addConnectedCard(binding, connection, position));
  recordDecision({
    kind: "spawn",
    node: `browser:${id}`,
    by: "user",
    parent: null,
    detail: `connected ${connection.identity.browser} tab — ${binding.tab.url}`,
  });
  return id;
}

export function updateBrowserCardInScene(
  cardId: string,
  patch: Partial<BrowserCardData>,
) {
  useBrowserCardStore.getState().updateCard(cardId, patch);
}

export function removeBrowserCardFromScene(
  cardId: string,
  closedBy: CaptureActor = "user",
  reason?: string,
) {
  const existed = !!useBrowserCardStore.getState().cards[cardId];
  useBrowserCardStore.getState().removeCard(cardId);
  removeCardSelection(`browser:${cardId}`);
  tileGone(`${CARD_PREFIX}${cardId}`);
  removeConnectionsInvolving("browser", cardId);
  // Closing something is as much a decision as opening it — a browser opened
  // and shut minutes later says the page was the wrong lead, which is exactly
  // the abandoned path that exists nowhere else. Guarded on it having actually
  // been there so a repeated delete doesn't record a second one.
  if (existed) {
    recordDecision({
      kind: "close",
      node: `browser:${cardId}`,
      by: closedBy,
      ...(reason ? { reason } : {}),
    });
  }
}

/** Cards from a save made before browser identities existed have no
 * `identityId` at all — fall them back to whatever identity is currently
 * the default rather than leaving the field undefined. */
function normalizeCardIdentity(card: BrowserCardData): BrowserCardData {
  const fallbackId =
    useIdentityStore.getState().activeIdentityId || DEFAULT_IDENTITY_ID;
  const identityId = card.identityId || fallbackId;
  return {
    ...card,
    identityId,
    backend: normalizeBrowserNodeBinding(card.backend, identityId),
  };
}

export function restoreBrowserCardsInScene(
  cards: Record<string, BrowserCardData>,
) {
  const normalized: Record<string, BrowserCardData> = {};
  for (const [id, card] of Object.entries(cards)) {
    normalized[id] = normalizeCardIdentity(card);
  }
  useBrowserCardStore.setState({ cards: normalized });
}

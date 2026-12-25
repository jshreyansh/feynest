import { isAllowedVendorCloudUrl, type CloudVendor } from "../../shared/execution-target";
import { getTranslations } from "../i18n/useT";
import { useBrowserCardStore } from "../stores/browserCardStore";
import { buildCloudRequest, cloudApi, type CloudLaunchInput } from "../stores/cloudExecutionStore";
import { useIdentityStore } from "../stores/identityStore";
import { useNotificationStore } from "../stores/notificationStore";
import { useProjectStore } from "../stores/projectStore";
import { useWorkdeskViewStore } from "../stores/workdeskViewStore";
import type { TerminalData } from "../types";
import { DEFAULT_IDENTITY_ID } from "../types/workspace";
import { orderedBrowserProfiles } from "../workdesk/browserProfileModel";
import { visibleCanvasCenter } from "./dockActions";
import { addBrowserCardToScene } from "./sceneCardActions";
import { activateCardInScene } from "./sceneSelectionActions";
import { createCloudTerminalInScene } from "./terminalSceneActions";

const liveViewCardsByUrl = new Map<string, string>();

function normalizeSessionUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
  } catch {
    return url.trim().replace(/\/+$/, "");
  }
}

function preferredCloudIdentityId(): string | undefined {
  const { identities, activeIdentityId } = useIdentityStore.getState();
  if (activeIdentityId && activeIdentityId !== DEFAULT_IDENTITY_ID && identities[activeIdentityId]) {
    return activeIdentityId;
  }
  const nonGuest = Object.values(identities).filter((id) => id.id !== DEFAULT_IDENTITY_ID);
  if (nonGuest.length === 0) return activeIdentityId;
  const cards = Object.values(useBrowserCardStore.getState().cards);
  const imported = nonGuest.filter((id) => Boolean(id.provenance));
  const pool = imported.length > 0 ? imported : nonGuest;
  return orderedBrowserProfiles(pool, cards, activeIdentityId)[0]?.id ?? activeIdentityId;
}

/**
 * Opens a vendor cloud session URL directly inside an embedded Feynest Browser
 * tile on this workdesk so the user can watch streamed replies and answer
 * questions without leaving Feynest. Reuses an existing tile if already open.
 */
export function openCloudLiveView(
  url: string,
): { ok: true; browserId: string; reused: boolean } | { ok: false; error: string } {
  if (!isAllowedVendorCloudUrl(url)) {
    return { ok: false, error: "Blocked unsafe cloud URL." };
  }
  const target = normalizeSessionUrl(url);
  const cards = useBrowserCardStore.getState().cards;
  const rememberedId = liveViewCardsByUrl.get(target);
  const remembered = rememberedId ? cards[rememberedId] : undefined;
  const matched =
    remembered ??
    Object.values(cards).find((card) => normalizeSessionUrl(card.url) === target);
  const browserId = matched
    ? matched.id
    : addBrowserCardToScene(visibleCanvasCenter(), url, "user", preferredCloudIdentityId());
  liveViewCardsByUrl.set(target, browserId);
  activateCardInScene(`browser:${browserId}`);
  const view = useWorkdeskViewStore.getState();
  if (view.mode === "grid") {
    view.setOpenNode({ kind: "browser", id: browserId });
  }
  return { ok: true, browserId, reused: Boolean(matched) };
}

/**
 * Starts a vendor's agent in its Cloud from one folder, at a given place on
 * the canvas or wherever there's room. Null when it didn't start, and the
 * person is told why.
 */
export async function launchCloudTerminal(
  provider: CloudVendor,
  where: { projectId: string; worktreeId: string },
  options: { input?: CloudLaunchInput; accountId?: string; position?: { x: number; y: number } } = {},
): Promise<TerminalData | null> {
  const t = getTranslations();
  const { notify } = useNotificationStore.getState();
  const folder = useProjectStore
    .getState()
    .projects.find((p) => p.id === where.projectId)
    ?.worktrees.find((w) => w.id === where.worktreeId);
  if (!folder) {
    notify("warn", t.workdesk_add_no_project);
    return null;
  }
  // Without main to record it, it would run on this Mac.
  if (!cloudApi()) {
    notify("warn", t.cloud_unavailable);
    return null;
  }
  try {
    return await createCloudTerminalInScene({
      projectId: where.projectId,
      worktreeId: where.worktreeId,
      cloud: buildCloudRequest(provider, folder.path, options.input, where.projectId),
      ...(options.accountId ? { accountId: options.accountId } : {}),
      ...(options.position ? { position: options.position } : {}),
    });
  } catch (error) {
    notify("error", t.cloud_launch_failed(error instanceof Error ? error.message : String(error)));
    return null;
  }
}

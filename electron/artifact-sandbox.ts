import crypto from "node:crypto";
import * as electron from "electron";
import type { Session, WebContents, WebPreferences } from "electron";
import { ARTIFACT_PARTITION, ARTIFACT_SCHEME, internetAllowed, type ArtifactManifest } from "../shared/artifacts";
import { artifactRequestAllowed, handleArtifactRequest, parseArtifactUrl, type ArtifactLookup } from "./artifacts";
export { guardArtifactContents } from "./artifact-navigation";

/**
 * The sandbox an artifact's page runs in (docs/architecture/artifacts.md,
 * piece 5; Featherweight Audit 1 per-workdesk isolation).
 *
 * Security invariants (ALWAYS ON — never gated by feature flags):
 * 1. Deterministic per-workdesk partitions (`persist:feynest-artifacts-<sha256_16>`)
 *    isolate cookies, storage, IndexedDB, CacheStorage, and HTTP cache between
 *    workdesks. Backward-compatible fallback to `persist:feynest-artifacts` is
 *    used ONLY when `workdeskId` is omitted.
 * 2. Workdesk-scoped `ArtifactLookup` ensures Workdesk A's sandbox session can
 *    NEVER resolve, serve, or authorize requests for artifacts belonging only
 *    to Workdesk B.
 * 3. Every artifact keeps its own origin (`feynest-artifact://<key>`) and
 *    dedicated `<webview>` process inside Living Paper's 4-page live pool
 *    (never shared-origin, never raw `<iframe>` in `mainWindow` / `defaultSession`).
 * 4. Zero preload, no Node, Chromium sandbox + contextIsolation + webSecurity,
 *    no cookies bridged across `feynest-artifact://`, and strict permission &
 *    download denial.
 */

/** Declared before ready, with registerSchemesAsPrivileged. No bypassCSP: an artifact's CSP holds. */
export const ARTIFACT_SCHEME_PRIVILEGES = {
  scheme: ARTIFACT_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true },
};

const WORKDESK_PARTITION_RE = /^persist:feynest-artifacts-[0-9a-f]{16}$/;
const IMPORTED_PARTITION_RE = /^feynest-artifact-imported-[0-9a-f]{24}$/;

/**
 * Tracks every installed artifact sandbox `Session` (across all workdesks plus
 * the optional legacy fallback session) so `isArtifactSession()` recognizes
 * every workdesk's session without leaking references on close.
 */
const artifactSessions = new WeakSet<Session>();
const willDownloadGuardedSessions = new WeakSet<Session>();

/**
 * Returns the deterministic Electron storage partition for a workdesk's
 * artifacts: `persist:feynest-artifacts-<sha256_16(workdeskId)>`.
 *
 * Falls back to the legacy global `ARTIFACT_PARTITION` (`persist:feynest-artifacts`)
 * ONLY when `workdeskId` is omitted or blank.
 */
export function artifactPartitionForWorkdesk(workdeskId?: string | null): string {
  const normalized = typeof workdeskId === "string" ? workdeskId.trim() : "";
  if (!normalized) return ARTIFACT_PARTITION;
  const hash = crypto.createHash("sha256").update(normalized, "utf8").digest("hex").slice(0, 16);
  return `${ARTIFACT_PARTITION}-${hash}`;
}

/**
 * Ephemeral (non-persistent) isolated partition for an imported untrusted
 * artifact key, if a caller chooses extra isolation for imported artifacts.
 */
export function importedArtifactPartition(key: string): string {
  if (!/^[0-9a-f]{24}$/.test(key)) {
    throw new Error(`Invalid artifact key for imported partition: ${key}`);
  }
  return `feynest-artifact-imported-${key}`;
}

/**
 * True when `partition` is a valid Feynest artifact sandbox partition:
 * per-workdesk (`persist:feynest-artifacts-<16hex>`), legacy fallback
 * (`persist:feynest-artifacts`), or imported ephemeral partition.
 *
 * Used by `will-attach-webview` so EVERY artifact partition receives
 * `prepareArtifactWebview()` and NEVER falls through to browser-observer wiring.
 */
export function isArtifactPartition(partition: string | null | undefined): boolean {
  if (typeof partition !== "string" || partition.length === 0) return false;
  return (
    partition === ARTIFACT_PARTITION ||
    WORKDESK_PARTITION_RE.test(partition) ||
    IMPORTED_PARTITION_RE.test(partition)
  );
}

/** True iff `ses` is an installed artifact sandbox session (for any workdesk). */
export function isArtifactSession(ses: Session | null | undefined): boolean {
  return !!ses && artifactSessions.has(ses);
}

export interface WorkdeskArtifactLookup extends ArtifactLookup {
  /**
   * Resolves an artifact key strictly within `workdeskId`. Returns `null` when
   * the key does not exist OR belongs only to another workdesk.
   */
  lookupForWorkdesk?(workdeskId: string, key: string): { dir: string; manifest: ArtifactManifest } | null;
  /**
   * Membership predicate paired with `lookup(key)` when `lookupForWorkdesk` is
   * not supplied directly.
   */
  belongsToWorkdesk?(workdeskId: string, key: string): boolean;
}

export interface InstallArtifactSandboxOptions {
  /** Workdesk ID owning this sandbox partition. Omit only for legacy fallback. */
  workdeskId?: string | null;
  /** Explicit partition override (must satisfy `isArtifactPartition`). */
  partition?: string;
  /**
   * True when `deps` is ALREADY scoped to `workdeskId` by the caller.
   * Otherwise `scopeArtifactLookup` requires `lookupForWorkdesk` or
   * `belongsToWorkdesk` and fails closed when scoping is missing.
   */
  alreadyScoped?: boolean;
  /** Injectable session factory for unit tests running outside Electron. */
  sessionFromPartition?: (partition: string) => Session;
}

/**
 * Wraps an `ArtifactLookup` so it resolves ONLY artifacts owned by `workdeskId`.
 * Fails closed (`null`) if neither `lookupForWorkdesk` nor `belongsToWorkdesk`
 * is provided so cross-workdesk reads can never silently leak.
 */
export function scopeArtifactLookup(
  deps: WorkdeskArtifactLookup,
  workdeskId: string,
): ArtifactLookup {
  const normalizedWorkdesk = workdeskId.trim();
  if (!normalizedWorkdesk) {
    throw new Error("scopeArtifactLookup requires a non-empty workdeskId");
  }
  return {
    viewersDir: deps.viewersDir,
    ...(deps.kitDir ? { kitDir: deps.kitDir } : {}),
    lookup(key: string) {
      if (typeof deps.lookupForWorkdesk === "function") {
        return deps.lookupForWorkdesk(normalizedWorkdesk, key);
      }
      if (typeof deps.belongsToWorkdesk === "function") {
        return deps.belongsToWorkdesk(normalizedWorkdesk, key) ? deps.lookup(key) : null;
      }
      // Fail closed: never allow an unscoped global lookup inside a workdesk-scoped sandbox.
      return null;
    },
  };
}

/** The artifact whose page a webContents shows, by its address. */
function ownerKeyOf(contents: WebContents | undefined | null): string | null {
  if (!contents || contents.isDestroyed()) return null;
  return parseArtifactUrl(contents.getURL())?.key ?? null;
}

/**
 * Resolves the owning artifact key for a webRequest event, verifying both the
 * top-level `webContents` URL and (when present) the initiating frame URL so
 * nested/misdirected frames cannot spoof another artifact's permissions.
 */
function resolveRequestOwnerKey(details: {
  resourceType?: string;
  url: string;
  webContents?: WebContents | null;
  frame?: { url?: string } | null;
  initiator?: string;
}): string | null {
  if (details.resourceType === "mainFrame") {
    return parseArtifactUrl(details.url)?.key ?? null;
  }
  const topOwner = ownerKeyOf(details.webContents);
  if (!topOwner) return null;

  const frameUrl = details.frame?.url;
  if (typeof frameUrl === "string" && frameUrl.startsWith(`${ARTIFACT_SCHEME}://`)) {
    const frameKey = parseArtifactUrl(frameUrl)?.key ?? null;
    if (!frameKey || frameKey !== topOwner) return null;
  }
  const initiator = details.initiator;
  if (typeof initiator === "string" && initiator.startsWith(`${ARTIFACT_SCHEME}://`)) {
    const initKey = parseArtifactUrl(initiator)?.key ?? null;
    if (!initKey || initKey !== topOwner) return null;
  }
  return topOwner;
}

function installCookieStripping(ses: Session): void {
  const wr = ses.webRequest;
  if (!wr) return;
  // Electron's WebRequestFilter.urls rejects custom schemes (`Wrong scheme type`),
  // so register unfiltered listeners and scope to `feynest-artifact://` in-handler.
  if (typeof wr.onBeforeSendHeaders === "function") {
    wr.onBeforeSendHeaders((details, callback) => {
      if (!details.url.startsWith(`${ARTIFACT_SCHEME}://`)) {
        callback({});
        return;
      }
      const nextHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(details.requestHeaders ?? {})) {
        if (k.toLowerCase() !== "cookie") nextHeaders[k] = v;
      }
      callback({ requestHeaders: nextHeaders });
    });
  }
  if (typeof wr.onHeadersReceived === "function") {
    wr.onHeadersReceived((details, callback) => {
      if (!details.url.startsWith(`${ARTIFACT_SCHEME}://`)) {
        callback({});
        return;
      }
      const nextHeaders: Record<string, string[]> = {};
      for (const [k, v] of Object.entries(details.responseHeaders ?? {})) {
        if (k.toLowerCase() !== "set-cookie") nextHeaders[k] = v;
      }
      callback({ responseHeaders: nextHeaders });
    });
  }
}

function replaceProtocolHandler(
  ses: Session,
  handler: Parameters<Session["protocol"]["handle"]>[1],
): void {
  if (ses.protocol.isProtocolHandled?.(ARTIFACT_SCHEME)) {
    ses.protocol.unhandle?.(ARTIFACT_SCHEME);
  }
  ses.protocol.handle(ARTIFACT_SCHEME, handler);
}

export function installArtifactSandbox(
  deps: WorkdeskArtifactLookup,
  options: InstallArtifactSandboxOptions = {},
): Session {
  const workdeskId = typeof options.workdeskId === "string" ? options.workdeskId.trim() : "";
  const partition = options.partition ?? artifactPartitionForWorkdesk(workdeskId || null);
  if (!isArtifactPartition(partition)) {
    throw new Error(`Refusing to install artifact sandbox on non-artifact partition: ${partition}`);
  }

  const scopedDeps: ArtifactLookup =
    workdeskId && !options.alreadyScoped ? scopeArtifactLookup(deps, workdeskId) : deps;

  const getSession = options.sessionFromPartition ?? ((p: string) => electron.session.fromPartition(p));
  const ses = getSession(partition);
  artifactSessions.add(ses);

  replaceProtocolHandler(ses, (request) =>
    handleArtifactRequest(request, scopedDeps).catch((err) => {
      console.warn("[artifacts] serving failed:", err);
      return new Response("Not found", { status: 404 });
    }),
  );

  ses.webRequest.onBeforeRequest((details, callback) => {
    // A page's own first load belongs to the artifact it loads; everything
    // after belongs to the page on top — verified strictly against THIS
    // workdesk's scoped lookup.
    const owner = resolveRequestOwnerKey(details);
    const found = owner ? scopedDeps.lookup(owner) : null;
    const allowed = !!found && artifactRequestAllowed(details.url, owner, internetAllowed(found.manifest));
    callback({ cancel: !allowed });
  });

  installCookieStripping(ses);

  // No camera, microphone, location, notifications, MIDI, USB, HID, serial…
  // Full screen (a video, a deck) and writing what it copied are all a page gets.
  const allowedPermissions = new Set(["fullscreen", "clipboard-sanitized-write"]);
  ses.setPermissionRequestHandler((_wc, permission, callback) => callback(allowedPermissions.has(permission)));
  ses.setPermissionCheckHandler((_wc, permission) => allowedPermissions.has(permission));
  ses.setDevicePermissionHandler(() => false);
  ses.setDisplayMediaRequestHandler((_req, callback) => callback({}));
  if (!willDownloadGuardedSessions.has(ses)) {
    willDownloadGuardedSessions.add(ses);
    ses.on("will-download", (event) => event.preventDefault());
  }
  return ses;
}

/**
 * Manages lazily-installed per-workdesk artifact sandbox sessions so each
 * workdesk gets its own `persist:feynest-artifacts-<sha256_16>` partition and
 * workdesk-scoped `ArtifactLookup`, with automatic deduplication and cleanup.
 */
export interface ArtifactSandboxRegistry {
  getSession(workdeskId?: string | null): Session;
  hasSession(workdeskId?: string | null): boolean;
  partitionForWorkdesk(workdeskId?: string | null): string;
  releaseWorkdesk(workdeskId: string): boolean;
  clear(): void;
}

export function createArtifactSandboxRegistry(
  deps: WorkdeskArtifactLookup,
  options: { sessionFromPartition?: (partition: string) => Session } = {},
): ArtifactSandboxRegistry {
  const byPartition = new Map<string, Session>();

  return {
    partitionForWorkdesk(workdeskId?: string | null): string {
      return artifactPartitionForWorkdesk(workdeskId);
    },
    hasSession(workdeskId?: string | null): boolean {
      return byPartition.has(artifactPartitionForWorkdesk(workdeskId));
    },
    getSession(workdeskId?: string | null): Session {
      const normalized = typeof workdeskId === "string" ? workdeskId.trim() : "";
      const partition = artifactPartitionForWorkdesk(normalized || null);
      const existing = byPartition.get(partition);
      if (existing) return existing;
      const ses = installArtifactSandbox(deps, {
        workdeskId: normalized || null,
        partition,
        sessionFromPartition: options.sessionFromPartition,
      });
      byPartition.set(partition, ses);
      return ses;
    },
    releaseWorkdesk(workdeskId: string): boolean {
      const partition = artifactPartitionForWorkdesk(workdeskId);
      return byPartition.delete(partition);
    },
    clear(): void {
      byPartition.clear();
    },
  };
}

/**
 * The app window's own session, for the thumbnails on its cards and tiles:
 * there the scheme answers only `.versions/thumb.png` of a known artifact.
 */
export function installArtifactThumbnails(ses: Session, deps: ArtifactLookup): void {
  replaceProtocolHandler(ses, (request) =>
    handleArtifactRequest(request, deps, { onlyThumbnail: true }).catch(() => new Response("Not found", { status: 404 })),
  );
}

/**
 * A `<webview>` the window asks for in an artifact partition: made safe
 * here, in main, whatever the renderer's attributes said. False when it
 * isn't an artifact's page at all, and must not attach.
 */
export function prepareArtifactWebview(webPreferences: WebPreferences, params: Record<string, string>): boolean {
  if (!parseArtifactUrl(params.src ?? "")) return false;
  if (!isArtifactPartition(webPreferences.partition)) return false;
  delete webPreferences.preload;
  webPreferences.nodeIntegration = false;
  webPreferences.nodeIntegrationInSubFrames = false;
  webPreferences.nodeIntegrationInWorker = false;
  webPreferences.contextIsolation = true;
  webPreferences.sandbox = true;
  webPreferences.webSecurity = true;
  webPreferences.allowRunningInsecureContent = false;
  webPreferences.plugins = false;
  webPreferences.webviewTag = false;
  webPreferences.experimentalFeatures = false;
  webPreferences.enableBlinkFeatures = "";
  webPreferences.disableHtmlFullscreenWindowResize = true;
  webPreferences.autoplayPolicy = "document-user-activation-required";
  return true;
}

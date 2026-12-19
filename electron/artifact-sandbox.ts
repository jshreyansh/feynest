import { session, shell, type Session, type WebContents, type WebPreferences } from "electron";
import { ARTIFACT_PARTITION, ARTIFACT_SCHEME, internetAllowed } from "../shared/artifacts";
import { artifactRequestAllowed, handleArtifactRequest, parseArtifactUrl, type ArtifactLookup } from "./artifacts";
import { isSafeExternalUrl } from "./external-url";

/**
 * The sandbox an artifact's page runs in (docs/architecture/artifacts.md,
 * piece 5). One session, its own: no preload, no Node, Chromium's sandbox,
 * and a request filter that lets a page reach its own artifact and nothing
 * else — the internet only when that artifact's switch is on, the disk never.
 * Each artifact is its own origin (`feynest-artifact://<key>`), so pages
 * can't read each other's storage either.
 */

/** Declared before ready, with registerSchemesAsPrivileged. No bypassCSP: an artifact's CSP holds. */
export const ARTIFACT_SCHEME_PRIVILEGES = {
  scheme: ARTIFACT_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true },
};

let artifactSession: Session | null = null;

export function isArtifactSession(ses: Session | null | undefined): boolean {
  return !!ses && !!artifactSession && ses === artifactSession;
}

/** The artifact whose page a webContents shows, by its address. */
function ownerKeyOf(contents: WebContents | undefined | null): string | null {
  if (!contents || contents.isDestroyed()) return null;
  return parseArtifactUrl(contents.getURL())?.key ?? null;
}

export function installArtifactSandbox(deps: ArtifactLookup): Session {
  const ses = session.fromPartition(ARTIFACT_PARTITION);
  artifactSession = ses;
  ses.protocol.handle(ARTIFACT_SCHEME, (request) =>
    handleArtifactRequest(request, deps).catch((err) => {
      console.warn("[artifacts] serving failed:", err);
      return new Response("Not found", { status: 404 });
    }),
  );

  ses.webRequest.onBeforeRequest((details, callback) => {
    // A page's own first load belongs to the artifact it loads; everything
    // after belongs to the page on top.
    const owner =
      details.resourceType === "mainFrame" ? parseArtifactUrl(details.url)?.key ?? null : ownerKeyOf(details.webContents);
    const found = owner ? deps.lookup(owner) : null;
    const allowed = !!found && artifactRequestAllowed(details.url, owner, internetAllowed(found.manifest));
    callback({ cancel: !allowed });
  });

  // No camera, microphone, location, notifications, MIDI, USB, HID, serial…
  // Full screen (a video, a deck) and writing what it copied are all a page gets.
  const allowedPermissions = new Set(["fullscreen", "clipboard-sanitized-write"]);
  ses.setPermissionRequestHandler((_wc, permission, callback) => callback(allowedPermissions.has(permission)));
  ses.setPermissionCheckHandler((_wc, permission) => allowedPermissions.has(permission));
  ses.setDevicePermissionHandler(() => false);
  ses.setDisplayMediaRequestHandler((_req, callback) => callback({}));
  ses.on("will-download", (event) => event.preventDefault());
  return ses;
}

/**
 * The app window's own session, for the thumbnails on its cards and tiles:
 * there the scheme answers only `.versions/thumb.png` of a known artifact.
 */
export function installArtifactThumbnails(ses: Session, deps: ArtifactLookup): void {
  ses.protocol.handle(ARTIFACT_SCHEME, (request) =>
    handleArtifactRequest(request, deps, { onlyThumbnail: true }).catch(() => new Response("Not found", { status: 404 })),
  );
}

/**
 * A `<webview>` the window asks for in the artifacts' partition: made safe
 * here, in main, whatever the renderer's attributes said. False when it
 * isn't an artifact's page at all, and must not attach.
 */
export function prepareArtifactWebview(webPreferences: WebPreferences, params: Record<string, string>): boolean {
  if (!parseArtifactUrl(params.src ?? "")) return false;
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

/**
 * An artifact page's webContents: it stays on its own artifact. A link to
 * the web opens in the person's browser when they click it (one at a time);
 * windows of its own, never.
 */
export function guardArtifactContents(contents: WebContents): void {
  let lastOpened = 0;
  const openOutside = (url: string) => {
    const now = Date.now();
    if (now - lastOpened < 1000 || !isSafeExternalUrl(url)) return;
    lastOpened = now;
    void shell.openExternal(url);
  };
  const stayHome = (event: { preventDefault(): void }, url: string) => {
    const owner = ownerKeyOf(contents);
    const target = parseArtifactUrl(url);
    if (target && (!owner || target.key === owner)) return;
    event.preventDefault();
    if (/^https?:/i.test(url)) openOutside(url);
  };
  contents.on("will-navigate", stayHome);
  contents.on("will-redirect", stayHome);
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) openOutside(url);
    return { action: "deny" };
  });
}

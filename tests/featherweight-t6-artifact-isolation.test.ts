import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import module from "node:module";
import os from "node:os";
import path from "node:path";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import type { Session, WebPreferences } from "electron";
import { ARTIFACT_PARTITION, ARTIFACT_SCHEME, type ArtifactSummary } from "../shared/artifacts";
import { artifactKey, createArtifact } from "../electron/artifact-store";
import { handleArtifactRequest } from "../electron/artifacts";
import {
  artifactPartitionForWorkdesk,
  createArtifactSandboxRegistry,
  importedArtifactPartition,
  installArtifactSandbox,
  installArtifactThumbnails,
  isArtifactPartition,
  isArtifactSession,
  prepareArtifactWebview,
  scopeArtifactLookup,
  type WorkdeskArtifactLookup,
} from "../electron/artifact-sandbox";
import { captureArtifact, captureArtifactPaper } from "../electron/artifact-capture";
import {
  artifactPartitionForWorkdesk as rendererArtifactPartitionForWorkdesk,
  isArtifactPartitionEnsured,
  resetEnsuredArtifactPartitionsForTests,
  resolveArtifactWebviewPartition,
} from "../src/artifacts/artifactPartition";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

interface MockSessionHarness {
  partition: string;
  session: Session;
  protocolHandler: ((request: { url: string; headers: { get(n: string): string | null } }) => Promise<Response>) | null;
  handledSchemes: Set<string>;
  unhandleCount: number;
  beforeRequest: ((details: any, cb: (r: { cancel?: boolean }) => void) => void) | null;
  beforeSendHeaders: ((details: any, cb: (r: { requestHeaders?: Record<string, string> }) => void) => void) | null;
  headersReceived: ((details: any, cb: (r: { responseHeaders?: Record<string, string[]> }) => void) => void) | null;
  permissionRequest: ((wc: unknown, perm: string, cb: (allow: boolean) => void) => void) | null;
  permissionCheck: ((wc: unknown, perm: string) => boolean) | null;
  devicePermission: (() => boolean) | null;
  willDownloadPrevented: boolean;
  willDownloadListenerCount: number;
}

const VALID_WEBREQUEST_FILTER_SCHEMES = new Set([
  "http",
  "https",
  "ws",
  "wss",
  "ftp",
  "file",
  "chrome-extension",
  "*",
]);

function assertValidWebRequestFilter(filter: { urls?: string[] }): void {
  for (const pattern of filter.urls ?? []) {
    const scheme = pattern.split("://")[0];
    if (!VALID_WEBREQUEST_FILTER_SCHEMES.has(scheme)) {
      throw new TypeError(`Invalid url pattern ${pattern}: Wrong scheme type.`);
    }
  }
}

function makeMockSession(partition: string): MockSessionHarness {
  const harness: MockSessionHarness = {
    partition,
    session: null as unknown as Session,
    protocolHandler: null,
    handledSchemes: new Set(),
    unhandleCount: 0,
    beforeRequest: null,
    beforeSendHeaders: null,
    headersReceived: null,
    permissionRequest: null,
    permissionCheck: null,
    devicePermission: null,
    willDownloadPrevented: false,
    willDownloadListenerCount: 0,
  };

  const listeners = new Map<string, Array<(...args: any[]) => void>>();

  harness.session = {
    protocol: {
      isProtocolHandled: (scheme: string) => harness.handledSchemes.has(scheme),
      unhandle: (scheme: string) => {
        if (harness.handledSchemes.delete(scheme)) {
          harness.unhandleCount++;
          harness.protocolHandler = null;
        }
      },
      handle: (scheme: string, fn: any) => {
        if (harness.handledSchemes.has(scheme)) {
          throw new Error(`Attempted to register a second handler for '${scheme}'`);
        }
        harness.handledSchemes.add(scheme);
        harness.protocolHandler = fn;
      },
    },
    webRequest: {
      onBeforeRequest: (filterOrFn: any, maybeFn?: any) => {
        if (typeof filterOrFn === "function") {
          harness.beforeRequest = filterOrFn;
        } else {
          assertValidWebRequestFilter(filterOrFn);
          harness.beforeRequest = maybeFn;
        }
      },
      onBeforeSendHeaders: (filterOrFn: any, maybeFn?: any) => {
        if (typeof filterOrFn === "function") {
          harness.beforeSendHeaders = filterOrFn;
        } else {
          assertValidWebRequestFilter(filterOrFn);
          harness.beforeSendHeaders = maybeFn;
        }
      },
      onHeadersReceived: (filterOrFn: any, maybeFn?: any) => {
        if (typeof filterOrFn === "function") {
          harness.headersReceived = filterOrFn;
        } else {
          assertValidWebRequestFilter(filterOrFn);
          harness.headersReceived = maybeFn;
        }
      },
    },
    setPermissionRequestHandler: (fn: any) => {
      harness.permissionRequest = fn;
    },
    setPermissionCheckHandler: (fn: any) => {
      harness.permissionCheck = fn;
    },
    setDevicePermissionHandler: (fn: any) => {
      harness.devicePermission = fn;
    },
    setDisplayMediaRequestHandler: () => {},
    on: (ev: string, fn: (...args: any[]) => void) => {
      const list = listeners.get(ev) ?? [];
      list.push(fn);
      listeners.set(ev, list);
      if (ev === "will-download") {
        harness.willDownloadListenerCount = list.length;
        // Exercise the handler immediately to verify preventDefault() is called.
        let prevented = false;
        fn({ preventDefault: () => { prevented = true; } });
        harness.willDownloadPrevented = prevented;
      }
    },
  } as unknown as Session;

  return harness;
}

const emptyHeaders = { get: () => null };

test("Audit 1: deterministic per-workdesk partition hashing matches Node crypto and renderer helper 1:1", () => {
  const workdeskIds = [
    "workdesk-alpha",
    "workdesk-beta",
    "Canvas_With-MixedCase.123",
    "工作台-日本語-🚀",
    "a".repeat(200),
  ];

  const seen = new Set<string>();
  for (const id of workdeskIds) {
    const expectedHash = crypto.createHash("sha256").update(id.trim(), "utf8").digest("hex").slice(0, 16);
    const expected = `${ARTIFACT_PARTITION}-${expectedHash}`;
    const mainPartition = artifactPartitionForWorkdesk(id);
    const rendererPartition = rendererArtifactPartitionForWorkdesk(id);

    assert.equal(mainPartition, expected);
    assert.equal(rendererPartition, expected);
    assert.equal(isArtifactPartition(mainPartition), true);
    assert.equal(seen.has(mainPartition), false, "distinct workdesks must map to distinct partitions");
    seen.add(mainPartition);
  }

  // Whitespace-trimmed parity and backward-compatible fallback when omitted.
  assert.equal(artifactPartitionForWorkdesk("  workdesk-alpha  "), artifactPartitionForWorkdesk("workdesk-alpha"));
  assert.equal(artifactPartitionForWorkdesk(undefined), ARTIFACT_PARTITION);
  assert.equal(artifactPartitionForWorkdesk(null), ARTIFACT_PARTITION);
  assert.equal(artifactPartitionForWorkdesk("   "), ARTIFACT_PARTITION);
  assert.equal(rendererArtifactPartitionForWorkdesk(null), ARTIFACT_PARTITION);
  assert.equal(isArtifactPartition(ARTIFACT_PARTITION), true);

  // Renderer resolution respects perWorkdeskEnabled flag and legacy fallback.
  assert.equal(
    resolveArtifactWebviewPartition("workdesk-alpha", { perWorkdeskEnabled: true }),
    artifactPartitionForWorkdesk("workdesk-alpha"),
  );
  assert.equal(
    resolveArtifactWebviewPartition("workdesk-alpha", { perWorkdeskEnabled: false }),
    ARTIFACT_PARTITION,
  );
});

test("Audit 1: isArtifactPartition accepts valid artifact partitions and rejects non-artifact or malformed ones", () => {
  const key = "a".repeat(24);
  assert.equal(isArtifactPartition(importedArtifactPartition(key)), true);
  assert.throws(() => importedArtifactPartition("not-a-hex-key"));

  const rejected = [
    "",
    null,
    undefined,
    "persist:identity-default",
    "persist:browser-1",
    "persist:feynest-artifacts-",
    "persist:feynest-artifacts-short",
    "persist:feynest-artifacts-GGGGGGGGGGGGGGGG",
    "persist:feynest-artifacts-0123456789abcdef-extra",
    "persist:feynest-artifacts/../escape",
    "feynest-artifact-imported-short",
  ];
  for (const p of rejected) {
    assert.equal(isArtifactPartition(p as string), false, `should reject partition ${JSON.stringify(p)}`);
  }
});

test("Audit 1: cross-workdesk partition & ArtifactLookup isolation blocks Workdesk A from resolving Workdesk B artifacts", async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fw-t6-isolation-")));
  try {
    const viewersDir = path.join(root, "viewers");
    fs.mkdirSync(viewersDir, { recursive: true });

    const artA = await createArtifact(path.join(root, "wdA", "artifacts"), {
      title: "Workdesk A Secret",
      files: [{ path: "index.html", text: "<h1>secret-A</h1>" }],
    });
    const artB = await createArtifact(path.join(root, "wdB", "artifacts"), {
      title: "Workdesk B Secret",
      files: [{ path: "index.html", text: "<h1>secret-B</h1>" }],
    });
    const keyA = artifactKey(artA.dir);
    const keyB = artifactKey(artB.dir);

    const ownership = new Map<string, Set<string>>([
      ["wdA", new Set([keyA])],
      ["wdB", new Set([keyB])],
    ]);
    const allEntries = new Map([
      [keyA, { dir: artA.dir, manifest: artA.manifest }],
      [keyB, { dir: artB.dir, manifest: artB.manifest }],
    ]);

    const deps: WorkdeskArtifactLookup = {
      viewersDir,
      lookup: (k) => allEntries.get(k) ?? null,
      lookupForWorkdesk: (wd, k) => (ownership.get(wd)?.has(k) ? allEntries.get(k) ?? null : null),
    };

    const sessions = new Map<string, MockSessionHarness>();
    const registry = createArtifactSandboxRegistry(deps, {
      sessionFromPartition: (partition) => {
        let h = sessions.get(partition);
        if (!h) {
          h = makeMockSession(partition);
          sessions.set(partition, h);
        }
        return h.session;
      },
    });

    const sesA = registry.getSession("wdA");
    const sesB = registry.getSession("wdB");
    const defaultSes = makeMockSession("default").session;
    const browserSes = makeMockSession("persist:identity-1").session;

    // Distinct partitions and distinct Session objects; WeakSet recognizes BOTH.
    assert.notEqual(sesA, sesB);
    assert.equal(registry.getSession("wdA"), sesA, "cached per workdesk");
    assert.equal(isArtifactSession(sesA), true);
    assert.equal(isArtifactSession(sesB), true);
    assert.equal(isArtifactSession(defaultSes), false);
    assert.equal(isArtifactSession(browserSes), false);
    assert.equal(isArtifactSession(null), false);

    const hA = sessions.get(artifactPartitionForWorkdesk("wdA"))!;
    const hB = sessions.get(artifactPartitionForWorkdesk("wdB"))!;

    // Workdesk A serves its own artifact, refuses Workdesk B's artifact with 404.
    const resOwnA = await hA.protocolHandler!({ url: `${ARTIFACT_SCHEME}://${keyA}/index.html`, headers: emptyHeaders });
    assert.equal(resOwnA.status, 200);
    assert.equal(await resOwnA.text(), "<h1>secret-A</h1>");

    const resCrossAB = await hA.protocolHandler!({ url: `${ARTIFACT_SCHEME}://${keyB}/index.html`, headers: emptyHeaders });
    assert.equal(resCrossAB.status, 404);
    assert.doesNotMatch(await resCrossAB.text(), /secret-B/);

    // Workdesk B serves its own artifact, refuses Workdesk A's artifact with 404.
    const resOwnB = await hB.protocolHandler!({ url: `${ARTIFACT_SCHEME}://${keyB}/index.html`, headers: emptyHeaders });
    assert.equal(resOwnB.status, 200);
    assert.equal(await resOwnB.text(), "<h1>secret-B</h1>");

    const resCrossBA = await hB.protocolHandler!({ url: `${ARTIFACT_SCHEME}://${keyA}/index.html`, headers: emptyHeaders });
    assert.equal(resCrossBA.status, 404);

    // webRequest onBeforeRequest on Workdesk A blocks Workdesk B mainFrame & subresource loads.
    const checkRequest = (harness: MockSessionHarness, details: any): boolean => {
      let cancelled = true;
      harness.beforeRequest!(details, (res) => {
        cancelled = Boolean(res.cancel);
      });
      return !cancelled;
    };

    assert.equal(
      checkRequest(hA, { resourceType: "mainFrame", url: `${ARTIFACT_SCHEME}://${keyA}/index.html` }),
      true,
    );
    assert.equal(
      checkRequest(hA, { resourceType: "mainFrame", url: `${ARTIFACT_SCHEME}://${keyB}/index.html` }),
      false,
      "Workdesk A webRequest must cancel Workdesk B mainFrame load",
    );
    // Spoofed initiating frame key must also be blocked.
    assert.equal(
      checkRequest(hA, {
        resourceType: "xhr",
        url: `${ARTIFACT_SCHEME}://${keyA}/data.json`,
        webContents: { isDestroyed: () => false, getURL: () => `${ARTIFACT_SCHEME}://${keyA}/index.html` },
        frame: { url: `${ARTIFACT_SCHEME}://${keyB}/evil.html` },
      }),
      false,
      "mismatched frame owner key must be cancelled",
    );

    // Cookie stripping on feynest-artifact:// requests and responses (unfiltered webRequest handlers).
    let strippedReqHeaders: Record<string, string> | undefined;
    hA.beforeSendHeaders!(
      { url: `${ARTIFACT_SCHEME}://${keyA}/index.html`, requestHeaders: { Cookie: "sid=secret", Accept: "*/*" } },
      (r) => { strippedReqHeaders = r.requestHeaders; },
    );
    assert.deepEqual(strippedReqHeaders, { Accept: "*/*" });

    // Non-artifact HTTPS URLs pass through untouched (empty callback object).
    let httpsReqResult: Record<string, unknown> | undefined;
    hA.beforeSendHeaders!(
      { url: "https://example.com/api", requestHeaders: { Cookie: "keep=1" } },
      (r) => { httpsReqResult = r as Record<string, unknown>; },
    );
    assert.deepEqual(httpsReqResult, {});

    let strippedResHeaders: Record<string, string[]> | undefined;
    hA.headersReceived!(
      { url: `${ARTIFACT_SCHEME}://${keyA}/index.html`, responseHeaders: { "Set-Cookie": ["sid=1; Domain=.feynest"], "Content-Type": ["text/html"] } },
      (r) => { strippedResHeaders = r.responseHeaders; },
    );
    assert.deepEqual(strippedResHeaders, { "Content-Type": ["text/html"] });

    let httpsResResult: Record<string, unknown> | undefined;
    hA.headersReceived!(
      { url: "https://example.com/api", responseHeaders: { "Set-Cookie": ["keep=1"] } },
      (r) => { httpsResResult = r as Record<string, unknown>; },
    );
    assert.deepEqual(httpsResResult, {});

    // Strict permission/download denial.
    assert.equal(hA.willDownloadPrevented, true);
    assert.equal(hA.willDownloadListenerCount, 1);
    assert.equal(hA.devicePermission!(), false);
    assert.equal(hA.permissionCheck!(null, "fullscreen"), true);
    assert.equal(hA.permissionCheck!(null, "clipboard-sanitized-write"), true);
    assert.equal(hA.permissionCheck!(null, "media"), false);
    assert.equal(hA.permissionCheck!(null, "notifications"), false);

    // Workdesk release + reopen re-installs protocol cleanly via unhandle without throwing or stacking will-download listeners.
    assert.equal(registry.hasSession("wdA"), true);
    assert.equal(registry.releaseWorkdesk("wdA"), true);
    assert.equal(registry.hasSession("wdA"), false);

    const reopenedSesA = registry.getSession("wdA");
    assert.equal(reopenedSesA, sesA);
    assert.equal(hA.unhandleCount, 1, "reopening workdesk must unhandle existing scheme before re-registering");
    assert.equal(hA.willDownloadListenerCount, 1, "will-download listener must attach at most once per Session");
    const resAfterReopen = await hA.protocolHandler!({ url: `${ARTIFACT_SCHEME}://${keyA}/index.html`, headers: emptyHeaders });
    assert.equal(resAfterReopen.status, 200);
    assert.equal(await resAfterReopen.text(), "<h1>secret-A</h1>");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Audit 1: scopeArtifactLookup fails closed when caller forgets workdesk scoping", () => {
  const key = "a".repeat(24);
  const unscoped: WorkdeskArtifactLookup = {
    viewersDir: "/tmp/viewers",
    lookup: () => ({
      dir: "/tmp/art",
      manifest: { schema: "feynest/artifact/v1", id: "art_1", title: "T", kind: "page", entry: "index.html", version: 1, size: 10 },
    }),
  };
  const scoped = scopeArtifactLookup(unscoped, "wdA");
  assert.equal(scoped.lookup(key), null, "must fail closed without lookupForWorkdesk/belongsToWorkdesk");
  assert.throws(() => scopeArtifactLookup(unscoped, "   "));
});

test("Audit 1: installArtifactSandbox refuses non-artifact partition override and prepareArtifactWebview enforces full hardening", () => {
  const key = "b".repeat(24);
  const validSrc = `${ARTIFACT_SCHEME}://${key}/index.html`;
  const mock = makeMockSession("persist:identity-user");
  assert.throws(() =>
    installArtifactSandbox(
      { viewersDir: "/tmp", lookup: () => null },
      { partition: "persist:identity-user", sessionFromPartition: () => mock.session },
    ),
  );

  // prepareArtifactWebview strips preload, locks every privilege, accepts per-workdesk partitions.
  const prefs: WebPreferences = {
    preload: "/evil/preload.js",
    nodeIntegration: true,
    nodeIntegrationInSubFrames: true,
    nodeIntegrationInWorker: true,
    contextIsolation: false,
    sandbox: false,
    webSecurity: false,
    allowRunningInsecureContent: true,
    plugins: true,
    webviewTag: true,
    experimentalFeatures: true,
    enableBlinkFeatures: "SomeFeature",
    partition: artifactPartitionForWorkdesk("wdA"),
  };
  assert.equal(prepareArtifactWebview(prefs, { src: validSrc }), true);
  assert.equal(prefs.preload, undefined);
  assert.equal(prefs.nodeIntegration, false);
  assert.equal(prefs.nodeIntegrationInSubFrames, false);
  assert.equal(prefs.nodeIntegrationInWorker, false);
  assert.equal(prefs.contextIsolation, true);
  assert.equal(prefs.sandbox, true);
  assert.equal(prefs.webSecurity, true);
  assert.equal(prefs.allowRunningInsecureContent, false);
  assert.equal(prefs.plugins, false);
  assert.equal(prefs.webviewTag, false);
  assert.equal(prefs.experimentalFeatures, false);
  assert.equal(prefs.enableBlinkFeatures, "");
  assert.equal(prefs.autoplayPolicy, "document-user-activation-required");

  // Rejects non-artifact URLs, non-artifact partitions, and missing/empty partitions (fail-closed!).
  assert.equal(prepareArtifactWebview({ partition: artifactPartitionForWorkdesk("wdA") }, { src: "https://example.com/" }), false);
  assert.equal(prepareArtifactWebview({ partition: "persist:identity-1" }, { src: validSrc }), false);
  assert.equal(prepareArtifactWebview({}, { src: validSrc }), false, "missing partition must fail closed");
  assert.equal(prepareArtifactWebview({ partition: "" }, { src: validSrc }), false, "empty partition must fail closed");
  assert.equal(prepareArtifactWebview({ partition: undefined }, { src: validSrc }), false, "undefined partition must fail closed");
});

test("Audit 1 P0 regression: ArtifactFrame waits for ensureArtifactPartition before mounting <webview>", async () => {
  // Stub CSS imports so Node ESM can import ArtifactFrame.tsx (which transitively imports pebbles.css).
  module.registerHooks({
    load(url, context, nextLoad) {
      if (url.endsWith(".css")) {
        return { format: "module", shortCircuit: true, source: "export default {};" };
      }
      return nextLoad(url, context);
    },
  });
  const { ArtifactFrame } = await import("../src/artifacts/ArtifactFrame");
  resetEnsuredArtifactPartitionsForTests();
  const dom = new JSDOM("<!doctype html><html><body><div id=\"root\"></div><div id=\"root2\"></div></body></html>", {
    url: "http://localhost",
  });
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevActEnv = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;

  let ensureCalls = 0;
  const resolvers = new Map<string, (value: { partition: string }) => void>();
  const expectedPartition = rendererArtifactPartitionForWorkdesk("wd-race");
  const expectedPartition2 = rendererArtifactPartitionForWorkdesk("wd-race-2");

  (globalThis as Record<string, unknown>).window = dom.window;
  (globalThis as Record<string, unknown>).document = dom.window.document;
  (globalThis as Record<string, unknown>).HTMLElement = dom.window.HTMLElement;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  (dom.window as unknown as Record<string, unknown>).feynest = {
    surfaces: {
      ensureArtifactPartition: (wd: string) => {
        ensureCalls++;
        return new Promise<{ partition: string }>((resolve) => {
          resolvers.set(wd, resolve);
        });
      },
    },
  };

  const artifact: ArtifactSummary = {
    key: "c".repeat(24),
    dir: "/tmp/art",
    manifestPath: "/tmp/art/artifact.json",
    place: { kind: "none" },
    manifest: {
      schema: "feynest/artifact/v1",
      id: "art_race",
      title: "Race Test",
      kind: "page",
      entry: "index.html",
      version: 1,
      size: 64,
    },
    modified: 1000,
    thumbnail: null,
    url: `${ARTIFACT_SCHEME}://${"c".repeat(24)}/`,
    unsaved: false,
  };

  const container = dom.window.document.getElementById("root")!;
  const container2 = dom.window.document.getElementById("root2")!;
  const root = createRoot(container);
  const root2 = createRoot(container2);

  try {
    await act(async () => {
      root.render(React.createElement(ArtifactFrame, { artifact, stamp: 1, workdeskId: "wd-race" }));
    });

    // Before ensureArtifactPartition resolves: ZERO <webview> mounted!
    assert.equal(ensureCalls, 1);
    assert.equal(container.querySelector("webview"), null, "<webview> must NOT mount before ensureArtifactPartition resolves");
    assert.equal(
      container.querySelector("[data-artifact-partition-pending]")?.getAttribute("data-artifact-partition-pending"),
      expectedPartition,
    );
    assert.equal(isArtifactPartitionEnsured(expectedPartition), false);

    // Resolve ensureArtifactPartition -> <webview> mounts immediately with isolated partition.
    await act(async () => {
      resolvers.get("wd-race")!({ partition: expectedPartition });
      await Promise.resolve();
    });

    assert.equal(isArtifactPartitionEnsured(expectedPartition), true);
    const wv = container.querySelector("webview");
    assert.ok(wv, "<webview> must mount after ensureArtifactPartition resolves");
    assert.equal(wv.getAttribute("partition"), expectedPartition);

    // Subsequent mount in the same workdesk mounts synchronously without re-invoking IPC.
    await act(async () => {
      root2.render(React.createElement(ArtifactFrame, { artifact, stamp: 1, workdeskId: "wd-race" }));
    });
    assert.equal(ensureCalls, 1, "cached ensured partition must not re-invoke ensureArtifactPartition");
    assert.equal(container2.querySelector("webview")?.getAttribute("partition"), expectedPartition);

    // In-place switch from ensured workdesk ("wd-race") to unensured ("wd-race-2"):
    // MUST NOT mount a <webview> with wd-race-2 even for a single commit frame!
    let sawPrematureWebview = false;
    const observer = new dom.window.MutationObserver((mutations) => {
      for (const m of mutations) {
        for (const node of m.addedNodes) {
          if (node instanceof dom.window.Element && node.tagName.toLowerCase() === "webview") {
            if (node.getAttribute("partition") === expectedPartition2) {
              sawPrematureWebview = true;
            }
          }
        }
      }
    });
    observer.observe(container, { childList: true, subtree: true });

    await act(async () => {
      root.render(React.createElement(ArtifactFrame, { artifact, stamp: 1, workdeskId: "wd-race-2" }));
    });
    observer.disconnect();

    assert.equal(ensureCalls, 2);
    assert.equal(sawPrematureWebview, false, "switching workdeskId in place must NEVER mount <webview> for 1 frame before ensure resolves");
    assert.equal(container.querySelector("webview"), null, "<webview> must be unmounted while wd-race-2 partition is pending");
    assert.equal(
      container.querySelector("[data-artifact-partition-pending]")?.getAttribute("data-artifact-partition-pending"),
      expectedPartition2,
    );

    // Once wd-race-2 resolves, <webview> mounts cleanly with wd-race-2's partition.
    await act(async () => {
      resolvers.get("wd-race-2")!({ partition: expectedPartition2 });
      await Promise.resolve();
    });
    assert.equal(container.querySelector("webview")?.getAttribute("partition"), expectedPartition2);
  } finally {
    await act(async () => {
      root.unmount();
      root2.unmount();
    });
    resetEnsuredArtifactPartitionsForTests();
    dom.window.close();
    (globalThis as Record<string, unknown>).window = prevWindow;
    (globalThis as Record<string, unknown>).document = prevDocument;
    (globalThis as Record<string, unknown>).HTMLElement = prevHTMLElement;
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
  }
});

test("Audit 1: defaultSession thumbnail handler refuses non-thumbnail artifact routes", async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fw-t6-thumb-")));
  try {
    const viewersDir = path.join(root, "viewers");
    fs.mkdirSync(viewersDir, { recursive: true });
    const art = await createArtifact(path.join(root, "artifacts"), {
      title: "ThumbTest",
      files: [{ path: "index.html", text: "<h1>private</h1>" }],
    });
    const key = artifactKey(art.dir);
    const defaultHarness = makeMockSession("default");
    installArtifactThumbnails(defaultHarness.session, {
      viewersDir,
      lookup: (k) => (k === key ? { dir: art.dir, manifest: art.manifest } : null),
    });

    for (const badPath of ["index.html", "__feynest/view.html", "__feynest/files.json", "artifact.json"]) {
      const res = await defaultHarness.protocolHandler!({
        url: `${ARTIFACT_SCHEME}://${key}/${badPath}`,
        headers: emptyHeaders,
      });
      assert.equal(res.status, 404, `defaultSession must refuse ${badPath}`);
    }

    // Also verify handleArtifactRequest with onlyThumbnail refuses index.html directly.
    const direct = await handleArtifactRequest(
      { url: `${ARTIFACT_SCHEME}://${key}/index.html`, headers: emptyHeaders },
      { viewersDir, lookup: (k) => (k === key ? { dir: art.dir, manifest: art.manifest } : null) },
      { onlyThumbnail: true },
    );
    assert.equal(direct.status, 404);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Audit 1: artifact capture enforces sandbox session requirement and capture guard matrix", async () => {
  const nonArtifactSes = makeMockSession("default").session;
  const manifest = {
    schema: "feynest/artifact/v1" as const,
    id: "art_cap1",
    title: "Cap",
    kind: "page" as const,
    entry: "index.html",
    version: 1,
    size: 100,
  };

  await assert.rejects(
    () => captureArtifact(nonArtifactSes, "a".repeat(24), manifest, { requireArtifactSession: true }),
    /installed artifact sandbox session/,
  );

  const blocked = await captureArtifactPaper(nonArtifactSes, "a".repeat(24), manifest, {
    guardSignals: { secretLocked: true },
  });
  assert.equal(blocked.ok, false);
  if (!blocked.ok) {
    assert.equal(blocked.blocked, true);
    assert.equal(blocked.guard.placeholder, "redacted");
    assert.ok(blocked.guard.reasons.includes("secret_lock"));
  }
});

test("Audit 1 static invariant: no global Site Isolation weakening and no iframe/allow-same-origin artifact hosting", () => {
  const sandboxSrc = fs.readFileSync(path.join(REPO_ROOT, "electron/artifact-sandbox.ts"), "utf8");
  const frameSrc = fs.readFileSync(path.join(REPO_ROOT, "src/artifacts/ArtifactFrame.tsx"), "utf8");

  for (const src of [sandboxSrc, frameSrc]) {
    assert.equal(/disable-site-isolation|SitePerProcess|process-per-site/.test(src), false);
    assert.equal(/allow-same-origin/.test(src), false);
  }
  assert.equal(/<iframe\b/.test(frameSrc), false, "ArtifactFrame must keep isolated <webview>, never raw <iframe>");
});

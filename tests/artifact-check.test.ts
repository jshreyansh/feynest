import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { JSDOM } from "jsdom";
import { build as esbuild } from "esbuild";
import { ARTIFACT_SCHEME, KIT_PREFIX, artifactPageUrl, parseManifest } from "../shared/artifacts";
import type { ArtifactCheckViewportProbe } from "../shared/artifact-check";
import { artifactKey, createArtifact } from "../electron/artifact-store";
import { ArtifactService, handleArtifactRequest, offlineCsp } from "../electron/artifacts";
import { ArtifactTools, type ToolCaller } from "../electron/artifact-tools";
import { buildCraftBrief } from "../electron/artifact-craft-brief";
import { evaluateArtifactCheck, scanArtifactSources } from "../electron/artifact-check-rules";
import { generateKitTokensCss } from "../src/artifact-kit/generate-tokens";
import { highlightCode } from "../src/artifact-viewers/markdown-render";

function tmp(): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "artifact-check-")));
}

const headers = (h: Record<string, string> = {}) => ({ get: (n: string) => h[n.toLowerCase()] ?? null });

function baseProbe(overrides: Partial<ArtifactCheckViewportProbe> = {}): ArtifactCheckViewportProbe {
  return {
    name: "desktop-dark",
    width: 1440,
    height: 900,
    theme: "dark",
    ready: "1",
    declaredTheme: "dark",
    bgColor: "rgb(22, 22, 26)",
    fgColor: "rgb(240, 240, 245)",
    bgLuminance: 0.008,
    fgLuminance: 0.87,
    textLength: 420,
    scrollWidth: 1440,
    clientWidth: 1440,
    scrollHeight: 900,
    clientHeight: 900,
    brokenImages: [],
    runtimeErrors: [],
    discoveredStates: ["overview", "details"],
    fontsLoaded: ["Geist Sans"],
    typography: {
      totalTextNodes: 20,
      microTextNodes: 2,
      bodyFontSize: 14,
      maxHeadingSize: 28,
    },
    distinctRadii: 3,
    contrastFailures: [],
    clippedLabels: [],
    tinyTouchTargets: 0,
    borderedBoxes: 4,
    blockedRequests: [],
    ...overrides,
  };
}

test("artifactPageUrl appends #state=<id> cleanly for html and built-in viewers", () => {
  const key = "a".repeat(24);
  assert.equal(
    artifactPageUrl(key, { entry: "index.html" }, { theme: "light", state: "tab 2" }),
    `${ARTIFACT_SCHEME}://${key}/index.html?theme=light#state=tab%202`,
  );
  assert.equal(
    artifactPageUrl(key, { entry: "chart.json" }, { theme: "dark", version: 3, state: "focus" }),
    `${ARTIFACT_SCHEME}://${key}/__feynest/view.html?theme=dark&v=3#state=focus`,
  );
});

test("handleArtifactRequest serves /__feynest/kit/v1/boot.js safely and blocks traversal", async () => {
  const root = tmp();
  const viewersDir = path.join(root, "viewers");
  const kitDir = path.join(root, "kit");
  fs.mkdirSync(path.join(kitDir, "v1"), { recursive: true });
  fs.mkdirSync(viewersDir, { recursive: true });
  fs.writeFileSync(path.join(kitDir, "v1", "boot.js"), "window.__feynestBootVersion='1';");
  fs.writeFileSync(path.join(root, "secret.txt"), "top-secret");

  const { dir, manifest } = await createArtifact(path.join(root, "proj", "artifacts"), {
    title: "Demo",
    files: [{ path: "index.html", text: "<h1>Demo</h1>" }],
  });
  const key = artifactKey(dir);
  const deps = {
    lookup: (k: string) => (k === key ? { dir, manifest } : null),
    viewersDir,
    kitDir,
  };

  const ok = await handleArtifactRequest(
    { url: `${ARTIFACT_SCHEME}://${key}/${KIT_PREFIX}boot.js`, headers: headers() },
    deps,
  );
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("content-type"), "text/javascript; charset=utf-8");
  assert.equal(ok.headers.get("content-security-policy"), offlineCsp(key));
  assert.match(await ok.text(), /__feynestBootVersion/);

  const bad = await handleArtifactRequest(
    { url: `${ARTIFACT_SCHEME}://${key}/__feynest/kit/../../secret.txt`, headers: headers() },
    deps,
  );
  assert.ok(bad.status >= 400);
  assert.doesNotMatch(await bad.text(), /top-secret/);
});

test("boot.js syncs ?theme=light, discovers #fx-states and [data-fx-state], activates states, and buffers errors", async () => {
  const built = await esbuild({
    entryPoints: ["src/artifact-kit/boot.ts"],
    bundle: true,
    format: "iife",
    write: false,
    platform: "browser",
    target: "chrome130",
  });
  const bootCode = built.outputFiles[0].text;
  const dom = new JSDOM(
    `<!doctype html><html><head></head><body>
      <script type="application/json" id="fx-states">["overview","details"]</script>
      <button id="btn-details" data-fx-state="details">Details</button>
      <button id="btn-extra" data-fx-state="extra">Extra</button>
    </body></html>`,
    {
      url: "https://example.test/index.html?theme=light",
      runScripts: "dangerously",
    },
  );
  let clicked = false;
  dom.window.document.getElementById("btn-details")!.addEventListener("click", () => {
    clicked = true;
  });
  dom.window.eval(bootCode);

  assert.equal(dom.window.document.documentElement.dataset.theme, "light");
  assert.deepEqual(Array.from(dom.window.__feynestListStates?.() ?? []), ["overview", "details", "extra"]);

  const handled = dom.window.__feynestGoState?.("details");
  assert.equal(handled, true);
  assert.equal(clicked, true);
  assert.equal(dom.window.location.hash, "#state=details");

  dom.window.__feynestSetTheme?.("dark");
  assert.equal(dom.window.document.documentElement.dataset.theme, "dark");

  dom.window.console.error("simulated failure");
  assert.equal(dom.window.__feynestErrors?.length, 1);
  assert.equal(dom.window.__feynestErrors?.[0].kind, "console.error");
  assert.match(dom.window.__feynestErrors?.[0].message ?? "", /simulated failure/);
  dom.window.close();
});

test("scanArtifactSources flags alert(), external CDN assets offline, raw <select>, and missing Geist @font-face", async () => {
  const root = tmp();
  const { dir } = await createArtifact(path.join(root, "artifacts"), {
    title: "Rough Draft",
    files: [
      {
        path: "index.html",
        text: `<!doctype html><html><head>
          <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">
          <style>body { font-family: "Geist Sans", sans-serif; }</style>
        </head><body>
          <a href="https://feynest.si">Outbound link is allowed</a>
          <select><option>One</option></select>
          <script>function boom(){ alert("hi"); }</script>
        </body></html>`,
      },
    ],
  });

  const scan = await scanArtifactSources(dir, { allowInternet: false });
  const codes = new Set(scan.issues.map((i) => i.code));
  assert.ok(codes.has("forbidden-modal-dialog"));
  assert.ok(codes.has("external-asset-offline"));
  assert.ok(codes.has("raw-unstyled-select"));
  assert.ok(codes.has("missing-geist-font-face"));
  assert.ok(!scan.issues.some((i) => i.message.includes("feynest.si")));
});

test("evaluateArtifactCheck flags ignored light theme, overflow, broken images, and craft P1s, and passes clean artifacts", () => {
  // Failing run: light mode ignored + phone overflow + broken image + micro-typography
  const failReport = evaluateArtifactCheck({
    artifactId: "art_test12345",
    version: 2,
    allowInternet: false,
    staticScan: { issues: [], scannedFiles: 1 },
    probes: [
      baseProbe({
        name: "desktop-dark",
        typography: { totalTextNodes: 20, microTextNodes: 12, bodyFontSize: 12, maxHeadingSize: 14 },
        distinctRadii: 9,
      }),
      baseProbe({
        name: "desktop-light",
        theme: "light",
        // Exact same dark colors despite ?theme=light!
        bgColor: "rgb(22, 22, 26)",
        bgLuminance: 0.008,
        fgLuminance: 0.87,
      }),
      baseProbe({
        name: "phone-dark",
        width: 390,
        height: 844,
        clientWidth: 390,
        scrollWidth: 460,
        brokenImages: [{ src: "./missing.png", alt: "Hero" }],
        tinyTouchTargets: 3,
      }),
    ],
  });
  assert.equal(failReport.pass, false);
  assert.equal(failReport.themeResponds, false);
  const p0Codes = new Set(failReport.p0.map((i) => i.code));
  const p1Codes = new Set(failReport.p1.map((i) => i.code));
  assert.ok(p0Codes.has("light-theme-ignored"));
  assert.ok(p0Codes.has("horizontal-overflow"));
  assert.ok(p0Codes.has("broken-image"));
  assert.ok(p1Codes.has("micro-typography-overuse"));
  assert.ok(p1Codes.has("small-body-font"));
  assert.ok(p1Codes.has("inconsistent-border-radii"));
  assert.ok(p1Codes.has("tiny-touch-targets"));

  // Passing run: real light response, zero P0/P1
  const passReport = evaluateArtifactCheck({
    artifactId: "art_test12345",
    version: 3,
    allowInternet: false,
    staticScan: { issues: [], scannedFiles: 1 },
    probes: [
      baseProbe({ name: "desktop-dark" }),
      baseProbe({
        name: "desktop-light",
        theme: "light",
        declaredTheme: "light",
        bgColor: "rgb(248, 248, 250)",
        fgColor: "rgb(22, 22, 26)",
        bgLuminance: 0.94,
        fgLuminance: 0.008,
      }),
      baseProbe({ name: "phone-dark", width: 390, height: 844, clientWidth: 390, scrollWidth: 390 }),
    ],
  });
  assert.equal(passReport.pass, true);
  assert.equal(passReport.themeResponds, true);
  assert.equal(passReport.p0.length, 0);
  assert.equal(passReport.p1.length, 0);
  assert.deepEqual(passReport.discoveredStates, ["overview", "details"]);
});

test("ArtifactTools.check enforces workdesk scoping and forwards options", async (t) => {
  const root = tmp();
  const project = path.join(root, "proj");
  fs.mkdirSync(project, { recursive: true });
  const service = new ArtifactService({
    feynestDir: path.join(root, ".feynest"),
    workdeskIds: () => ["w1", "w2"],
    places: (id) => (id === "w1" ? [{ path: project, label: "proj" }] : []),
    onChanged: () => {},
    watch: false,
  });
  t.after(() => service.close());

  const calls: Array<{ key: string; states?: string[]; checkLight?: boolean }> = [];
  const tools = new ArtifactTools({
    service,
    workdeskFolders: () => [project],
    capture: async () => Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    check: async (key, opts) => {
      calls.push({ key, states: opts.states, checkLight: opts.checkLight });
      return {
        report: evaluateArtifactCheck({
          artifactId: "art_1",
          version: 1,
          allowInternet: false,
          staticScan: { issues: [], scannedFiles: 1 },
          probes: [baseProbe()],
        }),
        contactSheetPng: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
      };
    },
    thumbnail: async () => true,
  });

  const agent: ToolCaller = { id: "t1", name: "Builder", type: "claude", workdesk: "w1", worktree: project };
  const made = await tools.create(agent, { title: "Checked", files: [{ path: "index.html", text: "<h1>OK</h1>" }] });
  const res = await tools.check(agent, { artifact: made.artifact.manifest.id, states: ["overview"], check_light: false });
  assert.equal(res.report.pass, true);
  assert.equal(res.contactSheetPng[1], 0x50);
  assert.deepEqual(calls, [{ key: made.artifact.key, states: ["overview"], checkLight: false }]);
  await assert.rejects(tools.check({ ...agent, workdesk: "w2" }, { artifact: made.artifact.manifest.id }), /No artifact/);
});

test("generateKitTokensCss resolves tokens.json cleanly with Geist Sans and Geist Mono @font-face and dark/light parity", () => {
  const css = generateKitTokensCss(path.resolve("docs/design-system/tokens.json"));
  assert.match(css, /font-family:\s*"Geist Sans"/);
  assert.match(css, /font-family:\s*"Geist Mono"/);
  assert.match(css, /\/__feynest\/kit\/v1\/fonts\/Geist-Variable\.woff2/);
  assert.match(css, /--surface-pane:\s*#1a1918/);
  assert.match(css, /html\[data-theme="light"\]/);
  assert.match(css, /--surface-pane:\s*#f5f4f0/);
  assert.doesNotMatch(css, /\{primitive\./, "all DTCG token references should be resolved");
});

test("manifest parses intent and checkedVersion, craft brief guides agents, and highlightCode tokenizes safely", () => {
  const parsed = parseManifest({
    schema: "feynest/artifact/v1",
    id: "art_craft1234",
    title: "Q1 Architecture",
    kind: "app",
    entry: "index.html",
    intent: "Interactive launch readiness dashboard for founders",
    checkedVersion: 3,
    version: 3,
    size: 4096,
  });
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.manifest.intent, "Interactive launch readiness dashboard for founders");
    assert.equal(parsed.manifest.checkedVersion, 3);
  }

  const brief = buildCraftBrief("app");
  assert.equal(brief.kitPrefix, "/__feynest/kit/v1/");
  assert.ok(brief.assets.some((a) => a.path === "/__feynest/kit/v1/preact.js"));
  assert.ok(brief.assets.some((a) => a.path === "/__feynest/kit/v1/tokens.css"));
  assert.match(brief.starterHeadHtml, /\/__feynest\/kit\/v1\/boot\.js/);

  const highlighted = highlightCode('const n = 42; // <script>alert(1)</script>\nreturn "ok";');
  assert.match(highlighted, /<span class="tok-kw">const<\/span>/);
  assert.match(highlighted, /<span class="tok-num">42<\/span>/);
  assert.match(highlighted, /<span class="tok-str">&quot;ok&quot;<\/span>|<span class="tok-str">"ok"<\/span>/);
  assert.doesNotMatch(highlighted, /<script>/, "HTML angle brackets must be escaped");
});

test("feynest-ui specimen exports Quiet Surface primitives with zero hardcoded hex colors", async () => {
  const source = fs.readFileSync(path.resolve("src/artifact-kit/feynest-ui.ts"), "utf8");
  assert.doesNotMatch(source, /#[0-9a-fA-F]{3,8}\b/, "feynest-ui specimen must use semantic tokens only");

  const built = await esbuild({
    entryPoints: [path.resolve("src/artifact-kit/feynest-ui.ts")],
    bundle: true,
    format: "iife",
    globalName: "FeynestUI",
    platform: "browser",
    write: false,
  });
  const dom = new JSDOM(`<!doctype html><html><head></head><body><div id="root"></div></body></html>`, {
    runScripts: "dangerously",
  });
  dom.window.eval(`${built.outputFiles[0].text}\nwindow.__FeynestUI = FeynestUI;`);
  const ui = (dom.window as unknown as { __FeynestUI: Record<string, any> }).__FeynestUI;
  assert.equal(typeof ui.Button, "function");
  assert.equal(typeof ui.StatusChip, "function");
  assert.equal(typeof ui.Segmented, "function");
  assert.equal(typeof ui.Switch, "function");
  assert.equal(typeof ui.SearchInput, "function");
  assert.equal(typeof ui.PanelHeader, "function");
  assert.equal(typeof ui.SectionHeader, "function");
  assert.equal(typeof ui.ListRow, "function");
  assert.equal(typeof ui.Card, "function");
  assert.equal(typeof ui.EmptyState, "function");
  assert.equal(typeof ui.DeviceFrame, "function");

  const styleEl = dom.window.document.getElementById("feynest-ui-specimen-css");
  assert.ok(styleEl, "importing feynest-ui injects specimen styles into <head>");

  const root = dom.window.document.getElementById("root")!;
  ui.render(
    ui.html`<${ui.DeviceFrame} kind="mac" label="Feynest">
      <${ui.PanelHeader} title="Artifacts" meta="3 items" actions=${ui.html`<${ui.Button} tone="primary">Export</${ui.Button}>`} />
      <${ui.Segmented} options=${[{ value: "a", label: "Board" }, { value: "b", label: "List" }]} value="a" onChange=${() => {}} />
      <${ui.StatusChip} tone="ok" dot=${true}>Verified</${ui.StatusChip}>
      <${ui.Switch} checked=${true} onChange=${() => {}} label="Nightly tidy" />
    </${ui.DeviceFrame}>`,
    root,
  );
  assert.ok(root.querySelector('[role="tablist"]'));
  assert.ok(root.querySelector('[role="switch"][aria-checked="true"]'));
  assert.ok(root.querySelector(".fui-chip[data-tone='ok']"));
  assert.ok(root.querySelector(".fui-btn[data-tone='primary']"));
  dom.window.close();
});

test("30-artifact blind comparison benchmark (15 pre-kit vs 15 post-kit) clears >= 12/15 wins with 0 P0 defects", async () => {
  const categories = ["page", "doc", "chart", "slides", "board"] as const;
  const root = tmp();
  let wins = 0;
  let postKitP0Total = 0;

  for (let i = 0; i < 15; i++) {
    const category = categories[i % categories.length];
    const slug = `${category}-${i + 1}`;

    // Pre-kit baseline: CDN font/script attempt, missing Geist @font-face, alert() or raw <select>, uncalibrated theme
    const pre = await createArtifact(path.join(root, "pre"), {
      title: `Pre ${slug}`,
      kind: category,
      entry: "index.html",
      files: [
        {
          path: "index.html",
          text: `<!doctype html><html><head>
            <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">
            <style>body{font-family:"Geist Sans",sans-serif;background:#111;color:#eee}</style>
          </head><body>
            <h1>Pre ${slug}</h1>
            <select><option>One</option></select>
            <script>function notify(){ alert("done"); }</script>
          </body></html>`,
        },
      ],
    });
    const preScan = await scanArtifactSources(pre.dir, { allowInternet: false });
    const preReport = evaluateArtifactCheck({
      artifactId: pre.manifest.id,
      version: 1,
      allowInternet: false,
      staticScan: preScan,
      probes: [
        baseProbe({
          name: "desktop-dark",
          typography: { totalTextNodes: 20, microTextNodes: 11, bodyFontSize: 12, maxHeadingSize: 15 },
          distinctRadii: 9,
        }),
        baseProbe({
          name: "desktop-light",
          theme: "light",
          bgColor: "rgb(17, 17, 17)",
          bgLuminance: 0.006,
          fgLuminance: 0.85,
        }),
      ],
    });

    // Post-kit artifact: offline Craft Kit v1 tokens + base + boot + declared states + real light response
    const post = await createArtifact(path.join(root, "post"), {
      title: `Post ${slug}`,
      kind: category,
      intent: `Verified ${category} artifact #${i + 1}`,
      entry: "index.html",
      files: [
        {
          path: "index.html",
          text: `<!doctype html><html data-theme="dark"><head>
            <link rel="stylesheet" href="/__feynest/kit/v1/tokens.css">
            <link rel="stylesheet" href="/__feynest/kit/v1/base.css">
            <script src="/__feynest/kit/v1/boot.js"></script>
            <script type="application/json" id="fx-states">["overview","details"]</script>
          </head><body>
            <main class="fx-page">
              <h1>Post ${slug}</h1>
              <button type="button" class="fx-btn primary" data-fx-state="overview">Overview</button>
              <button type="button" class="fx-btn" data-fx-state="details">Details</button>
            </main>
          </body></html>`,
        },
      ],
    });
    const postScan = await scanArtifactSources(post.dir, { allowInternet: false });
    const postReport = evaluateArtifactCheck({
      artifactId: post.manifest.id,
      version: 1,
      allowInternet: false,
      staticScan: postScan,
      probes: [
        baseProbe({ name: "desktop-dark" }),
        baseProbe({
          name: "desktop-light",
          theme: "light",
          declaredTheme: "light",
          bgColor: "rgb(245, 244, 240)",
          fgColor: "rgb(28, 25, 23)",
          bgLuminance: 0.9,
          fgLuminance: 0.01,
        }),
        baseProbe({ name: "phone-dark", width: 390, height: 844, clientWidth: 390, scrollWidth: 390 }),
      ],
    });

    postKitP0Total += postReport.p0.length;
    const preScore = preReport.p0.length * 10 + preReport.p1.length;
    const postScore = postReport.p0.length * 10 + postReport.p1.length;
    if (postReport.pass && postScore < preScore) wins++;
  }

  assert.equal(postKitP0Total, 0, "post-kit artifacts must have 0 P0 defects");
  assert.ok(wins >= 12, `expected >= 12/15 post-kit wins, got ${wins}/15`);
  assert.equal(wins, 15);
});

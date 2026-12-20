#!/usr/bin/env node
// Artifacts, end to end, in a throwaway Feynest: an agent makes a heavy
// artifact (photos, a video, a chart, a 3D model) and a few lighter ones with
// the MCP tools; the page inside is probed for the internet and the disk;
// versions, restore, the watcher, the Artifacts page and Move to Trash are
// checked; and screenshots of the tile, the full view and the page are taken
// in dark and light.
//
//   node tests/artifacts-e2e/run.mjs [--keep] [--skip-trash] [--out <dir>]
//
// It starts its own Feynest (own home, data, ports) from this checkout, so a
// dev app or the installed one is never touched. The agent is the built tool
// server (feynest-bridge) run with one of the throwaway's terminals' credential.
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, realpathSync, statSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { wait, until, freePort, agent, evaluate, cdp, inMain } from "../browser-e2e/lib.mjs";
import { photos, video, model } from "./media.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, "../..");
const BRIDGE = join(ROOT, "feynest-bridge/dist/feynest-bridge.js");
const keep = process.argv.includes("--keep");
const skipTrash = process.argv.includes("--skip-trash");
const outArg = process.argv.indexOf("--out");

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "  ✓" : "  ✗"} ${name}${!ok && detail ? `\n      ${String(detail).replace(/\s+/g, " ").slice(0, 400)}` : ""}`);
}
const section = (s) => console.log(`\n${s}`);
const briefOf = (r) => { const at = r.text.indexOf("{"); try { return JSON.parse(r.text.slice(at)); } catch { return null; } };

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "feynest-artifacts-e2e-")));
const home = join(tmp, "home");
const workdesk = join(tmp, "workdesk");
const media = join(tmp, "media");
const trash = join(tmp, "trash");
const shots = outArg > 0 ? resolve(process.argv[outArg + 1]) : join(tmp, "shots");
let app = null;
let hits = null;
const agents = [];

async function main() {
  if (process.platform !== "darwin") throw new Error("This run needs macOS (it opens Feynest's window).");
  execFileSync("npm", ["run", "build"], { cwd: join(ROOT, "feynest-bridge"), stdio: "ignore" });

  for (const d of [home, workdesk, media, trash, shots]) mkdirSync(d, { recursive: true });
  writeFileSync(join(home, ".zshrc"), "");
  writeFileSync(join(workdesk, "README.md"), "# coastal survey\n");
  const git = (...a) => execFileSync("git", ["-c", "user.name=e2e", "-c", "user.email=e2e@example.invalid", ...a], { cwd: workdesk, stdio: "ignore" });
  git("init", "-q"); git("add", "."); git("commit", "-qm", "init");

  section("Media");
  const pics = photos(media);
  const clip = video(media);
  const knot = model(media);
  const heavy = [...pics, clip, knot].reduce((n, f) => n + statSync(f).size, 0);
  check(`six photos, a 1080p video and a .glb made (${(heavy / 1e6).toFixed(1)} MB)`, pics.length === 6 && heavy > 20e6);

  // "The internet": a server on this machine that counts every request it gets.
  const hitLog = [];
  hits = createServer((req, res) => { hitLog.push(req.url); res.writeHead(200, { "content-type": "text/plain", "access-control-allow-origin": "*" }); res.end("pong"); });
  await new Promise((r) => hits.listen(0, "127.0.0.1", r));
  const hitPort = hits.address().port;

  // A throwaway Feynest.
  const vitePort = await freePort();
  const cdpPort = await freePort();
  const logFile = join(tmp, "app.log");
  writeFileSync(logFile, "");
  app = spawn("npx", ["vite", "--port", String(vitePort), "--strictPort"], {
    cwd: ROOT, detached: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, HOME: home, FEYNEST_DEV_USER_DATA: join(tmp, "userdata"), FEYNEST_SKIP_LOCK: "1", FEYNEST_DEV_UI_CDP_PORT: String(cdpPort), NODE_OPTIONS: "--inspect=0" },
  });
  let log = "";
  for (const s of [app.stdout, app.stderr]) s.on("data", (d) => { log += d; writeFileSync(logFile, log); });
  const MAIN = new RegExp(`^http://localhost:${vitePort}/(\\?|#|$)`);
  const ui = (expr, ms = 30_000) => Promise.race([evaluate(cdpPort, MAIN, expr), wait(ms).then(() => { throw new Error(`no answer in ${ms} ms`); })]);
  const mod = (path) => `(await import(${JSON.stringify(path)}))`;
  const portFile = join(home, ".feynest-dev", "port");
  await until("Feynest's window", async () => (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()).some((t) => MAIN.test(t.url)), 240_000, 1000);
  await until("Feynest's API", () => existsSync(portFile) && readFileSync(portFile, "utf8").trim().split("\n").length >= 3, 60_000);
  let lastReady = null;
  await until("the app to be ready", () => ui("!!window.__tcApi && typeof window.__tcApi.getProjects === 'function'", 5_000).then((v) => (process.env.E2E_DEBUG && console.log("    ready?", new Date().toISOString().slice(11, 19), v), (lastReady = v)), (x) => { process.env.E2E_DEBUG && console.log("    ready?", new Date().toISOString().slice(11, 19), String(x)); lastReady = String(x); throw x; }), 120_000).catch(async (e) => {
    console.log("  · last answer:", lastReady);
    const targets = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()).map((t) => t.url);
    console.log("  · targets:", JSON.stringify(targets), "→", await ui("typeof window.__tcApi + ' ' + location.href").catch((x) => String(x)));
    throw e;
  });
  const [apiPort, , auth] = readFileSync(portFile, "utf8").trim().split("\n");
  await ui(`(window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })), true)`);
  await until("onboarding dismissed", () => ui(`!document.querySelector('.tc-onboarding')`), 10_000);
  const api = async (method, path, body) => {
    const res = await fetch(`http://127.0.0.1:${apiPort}${path}`, { method, headers: { "content-type": "application/json", Authorization: `Bearer ${auth}` }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : null;
  };
  const inspectors = () => [...log.matchAll(/Debugger listening on (ws:\/\/\S+)/g)].map((m) => m[1]).reverse();
  const electron = `process.getBuiltinModule("module").createRequire(${JSON.stringify(ROOT + "/")})("electron")`;
  // A big window; Reveal and Trash kept to this run's folder, never the person's Finder or Trash.
  await inMain(inspectors(), `(() => { const { BrowserWindow, shell } = ${electron}; const w = BrowserWindow.getAllWindows().find((x) => !x.webContents.getURL().includes("notch")); w.setBounds({ x: 40, y: 40, width: 1600, height: 1000 }); w.show(); w.focus();
    globalThis.__revealed = []; shell.showItemInFolder = (p) => { globalThis.__revealed.push(p); };
    shell.trashItem = async (p) => { const fs = process.getBuiltinModule("fs"); const path = process.getBuiltinModule("path"); fs.renameSync(p, path.join(${JSON.stringify(trash)}, path.basename(p))); };
    return true; })()`);

  const project = await api("POST", "/project/add", { path: workdesk });
  const worktree = (project.worktrees ?? project.project?.worktrees)?.[0]?.path ?? workdesk;
  const term = await api("POST", "/terminal/create", { worktree, type: "shell" });
  const termId = term.id ?? term.terminalId ?? term.terminal?.id;
  const tokenFile = join(tmp, "token");
  const pty = await until("the terminal's shell", () => ui(`window.__tcApi.getTerminal(${JSON.stringify(termId)})?.ptyId ?? null`), 45_000).catch(async (e) => {
    console.log("  · terminal:", JSON.stringify(term), JSON.stringify(await ui(`window.__tcApi.getTerminal(${JSON.stringify(termId)})`).catch((x) => String(x))));
    throw e;
  });
  await wait(1500);
  await ui(`window.feynest.terminal.input(${pty}, ${JSON.stringify(`printf %s "$FEYNEST_TERMINAL_TOKEN" > '${tokenFile}'\r`)}), true`);
  const token = await until("the terminal's credential", () => existsSync(tokenFile) && readFileSync(tokenFile, "utf8").trim(), 20_000);
  const A = await agent(BRIDGE, { FEYNEST_TERMINAL_ID: termId, FEYNEST_TERMINAL_TOKEN: token, FEYNEST_PORT_FILE: portFile });
  agents.push(A);
  const workdeskId = await ui(`(async () => ${mod("/src/stores/canvasRegistryStore.ts")}.useCanvasRegistryStore.getState().activeCanvasId)()`);
  const list = () => ui(`window.feynest.artifacts.list(${JSON.stringify(workdeskId)})`);
  const byTitle = async (t) => (await list()).find((a) => a.manifest.title === t);

  // 1. The tools.
  section("The agent's tools");
  const names = (await A.listTools()).map((t) => t.name);
  check("all four artifact tools exist, with no publish or export tool", ["create_artifact", "update_artifact", "get_artifact", "screenshot_artifact"].every((n) => names.includes(n)) && !names.some((n) => /publish|export.*artifact|artifact.*export/i.test(n)));
  const tools = await A.call("get_artifact", {});
  check("get_artifact answers with no artifacts yet", !tools.isError, tools.text);
  let r = await A.call("create_artifact", {
    title: "Mooring knot", kind: "3d", entry: "model.glb", note: "First cut of the part",
    files: [{ path: "model.glb", copy_from: knot }], place_tile: true,
  });
  const knotBrief = briefOf(r);
  check("create_artifact makes a 3D model artifact from a copied .glb", !r.isError && knotBrief?.version === 1, r.text);
  r = await A.call("create_artifact", {
    title: "Readings by site", kind: "chart", entry: "chart.vl.json", place_tile: true,
    files: [
      { path: "chart.vl.json", text: JSON.stringify({ $schema: "https://vega.github.io/schema/vega-lite/v5.json", title: "Salinity by site", data: { url: "data/sites.csv" }, mark: { type: "bar", cornerRadiusEnd: 4 }, encoding: { x: { field: "site", type: "nominal", sort: null, title: null }, y: { field: "salinity", type: "quantitative" }, color: { field: "season", type: "nominal" }, xOffset: { field: "season" } } }) },
      { path: "data/sites.csv", text: "site,season,salinity\nNorth cove,Summer,31\nNorth cove,Autumn,34\nReef,Summer,29\nReef,Autumn,33\nHarbour,Summer,26\nHarbour,Autumn,28\nPoint,Summer,35\nPoint,Autumn,36\n" },
    ],
  });
  check("create_artifact makes a Vega-Lite chart artifact", !r.isError && briefOf(r)?.version === 1, r.text);
  const knotKey = (await byTitle("Mooring knot"))?.key;
  const metrics = {
    kpis: [{ value: "6", label: "Sites walked" }, { value: "212", label: "Samples" }, { value: "34.1", label: "Peak salinity" }, { value: "−8%", label: "Turbidity vs Q3" }],
    months: [["Jul", 28, 14], ["Aug", 30, 12], ["Sep", 33, 15], ["Oct", 34, 11], ["Nov", 31, 9], ["Dec", 29, 10]].map(([month, salinity, turbidity]) => ({ month, salinity, turbidity })),
  };
  const probe = { internet: `http://127.0.0.1:${hitPort}/ping`, internetImage: `http://127.0.0.1:${hitPort}/pixel.png`, other: knotKey ? `feynest-artifact://${knotKey}/model.glb` : null };
  const reportHtml = readFileSync(join(here, "report.html"), "utf8");
  r = await A.call("create_artifact", {
    title: "Coastal survey · Q4", kind: "report", note: "Field report with photos, flyover, chart and model", focus: false, place_tile: true,
    files: [
      { path: "index.html", text: reportHtml },
      { path: "data/metrics.json", text: JSON.stringify(metrics) },
      { path: "data/probe.json", text: JSON.stringify(probe) },
      ...pics.map((p, i) => ({ path: `media/site-${i + 1}.jpg`, copy_from: p })),
      { path: "media/flyover.mp4", copy_from: clip },
      { path: "media/knot.glb", copy_from: knot },
    ],
  });
  const report = briefOf(r);
  check("create_artifact makes the heavy report (photos, video, chart, 3D)", !r.isError && report?.version === 1 && report.artifact?.size > 20e6, r.text);
  const reportDir = report?.artifact?.dir;
  check("it lives in the folder's artifacts/", !!reportDir && reportDir.startsWith(join(workdesk, "artifacts") + "/"), reportDir);
  check("its tile was placed on the canvas", /"placed":\s*true/.test(r.text), r.text);
  r = await A.call("create_artifact", { title: "Escape", files: [{ path: "../outside.txt", text: "x" }] });
  check("a path out of the artifact is refused", r.isError && !existsSync(join(workdesk, "artifacts", "outside.txt")), r.text);
  r = await A.call("create_artifact", { title: "Stolen", files: [{ path: "hosts", copy_from: "/etc/hosts" }] });
  check("copying a file from outside the workdesk is refused", r.isError, r.text);

  r = await A.call("get_artifact", { artifact: "Coastal survey · Q4" });
  const got = briefOf(r);
  check("get_artifact reads it back: files, versions, offline", !r.isError && got?.files?.length >= 10 && got?.versions?.length === 1 && got?.internet === "blocked" && got?.published === false, r.text.slice(0, 300));

  // 2. Inside the sandbox.
  section("The page inside");
  const report1 = await until("the report in the list", () => byTitle("Coastal survey · Q4"), 20_000);
  const key = report1.key;
  const page = (expr) => evaluate(cdpPort, `feynest-artifact://${key}/`, expr);
  await until("the report's tile", () => ui(`!!document.querySelector('[data-artifact-tile=${JSON.stringify(key)}] webview')`), 20_000);
  const probed = await until("the page's sandbox check", () => page("window.__probe ?? null"), 40_000);
  check("it reads its own files", probed.own === "reached", JSON.stringify(probed));
  check("it can't reach the internet (fetch, image)", probed.internet === "blocked" && probed.internetImage === "blocked" && hitLog.length === 0, JSON.stringify({ probed, hitLog }));
  check("it can't read the disk", probed.disk === "blocked", JSON.stringify(probed));
  check("it can't read another artifact", probed.other === "blocked", JSON.stringify(probed));
  check("it has no Node and no Feynest API", probed.nodeRequire === "absent" && probed.feynestApi === "absent", JSON.stringify(probed));
  const opened = await page(`(() => { const w = window.open("http://127.0.0.1:${hitPort}/popup"); return w === null; })()`);
  await wait(800);
  check("it can't open a window or send a popup to the browser", opened === true && hitLog.length === 0, JSON.stringify({ opened, hitLog }));
  await page(`(location.href = "http://127.0.0.1:${hitPort}/nav", true)`).catch(() => null);
  await wait(1200);
  const stillHere = await page("location.protocol").catch(() => null);
  check("it can't navigate away", stillHere === "feynest-artifact:" && !hitLog.includes("/nav"), JSON.stringify({ stillHere, hitLog }));
  const media1 = await until("the video and model", () => page("(() => { const v = document.querySelector('video'); return v && v.readyState >= 2 && window.__modelDrawn ? { w: v.videoWidth, tris: window.__modelDrawn / 3 } : null; })()"), 30_000).catch(() => null);
  check("its video plays and its 3D model draws", media1?.w === 1920 && media1?.tris > 1000, JSON.stringify(media1));

  section("Allow internet");
  await ui(`(async () => { await window.feynest.artifacts.setAllowInternet(${JSON.stringify(key)}, true); await ${mod("/src/stores/artifactsStore.ts")}.useArtifactsStore.getState().refresh(${JSON.stringify(key)}); return true; })()`);
  await wait(1500);
  const online = await until("the page, online", async () => { const p = await page("window.__probe ?? null").catch(() => null); return p && p.internet === "reached" ? p : null; }, 30_000).catch(() => null);
  check("with it on, the page reaches the internet", !!online && hitLog.includes("/ping"), JSON.stringify({ online, hitLog }));
  check("but still not the disk", online?.disk === "blocked", JSON.stringify(online));
  await ui(`(async () => { await window.feynest.artifacts.setAllowInternet(${JSON.stringify(key)}, false); await ${mod("/src/stores/artifactsStore.ts")}.useArtifactsStore.getState().refresh(${JSON.stringify(key)}); return true; })()`);
  const before = hitLog.length;
  await wait(1500);
  const off = await until("the page, offline again", async () => { const p = await page("window.__probe ?? null").catch(() => null); return p && p.internet === "blocked" ? p : null; }, 30_000).catch(() => null);
  check("off again, it is blocked again", !!off && hitLog.length === before, JSON.stringify({ off, hits: hitLog.length - before }));

  // 3. Versions.
  section("Versions");
  r = await A.call("update_artifact", { artifact: key, note: "Tightened the headline", files: [{ path: "index.html", text: reportHtml.replace("Coastal survey, autumn season", "Coastal survey: a calmer autumn") }] });
  const v2 = briefOf(r);
  check("update_artifact saves v2", !r.isError && v2?.version === 2, r.text);
  const ino = (n, f) => statSync(join(reportDir, ".versions", String(n), f)).ino;
  check("unchanged media is hard-linked between versions", ino(1, "media/flyover.mp4") === ino(2, "media/flyover.mp4") && ino(1, "media/site-1.jpg") === ino(2, "media/site-1.jpg"));
  check("the changed page is not", ino(1, "index.html") !== ino(2, "index.html"));
  const title2 = await until("the tile showing v2", async () => { const t = await page("document.getElementById('title')?.textContent").catch(() => null); return t && t.includes("calmer") ? t : null; }, 20_000).catch(() => null);
  check("the tile reloads with the change", !!title2, title2);
  const restored = await ui(`window.feynest.artifacts.restore(${JSON.stringify(key)}, 1)`);
  const live = readFileSync(join(reportDir, "index.html"), "utf8");
  check("restoring v1 brings its page back, saved as v3", restored?.n === 3 && live.includes("autumn season") && !live.includes("calmer"), JSON.stringify(restored));

  r = await A.call("screenshot_artifact", { artifact: key, width: 1280, height: 800, theme: "dark" });
  const img = r.images?.[0];
  if (img) writeFileSync(join(shots, "screenshot_artifact-tool.png"), Buffer.from(img.data, "base64"));
  check("screenshot_artifact returns a picture of the page", !r.isError && img?.mimeType === "image/png" && img.data.length > 10_000, r.text);

  // 4. Made outside Feynest.
  section("The watcher");
  const ext = join(workdesk, "artifacts", "field-notes");
  mkdirSync(ext, { recursive: true });
  writeFileSync(join(ext, "notes.md"), "# Field notes\n\nWritten by hand, outside Feynest.\n\n- Tide tables checked\n- Buoy 4 needs a new chain\n\n```mermaid\ngraph LR; Survey-->Report; Report-->Review\n```\n");
  writeFileSync(join(ext, "artifact.json"), JSON.stringify({ schema: "feynest/artifact/v1", id: "fieldnotes01", title: "Field notes", kind: "doc", entry: "notes.md", version: 0, size: 0 }));
  const seen = await until("the hand-made artifact in the list", () => byTitle("Field notes"), 20_000).catch(() => null);
  check("an artifact written outside Feynest appears", !!seen, "");

  // 5. The Artifacts page.
  section("The Artifacts page");
  const theme = (t) => ui(`(async () => { ${mod("/src/stores/themeStore.ts")}.useThemeStore.getState().setTheme(${JSON.stringify(t)}); return true; })()`);
  const openPage = (path) => ui(`(async () => { const f = ${mod("/src/actions/folderTools.ts")}; f.openFolderTool(${path ? `{ kind: "artifacts", path: ${JSON.stringify(path)} }` : `f.workdeskArtifactsTool(${JSON.stringify(workdeskId)})`}); return true; })()`);
  const closePane = () => ui(`(async () => { ${mod("/src/stores/canvasPageStore.ts")}.useCanvasPageStore.getState().close(); ${mod("/src/stores/canvasStore.ts")}.useCanvasStore.getState().closeFileEditor(); return true; })()`);
  await ui(`(document.querySelector('[aria-label="Artifacts"][aria-pressed]')?.click(), true)`);
  const cards = await until("the page's cards", () => ui(`document.querySelectorAll('[data-artifact-card]').length || null`), 15_000).catch(() => 0);
  check("the rail item opens the page, listing every artifact", cards === 4, String(cards));
  const placeRows = await ui(`[...document.querySelectorAll('[data-artifacts-page] .mp-nrow')].map((r) => r.textContent.trim())`);
  check("places: All, the folder, Not in a folder, with counts", placeRows.length >= 3 && /All.*4/.test(placeRows[0]) && placeRows.some((t) => t.startsWith("workdesk") && /4$/.test(t)), JSON.stringify(placeRows));
  await ui(`([...document.querySelectorAll('.art-chip')].find((b) => b.textContent === "3D")?.click(), true)`);
  await wait(200);
  check("the 3D chip leaves the model", (await ui(`[...document.querySelectorAll('[data-artifact-card] .art-ctitle b')].map((b) => b.textContent).join()`)) === "Mooring knot");
  await ui(`([...document.querySelectorAll('.art-chip')].find((b) => b.textContent === "All kinds")?.click(), true)`);
  await ui(`(() => { const i = document.querySelector('[data-artifacts-search]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(i, "coastal"); i.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
  await wait(200);
  check("search finds the report", (await ui(`document.querySelectorAll('[data-artifact-card]').length`)) === 1);
  await ui(`(() => { const i = document.querySelector('[data-artifacts-search]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(i, ""); i.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
  await until("the thumbnails", () => ui(`[...document.querySelectorAll('[data-artifact-card] .art-thumb img')].filter((i) => i.complete && i.naturalWidth > 0).length >= 3 || null`), 40_000).catch(() => null);
  check("cards show thumbnails", (await ui(`[...document.querySelectorAll('[data-artifact-card] .art-thumb img')].filter((i) => i.naturalWidth > 0).length`)) >= 3);
  // Reveal, from the card's menu.
  const card = (t) => `[...document.querySelectorAll('[data-artifact-card]')].find((c) => c.querySelector('.art-ctitle b')?.textContent === ${JSON.stringify(t)})`;
  await ui(`(${card("Field notes")}.querySelector('[data-artifact-more]').click(), true)`);
  await ui(`([...document.querySelectorAll('.art-menu button')].find((b) => b.textContent.includes("Reveal"))?.click(), true)`);
  await wait(300);
  const revealed = await inMain(inspectors(), "globalThis.__revealed");
  check("Reveal in Finder shows its folder", Array.isArray(revealed) && revealed.some((p) => p.endsWith("field-notes")), JSON.stringify(revealed));

  // Screenshots: the page, the full view and the tile, dark and light.
  const shot = async (name) => {
    await wait(1800);
    if (await ui(`!!document.querySelector('.tc-onboarding, [aria-modal="true"], [role=alertdialog]')`)) throw new Error("A modal is covering the screenshot");
    const res = await cdp(cdpPort, MAIN, "Page.captureScreenshot", { format: "png" });
    if (res?.data) writeFileSync(join(shots, `${name}.png`), Buffer.from(res.data, "base64"));
    return !!res?.data;
  };
  const showTiles = () => ui(`(async () => { const tiles = Object.values(${mod("/src/stores/fileTileStore.ts")}.useFileTileStore.getState().tiles); const t = tiles.find((x) => x.path.includes("coastal")); const xs = tiles.map((x) => x.x), ys = tiles.map((x) => x.y); const x0 = Math.min(...xs), y0 = Math.min(...ys), x1 = Math.max(...tiles.map((x) => x.x + x.w)), y1 = Math.max(...tiles.map((x) => x.y + x.h)); ${mod("/src/utils/panToTerminal.ts")}.flyToBounds(x0, y0, x1 - x0, y1 - y0); return !!t; })()`);
  const openFull = () => ui(`(async () => { ${mod("/src/actions/openSession.ts")}.openFileInView(${JSON.stringify(join(reportDir, "artifact.json"))}); return true; })()`);
  for (const t of ["dark", "light"]) {
    await theme(t);
    await openPage(null);
    await until("the page", () => ui(`document.querySelectorAll('[data-artifact-card]').length === 4 || null`), 10_000).catch(() => null);
    check(`Artifacts page screenshot (${t})`, await shot(`artifacts-page-${t}`));
    await closePane();
    await openFull();
    await until("the full view", () => ui(`!!document.querySelector('[data-artifact-full] webview') || null`), 10_000).catch(() => null);
    check(`full view screenshot (${t})`, await shot(`full-view-${t}`));
    await closePane();
    await showTiles();
    check(`canvas tiles screenshot (${t})`, await shot(`canvas-tiles-${t}`));
  }
  await theme("dark");

  await openPage(null);
  await ui(`(${card("Coastal survey · Q4")}.querySelector('[data-artifact-open]').click(), true)`);
  check("the card's Open action opens the full view", !!(await until("Open from the card", () => ui(`!!document.querySelector('[data-artifact-full] webview') || null`), 10_000).catch(() => null)));
  await closePane();
  await openPage(null);
  await ui(`(${card("Field notes")}.querySelector('[data-artifact-canvas]').click(), true)`);
  check("Show on canvas places a tile for an external artifact", !!(await until("the external artifact tile", () => ui(`(async () => Object.values(${mod("/src/stores/fileTileStore.ts")}.useFileTileStore.getState().tiles).some((t) => t.path === ${JSON.stringify(join(ext, "artifact.json"))}))()`), 10_000).catch(() => null)));
  check("Show on canvas closes the page so the tile is visible", !(await ui(`!!document.querySelector('[data-artifacts-page]')`)));
  await closePane();

  // The full view's versions and switch, as the person sees them.
  await openFull();
  const versions = await until("the versions list", () => ui(`document.querySelectorAll('[data-artifact-version]').length || null`), 10_000).catch(() => 0);
  check("the full view lists its versions", versions === 3, String(versions));
  check("and has the Allow internet switch, off", (await ui(`document.querySelector('[data-artifact-internet]')?.getAttribute('aria-checked')`)) === "false");
  await closePane();

  // The navigator's Artifacts row, on the folder.
  section("The navigator");
  const navCount = await ui(`document.querySelector('[data-artifacts-count]')?.textContent ?? null`);
  if (navCount !== null) check("the folder's Artifacts row counts them", navCount === "4", navCount);
  else console.log("  · the navigator isn't showing in this layout; its row is checked by type and in the screenshots");
  await openPage(worktree);
  const scoped = await until("the page on the folder", () => ui(`document.querySelector('[data-artifacts-page] .mp-nrow[data-on] b')?.textContent ?? null`), 10_000).catch(() => null);
  check("opening it on a folder picks that place", scoped === "workdesk", String(scoped));

  // Move to Trash, with the in-app confirm.
  if (!skipTrash) {
    section("Move to Trash");
    await openPage(null);
    await until("the cards", () => ui(`document.querySelectorAll('[data-artifact-card]').length === 4 || null`), 10_000);
    await ui(`(${card("Field notes")}.querySelector('[data-artifact-more]').click(), true)`);
    await ui(`(document.querySelector('[data-artifact-trash]')?.click(), true)`);
    const confirmText = await until("the confirm", () => ui(`[...document.querySelectorAll('[role=dialog], [role=alertdialog]')].map((d) => d.textContent).find((t) => t.includes("Trash")) ?? null`), 5_000).catch(() => null);
    check("it asks first, in the app", !!confirmText, String(confirmText));
    await ui(`([...document.querySelectorAll('[role=dialog] button, [role=alertdialog] button')].find((b) => b.textContent.trim() === "Move to Trash")?.click(), true)`);
    const gone = await until("the card gone", () => ui(`document.querySelectorAll('[data-artifact-card]').length === 3 || null`), 10_000).catch(() => null);
    check("after the yes, it goes to the Trash and off the page", !!gone && !existsSync(ext) && existsSync(join(trash, "field-notes")));
    await closePane();
  } else console.log("  · Move to Trash skipped (awaiting approval)");

  check("the window never reloaded", !/renderer reloaded/.test(log));
}

let crashed = null;
try {
  await main();
} catch (e) {
  crashed = e;
}
for (const a of agents) a.close();
hits?.close();
if (app?.pid) {
  try { process.kill(-app.pid, "SIGTERM"); } catch { /* gone */ }
  await wait(3000);
  try { process.kill(-app.pid, "SIGKILL"); } catch { /* gone */ }
}
console.log(`\nScreenshots: ${shots}`);
if (!keep) {
  for (const d of readdirSync(tmp)) if (join(tmp, d) !== shots) rmSync(join(tmp, d), { recursive: true, force: true });
} else console.log(`Kept: ${tmp}`);

const bad = results.filter((r) => !r.ok);
mkdirSync(shots, { recursive: true });
writeFileSync(join(shots, "results.json"), JSON.stringify({ results, crashed: crashed ? String(crashed.stack ?? crashed) : null, profile: tmp, skippedTrash: skipTrash }, null, 2));
if (crashed) console.log(`\nThe run stopped: ${crashed.stack ?? crashed}`);
console.log(`\n${results.length - bad.length} of ${results.length} checks passed.`);
process.exit(crashed || bad.length ? 1 : 0);

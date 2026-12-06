import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import { build } from "esbuild";
import { _electron as electron } from "playwright";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
const root = path.resolve(import.meta.dirname, "../..");
const tmp = mkdtempSync(path.join(tmpdir(), "feynest-context-e2e-"));
const main = path.join(tmp, "main.cjs"), preload = path.join(tmp, "preload.cjs");
const require = createRequire(import.meta.url);
await build({ entryPoints: [path.join(root, "tests/context-e2e/main.ts")], outfile: main, bundle: true, platform: "node", format: "esm", external: ["electron"], banner: { js: "import {createRequire as qaCreateRequire} from 'node:module';const require=qaCreateRequire(import.meta.url);" }, outExtension: { ".js": ".mjs" } });
// esbuild's outfile wins over outExtension.
const { renameSync } = await import("node:fs"); renameSync(main, path.join(tmp, "main.mjs"));
await build({ entryPoints: [path.join(root, "electron/preload.ts")], outfile: preload, bundle: true, platform: "node", format: "cjs", external: ["electron"] });
const server = await createServer({ configFile: false, root, plugins: [react(), tailwind()], server: { port: 0, fs: { allow: [root, realpathSync(path.join(root, "node_modules"))] } } });
await server.listen();
let app;
try {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("FEYNEST_") && k !== "ELECTRON_RUN_AS_NODE"));
  const userData = path.join(tmp, "userdata"); mkdirSync(userData);
  app = await electron.launch({ timeout: 20000, executablePath: require("electron"), args: [path.join(tmp, "main.mjs")], env: { ...env, QA_USER_DATA: userData, QA_PRELOAD: preload, QA_URL: server.resolvedUrls.local[0] + "tests/context-e2e/index.html" } });
  let nativeLog = "";
  for (const stream of [app.process().stdout, app.process().stderr]) stream?.on("data", (chunk) => { nativeLog += String(chunk); writeFileSync(path.join(tmp, "electron.log"), nativeLog); });
  console.log(`QA artifacts: ${tmp}`);
  const page = await app.firstWindow().catch((error) => { throw new Error(`${error.message}\n${nativeLog.slice(-4000)}\nArtifacts: ${tmp}`); });
  page.setDefaultTimeout(12000); page.setDefaultNavigationTimeout(15000);
  const errors = []; page.on("pageerror", (e) => errors.push(e.message));
  const policy = page.getByRole("combobox", { name: "Context reduction" });
  const openControls = async () => { if (!(await policy.isVisible())) await page.getByRole("button", { name: "Context reduction", exact: true }).click(); };
  await page.getByRole("button", { name: "Context reduction", exact: true }).waitFor();
  await openControls();
  await policy.waitFor();
  assert.equal(await policy.inputValue(), "300000");
  await policy.selectOption("suggest");
  await page.getByRole("button", { name: "Run fixture task" }).click();
  await page.waitForFunction(() => document.querySelector('[data-testid="context"]').textContent === "400012");
  assert.equal(await page.getByTestId("compaction").textContent(), "none");
  // T-16: the chat shows the stronger size warning past 400k, and nothing once compaction leaves it unknown/small.
  const chip = page.locator("[data-context-size]");
  assert.equal(await chip.getAttribute("data-context-size"), "very_large");
  assert.equal((await chip.textContent()).trim(), "400k context");
  await chip.getByRole("button").click();
  await page.getByRole("dialog", { name: "Large session: 400k tokens of context" }).waitFor();
  await page.screenshot({ path: path.join(tmp, "size-chip-400k.png") });
  await page.keyboard.press("Escape");
  await openControls();
  await page.getByRole("button", { name: "Compact", exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[data-testid="compaction"]').textContent === "completed");
  await page.waitForFunction(() => document.querySelector('[data-testid="context"]').textContent === "3012");
  assert.equal(await page.locator("[data-context-size]").count(), 0, "no size chip after compaction");
  // The actual preload/IPC/store restores the setting after renderer reload.
  await page.reload(); await page.getByRole("button", { name: "Context reduction", exact: true }).waitFor(); await openControls(); await policy.waitFor();
  assert.equal(await policy.inputValue(), "suggest");
  await page.goto(server.resolvedUrls.local[0] + "tests/context-e2e/index.html?chat=qa-auto");
  await page.getByRole("button", { name: "Context reduction", exact: true }).waitFor();
  await openControls();
  assert.equal(await policy.inputValue(), "300000");
  assert.equal(await page.getByTestId("compaction").textContent(), "none");
  await page.getByRole("button", { name: "Run fixture task" }).click();
  await page.waitForFunction(() => document.querySelector('[data-testid="compaction"]').textContent === "completed" && document.querySelector('[data-testid="context"]').textContent === "3012");
  for (const [theme, width] of [["dark", 900], ["light", 420]]) {
    await page.evaluate((theme) => document.documentElement.setAttribute("data-theme", theme), theme);
    await page.setViewportSize({ width, height: 550 });
    await openControls();
    await page.screenshot({ path: path.join(tmp, `${theme}-${width}.png`) });
    assert.ok(await policy.isVisible());
  }
  const refused = await page.evaluate(() => window.feynest.chat.configureContext("qa", { mode: "auto", threshold: 1 }));
  assert.equal(refused.ok, false);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, checked: ["real preload + IPC + engine + native-protocol fixture", "manual compaction", "automatic compaction", "renderer reload retains policy", "invalid policy refused", "dark + light/narrow", "size chip at 400k, gone after compaction"], artifacts: tmp }));
} catch (error) { if (app) { const page = app.windows()[0]; if (page) { console.error((await page.locator("body").innerText().catch(() => "no body")).slice(0,3000)); await page.screenshot({path:path.join(tmp,"failure.png")}).catch(()=>{}); } } throw error; } finally { if (app) { const timer = setTimeout(() => app.process().kill("SIGKILL"), 3000); await app.close().catch(() => {}); clearTimeout(timer); } await server.close(); }

// Isolated Electron/menu/webview check. No Feynest app, backend or user data.
// node tests/select-all-e2e/run.mjs
import { build } from "esbuild";
import { _electron as electron } from "playwright";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

const root = path.resolve(import.meta.dirname, "../..");
const tmp = mkdtempSync(path.join(tmpdir(), "feynest-select-all-e2e-"));
const main = path.join(tmp, "main.mjs"), preload = path.join(tmp, "preload.cjs");
await build({ entryPoints: [path.join(import.meta.dirname, "main.ts")], outfile: main,
  bundle: true, platform: "node", format: "esm", external: ["electron"] });
await build({ entryPoints: [path.join(import.meta.dirname, "preload.ts")], outfile: preload,
  bundle: true, platform: "node", format: "cjs", external: ["electron"] });
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("FEYNEST_") && k !== "ELECTRON_RUN_AS_NODE"));
const userData = path.join(tmp, "userdata"); mkdirSync(userData);
let app;
try {
  app = await electron.launch({ timeout: 20000, executablePath: createRequire(import.meta.url)("electron"),
    args: [main], env: { ...env, QA_USER_DATA: userData, QA_PRELOAD: preload } });
  const page = await app.firstWindow();
  page.on("console", message => { if (message.type() === "error") console.error(message.text()); });
  page.setDefaultTimeout(8000);
  const menu = () => page.evaluate(() => window.dispatchEvent(new Event("qa:menu-select-all")));
  const hostChord = () => app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.focus();
    win.webContents.focus();
    for (const type of ["keyDown", "keyUp"]) win.webContents.sendInputEvent({
      type, keyCode: "A", modifiers: [process.platform === "darwin" ? "meta" : "control"],
    });
  });
  for (const id of ["address", "composer"]) {
    await page.locator(`#${id}`).click();
    await hostChord();
    await page.waitForFunction(id => { const el = document.getElementById(id); return el.selectionStart === 0 && el.selectionEnd === el.value.length; }, id);
  }
  await page.locator("#editor").click(); await hostChord();
  await page.waitForFunction(() => getSelection().toString() === "Editable selection");
  await page.locator("#terminal").click(); await hostChord();
  await page.waitForFunction(() => document.documentElement.dataset.terminalSelected === "yes");
  console.log("PASS host address/composer/contenteditable and terminal routing");

  // Native commands run in main; inspect the real guest selection afterwards.
  const guestEval = (code) => app.evaluate(({ webContents }, code) => {
    const guest = webContents.getAllWebContents().find(wc => wc.getType() === "webview");
    return guest.executeJavaScript(code);
  }, code);
  await page.waitForFunction(() => document.querySelector("webview")?.getWebContentsId() > 0);
  const focusGuest = async (code) => {
    await page.locator("webview").click({ position: { x: 80, y: 30 } });
    await guestEval(code);
    await app.evaluate(({ webContents }) => {
      const guest = webContents.getAllWebContents().find(wc => wc.getType() === "webview");
      guest.focus();
    });
  };
  const guestChord = () => app.evaluate(({ webContents }) => {
    const guest = webContents.getAllWebContents().find(wc => wc.getType() === "webview");
    guest.sendInputEvent({ type: "keyDown", keyCode: "A", modifiers: [process.platform === "darwin" ? "meta" : "control"] });
    guest.sendInputEvent({ type: "keyUp", keyCode: "A", modifiers: [process.platform === "darwin" ? "meta" : "control"] });
  });
  const until = async (check) => {
    for (let i = 0; i < 80; i++) { if (await check()) return; await new Promise(r => setTimeout(r, 50)); }
    assert.fail("guest selection did not match");
  };
  for (const activate of [menu, guestChord]) {
    await focusGuest("document.getElementById('field').focus(); document.getElementById('field').setSelectionRange(2,2)");
    await activate();
    await until(() => guestEval("document.activeElement.selectionStart === 0 && document.activeElement.selectionEnd === document.activeElement.value.length"));
    await focusGuest("document.getElementById('prose').focus(); getSelection().removeAllRanges()");
    await activate();
    await until(() => guestEval("getSelection().toString().includes('Browser page selection')"));
    await focusGuest("document.querySelector('iframe').contentDocument.getElementById('nested').focus()");
    await activate();
    await until(() => guestEval("(()=>{const el=document.querySelector('iframe').contentDocument.activeElement;return el.selectionStart===0 && el.selectionEnd===el.value.length})()"));
  }
  console.log("PASS browser page/input/iframe selection through menu and primary+A");
  await page.screenshot({ path: path.join(tmp, "selection.png") });
  console.log(`Evidence: ${tmp}`);
} finally {
  await app?.close();
}

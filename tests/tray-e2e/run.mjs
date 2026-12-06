// Short isolated renderer/Electron fixture. No full app or real agents/backend.
// node tests/tray-e2e/run.mjs
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import { build } from "esbuild";
import { _electron as electron } from "playwright";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, writeFileSync, realpathSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
const root = path.resolve(import.meta.dirname, "../..");
const evidence = path.join(root, "docs/qa/t64-tray/evidence");
// Runtime data stays in the repo's already ignored local state, never /tmp.
mkdirSync(path.join(root, ".feynest/tray-e2e"), { recursive: true });
mkdirSync(evidence, { recursive: true });
const runtime = mkdtempSync(path.join(root, ".feynest/tray-e2e/run-"));
const main = path.join(runtime, "main.mjs");
await build({ entryPoints: [path.join(import.meta.dirname, "main.ts")], outfile: main, bundle: true, platform: "node", format: "esm", external: ["electron"] });
const server = await createServer({ configFile: false, root, cacheDir: path.join(runtime, "vite"), plugins: [react(), tailwind()], server: { port: 0, fs: { allow: [root, realpathSync(path.join(root, "node_modules"))] } } });
let app;
const checks = [];
try {
  await server.listen();
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("FEYNEST_") && k !== "ELECTRON_RUN_AS_NODE"));
  app = await electron.launch({ timeout: 20000, executablePath: createRequire(import.meta.url)("electron"), args: [main], env: { ...env, QA_USER_DATA: path.join(runtime, "userdata"), QA_URL: server.resolvedUrls.local[0] + "tests/tray-e2e/index.html" } });
  const page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.getByPlaceholder("Message the manager").waitFor();
  const reachable = async locator => {
    await locator.scrollIntoViewIfNeeded();
    const result = await locator.evaluate(el => {
      const rect = el.getBoundingClientRect();
      const owner = el.closest(".tc-composer-sheets").getBoundingClientRect();
      const box = document.querySelector("[data-composer-box]").getBoundingClientRect();
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      return { visible: rect.top >= owner.top - 1 && rect.bottom <= Math.min(owner.bottom, box.top) + 1, hit: el.contains(document.elementFromPoint(x, y)) };
    });
    assert.deepEqual(result, { visible: true, hit: true });
  };
  for (const [mode, theme] of [["dock", "dark"], ["full", "dark"], ["float", "dark"], ["narrow", "light"], ["narrow-float", "light"], ["session", "light"]]) {
    await page.evaluate(([mode, theme]) => window.qa.reset(mode, theme), [mode, theme]);
    const form = page.getByRole("form");
    const questionGeometry = await form.locator(".tc-question-answers").evaluate(el => ({ maxHeight: getComputedStyle(el).maxHeight, overflow: getComputedStyle(el).overflowY }));
    assert.deepEqual(questionGeometry, { maxHeight: "none", overflow: "visible" });
    if (mode === "dock" || mode === "narrow") await page.screenshot({ path: path.join(evidence, `${mode}-${theme}-question.png`) });
    await form.getByRole("radio").first().click();
    await form.getByPlaceholder("Type your answer").fill(await page.getByTestId("long-answer").textContent());
    await form.getByRole("button", { name: /^Next/ }).click();
    await form.locator('input[type="password"]').fill("fixture-secret");
    await form.getByRole("button", { name: /^Next/ }).click();
    await form.getByText("Your answers", { exact: true }).waitFor();
    assert.equal(await form.locator(".tc-question-review").count(), 3);
    assert.equal(await form.locator(".tc-question-nav").count(), 0, "no duplicated receipt answers on review");
    assert.equal(await form.getByText("fixture-secret").count(), 0, "secret masked");
    const geometry = await page.evaluate(() => {
      const sheets = document.querySelector(".tc-composer-sheets");
      const box = document.querySelector("[data-composer-box]");
      const host = document.querySelector("[data-chat-body]");
      const answer = document.querySelectorAll(".tc-question-review-answer")[1];
      const nested = [...sheets.querySelectorAll("*")].filter(el => !["INPUT", "TEXTAREA"].includes(el.tagName) && /auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1);
      return { noOverlap: sheets.getBoundingClientRect().bottom <= box.getBoundingClientRect().top + 1, inputInside: box.getBoundingClientRect().bottom <= host.getBoundingClientRect().bottom, nested: nested.length, answerFits: answer.scrollWidth <= answer.clientWidth + 1, complete: answer.textContent.endsWith("END OF ANSWER"), maxHeight: getComputedStyle(sheets).maxHeight };
    });
    assert.equal(geometry.noOverlap, true); assert.equal(geometry.inputInside, true); assert.equal(geometry.nested, 0); assert.equal(geometry.answerFits, true); assert.equal(geometry.complete, true);
    const send = form.getByRole("button", { name: /Send 3 answers/ });
    await reachable(send);
    // Tab reaches the real submit control and keeps it above the composer.
    await form.locator(".tc-question-review").last().focus();
    await page.keyboard.press("Tab"); await page.keyboard.press("Tab");
    assert.equal(await send.evaluate(el => el === document.activeElement), true);
    await reachable(send);
    await page.screenshot({ path: path.join(evidence, `${mode}-${theme}-review.png`) });
    await send.click();
    const row = page.locator(".tc-tray-row");
    if (await row.getAttribute("aria-expanded") !== "true") await row.click();
    const part = page.locator(".tc-tray-ptext").first();
    assert.equal(await part.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true, "expanded part wraps");
    const review = page.locator(".tc-tray-ask-acts button").first();
    // The previous iteration may have left the real task approval expanded.
    if (await review.count()) await review.click();
    const approve = page.getByRole("button", { name: "Go ahead", exact: true });
    await reachable(approve);
    await page.screenshot({ path: path.join(evidence, `${mode}-${theme}-approval.png`) });
    await approve.click();
    const job = page.locator(".tc-job").first();
    const stop = job.getByRole("button", { name: "Stop", exact: true });
    await reachable(stop); await stop.click();
    const tile = job.getByRole("button", { name: "Tile", exact: true });
    await reachable(tile); await tile.click();
    await job.locator(".tc-job-main").click();
    await job.locator(".tc-job-peek").waitFor();
    assert.equal(await job.locator(".tc-job-peek").evaluate(el => getComputedStyle(el).overflowY), "visible");
    if (mode === "narrow") {
      await reachable(tile);
      await page.screenshot({ path: path.join(evidence, `${mode}-${theme}-jobs.png`) });
    }
    await page.getByPlaceholder("Message the manager").fill("Composer still usable");
    assert.equal(await page.getByPlaceholder("Message the manager").inputValue(), "Composer still usable");
    // Change accordion state before next round and restore a compact output view.
    await job.locator(".tc-job-main").click();
    checks.push({ mode, theme, ...geometry });
  }
  const calls = await page.evaluate(() => window.qa.calls);
  for (const name of ["answers", "answerTask", "stopJob", "openJobTile"]) assert.equal(calls.filter(c => c[0] === name).length, 6, `${name} reaches existing callback in every mode`);
  assert.deepEqual(errors, []);
  writeFileSync(path.join(evidence, "checks.json"), JSON.stringify({ checks, callbackCounts: Object.fromEntries(["answers", "answerTask", "stopJob", "openJobTile"].map(n => [n, calls.filter(c => c[0] === n).length])), errors }, null, 2) + "\n");
  console.log("PASS: six modes/themes; full review, single scroll owner, approval, job Stop/Tile, and composer reachability");
} finally {
  if (app) await app.close();
  await server.close();
}

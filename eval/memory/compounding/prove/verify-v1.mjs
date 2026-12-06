// T-64: independent end-to-end checks of the Memory panel (T-62) and History
// (T-63) against the real engine, in the isolated fixture panel.mjs started.
//
//   node eval/memory/compounding/prove/verify-v1.mjs <panel-run> <stage>
//
// Stages: engine | fade | pause | paused-after-restart | resume | history |
// workdesk | visual. Each writes <run>/verify/<stage>.json and screenshots
// next to it. Only the fixture's own HOME/user data is touched.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";

const [run, stage] = process.argv.slice(2);
if (!run || !fs.existsSync(path.join(run, "seeded"))) throw Error("An isolated seeded panel run is required");
if (!run.includes(`${path.sep}Library${path.sep}Caches${path.sep}`)) throw Error("Refusing: not an isolated cache run");
const ports = JSON.parse(fs.readFileSync(path.join(run, "ports.json"), "utf8"));
const seeded = JSON.parse(fs.readFileSync(path.join(run, "seeded"), "utf8"));
const { workdesk } = seeded;
const feynestDir = path.join(run, "home", ".feynest-dev");
const [apiPort, , auth] = fs.readFileSync(path.join(feynestDir, "port"), "utf8").trim().split("\n");
const out = path.join(run, "verify");
fs.mkdirSync(out, { recursive: true });
const state = path.join(out, "state.json");
const remembered = fs.existsSync(state) ? JSON.parse(fs.readFileSync(state, "utf8")) : {};
const keep = (k, v) => { remembered[k] = v; fs.writeFileSync(state, JSON.stringify(remembered, null, 2)); };

const api = async (method, p, body) => {
  const res = await fetch(`http://127.0.0.1:${apiPort}${p}`, { method, headers: { "content-type": "application/json", Authorization: `Bearer ${auth}` }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${p}: ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
};
const queryMemory = (terminal, q, extra = "") => api("GET", `/terminal/${terminal}/memory?q=${encodeURIComponent(q)}${extra}`);
const recall = (terminal, query, extra = {}) => api("POST", `/terminal/${terminal}/recall`, { query, ...extra });
const names = (r) => r.results.map((n) => n.name ?? n.title ?? n.description);
const served = (r, needle) => JSON.stringify(r.results).toLowerCase().includes(needle.toLowerCase());

const browser = await chromium.connectOverCDP(`http://127.0.0.1:${ports.cdpPort}`, { timeout: 15000 });
const page = browser.contexts()[0].pages().find((p) => p.url().includes(`:${ports.vitePort}`));
assert.ok(page, "Isolated app page not found");
page.setDefaultTimeout(15000);
const errors = [];
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
page.on("response", (r) => { if (r.status() >= 400) errors.push(`http ${r.status()}: ${r.url().slice(0, 200)}`); });
page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text().slice(0, 2500)}`); });
const shot = (name) => page.screenshot({ path: path.join(out, `${stage}-${name}.png`) });
const passed = [];
const pass = (what, detail) => { passed.push(detail === undefined ? what : { what, detail }); console.log("PASS", what, detail === undefined ? "" : JSON.stringify(detail).slice(0, 400)); };

async function openMemory() {
  const skip = page.getByRole("button", { name: "Skip setup", exact: true });
  if (await skip.isVisible().catch(() => false)) await skip.click();
  await page.evaluate(async (w) => { const t = await import("/src/actions/folderTools.ts"); t.openFolderTool(t.workdeskMemoryTool(w)); }, workdesk);
  await page.locator(".mp-body").waitFor();
}
/** Below 760 px the places list is a sheet under a bar naming the place; open it before picking. */
async function placeRow(selector) {
  const row = page.locator(selector).first();
  const bar = page.locator(".mp-navbar");
  // Re-check until the row shows: right after a resize the layout may still be switching.
  for (let i = 0; i < 20 && !(await row.isVisible()); i++) {
    if (await bar.isVisible() && (await bar.getAttribute("aria-expanded")) !== "true") await bar.click({ timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(250);
  }
  return row;
}
/** T-66: History is a tab of the place on the right; by default, of the workdesk. */
async function openHistoryTab(workdeskPlace = true) {
  if (workdeskPlace) await (await placeRow('.mp-npick[data-place="workdesk"]')).click();
  await page.locator('.mp-vtabs [role=tab][data-tab="history"]').click();
  await page.locator('.mp-vtabs [role=tab][data-tab="history"][aria-selected="true"]').waitFor();
}
async function pickLayer(name) {
  // T-66: the left list holds places; a layer is the place of the same name.
  const key = { You: "you", Workdesk: "workdesk" }[name];
  await (await placeRow(key ? `.mp-npick[data-place="${key}"]` : `.mp-npick[data-place^="${name.toLowerCase()}:"]`)).click();
  await page.locator('.mp-vtabs [role=tab][data-tab="notes"]').click();
  await page.waitForTimeout(400);
}
const view = () => page.evaluate((w) => window.feynest.memory.view({ workdeskId: w, worktrees: [] }), workdesk);
const noteByName = async (name) => {
  const v = await view();
  const all = JSON.stringify(v);
  return { found: all.includes(`"name":"${name}"`), status: (all.match(new RegExp(`"name":"${name}"[^}]*?"status":"(\\w+)"`)) || [])[1] ?? null };
};
async function newAgent(where) {
  const t = await api("POST", "/terminal/create", { worktree: where, type: "codex" });
  const id = t.id ?? t.terminalId ?? t.terminal?.id;
  for (let i = 0; i < 120; i++) {
    const b = await page.evaluate((x) => window.feynest.memory.launchBrief(x), id);
    if (b) return { id, brief: b };
    await page.waitForTimeout(1000);
  }
  throw Error(`no launch brief for ${id}`);
}
const mainPath = () => page.evaluate(() => window.__tcApi.getProjects()[0].path);
const briefHas = (brief, name) => (brief.items ?? []).some((i) => i.name === name);

try {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const agentA = seeded.agents[1]; // the codex terminal in the worktree (still running)
  const agentMain = seeded.agents[0];

  if (stage === "engine") {
    await openMemory();
    await pickLayer("Workdesk");
    // 1. A curator suggestion approved through the card.
    const card = page.locator(".mp-sug").filter({ hasText: "Ask before pushing a release tag" });
    if (!remembered.approved) {
      await card.waitFor();
      const before = await queryMemory(agentMain, "push a release tag without asking");
      assert.ok(!served(before, "ask-before-release-tag"), "suggestion must not be served while waiting");
      await shot("00-waiting");
      await card.getByRole("button", { name: /^Save to/ }).click();
      await card.waitFor({ state: "detached" });
      await shot("01-approved");
      keep("approved", true);
    }
    const approved = await noteByName("ask-before-release-tag");
    assert.equal(approved.status, "active");
    const q1 = await queryMemory(agentMain, "Should I push the release tag now that checks pass?");
    assert.ok(served(q1, "ask-before-release-tag"), `query_memory misses approved note: ${JSON.stringify(names(q1))}`);
    const r1 = await recall(agentMain, "Should I push the release tag now that checks pass?");
    assert.ok(served(r1, "release tag"), `recall misses approved note: ${JSON.stringify(r1).slice(0, 400)}`);
    pass("approved suggestion served by query_memory and recall", { query_memory: names(q1).slice(0, 5), recall: r1.results.slice(0, 3).map((r) => [r.kind, r.why?.join("; "), r.summary?.slice(0, 80)]) });

    // 2. A note added in the panel.
    if (!remembered.addedName) {
      await page.getByRole("button", { name: "Add a note", exact: true }).first().click();
      const editor = page.locator(".mp-editor");
      await editor.locator("input").fill("Demo builds go to the harbor-demo bucket");
      await editor.locator("textarea").fill("Upload demo builds to the harbor-demo S3 bucket, never to the release bucket.");
      await editor.getByRole("button", { name: "Save", exact: true }).click();
      await editor.waitFor({ state: "detached" });
      await page.waitForTimeout(800);
      await shot("02-added");
    }
    const addedName = JSON.stringify(await view()).match(/"name":"([^"]*demo[^"]*)"/)?.[1];
    assert.ok(addedName, "added note not in the store");
    keep("addedName", addedName);
    const q2 = await queryMemory(agentMain, "Where do I upload a demo build?");
    assert.ok(served(q2, addedName), `query_memory misses added note: ${JSON.stringify(names(q2))}`);
    const r2 = await recall(agentMain, "Where do I upload a demo build?");
    assert.ok(served(r2, "harbor-demo"), "recall misses added note");
    pass("panel-added note served by query_memory and recall", { addedName, top: names(q2).slice(0, 3) });

    // 3. A new agent's launch brief has both.
    const fresh = await newAgent(await mainPath());
    keep("freshAgent", fresh.id);
    assert.ok(briefHas(fresh.brief, "ask-before-release-tag"), "new brief misses approved note");
    assert.ok(briefHas(fresh.brief, addedName), "new brief misses added note");
    pass("new agent's launch brief has both notes", { agent: fresh.id, items: fresh.brief.items.length, words: fresh.brief.words, omitted: fresh.brief.omitted });

    // 4. Supersession: release-on-tuesdays was replaced by release-on-wednesdays (seed "after").
    const tue = await noteByName("release-on-tuesdays");
    assert.equal(tue.status, "outdated");
    const q3 = await queryMemory(agentMain, "Which day do we cut releases? Tuesday?");
    assert.ok(!served(q3, "release-on-tuesdays"), "outdated note still served");
    assert.ok(served(q3, "release-on-wednesdays"), "replacement not served");
    assert.ok(!briefHas(fresh.brief, "release-on-tuesdays"), "outdated note in a new brief");
    const q3h = await queryMemory(agentMain, "Which day do we cut releases? Tuesday?", "&history=true");
    pass("superseded note not served, replacement is; history=true still finds it", { normal: names(q3).slice(0, 4), history: names(q3h).slice(0, 4) });

    // Keep restores it through the panel.
    const outdatedRow = page.locator(".mp-shelf, .mp-row, tr").filter({ hasText: "Release on Tuesdays" }).last();
    await outdatedRow.scrollIntoViewIfNeeded();
    await outdatedRow.getByRole("button", { name: "Keep it", exact: true }).first().click();
    await page.waitForTimeout(1200);
    await shot("03-kept");
    assert.equal((await noteByName("release-on-tuesdays")).status, "active");
    const q4 = await queryMemory(agentMain, "Which day do we cut releases? Tuesday?");
    assert.ok(served(q4, "release-on-tuesdays"), "kept note not served again");
    const kept = await newAgent(await mainPath());
    assert.ok(briefHas(kept.brief, "release-on-tuesdays"), "kept note not in next brief");
    pass("Keep restores the note to query_memory and the next launch brief", { top: names(q4).slice(0, 4), agent: kept.id });

    // 5. Forget through the reader removes it from search.
    await page.locator(".mp-content").getByText("Demo builds go to the harbor-demo bucket", { exact: true }).first().click();
    const reader = page.locator(".mp-reader, aside").filter({ hasText: "Demo builds go to the harbor-demo bucket" }).last();
    await reader.getByRole("button", { name: "Forget", exact: true }).click();
    await page.getByRole("button", { name: "Forget it", exact: true }).click();
    await page.waitForTimeout(1200);
    await shot("04-forgotten");
    const gone = await noteByName(addedName);
    assert.notEqual(gone.status, "active");
    const q5 = await queryMemory(agentMain, "Where do I upload a demo build?");
    assert.ok(!served(q5, addedName), "forgotten note still served by query_memory");
    const r5 = await recall(agentMain, "Where do I upload a demo build?");
    assert.ok(!r5.results.some((r) => r.kind === "note" && /harbor-demo/.test(r.summary ?? "")), "forgotten note still in recall");
    const after = await newAgent(await mainPath());
    assert.ok(!briefHas(after.brief, addedName), "forgotten note in next brief");
    pass("Forget removes the note from query_memory, recall and the next brief", { status: gone.status });
  }

  if (stage === "fade") {
    await openMemory();
    await pickLayer("Workdesk");
    const agent = remembered.freshAgent ?? agentMain;
    const brief = await page.evaluate((x) => window.feynest.memory.launchBrief(x), agent);
    assert.ok(brief, "agent has no brief");
    await page.locator(".mp-seen select").selectOption(agent);
    await page.waitForTimeout(800);
    await shot("01-picked");
    const banner = await page.locator(".mp-eye, [class*=eye]").first().innerText().catch(() => "");
    const marks = await page.locator(".mp-content [data-mark]").evaluateAll((els) => els.map((e) => ({ mark: e.getAttribute("data-mark"), row: (e.closest("[data-note], tr, li, article, button")?.textContent ?? "").slice(0, 80) })));
    const full = new Set(brief.items.filter((i) => !i.listed).map((i) => i.name));
    const listed = new Set(brief.items.filter((i) => i.listed).map((i) => i.name));
    pass("agent fade shown", { banner: banner.slice(0, 200), marks: marks.length, included: [...full].slice(0, 20), listed: [...listed].slice(0, 20), sample: marks.slice(0, 12) });
    keep("fade", { agent, marks, included: [...full], listed: [...listed], words: brief.words, omitted: brief.omitted });
  }

  if (stage === "pause" || stage === "paused-after-restart" || stage === "resume") {
    await openMemory();
    // T-66: History is a tab of the workdesk place; the recording control lives there.
    await page.locator('.mp-npick[data-place="workdesk"]').click();
    await page.locator('.mp-vtabs [role=tab][data-tab="history"]').click();
    await page.locator(".mh-record").waitFor();
    const recordDir = path.join(feynestDir, "record");
    const lines = () => fs.readdirSync(recordDir).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).flatMap((f) => fs.readFileSync(path.join(recordDir, f), "utf8").split("\n").filter(Boolean));
    const mention = (id) => lines().filter((l) => l.includes(id)).length;
    if (stage === "pause") {
      // Control: capture works before pausing.
      const control = await newAgent(await mainPath());
      await page.waitForTimeout(2500);
      assert.ok(mention(control.id) > 0, "control spawn was not recorded while recording");
      await page.getByRole("button", { name: "Pause", exact: true }).click();
      await page.getByText("Recording paused for this workdesk", { exact: true }).waitFor();
      const n0 = lines().length;
      const muted = await newAgent(await mainPath());
      await page.waitForTimeout(3000);
      await shot("01-paused");
      assert.equal(mention(muted.id), 0, "events were recorded while paused");
      keep("paused", { control: control.id, muted: muted.id, linesAtPause: n0 });
      pass("Pause stops capture: control spawn recorded, paused spawn not", { controlLines: mention(control.id), mutedLines: 0, total: [n0, lines().length] });
    }
    if (stage === "paused-after-restart") {
      await page.getByText("Recording paused for this workdesk", { exact: true }).waitFor();
      assert.equal((await page.evaluate((w) => window.feynest.history.list(w), workdesk)).paused, true);
      const muted = await newAgent(await mainPath());
      await page.waitForTimeout(3000);
      await shot("01-still-paused");
      assert.equal(mention(muted.id), 0, "events recorded while paused after restart");
      pass("Pause survives restart and still stops capture", { muted: muted.id });
    }
    if (stage === "resume") {
      await page.getByRole("button", { name: "Resume", exact: true }).click();
      await page.getByText("Recording this workdesk", { exact: true }).waitFor();
      const live = await newAgent(await mainPath());
      await page.waitForTimeout(3000);
      await shot("01-resumed");
      assert.ok(mention(live.id) > 0, "resume did not restart capture");
      assert.equal(mention(remembered.paused?.muted ?? "none-x"), 0, "paused events appeared after resume");
      pass("Resume restarts capture; paused events stay out", { live: live.id, liveLines: mention(live.id) });
    }
  }

  if (stage === "history") {
    await openMemory();
    // Rail: no Activity destination.
    const rail = await page.locator("nav, [class*=rail]").first().innerText().catch(() => "");
    const activityButtons = await page.getByRole("button", { name: /^Activity$/ }).count();
    assert.equal(activityButtons, 0, "an Activity button is still on screen");
    pass("no Activity rail entry", { activityButtons, railText: rail.slice(0, 200) });
    // Old Activity link opens Memory history.
    await page.evaluate(async (w) => { const t = await import("/src/actions/folderTools.ts"); t.openFolderTool(t.workdeskActivityTool(w)); }, workdesk);
    await page.locator('.mp-vtabs [role=tab][data-tab="history"][aria-selected="true"]').waitFor();
    pass("old Activity link redirects to Memory history");
    // A note's why link opens its task's history moment.
    await pickLayer("Folder");
    await page.locator(".mp-content").getByText("Tests run with vitest", { exact: true }).first().click();
    const link = page.locator(".mp-reader, aside").getByRole("button", { name: /^T-\d+/ }).first();
    const label = await link.innerText();
    await link.click();
    await page.locator('.mp-vtabs [role=tab][data-tab="history"][aria-selected="true"]').waitFor();
    const heading = await page.locator(".mh-reader h2, .mh-reader h3").first().innerText();
    await shot("01-why-link");
    assert.match(heading, /CSV export/, `why link opened ${heading}`);
    pass("note why link opens the source task in History", { link: label, opened: heading });
    // Raw details only behind Show details.
    assert.equal(await page.locator(".mh-reader .mh-raw pre").isVisible().catch(() => false), false);
    await page.locator(".mh-reader .mh-raw summary").click();
    assert.ok(await page.locator(".mh-reader .mh-raw pre").isVisible());
    await page.locator(".mh-reader .mh-raw summary").click();
    pass("raw log hidden until Show details");
  }

  if (stage === "forget-run") {
    // A recorded session (a run with real capture entries) is findable by
    // recall, then Forget in History removes it from History and recall.
    const goal = `Quokka lantern probe ${Date.now()}`;
    const started = await page.evaluate((g) => window.feynest.run.start(g), goal);
    assert.ok(started, "run did not start");
    const inRun = await newAgent(await mainPath());
    await page.waitForTimeout(2500);
    const hit = async () => (await recall(agentMain, goal.split(" ").slice(0, 3).join(" "), { limit: 20 })).results.filter((r) => JSON.stringify(r).includes("Quokka"));
    await openMemory();
    await openHistoryTab();
    const row = page.locator(".mh-row").filter({ hasText: goal });
    await row.waitFor({ timeout: 20000 });
    await row.locator(".mh-row-title").click();
    // Active recording cannot be forgotten.
    await page.getByRole("button", { name: "Forget session", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Forget this recorded session?", exact: true });
    await dialog.getByRole("button", { name: "Forget session", exact: true }).click();
    await page.waitForTimeout(1200);
    const refusal = await dialog.getByRole("alert").innerText().catch(() => "");
    await shot("01-active-refused");
    if (await dialog.isVisible()) await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.match(refusal, /End the active recording/, `active recording forget not refused: ${refusal}`);
    pass("an active recording can't be forgotten", { refusal });
    await page.evaluate(() => window.feynest.run.end());
    await page.waitForTimeout(2500);
    const before = await hit();
    assert.ok(before.length > 0, "recall does not find the recorded session");
    pass("recall finds the recorded session", { hits: before.map((r) => [r.kind, r.summary?.slice(0, 80)]) });
    await row.locator(".mh-row-title").click();
    await page.getByRole("button", { name: "Forget session", exact: true }).click();
    await dialog.getByRole("button", { name: "Forget session", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.waitForTimeout(1500);
    await shot("02-forgotten");
    assert.equal(await page.locator(".mh-row").filter({ hasText: goal }).count(), 0, "forgotten session still in History");
    const after = await hit();
    assert.equal(after.length, 0, `recall still finds the forgotten session: ${JSON.stringify(after).slice(0, 300)}`);
    const list = await page.evaluate((w) => window.feynest.history.list(w), workdesk);
    assert.ok(!JSON.stringify(list).includes("Quokka"), "history.list still has it");
    keep("forgottenRun", { goal, agent: inRun.id });
    pass("Forget session removes it from History and recall", { goal });
  }

  if (stage === "forgotten-after-restart") {
    const { goal } = remembered.forgottenRun ?? {};
    assert.ok(goal, "run the forget-run stage first");
    const hits = (await recall(agentMain, goal.split(" ").slice(0, 3).join(" "), { limit: 20 })).results.filter((r) => JSON.stringify(r).includes("Quokka"));
    assert.equal(hits.length, 0, "forgotten session came back after restart");
    const list = await page.evaluate((w) => window.feynest.history.list(w), workdesk);
    assert.ok(!JSON.stringify(list).includes("Quokka"), "forgotten session back in History after restart");
    const recordText = fs.readdirSync(path.join(feynestDir, "record")).filter((f) => f.endsWith(".jsonl")).map((f) => fs.readFileSync(path.join(feynestDir, "record", f), "utf8")).join("");
    assert.ok(!recordText.includes("Quokka"), "forgotten text still in the record files");
    pass("forgotten session stays out of recall, History and the record files after restart", { rows: list.items.length });
  }

  if (stage === "workdesk") {
    await openMemory();
    await pickLayer("Workdesk");
    const beforeTitle = await page.locator(".mp-content h2").first().innerText();
    const count0 = await page.locator(".mp-content").innerText();
    const other = await page.evaluate(async () => { const { useCanvasRegistryStore } = await import("/src/stores/canvasRegistryStore.ts"); const s = useCanvasRegistryStore.getState(); const id = s.createCanvas("Verify second workdesk"); s.switchCanvas(id); return id; });
    keep("otherWorkdesk", other);
    await page.waitForTimeout(2500);
    await shot("01-after-switch");
    const visible = await page.locator(".mp-body").isVisible().catch(() => false);
    const text = visible ? await page.locator(".mp-content").innerText() : "";
    const stillOld = text.includes("Release on Wednesday") || text.includes("Where the 1.5 release stands");
    pass("after switching workdesk", { memoryPaneVisible: visible, stillShowsOldWorkdesk: stillOld, beforeTitle, after: text.slice(0, 300) });
    if (visible) assert.ok(!stillOld, "Memory pane still shows the old workdesk");
    // History follows too.
    if (visible) {
      await openHistoryTab();
      await page.waitForTimeout(1200);
      const h = await page.locator(".mh-tab").innerText().catch(() => "");
      await shot("02-history-after-switch");
      assert.ok(!h.includes("CSV export"), "History still lists the old workdesk's tasks");
      pass("History follows the switch", { history: h.slice(0, 200) });
    }
    await page.evaluate(async (w) => { const { useCanvasRegistryStore } = await import("/src/stores/canvasRegistryStore.ts"); useCanvasRegistryStore.getState().switchCanvas(w); }, workdesk);
    await page.waitForTimeout(2500);
    await shot("03-back");
    const back = await page.locator(".mp-content").innerText().catch(() => "");
    pass("switching back", { backShowsWorkdesk: back.includes("Where the 1.5 release stands") || back.includes("Release on"), text: back.slice(0, 200) });
  }

  if (stage === "visual") {
    await openMemory();
    const sizes = [[1600, 1000], [1180, 820], [1000, 760], [760, 680], [520, 760]];
    for (const theme of ["dark", "light"]) {
      await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
      for (const view of ["Workdesk", "History"]) {
        for (const [w, h] of sizes) {
          await page.setViewportSize({ width: w, height: h });
          await page.waitForTimeout(300);
          if (view === "History") await openHistoryTab();
          else await pickLayer("Workdesk").catch(() => {});
          await page.waitForTimeout(400);
          const overflow = await page.evaluate(() => { const b = document.querySelector(".mp-body"); return b ? { sw: b.scrollWidth, cw: b.clientWidth, doc: document.documentElement.scrollWidth, vw: innerWidth } : null; });
          await shot(`${theme}-${view.toLowerCase()}-${w}`);
          if (overflow && overflow.doc > overflow.vw + 1) errors.push(`horizontal page overflow ${theme} ${view} ${w}: ${JSON.stringify(overflow)}`);
        }
      }
    }
    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
    await page.setViewportSize({ width: 1600, height: 1000 });
    // Keyboard: Tab through the panel and record what takes focus.
    await pickLayer("Workdesk");
    await page.locator(".mp-find input, input[aria-label]").first().focus();
    const stops = [];
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press("Tab");
      stops.push(await page.evaluate(() => { const e = document.activeElement; if (!e) return null; const r = e.getBoundingClientRect(); return { tag: e.tagName, label: (e.getAttribute("aria-label") || e.textContent || "").trim().slice(0, 40), inPanel: !!e.closest(".mp-body, .mp-head, header"), visible: r.width > 0 && r.height > 0, ring: getComputedStyle(e).outlineStyle !== "none" || getComputedStyle(e).boxShadow !== "none" }; }));
    }
    keep("tabStops", stops);
    pass("keyboard Tab order", { stops: stops.filter(Boolean).map((s) => `${s.tag}:${s.label}${s.ring ? "" : "(no ring)"}`) });
  }

  const unexpected = errors.filter((e) => !/Download the React DevTools|\[vite\]/.test(e));
  fs.writeFileSync(path.join(out, `${stage}.json`), JSON.stringify({ stage, passed, errors: unexpected, at: new Date().toISOString() }, null, 2));
  console.log(JSON.stringify({ stage, ok: true, passed: passed.length, errors: unexpected }));
} catch (e) {
  await shot("FAIL").catch(() => {});
  fs.writeFileSync(path.join(out, `${stage}.json`), JSON.stringify({ stage, passed, failed: String(e?.stack ?? e), errors, at: new Date().toISOString() }, null, 2));
  console.error("FAIL", stage, e?.message ?? e, JSON.stringify(errors));
  process.exitCode = 1;
} finally {
  await browser.close();
}

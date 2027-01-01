import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RepeatOffers } from "../electron/repeat-offers.ts";
import { requestShape, titleFromRequest } from "../shared/repeat-requests.ts";

function setup(t: { after: (fn: () => void) => void }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "repeat-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "repeat-offers.json");
  const clock = { now: new Date(2026, 5, 1, 9) };
  const open = () => new RepeatOffers({ file, now: () => clock.now });
  const day = (n: number, hour = 9) => { clock.now = new Date(2026, 5, n, hour); };
  return { file, open, day };
}
const ASK = "Check the open pull requests and tell me what's stuck";

test("three asks on three days make an offer; three on two days don't", (t) => {
  const { open, day } = setup(t);
  const offers = open();
  day(1); assert.equal(offers.typed("desk", ASK), null);
  day(1, 15); assert.equal(offers.typed("desk", ASK), null);
  day(2); assert.equal(offers.typed("desk", ASK), null);
  day(3); assert.equal(offers.typed("desk", ASK)?.times, 4);
});

test("another wording of the same ask counts, another workdesk's doesn't", (t) => {
  const { open, day } = setup(t);
  const offers = open();
  day(1); offers.typed("desk", ASK);
  day(2); offers.typed("desk", "Can you please check the open pull requests, and tell me what’s stuck today?");
  day(3); assert.equal(offers.typed("other", ASK), null);
  assert.equal(offers.typed("desk", "check open pull requests and tell me whats stuck 2026-06-03")?.times, 3);
});

test("turning one down lasts through a restart, and only for that request", (t) => {
  const { open, day } = setup(t);
  const first = open();
  for (const d of [1, 2]) { day(d); first.typed("desk", ASK); first.typed("desk", "Summarise the new bug reports"); }
  day(3);
  const offer = first.typed("desk", ASK);
  assert.ok(offer && first.settle("desk", offer.key));
  const again = open();
  for (const d of [4, 5, 6, 7]) { day(d); assert.equal(again.typed("desk", ASK), null); }
  assert.ok(again.typed("desk", "Summarise the new bug reports"));
  assert.equal(again.settle("desk", "0".repeat(32)), false);
});

test("replies, commands and what Feynest writes aren't requests", () => {
  for (const text of ["continue", "Yes, go ahead please", "ok do it", "/compact", "[From the workdesk manager] Run the nightly checks", "Task T-12. You asked: should I start?", "Feynest has a memory curation job (1).", "   ", "继续"]) {
    assert.equal(requestShape(text), null, text);
  }
  // A number says which one: these are different requests.
  assert.notEqual(requestShape("Fix issue 12"), requestShape("Fix issue 15"));
  assert.ok(requestShape("run the tests"));
  assert.ok(requestShape("检查所有未合并的请求"));
});

test("no words are saved, and old asks stop counting", (t) => {
  const { file, open, day } = setup(t);
  const offers = open();
  day(1); offers.typed("desk", ASK);
  day(2); offers.typed("desk", ASK);
  const saved = fs.readFileSync(file, "utf8");
  for (const word of ["pull", "requests", "stuck"]) assert.ok(!saved.includes(word));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  day(100); assert.equal(offers.typed("desk", ASK), null);
  fs.writeFileSync(file, "not json");
  assert.equal(open().typed("desk", ASK), null);
});

test("only the message boxes report what was typed", () => {
  const callers: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const at = path.join(dir, e.name);
      if (e.isDirectory()) walk(at);
      else if (/\.tsx?$/.test(e.name) && /useRepeatOfferStore\.getState\(\)\.typed\(/.test(fs.readFileSync(at, "utf8"))) callers.push(at);
    }
  };
  walk("src");
  assert.deepEqual(callers.sort(), ["src/toolbar/WorkspaceManagerPill.tsx", "src/toolbar/chat/SessionChat.tsx"]);
});

test("a schedule is named after the request's first line", () => {
  assert.equal(titleFromRequest("\n Check the PRs \nand more"), "Check the PRs");
  const long = titleFromRequest("Check every open pull request in the whole organisation and tell me which are stuck");
  assert.ok(long.length <= 61 && long.endsWith("…"));
});

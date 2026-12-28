import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { isHydrating, MAC_AWAY_GUIDANCE } from "../mobile/app/src/link/hydration.ts";

for (const screen of ["entry", "chat"] as const) {
  const includeIdle = screen === "entry";
  test(`${screen}: live relay with offline Mac exits skeleton and resumes hydration on return`, () => {
    const states = [
      { loaded: false, kind: "connecting", macOnline: false, skeleton: true },
      { loaded: false, kind: "live", macOnline: false, skeleton: false },
      { loaded: false, kind: "live", macOnline: true, skeleton: true },
      { loaded: true, kind: "live", macOnline: true, skeleton: false },
      { loaded: true, kind: "live", macOnline: false, skeleton: false },
      { loaded: false, kind: "live", macOnline: false, skeleton: false },
    ];
    for (const s of states) assert.equal(isHydrating(s.loaded, s.kind, s.macOnline, includeIdle), s.skeleton, JSON.stringify(s));
  });
  test(`${screen}: disconnected and refused relay never hydrate`, () => {
    for (const kind of ["refused", "stopped"]) {
      for (const online of [true, false]) assert.equal(isHydrating(false, kind, online, includeIdle), false);
    }
    assert.equal(isHydrating(false, "idle", false, includeIdle), includeIdle);
    assert.equal(isHydrating(true, "connecting", true, includeIdle), false);
  });
}

test("both screens use the hydration policy and provide away/reconnect guidance", () => {
  for (const file of ["index.tsx", "chat/[id].tsx"]) {
    const source = fs.readFileSync(new URL(`../mobile/app/src/app/${file}`, import.meta.url), "utf8");
    assert.match(source, /isHydrating\([^\n]+connection.kind, macOnline/);
    assert.match(source, /MAC_AWAY_GUIDANCE/);
    assert.match(source, /is away/);
    assert.match(source, /Refresh/);
    assert.doesNotMatch(source, /connection.kind === "live" \|\| connection.kind === "connecting"/);
  }
  assert.match(MAC_AWAY_GUIDANCE, /unlock/);
  assert.match(MAC_AWAY_GUIDANCE, /Re-pair.*only if your phone is no longer listed/);
});

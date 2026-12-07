import test from "node:test";
import assert from "node:assert/strict";
import { orderedBrowserProfiles } from "../src/workdesk/browserProfileModel";

test("profile shortcuts use recent opens, then the default, then names; source order stays intact", () => {
  const profiles = [
    { id: "z", name: "Zed", createdAt: 1 },
    { id: "a", name: "Alice", createdAt: 1 },
    { id: "d", name: "Default", createdAt: 1 },
    { id: "r", name: "Recent", createdAt: 1, lastOpenedAt: 500 },
    { id: "o", name: "Older", createdAt: 1, lastOpenedAt: 100 },
  ];
  assert.deepEqual(orderedBrowserProfiles(profiles, [], "d").map(p => p.id), ["r", "o", "d", "a", "z"]);
  assert.equal(profiles[0].id, "z");
  // Closing every tile and rehydrating the saved profiles preserves recent order.
  assert.equal(orderedBrowserProfiles(JSON.parse(JSON.stringify(profiles)), [], "d")[0].id, "r");
});

test("existing browser ids seed recency on old workspaces, connected tabs do not count as Guest opens", () => {
  const profiles = ["a", "b", "guest"].map(id => ({ id, name: id, createdAt: 1 }));
  const cards = [
    { id: "browser-200-1", identityId: "a" },
    { id: "browser-300-2", identityId: "b" },
    { id: "browser-900-3", identityId: "guest", backend: { kind: "connected-tab" } },
    { id: "invalid", identityId: "a" },
  ];
  assert.deepEqual(orderedBrowserProfiles(profiles, cards, "guest").map(p => p.id), ["b", "a", "guest"]);
  assert.deepEqual(orderedBrowserProfiles([], cards, "missing"), []);
  assert.deepEqual(orderedBrowserProfiles([profiles[0]], cards, "missing"), [profiles[0]]);
});

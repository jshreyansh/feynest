/**
 * A separate writer process for tests/memory-store-v2.test.ts: bumps a
 * counter note `count` times with version-checked writes, retrying on a
 * conflict, the way two Feynest processes (or an app and a CLI) would race.
 */
import { MemoryStore } from "../../electron/memory-store.ts";

const [root, countArg, who] = process.argv.slice(2);
const store = new MemoryStore(root, `${root}-claude`, () => null, { lockTimeoutMs: 30_000 });
const place = { folder: "/race" };
let done = 0;
let conflicts = 0;
while (done < Number(countArg)) {
  const current = store.get("folder", place, "counter");
  const next = String(Number(current?.body ?? "0") + 1);
  const result = store.write(
    "folder",
    place,
    { name: "counter", kind: "fact", description: "Counter", body: next, author: `terminal:${who}` },
    undefined,
    { expectedVersion: current?.version ?? 0 },
  );
  if (result.action === "conflict") conflicts += 1;
  else if (result.action === "add" || result.action === "update") done += 1;
  else throw new Error(`unexpected ${result.action}: ${result.reason}`);
}
process.stdout.write(JSON.stringify({ who, done, conflicts }));

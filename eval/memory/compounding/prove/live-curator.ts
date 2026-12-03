/**
 * T-54 live check L4: the person's review of what the curator held, run
 * against the isolated dev app's memory root with the production controller.
 *
 * v1 is confirm-only and has no review panel yet (T-31), so the app itself
 * cannot approve. This stands in for the person's click: it lists the held
 * items and approves the ones whose proposal matches --match, as the person
 * would approve the correct one, with the trusted actor "you".
 *
 *   pnpm exec tsx eval/memory/compounding/prove/live-curator.ts <memoryRoot> list
 *   pnpm exec tsx eval/memory/compounding/prove/live-curator.ts <memoryRoot> approve --match <regex>
 */
import { MemoryStore } from "../../../../electron/memory-store.ts";
import { MemoryCuratorController } from "../../../../electron/memory-curator.ts";

const [root, mode, flag, pattern] = process.argv.slice(2);
if (!root || !["list", "approve"].includes(mode)) throw new Error("usage: live-curator.ts <memoryRoot> list|approve [--match <regex>]");
const store = new MemoryStore(root);
const controller = new MemoryCuratorController(store, { actor: () => "you" });
const describe = (p: unknown) => {
  const q = (p ?? {}) as Record<string, unknown>;
  return { scope: q.scope, kind: q.kind, name: q.name, description: q.description, body: q.body, evidence: q.evidence };
};
const items = controller.list().flatMap((b) => b.items.map((i) => ({ batch: b.id, id: i.id, state: i.state, proposal: describe(i.validation.proposal) })));
if (mode === "list") {
  console.log(JSON.stringify(items, null, 2));
} else {
  const match = flag === "--match" && pattern ? new RegExp(pattern, "i") : null;
  if (!match) throw new Error("approve needs --match <regex>");
  const out = [];
  for (const i of items) {
    if (i.state !== "held") continue;
    const text = `${i.proposal.name ?? ""} ${i.proposal.description ?? ""} ${i.proposal.body ?? ""}`;
    if (!match.test(text)) { out.push({ ...i, decision: "left held (did not match)" }); continue; }
    out.push({ ...i, decision: "approved", result: controller.approve(i.batch, i.id) });
  }
  console.log(JSON.stringify(out, null, 2));
}

import test from "node:test";
import assert from "node:assert/strict";

import { ChangeWalkthroughs } from "../electron/change-walkthrough.ts";

const chunk = (name: string, added = "x") => `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -1 +1 @@\n-old\n+${added}\n`;
const file = (name: string, binary = false) => ({ name, binary });

function setup(files: Array<{ name: string; binary: boolean }>, answer: unknown, diff = files.filter((f) => !f.binary).map((f) => chunk(f.name)).join(""), clis = ["claude"]) {
  const state = { tree: "one", prompts: [] as string[] };
  const walks = new ChangeWalkthroughs({
    diff: async () => ({ diff, files }),
    treeOf: async () => ({ tree: state.tree, head: "h" }),
    installedClis: async () => clis,
    runCli: async (spec) => {
      state.prompts.push(spec.prompt);
      return { stdout: typeof answer === "string" ? answer : `Here:\n\`\`\`json\n${JSON.stringify(answer)}\n\`\`\``, exitCode: 0 };
    },
  });
  return { walks, state };
}

test("Feynest decides what's covered: made-up files go, missed, binary and cut-off ones are listed, tests come last", async () => {
  const files = [file("tests/a.test.ts"), file("src/a.ts"), file("src/missed.ts"), file("logo.png", true), file("big.ts")];
  const diff = files.map((f) => chunk(f.name, f.name === "big.ts" ? "y".repeat(30_000) : "x")).join("");
  const { walks } = setup(files, {
    steps: [
      { title: "Tests", why: "They check it.", files: ["tests/a.test.ts"] },
      { title: "Made up", why: "Nothing.", files: ["src/nope.ts"] },
      { title: "The thing", why: "It does it.", files: ["src/a.ts", "src/nope.ts", "src/a.ts", "logo.png", "big.ts"] },
      { title: "", why: "No title.", files: ["src/missed.ts"] },
    ],
  }, diff);
  const result = await walks.read("/f");
  assert.ok(result.ok);
  assert.deepEqual(result.walk.steps.map((s) => [s.title, s.files]), [["The thing", ["src/a.ts"]], ["Tests", ["tests/a.test.ts"]]]);
  assert.deepEqual(result.walk.unexplained, ["src/missed.ts", "logo.png", "big.ts"]);
  assert.equal(result.walk.by, "Claude");
});

test("the agent never gets .env files or a secret's value", async () => {
  const key = "AKIA" + "QWERTYUIOPASDFGH";
  const files = [file("src/a.ts"), file(".env.local")];
  const { walks, state } = setup(files, { steps: [{ title: "A", why: "b.", files: ["src/a.ts", ".env.local"] }] }, chunk("src/a.ts", `const k = "${key}"`) + chunk(".env.local", "HIDE_ME=1"));
  const result = await walks.read("/f");
  assert.ok(result.ok);
  assert.deepEqual(result.walk.unexplained, [".env.local"]);
  assert.match(state.prompts[0], /\[hidden\]/);
  assert.ok(!state.prompts[0].includes(key) && !state.prompts[0].includes("HIDE_ME"));
});

test("one is written per state of the folder, and an edit makes it out of date", async () => {
  const { walks, state } = setup([file("a.ts")], { steps: [{ title: "A", why: "b.", files: ["a.ts"] }] });
  const [one, same] = await Promise.all([walks.read("/f"), walks.read("/f")]);
  assert.equal(one, same);
  await walks.read("/f");
  assert.equal(state.prompts.length, 1);
  assert.ok(one.ok && (await walks.isCurrent("/f", one.walk.key)));
  state.tree = "two";
  assert.ok(one.ok && !(await walks.isCurrent("/f", one.walk.key)));
  await walks.read("/f");
  assert.equal(state.prompts.length, 2);
});

test("an answer that isn't steps, no agent, and nothing readable each say so", async () => {
  const reason = async (s: ReturnType<typeof setup>) => { const r = await s.walks.read("/f"); return r.ok ? "ok" : r.reason; };
  assert.equal(await reason(setup([file("a.ts")], "I looked and it's fine.")), "failed");
  assert.equal(await reason(setup([file("a.ts")], { steps: "none" })), "failed");
  assert.equal(await reason(setup([file("a.ts")], {}, undefined, ["opencode"])), "no_agent");
  assert.equal(await reason(setup([file("a.png", true)], {})), "unreadable");
  assert.equal(await reason(setup([], {})), "no_changes");
});

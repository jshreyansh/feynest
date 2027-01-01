/** Secret Shield against real git: the hooks, the scan, and the answer given once. */
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { build } from "esbuild";
import { MAX_ITEMS, SecretShield } from "../electron/secret-shield/allow-once.ts";
import { withGitHooks, writeGitHooks } from "../electron/secret-shield/hooks.ts";
import { secretsInDiff } from "../electron/secret-shield/scan.ts";
import type { SecretAsk } from "../shared/secret-ask.ts";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "secret-shield-")));
const dir = path.join(root, "git-hooks");
const script = path.join(root, "git-shield.mjs");
const portFile = path.join(root, "port");
// Built here, so no scanner reads it in this file.
const KEY = ["AKIA", "Q7RZ2MPL", "9XWTB4KD"].join("");
const OTHER = ["AKIA", "M3NV8KXC", "5HJQD7YP"].join("");

let asks: SecretAsk[] = [];
let clock = 1_000_000;
const shield = new SecretShield((list) => {
  asks = list;
  if (list.length) fs.writeFileSync(path.join(dir, "asking"), "");
  else fs.rmSync(path.join(dir, "asking"), { force: true });
}, () => {}, () => clock);
const server = http.createServer((req, res) => {
  let text = "";
  req.on("data", (c) => (text += c));
  req.on("end", () => {
    bodies.push(text);
    res.end(JSON.stringify(shield.check("t1", JSON.parse(text))));
  });
});
const bodies: string[] = [];

before(async () => {
  await build({ entryPoints: ["cli/git-shield.ts"], outfile: script, bundle: true, format: "esm", platform: "node" });
  writeGitHooks(dir, { node: process.execPath, script, asNode: false });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  fs.writeFileSync(portFile, `${(server.address() as { port: number }).port}\n${process.pid}\ntoken`);
});
after(() => {
  server.close();
  for (const d of ["hooks", "bin"]) fs.chmodSync(path.join(dir, d), 0o755);
  fs.rmSync(root, { recursive: true, force: true });
});

const plain = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_|FEYNEST_)/.test(k))) as Record<string, string>;
const identity = { GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const env = (more: Record<string, string> = {}) => {
  const e = withGitHooks({ ...plain, ...identity, FEYNEST_TERMINAL_ID: "t1", FEYNEST_PORT_FILE: portFile, ...more }, dir);
  return { ...e, PATH: `${path.join(dir, "bin")}:${e.PATH}` };
};
const git = (cwd: string, args: string[], e = env()): Promise<{ code: number | null; out: string }> =>
  new Promise((done) => {
    const child = spawn("git", args, { cwd, env: e, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (out += c));
    child.on("close", (code) => done({ code, out }));
  });
let n = 0;
const repo = () => {
  const cwd = path.join(root, `repo-${++n}`);
  fs.mkdirSync(cwd);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd, env: { ...plain, ...identity } });
  return cwd;
};
const write = (cwd: string, file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  fs.writeFileSync(path.join(cwd, file), text);
};
const hook = (file: string, body: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
};

test("a commit with a key is stopped, asked about once, and its value is written nowhere", async () => {
  const cwd = repo();
  write(cwd, "ok.ts", "export const a = 1;\n");
  await git(cwd, ["add", "."]);
  assert.equal((await git(cwd, ["commit", "-qm", "clean"])).code, 0);

  write(cwd, "src/aws.ts", `\n\nconst key = "${KEY}";\n`);
  await git(cwd, ["add", "."]);
  const stopped = await git(cwd, ["commit", "-qm", "key"]);
  assert.equal(stopped.code, 1, stopped.out);
  assert.match(stopped.out, /src\/aws\.ts:3/);
  assert.equal(asks.length, 1);
  assert.deepEqual([asks[0].operation, asks[0].places[0].path, asks[0].places[0].line], ["commit", "src/aws.ts", 3]);
  await git(cwd, ["commit", "-qm", "key"]);
  assert.equal(asks.length, 1, "the same again joins the card");
  for (const said of [stopped.out, JSON.stringify(asks), ...bodies]) assert.ok(!said.includes(KEY));
  for (const f of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) if (f.isFile()) assert.ok(!fs.readFileSync(path.join(f.parentPath, f.name), "utf8").includes(KEY));

  shield.answer(asks[0].id, "once");
  assert.equal((await git(cwd, ["commit", "-qm", "key"])).code, 0);
  write(cwd, "src/aws.ts", `\n\nconst key = "${OTHER}";\n`);
  assert.equal((await git(cwd, ["commit", "-qam", "another"])).code, 1, "another value isn't the one allowed");
  // Taken out: the card goes away by itself.
  write(cwd, "src/aws.ts", "const key = process.env.KEY;\n");
  assert.equal((await git(cwd, ["commit", "-qam", "out"])).code, 0);
  assert.equal(asks.length, 0);
});

test("an answer is good once, for ten minutes, for that place", () => {
  const s = new SecretShield(() => {}, () => {}, () => clock);
  const body = (path_ = "a.ts") => ({ operation: "commit", repo: "/r", found: [{ path: path_, line: 1, rule: "provider_key", masked: "k = ••••", value: "a".repeat(64) }] });
  const allow = () => {
    s.check("t", body());
    s.answer(s.all()[0].id, "once");
  };
  allow();
  assert.equal(s.check("t", body("b.ts")).allowed, false);
  assert.equal(s.check("t", body()).allowed, true);
  assert.equal(s.check("t", body()).allowed, false, "used");
  s.answer(s.all().find((a) => a.places[0].path === "a.ts")?.id ?? s.all()[0].id, "once");
  clock += 10 * 60_000 + 1;
  assert.equal(s.check("t", body()).allowed, false, "expired");
  assert.equal(s.answer("nope", "once"), null);
  s.forget("t");
  assert.equal(s.all().length, 0);
});

test("only what the hook sends is taken, and a value sent unmasked is hidden", () => {
  const s = new SecretShield(() => {});
  const item = { path: "a.ts", line: 1, rule: "provider_key", masked: `k = "${KEY}"`, value: "b".repeat(64) };
  for (const bad of [null, {}, { operation: "merge", repo: "/r", found: [] }, { operation: "commit", repo: "/r", found: [{ ...item, rule: "x" }] }, { operation: "commit", repo: "/r", found: [{ ...item, value: KEY }] }, { operation: "commit", repo: "/r", found: Array(MAX_ITEMS + 1).fill(item) }]) assert.throws(() => s.check("t", bad), TypeError);
  s.check("t", { operation: "commit", repo: "/r", found: [item] });
  assert.ok(!JSON.stringify(s.all()).includes(KEY));
});

test("the repository's own hooks still run: theirs first, with their arguments and their refusal", async () => {
  const cwd = repo();
  // As Husky does it: a folder named in the repository's own settings.
  execFileSync("git", ["config", "core.hooksPath", ".husky"], { cwd });
  const log = path.join(cwd, "hooks.log");
  hook(path.join(cwd, ".husky/pre-commit"), `echo pre >> "${log}"; [ ! -e refuse ]`);
  hook(path.join(cwd, ".husky/commit-msg"), `echo "msg $(cat "$1")" >> "${log}"`);
  write(cwd, "a.txt", "a\n");
  await git(cwd, ["add", "a.txt"]);
  assert.equal((await git(cwd, ["commit", "-qm", "hello"])).code, 0);
  assert.equal(fs.readFileSync(log, "utf8"), "pre\nmsg hello\n");
  write(cwd, "refuse", "");
  write(cwd, "a.txt", "b\n");
  assert.notEqual((await git(cwd, ["commit", "-qam", "no"])).code, 0);

  // A worktree uses the same hooks.
  fs.rmSync(path.join(cwd, "refuse"));
  execFileSync("git", ["config", "--unset", "core.hooksPath"], { cwd });
  hook(path.join(cwd, ".git/hooks/pre-commit"), `echo tree >> "${log}"`);
  const tree = path.join(root, `tree-${n}`);
  assert.equal((await git(cwd, ["worktree", "add", "-q", tree])).code, 0);
  write(tree, "k.ts", `const k = "${KEY}";\n`);
  await git(tree, ["add", "."]);
  assert.equal((await git(tree, ["commit", "-qm", "k"])).code, 1);
  assert.match(fs.readFileSync(log, "utf8"), /tree\n$/);
  shield.clear();
});

test("a push is checked commit by commit, and the repository's own pre-push still gets its lines", async () => {
  const cwd = repo();
  const bare = path.join(root, `bare-${n}.git`);
  execFileSync("git", ["init", "-q", "--bare", bare]);
  execFileSync("git", ["remote", "add", "origin", bare], { cwd });
  const log = path.join(root, `push-${n}.log`);
  hook(path.join(cwd, ".git/hooks/pre-push"), `echo "$1" > "${log}"; cat >> "${log}"`);
  write(cwd, "a.txt", "a\n");
  await git(cwd, ["add", "."]);
  await git(cwd, ["commit", "-qm", "a"]);
  const first = await git(cwd, ["push", "-q", "origin", "main"]);
  assert.equal(first.code, 0, first.out);
  assert.match(fs.readFileSync(log, "utf8"), /^origin\nrefs\/heads\/main [0-9a-f]{40} refs\/heads\/main 0{40}\n$/);
  // Put in and taken out again: it's still in what's sent. The commits skip the check, as --no-verify does.
  write(cwd, "k.ts", `const k = "${KEY}";\n`);
  await git(cwd, ["add", "."]);
  await git(cwd, ["commit", "-qnm", "in"]);
  await git(cwd, ["rm", "-q", "k.ts"]);
  await git(cwd, ["commit", "-qnm", "out"]);
  assert.equal((await git(cwd, ["push", "-q", "origin", "main"])).code, 1);
  assert.equal(asks[0]?.operation, "push");
  shield.answer(asks[0].id, "once");
  const sent = await git(cwd, ["push", "-q", "origin", "main"]);
  assert.equal(sent.code, 0, sent.out);
  // What the remote has already isn't asked about again.
  write(cwd, "a.txt", "b\n");
  await git(cwd, ["commit", "-qam", "b"]);
  assert.equal((await git(cwd, ["push", "-q", "origin", "main"])).code, 0);
  assert.equal((await git(cwd, ["push", "-q", "origin", "main:other"])).code, 0);
  assert.equal((await git(cwd, ["push", "-q", "origin", ":other"])).code, 0, "deleting a branch sends nothing");
});

test("our own fault lets git go on; a secret nobody can be asked about doesn't", async () => {
  const cwd = repo();
  write(cwd, "k.ts", `const k = "${KEY}";\n`);
  await git(cwd, ["add", "."]);
  const closed = await git(cwd, ["commit", "-qm", "k"], env({ FEYNEST_PORT_FILE: path.join(root, "none") }));
  assert.equal(closed.code, 1);
  assert.match(closed.out, /open Feynest/);

  const broken = path.join(root, "broken");
  writeGitHooks(broken, { node: process.execPath, script: path.join(root, "missing.mjs"), asNode: false });
  const e = withGitHooks({ ...plain, ...identity }, broken);
  const went = await git(cwd, ["commit", "-qm", "k"], e);
  assert.equal(went.code, 0, went.out);
  assert.match(went.out, /couldn't look for secrets/);
  for (const d of ["hooks", "bin"]) fs.chmodSync(path.join(broken, d), 0o755);

  write(cwd, "k2.ts", `const k = "${OTHER}";\n`);
  await git(cwd, ["add", "."]);
  fs.writeFileSync(path.join(dir, "off"), "");
  assert.equal((await git(cwd, ["commit", "-qm", "off"])).code, 0);
  fs.rmSync(path.join(dir, "off"));
});

test("tools that install hooks see the repository's own folder, and Feynest inside Feynest keeps its hooks", async () => {
  const cwd = repo();
  assert.equal((await git(cwd, ["rev-parse", "--git-path", "hooks"])).out.trim(), ".git/hooks");
  assert.equal((await git(cwd, ["-C", cwd, "config", "core.hooksPath"])).code, 1);
  assert.equal((await git(cwd, ["config", "user.name", "Someone"])).code, 0);
  assert.equal((await git(cwd, ["config", "user.name"])).out.trim(), "Someone");

  const outer = withGitHooks({ GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "a.b", GIT_CONFIG_VALUE_0: "c" }, "/one");
  assert.deepEqual([outer.GIT_CONFIG_COUNT, outer.GIT_CONFIG_KEY_0, outer.GIT_CONFIG_KEY_1], ["2", "a.b", "core.hooksPath"]);
  const inner = withGitHooks(outer, "/two");
  assert.deepEqual([inner.GIT_CONFIG_COUNT, inner.GIT_CONFIG_VALUE_1], ["2", "/two/hooks"]);

  const second = path.join(root, "second");
  writeGitHooks(second, null);
  const both = env();
  const twice = await git(cwd, ["--version"], { ...both, PATH: `${path.join(second, "bin")}:${both.PATH}` });
  assert.match(twice.out, /git version/);
  for (const d of ["hooks", "bin"]) fs.chmodSync(path.join(second, d), 0o755);
});

test("only added lines count, whatever they look like", () => {
  const diff = ["diff --git a/x.ts b/x.ts", "--- a/x.ts", "+++ b/x.ts", "@@ -1 +1,2 @@", `-const a = "${KEY}";`, "+++ b/not-a-file", `+const b = "${OTHER}";`, ""].join("\n");
  const found = secretsInDiff(diff);
  assert.deepEqual(found.map((f) => [f.path, f.line]), [["x.ts", 2]]);
});

test("git settings and attributes can't keep a key out of sight, in a commit or a push", async () => {
  const cwd = repo();
  const quiet = env({ FEYNEST_PORT_FILE: path.join(root, "none") });
  const lines = Array.from({ length: 12 }, (_, i) => `line ${i}`);
  write(cwd, "a.ts", `${lines.join("\n")}\n`);
  write(cwd, "old.ts", `const k = "${OTHER}";\n`);
  write(cwd, "bin.dat", "\0\0binary");
  const off = { ...plain, ...identity };
  await git(cwd, ["add", "."], off);
  await git(cwd, ["commit", "-qm", "start"], off);
  const start = (await git(cwd, ["rev-parse", "HEAD"], off)).out.trim();

  await git(cwd, ["config", "diff.interHunkContext", "10"], off);
  lines[1] = "changed";
  lines[6] = `const k = "${KEY}";`;
  write(cwd, "a.ts", `${lines.join("\n")}\n`);
  await git(cwd, ["add", "."], off);
  const hunks = await git(cwd, ["commit", "-qm", "hunks"], quiet);
  assert.equal(hunks.code, 1, hunks.out);
  assert.match(hunks.out, /a\.ts:7 /);
  await git(cwd, ["reset", "-q", "--hard"], off);

  write(cwd, ".gitattributes", "*.ts -diff\n");
  write(cwd, "my dir/é new.ts", `\nconst k = "${KEY}";\n`);
  await git(cwd, ["add", "."], off);
  const added = await git(cwd, ["commit", "-qm", "added"], quiet);
  assert.equal(added.code, 1, added.out);
  assert.match(added.out, /my dir\/é new\.ts:2 /);
  await git(cwd, ["commit", "-qm", "added"], off);

  const remote = path.join(root, `remote-${n}`);
  execFileSync("git", ["init", "-q", "--bare", remote], { env: off });
  await git(cwd, ["push", "-q", remote, `${start}:refs/heads/main`], off);
  const pushed = await git(cwd, ["push", "-q", remote, "main"], quiet);
  assert.equal(pushed.code, 1, pushed.out);
  assert.match(pushed.out, /my dir\/é new\.ts:2 /);

  // One that was there already isn't what this commit brings; a real binary is left alone, whatever it holds.
  write(cwd, "old.ts", `const k = "${OTHER}";\nmore\n`);
  write(cwd, "bin.dat", `\0\0binary ${KEY}`);
  await git(cwd, ["add", "."], off);
  const fine = await git(cwd, ["commit", "-qm", "fine"], quiet);
  assert.equal(fine.code, 0, fine.out);
  assert.doesNotMatch(fine.out, /couldn't look/);
});

test("a tool that numbers its own git settings from the start keeps them", async () => {
  const cwd = repo();
  const tool = { ...env(), GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.name", GIT_CONFIG_VALUE_0: "Tool" };
  assert.equal((await git(cwd, ["config", "user.name"], tool)).out.trim(), "Tool");
  const again = withGitHooks(tool, dir);
  assert.deepEqual([again.GIT_CONFIG_COUNT, again.GIT_CONFIG_KEY_0, again.GIT_CONFIG_KEY_1], ["2", "user.name", "core.hooksPath"]);
});

test("an edited .env that attributes keep out of the diff is still read as one", async () => {
  const cwd = repo();
  const off = { ...plain, ...identity };
  write(cwd, ".gitattributes", ".env -diff\n*.lock -diff\n");
  write(cwd, ".env", "PORT=1\n");
  await git(cwd, ["add", "."], off);
  await git(cwd, ["commit", "-qm", "start"], off);
  write(cwd, ".env", "PORT=1\nDB_PASSWORD=hunter2!x\n");
  await git(cwd, ["add", "."], off);
  const stopped = await git(cwd, ["commit", "-qm", "edit"], env({ FEYNEST_PORT_FILE: path.join(root, "none") }));
  assert.equal(stopped.code, 1, stopped.out);
  assert.match(stopped.out, /\.env:2 /);
});

for (const attributes of ["", "*.ts -diff\n"]) test(`a key typed while resolving a merge elsewhere is stopped at the push${attributes && ", kept out of the diff or not"}`, async () => {
  const cwd = repo();
  const off = { ...plain, ...identity };
  write(cwd, ".gitattributes", attributes);
  const save = async (text: string, message: string) => {
    write(cwd, "a.ts", text);
    await git(cwd, ["add", "."], off);
    return git(cwd, ["commit", "-qm", message], off);
  };
  await save("one\n", "start");
  await git(cwd, ["checkout", "-qb", "side"], off);
  await save("side\n", "side");
  await git(cwd, ["checkout", "-q", "main"], off);
  await save("main\n", "main");
  assert.notEqual((await git(cwd, ["merge", "-q", "side"], off)).code, 0, "they conflict");
  const quiet = env({ FEYNEST_PORT_FILE: path.join(root, "none") });
  const remote = path.join(root, `remote-${n}`);
  execFileSync("git", ["init", "-q", "--bare", remote], { env: off });
  await save(`const k = "${KEY}";\n`, "merged");
  const pushed = await git(cwd, ["push", "-q", remote, "main"], quiet);
  assert.equal(pushed.code, 1, pushed.out);
  assert.match(pushed.out, /a\.ts:1 /);
  assert.equal((await git(cwd, ["push", "-q", remote, "side"], quiet)).code, 0);
});

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ArtifactService } from "../electron/artifacts";
import { ArtifactTools, type ToolCaller } from "../electron/artifact-tools";
import { listVersions, readManifest } from "../electron/artifact-store";

/**
 * What create_artifact, update_artifact, get_artifact and
 * screenshot_artifact do behind the API server: where an agent's artifact
 * goes, what it may write and copy in, versions, and the capture call.
 */

function setup() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "art-tools-")));
  const project = path.join(root, "proj");
  const worktree = path.join(project, ".worktrees", "feat");
  const other = path.join(root, "other");
  for (const d of [project, worktree, other]) fs.mkdirSync(d, { recursive: true });
  const service = new ArtifactService({
    feynestDir: path.join(root, ".feynest"),
    workdeskIds: () => ["w1", "w2"],
    places: (id) => id !== "w1" ? [] : [
      { path: project, label: "proj" },
      { path: worktree, label: "proj", branch: "feat" },
      { path: other, label: "other" },
    ],
    onChanged: () => {},
    watch: false,
  });
  const captured: Array<{ key: string; theme?: string; width?: number }> = [];
  const thumbs: string[] = [];
  const tools = new ArtifactTools({
    service,
    workdeskFolders: () => [project, worktree, other],
    capture: async (key, opts) => {
      captured.push({ key, theme: opts.theme, width: opts.width });
      return Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    },
    thumbnail: async (key) => {
      thumbs.push(key);
      return true;
    },
  });
  const agent: ToolCaller = { id: "t1", name: "Builder", type: "claude", workdesk: "w1", worktree };
  return { root, project, worktree, other, service, tools, agent, captured, thumbs };
}

test("an agent's artifact goes into the folder it works in, the deepest one that holds it", async (t) => {
  const s = setup();
  t.after(() => s.service.close());
  const made = await s.tools.create(s.agent, { title: "Q4 report", files: [{ path: "index.html", text: "<h1>Q4</h1>" }] });
  assert.equal(made.where, s.worktree);
  assert.equal(path.dirname(made.artifact.dir), path.join(s.worktree, "artifacts"));
  assert.equal(made.version.n, 1);
  assert.equal(made.artifact.manifest.createdBy?.agent, "claude");
  assert.equal(made.artifact.manifest.createdBy?.terminal, "t1");
  assert.deepEqual(s.thumbs, [made.artifact.key]);
});

test("it may name another folder of its workdesk, never one outside it", async (t) => {
  const s = setup();
  t.after(() => s.service.close());
  const there = await s.tools.create(s.agent, { title: "Elsewhere", folder: s.other, files: [{ path: "index.html", text: "x" }] });
  assert.equal(there.where, s.other);
  await assert.rejects(s.tools.create(s.agent, { title: "Out", folder: os.homedir() }), /isn't one of this workdesk's folders/);
  await assert.rejects(s.tools.create(s.agent, { title: "Out", folder: path.join(s.root, "..") }), /isn't one of this workdesk's folders/);
});

test("an agent working outside its folders saves to Not in a folder", async (t) => {
  const s = setup();
  t.after(() => s.service.close());
  const made = await s.tools.create({ ...s.agent, worktree: path.join(s.root, "elsewhere") }, { title: "Loose", files: [{ path: "index.html", text: "x" }] });
  assert.equal(made.where, "Not in a folder");
  assert.equal(made.artifact.place.kind, "none");
  assert.ok(made.artifact.dir.startsWith(s.service.fallbackRoot("w1")));
});

test("files can't leave the artifact, and copies come only from the workdesk's folders or the temp folder", async (t) => {
  const s = setup();
  t.after(() => s.service.close());
  for (const bad of ["../escape.html", "/etc/x", "artifact.json", ".versions/1/index.html", "a/../../b"]) {
    await assert.rejects(s.tools.create(s.agent, { title: "Bad", files: [{ path: bad, text: "x" }] }), /must be a relative path/, bad);
  }
  await assert.rejects(s.tools.create(s.agent, { title: "Two", files: [{ path: "a.txt", text: "x", base64: "eA==" }] }), /exactly one of/);
  // The repo's own package.json: on disk, but in no folder of this workdesk.
  await assert.rejects(
    s.tools.create(s.agent, { title: "Steal", files: [{ path: "media/p.json", copy_from: path.resolve("package.json") }] }),
    /must be a file in one of this workdesk's folders or the temp folder/,
  );
  // A link inside the folder that points out of it is followed, and refused.
  fs.symlinkSync(path.resolve("package.json"), path.join(s.project, "sneaky.json"));
  await assert.rejects(
    s.tools.create(s.agent, { title: "Link", files: [{ path: "media/p.json", copy_from: path.join(s.project, "sneaky.json") }] }),
    /must be a file in one of this workdesk's folders/,
  );
  const photo = path.join(s.project, "photo.jpg");
  fs.writeFileSync(photo, Buffer.alloc(4096, 7));
  const ok = await s.tools.create(s.agent, { title: "Photos", entry: "media/photo.jpg", files: [{ path: "media/photo.jpg", copy_from: photo }] });
  assert.equal(fs.readFileSync(path.join(ok.artifact.dir, "media", "photo.jpg")).length, 4096);
  assert.equal(ok.artifact.manifest.kind, "gallery");
});

test("update writes, removes, retitles and saves a version; unchanged media is hard-linked", async (t) => {
  const s = setup();
  t.after(() => s.service.close());
  const made = await s.tools.create(s.agent, {
    title: "Deck",
    entry: "deck.slides.md",
    files: [
      { path: "deck.slides.md", text: "# One\n---\n# Two" },
      { path: "media/big.bin", base64: Buffer.alloc(8192, 1).toString("base64") },
      { path: "old.txt", text: "bye" },
    ],
  });
  assert.equal(made.artifact.manifest.kind, "slides");
  const done = await s.tools.update(s.agent, {
    artifact: made.artifact.manifest.id,
    files: [{ path: "deck.slides.md", text: "# One\n---\n# Two\n---\n# Three" }],
    remove: ["old.txt"],
    title: "Deck v2",
    note: "third slide",
  });
  assert.equal(done.version?.n, 2);
  assert.equal(done.written, 1);
  assert.equal(done.removed, 1);
  assert.equal((await readManifest(made.artifact.dir))?.title, "Deck v2");
  assert.ok(!fs.existsSync(path.join(made.artifact.dir, "old.txt")));
  const v1 = fs.statSync(path.join(made.artifact.dir, ".versions", "1", "media", "big.bin"));
  const v2 = fs.statSync(path.join(made.artifact.dir, ".versions", "2", "media", "big.bin"));
  assert.equal(v1.ino, v2.ino, "unchanged media shares one inode across versions");
  const versions = await listVersions(made.artifact.dir);
  assert.equal(versions.at(-1)?.note, "third slide");
  assert.equal(versions.at(-1)?.by?.terminal, "t1");
  await assert.rejects(s.tools.update(s.agent, { artifact: made.artifact.manifest.id, remove: ["../x"] }), /remove must be/);
  await assert.rejects(s.tools.update(s.agent, { artifact: "art_nope" }), /No artifact/);
});

test("get lists the workdesk's artifacts and describes one; screenshot renders it", async (t) => {
  const s = setup();
  t.after(() => s.service.close());
  const made = await s.tools.create(s.agent, { title: "Chart", entry: "sales.vl.json", files: [{ path: "sales.vl.json", text: "{}" }] });
  const all = (await s.tools.get(s.agent, {})) as { artifacts: Array<{ id: string; kind: string }> };
  assert.deepEqual(all.artifacts.map((a) => [a.id, a.kind]), [[made.artifact.manifest.id, "chart"]]);
  const one = (await s.tools.get(s.agent, { artifact: path.basename(made.artifact.dir) })) as Record<string, any>;
  assert.equal(one.viewer, "chart");
  assert.equal(one.published, false);
  assert.equal(one.internet, "blocked");
  assert.deepEqual(one.files.map((f: { path: string }) => f.path), ["sales.vl.json"]);
  assert.equal((await s.tools.find(s.agent, "Chart")).key, made.artifact.key);
  await s.tools.create(s.agent, { title: "Chart", folder: s.other, files: [{ path: "index.html", text: "other" }] });
  await assert.rejects(s.tools.find(s.agent, "Chart"), /2 artifacts are called/);
  assert.equal((await s.tools.find(s.agent, made.artifact.key)).key, made.artifact.key);
  const shot = await s.tools.screenshot(s.agent, { artifact: made.artifact.dir, theme: "light", width: 900 });
  assert.equal(shot.png[1], 0x50);
  assert.deepEqual(s.captured, [{ key: made.artifact.key, theme: "light", width: 900 }]);
  // Another workdesk's agent can't see it.
  await assert.rejects(s.tools.get({ ...s.agent, workdesk: "w2" }, { artifact: made.artifact.manifest.id }), /No artifact/);
});

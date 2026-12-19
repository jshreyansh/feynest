import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ARTIFACT_SCHEMA,
  internetAllowed,
  isArtifactManifestPath,
  isSafeRelativePath,
  isWritableArtifactPath,
  kindForEntry,
  parseManifest,
  slugify,
  viewerFor,
} from "../shared/artifacts";
import {
  artifactKey,
  artifactRoots,
  createArtifact,
  fallbackRootFor,
  hasUnsavedChanges,
  listVersions,
  readManifest,
  resolveArtifactFile,
  restoreVersion,
  saveVersion,
  scanArtifacts,
  setAllowInternet,
  writeArtifactFiles,
} from "../electron/artifact-store";

function tmp(): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "artifact-store-")));
}

const good = { schema: ARTIFACT_SCHEMA, id: "art_abc123", title: "Q4 launch report", kind: "report", entry: "index.html", version: 3, size: 10 };

test("a manifest: the known schema and a safe entry, or refused", () => {
  const ok = parseManifest(good);
  assert.equal(ok.ok, true);
  assert.equal(ok.ok && ok.manifest.kind, "report");
  assert.equal(parseManifest({ ...good, schema: "feynest/artifact/v2" }).ok, false);
  assert.equal(parseManifest({ ...good, schema: undefined }).ok, false);
  assert.equal(parseManifest({ ...good, entry: "/etc/passwd" }).ok, false);
  assert.equal(parseManifest({ ...good, entry: "../other/index.html" }).ok, false);
  assert.equal(parseManifest({ ...good, entry: "media/../../x.html" }).ok, false);
  assert.equal(parseManifest({ ...good, entry: "C:/x.html" }).ok, false);
  assert.equal(parseManifest({ ...good, entry: "a\\b.html" }).ok, false);
  assert.equal(parseManifest({ ...good, entry: ".versions/1/index.html" }).ok, false);
  assert.equal(parseManifest({ ...good, entry: "artifact.json" }).ok, false);
  assert.equal(parseManifest({ ...good, id: "../x" }).ok, false);
  assert.equal(parseManifest({ ...good, title: "  " }).ok, false);
  assert.equal(parseManifest([]).ok, false);
  // An unknown kind falls back to what the entry is.
  const k = parseManifest({ ...good, kind: "weird", entry: "deck/slides.md" });
  assert.equal(k.ok && k.manifest.kind, "slides");
});

test("relative paths: spelled safely or refused", () => {
  for (const p of ["index.html", "media/a b.png", "data/x.csv", ".hidden/ok"]) assert.equal(isSafeRelativePath(p), true, p);
  for (const p of ["", "/abs", "../up", "a/../b", "a//b", "./a", "a/.", "a\0b", "a\\b", "D:\\x"]) assert.equal(isSafeRelativePath(p), false, JSON.stringify(p));
  assert.equal(isWritableArtifactPath("media/x.png"), true);
  assert.equal(isWritableArtifactPath(".versions/1/x"), false);
  assert.equal(isWritableArtifactPath("artifact.json"), false);
  assert.equal(isWritableArtifactPath("__feynest/viewer.js"), false);
});

test("viewers and kinds by entry", () => {
  assert.equal(viewerFor("index.html"), "html");
  assert.equal(viewerFor("slides.md"), "slides");
  assert.equal(viewerFor("notes.md"), "markdown");
  assert.equal(viewerFor("chart.json"), "chart");
  assert.equal(viewerFor("signups.vl.json"), "chart");
  assert.equal(viewerFor("flow.mmd"), "mermaid");
  assert.equal(viewerFor("media/lamp.glb"), "model");
  assert.equal(viewerFor("cut.mp4"), "video");
  assert.equal(viewerFor("media"), "gallery");
  assert.equal(kindForEntry("scene.gltf"), "3d");
  assert.equal(slugify("Q4 launch report!"), "q4-launch-report");
  assert.equal(slugify("Café — ünïcode"), "cafe-unicode");
  assert.equal(slugify("***"), "artifact");
  assert.equal(isArtifactManifestPath("/code/app/artifacts/q4/artifact.json"), true);
  assert.equal(isArtifactManifestPath("/code/app/q4/artifact.json"), false);
  assert.equal(internetAllowed({ allowInternet: true }), true);
  assert.equal(internetAllowed({ allowInternet: true, origin: "imported" }), false);
  assert.equal(internetAllowed({}), false);
});

test("confinement: the scheme serves only real files inside the artifact's real folder", async () => {
  const root = tmp();
  const secret = path.join(root, "secret.txt");
  fs.writeFileSync(secret, "do not serve");
  const { dir } = await createArtifact(path.join(root, "artifacts"), {
    title: "Box",
    files: [{ path: "index.html", text: "<h1>hi</h1>" }, { path: "media/a.txt", text: "a" }],
  });
  assert.equal(resolveArtifactFile(dir, "index.html"), path.join(dir, "index.html"));
  assert.equal(resolveArtifactFile(dir, "media/a.txt"), path.join(dir, "media/a.txt"));
  // Spelled to escape.
  assert.equal(resolveArtifactFile(dir, "../../secret.txt"), null);
  assert.equal(resolveArtifactFile(dir, "media/../../secret.txt"), null);
  assert.equal(resolveArtifactFile(dir, secret), null);
  assert.equal(resolveArtifactFile(dir, "/etc/passwd"), null);
  assert.equal(resolveArtifactFile(dir, "media\\..\\..\\secret.txt"), null);
  // Not files.
  assert.equal(resolveArtifactFile(dir, "media"), null);
  assert.equal(resolveArtifactFile(dir, "nope.html"), null);
  // A file link, and a folder link, that lead out.
  fs.symlinkSync(secret, path.join(dir, "media", "link.txt"));
  fs.symlinkSync(root, path.join(dir, "up"));
  assert.equal(resolveArtifactFile(dir, "media/link.txt"), null);
  assert.equal(resolveArtifactFile(dir, "up/secret.txt"), null);
  // A link that stays inside is fine.
  fs.symlinkSync(path.join(dir, "media", "a.txt"), path.join(dir, "inner.txt"));
  assert.equal(resolveArtifactFile(dir, "inner.txt"), path.join(dir, "media/a.txt"));
  // The artifact folder itself reached through a link: confinement is to the real folder.
  const alias = path.join(root, "alias");
  fs.symlinkSync(dir, alias);
  assert.equal(resolveArtifactFile(alias, "index.html"), path.join(dir, "index.html"));
  assert.equal(resolveArtifactFile(alias, "../secret.txt"), null);
});

test("writing refuses paths out of the artifact and never writes through a link", async () => {
  const root = tmp();
  const outside = path.join(root, "outside.txt");
  fs.writeFileSync(outside, "keep");
  const { dir } = await createArtifact(path.join(root, "artifacts"), { title: "W" });
  await assert.rejects(writeArtifactFiles(dir, [{ path: "../x.txt", text: "no" }]));
  await assert.rejects(writeArtifactFiles(dir, [{ path: "/tmp/x.txt", text: "no" }]));
  await assert.rejects(writeArtifactFiles(dir, [{ path: ".versions/1/index.html", text: "no" }]));
  await assert.rejects(writeArtifactFiles(dir, [{ path: "artifact.json", text: "{}" }]));
  fs.symlinkSync(root, path.join(dir, "up"));
  await assert.rejects(writeArtifactFiles(dir, [{ path: "up/outside.txt", text: "no" }]));
  fs.symlinkSync(outside, path.join(dir, "media", "o.txt"));
  await writeArtifactFiles(dir, [{ path: "media/o.txt", text: "inside" }]);
  assert.equal(fs.readFileSync(outside, "utf8"), "keep");
  assert.equal(fs.lstatSync(path.join(dir, "media", "o.txt")).isSymbolicLink(), false);
});

test("versions: unchanged media is hard-linked, changed files are copied, the live folder is never linked", async () => {
  const root = tmp();
  const video = Buffer.alloc(256 * 1024, 7);
  const { dir, manifest, version } = await createArtifact(path.join(root, "artifacts"), {
    title: "Q4 launch report",
    kind: "report",
    by: { agent: "claude", name: "Claude" },
    files: [
      { path: "index.html", text: "<h1>v1</h1>" },
      { path: "media/film.mp4", base64: video.toString("base64") },
      { path: "data/signups.csv", text: "w,n\n1,10\n" },
    ],
  });
  assert.equal(version.n, 1);
  assert.equal(manifest.version, 1);
  assert.ok(manifest.size >= video.length);
  assert.equal(manifest.createdBy?.agent, "claude");
  const v1 = path.join(dir, ".versions", "1");
  assert.equal(fs.readFileSync(path.join(v1, "index.html"), "utf8"), "<h1>v1</h1>");
  assert.notEqual(fs.statSync(path.join(v1, "media/film.mp4")).ino, fs.statSync(path.join(dir, "media/film.mp4")).ino);
  assert.equal(await hasUnsavedChanges(dir), false);

  await writeArtifactFiles(dir, [{ path: "index.html", text: "<h1>v2</h1>" }], ["data/signups.csv"]);
  assert.equal(await hasUnsavedChanges(dir), true);
  const v2info = await saveVersion(dir, { by: { agent: "claude" }, note: "Tightened" });
  assert.equal(v2info.n, 2);
  assert.equal(v2info.changed, 1);
  const v2 = path.join(dir, ".versions", "2");
  const filmV1 = fs.statSync(path.join(v1, "media/film.mp4"));
  const filmV2 = fs.statSync(path.join(v2, "media/film.mp4"));
  assert.equal(filmV1.ino, filmV2.ino, "unchanged media shares one inode across versions");
  assert.ok(filmV2.nlink >= 2);
  assert.notEqual(fs.statSync(path.join(v2, "index.html")).ino, fs.statSync(path.join(v1, "index.html")).ino);
  assert.equal(fs.existsSync(path.join(v2, "data/signups.csv")), false);
  assert.equal(fs.readFileSync(path.join(v2, "artifact.json"), "utf8").includes('"version": 2'), true);

  // Rewriting a file in place (same size, new time, same bytes) is still unchanged.
  fs.writeFileSync(path.join(dir, "media/film.mp4"), video);
  const v3info = await saveVersion(dir, {});
  assert.equal(v3info.changed, 0);
  assert.equal(fs.statSync(path.join(dir, ".versions/3/media/film.mp4")).ino, filmV1.ino);
  // And an in-place edit of the live file can't reach the history.
  fs.writeFileSync(path.join(dir, "media/film.mp4"), Buffer.alloc(video.length, 9));
  assert.equal(fs.readFileSync(path.join(v1, "media/film.mp4"))[0], 7);

  // Restore v1: files come back as copies, and that is a new version.
  const restored = await restoreVersion(dir, 1, { agent: "person" });
  assert.equal(restored.n, 4);
  assert.equal(restored.note, "Restored v1");
  assert.equal(fs.readFileSync(path.join(dir, "index.html"), "utf8"), "<h1>v1</h1>");
  assert.equal(fs.readFileSync(path.join(dir, "data/signups.csv"), "utf8"), "w,n\n1,10\n");
  assert.equal(fs.readFileSync(path.join(dir, "media/film.mp4"))[0], 7);
  assert.notEqual(fs.statSync(path.join(dir, "media/film.mp4")).ino, filmV1.ino);
  const after = await readManifest(dir);
  assert.equal(after?.version, 4);
  assert.equal(after?.id, manifest.id);
  const log = await listVersions(dir);
  assert.deepEqual(log.map((v) => v.n), [1, 2, 3, 4]);
  await assert.rejects(restoreVersion(dir, 99));
});

test("the internet switch is kept in the manifest and survives a restore", async () => {
  const root = tmp();
  const { dir } = await createArtifact(path.join(root, "artifacts"), { title: "Net", files: [{ path: "index.html", text: "x" }] });
  assert.equal((await setAllowInternet(dir, true)).allowInternet, true);
  await restoreVersion(dir, 1);
  assert.equal((await readManifest(dir))?.allowInternet, true);
  assert.equal((await setAllowInternet(dir, false)).allowInternet, undefined);
});

test("discovery: each folder's artifacts/, made by anyone, plus Not in a folder", async () => {
  const root = tmp();
  const a = path.join(root, "app");
  const wt = path.join(root, "app-wt");
  fs.mkdirSync(a);
  fs.mkdirSync(wt);
  const made = await createArtifact(path.join(a, "artifacts"), { title: "Chart", entry: "chart.json", files: [{ path: "chart.json", text: "{}" }] });
  // One written by hand, as another agent or a git pull would.
  const hand = path.join(wt, "artifacts", "by-hand");
  fs.mkdirSync(hand, { recursive: true });
  fs.writeFileSync(path.join(hand, "artifact.json"), JSON.stringify({ ...good, id: "art_hand", title: "By hand" }));
  fs.writeFileSync(path.join(hand, "index.html"), "<p>hi</p>");
  // Not artifacts: no manifest, a bad one, a link out.
  fs.mkdirSync(path.join(a, "artifacts", "empty"));
  fs.mkdirSync(path.join(a, "artifacts", "bad"));
  fs.writeFileSync(path.join(a, "artifacts", "bad", "artifact.json"), JSON.stringify({ ...good, schema: "other" }));
  fs.symlinkSync(hand, path.join(a, "artifacts", "link-out"));
  const fallback = fallbackRootFor(path.join(root, ".feynest"), "desk/1");
  assert.equal(path.basename(fallback), "desk_1");
  await createArtifact(fallback, { title: "Loose" });
  const roots = artifactRoots([{ path: a, label: "app" }, { path: wt, label: "app", branch: "feat/x" }, { path: a, label: "dup" }], fallback);
  assert.equal(roots.length, 3);
  const found = await scanArtifacts(roots);
  assert.deepEqual(found.map((f) => f.manifest.title).sort(), ["By hand", "Chart", "Loose"]);
  const chart = found.find((f) => f.manifest.title === "Chart")!;
  assert.equal(chart.key, artifactKey(made.dir));
  assert.match(chart.key, /^[0-9a-f]{24}$/);
  assert.deepEqual(chart.place, { kind: "folder", folder: a, label: "app" });
  assert.equal(found.find((f) => f.manifest.title === "By hand")!.place.kind, "folder");
  assert.equal(found.find((f) => f.manifest.title === "Loose")!.place.kind, "none");
});

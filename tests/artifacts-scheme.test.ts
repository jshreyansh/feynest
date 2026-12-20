import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ARTIFACT_SCHEMA, artifactPageUrl } from "../shared/artifacts";
import { artifactKey, createArtifact, setAllowInternet } from "../electron/artifact-store";
import { guardArtifactContents } from "../electron/artifact-navigation";
import {
  ArtifactService,
  artifactRequestAllowed,
  handleArtifactRequest,
  offlineCsp,
  parseArtifactUrl,
  workdeskPlaces,
} from "../electron/artifacts";

function tmp(): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "artifact-scheme-")));
}

test("artifact navigation and popups never send scripts to the external browser", () => {
  const key = "a".repeat(24);
  const handlers = new Map<string, (e: { preventDefault(): void }, url: string) => void>();
  let popup: ((details: { url: string }) => { action: string }) | undefined;
  guardArtifactContents({
    isDestroyed: () => false,
    getURL: () => `feynest-artifact://${key}/index.html`,
    on: (name: string, handler: any) => handlers.set(name, handler),
    setWindowOpenHandler: (handler: any) => { popup = handler; },
  } as any);
  for (const name of ["will-navigate", "will-redirect"]) {
    for (const url of ["https://example.com/leak", "http://127.0.0.1/ping", "file:///etc/hosts", `feynest-artifact://${"b".repeat(24)}/index.html`]) {
      let blocked = false;
      handlers.get(name)!({ preventDefault: () => { blocked = true; } }, url);
      assert.equal(blocked, true, `${name}: ${url}`);
      assert.deepEqual(popup!({ url }), { action: "deny" });
    }
    let blocked = false;
    handlers.get(name)!({ preventDefault: () => { blocked = true; } }, `feynest-artifact://${key}/page.html`);
    assert.equal(blocked, false);
  }
});

const headers = (h: Record<string, string> = {}) => ({ get: (n: string) => h[n.toLowerCase()] ?? null });

async function setup() {
  const root = tmp();
  const secret = path.join(root, "secret.txt");
  fs.writeFileSync(secret, "do not serve");
  const viewersDir = path.join(root, "viewers");
  fs.mkdirSync(viewersDir);
  fs.writeFileSync(path.join(viewersDir, "chart.js"), "export {}");
  fs.writeFileSync(path.join(viewersDir, "viewer.css"), "body{}");
  const video = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));
  const { dir, manifest } = await createArtifact(path.join(root, "proj", "artifacts"), {
    title: "Box",
    files: [
      { path: "index.html", text: "<h1>hi</h1>" },
      { path: "media/clip.mp4", base64: video.toString("base64") },
    ],
  });
  const other = await createArtifact(path.join(root, "proj", "artifacts"), { title: "Chart", entry: "chart.json", files: [{ path: "chart.json", text: "{}" }] });
  const entries = new Map([
    [artifactKey(dir), { dir, manifest }],
    [artifactKey(other.dir), { dir: other.dir, manifest: other.manifest }],
  ]);
  const deps = { lookup: (k: string) => entries.get(k) ?? null, viewersDir };
  return { root, dir, key: artifactKey(dir), otherKey: artifactKey(other.dir), deps, video, secret, entries };
}

test("the scheme serves the artifact's own files, offline by its CSP", async () => {
  const { key, deps } = await setup();
  const res = await handleArtifactRequest({ url: `feynest-artifact://${key}/index.html`, headers: headers() }, deps);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/html; charset=utf-8");
  assert.equal(await res.text(), "<h1>hi</h1>");
  assert.equal(res.headers.get("content-security-policy"), offlineCsp(key));
  assert.match(offlineCsp(key), /connect-src 'self' feynest-artifact:\/\/[0-9a-f]+ data: blob:;/);
  // `/` is the entry.
  const rootRes = await handleArtifactRequest({ url: `feynest-artifact://${key}/`, headers: headers() }, deps);
  assert.equal(await rootRes.text(), "<h1>hi</h1>");
});

test("the scheme honours Range, so video seeks", async () => {
  const { key, deps, video } = await setup();
  const url = `feynest-artifact://${key}/media/clip.mp4`;
  const part = await handleArtifactRequest({ url, headers: headers({ range: "bytes=100-199" }) }, deps);
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), "bytes 100-199/1000");
  assert.equal(part.headers.get("content-type"), "video/mp4");
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), video.subarray(100, 200));
  const open = await handleArtifactRequest({ url, headers: headers({ range: "bytes=900-" }) }, deps);
  assert.equal(open.headers.get("content-range"), "bytes 900-999/1000");
  assert.equal((await open.arrayBuffer()).byteLength, 100);
  const suffix = await handleArtifactRequest({ url, headers: headers({ range: "bytes=-10" }) }, deps);
  assert.equal(suffix.headers.get("content-range"), "bytes 990-999/1000");
  const bad = await handleArtifactRequest({ url, headers: headers({ range: "bytes=5000-" }) }, deps);
  assert.equal(bad.status, 416);
  const whole = await handleArtifactRequest({ url, headers: headers() }, deps);
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get("content-length"), "1000");
});

test("the scheme refuses `..`, absolute, encoded and symlink escapes, and unknown artifacts", async () => {
  const { key, dir, deps, secret, root } = await setup();
  fs.symlinkSync(secret, path.join(dir, "media", "link.txt"));
  fs.symlinkSync(root, path.join(dir, "up"));
  const refused = [
    `feynest-artifact://${key}/../secret.txt`,
    `feynest-artifact://${key}/media/%2e%2e/%2e%2e/secret.txt`,
    `feynest-artifact://${key}/%2e%2e%2f%2e%2e%2fsecret.txt`,
    `feynest-artifact://${key}/${encodeURIComponent(secret)}`,
    `feynest-artifact://${key}//etc/passwd`,
    `feynest-artifact://${key}/media%5c..%5c..%5csecret.txt`,
    `feynest-artifact://${key}/media/link.txt`,
    `feynest-artifact://${key}/up/secret.txt`,
    `feynest-artifact://${key}/media`,
    `feynest-artifact://${key}/__feynest/viewers/../../secret.txt`,
    `feynest-artifact://${key}/__feynest/%2e%2e/secret.txt`,
    `feynest-artifact://${"0".repeat(24)}/index.html`,
    `feynest-artifact://not-a-key/index.html`,
  ];
  for (const url of refused) {
    const res = await handleArtifactRequest({ url, headers: headers() }, deps);
    assert.ok(res.status >= 400, `${url} → ${res.status}`);
    assert.doesNotMatch(await res.text(), /do not serve/);
  }
});

test("the scheme serves the viewers and a shell for entries they show", async () => {
  const { otherKey, deps, entries } = await setup();
  const js = await handleArtifactRequest({ url: `feynest-artifact://${otherKey}/__feynest/viewers/chart.js`, headers: headers() }, deps);
  assert.equal(js.status, 200);
  assert.equal(js.headers.get("content-type"), "text/javascript; charset=utf-8");
  const manifest = entries.get(otherKey)!.manifest;
  const url = artifactPageUrl(otherKey, manifest, { theme: "light", version: 1 });
  assert.equal(url, `feynest-artifact://${otherKey}/__feynest/view.html?theme=light&v=1`);
  const shell = await handleArtifactRequest({ url, headers: headers() }, deps);
  const html = await shell.text();
  assert.match(html, /<script type="module" src="\/__feynest\/viewers\/chart\.js">/);
  assert.match(html, /"root":"\.versions\/1\/"/);
  assert.match(html, /data-theme="light"/);
  assert.doesNotMatch(html, /<script>(?!<)/);
  // The app window's own session gets the thumbnail and nothing else.
  const page = await handleArtifactRequest({ url: `feynest-artifact://${otherKey}/chart.json`, headers: headers() }, deps, { onlyThumbnail: true });
  assert.equal(page.status, 404);
});

test("Allow internet drops the CSP; an imported artifact can't turn it on", async () => {
  const { key, dir, deps, entries } = await setup();
  entries.get(key)!.manifest = await setAllowInternet(dir, true);
  const res = await handleArtifactRequest({ url: `feynest-artifact://${key}/index.html`, headers: headers() }, deps);
  assert.equal(res.headers.get("content-security-policy"), null);
  entries.get(key)!.manifest = { ...entries.get(key)!.manifest, origin: "imported" };
  const imported = await handleArtifactRequest({ url: `feynest-artifact://${key}/index.html`, headers: headers() }, deps);
  assert.ok(imported.headers.get("content-security-policy"));
});

test("a page reaches only its own artifact; the internet only with the switch on; never the disk", () => {
  const key = "a".repeat(24);
  const other = "b".repeat(24);
  const own = `feynest-artifact://${key}/media/x.png`;
  assert.equal(artifactRequestAllowed(own, key, false), true);
  assert.equal(artifactRequestAllowed("data:image/png;base64,AAAA", key, false), true);
  assert.equal(artifactRequestAllowed("blob:feynest-artifact://x/123", key, false), true);
  // Another artifact's files.
  assert.equal(artifactRequestAllowed(`feynest-artifact://${other}/index.html`, key, true), false);
  // The disk, and the app's own schemes.
  for (const url of ["file:///etc/passwd", "file:///Users/me/.ssh/id_rsa", "tc-attachment://file/1", "chrome://settings", "javascript:alert(1)", "ftp://x"]) {
    assert.equal(artifactRequestAllowed(url, key, true), false, url);
  }
  // The internet.
  for (const url of ["https://example.com/", "http://127.0.0.1:3000/api", "wss://socket.example.com"]) {
    assert.equal(artifactRequestAllowed(url, key, false), false, url);
    assert.equal(artifactRequestAllowed(url, key, true), true, url);
    assert.equal(artifactRequestAllowed(url, null, true), false, url);
  }
  assert.equal(artifactRequestAllowed("not a url", key, true), false);
  assert.deepEqual(parseArtifactUrl(`feynest-artifact://${key}/a%20b.png?x=1`)?.rel, "a b.png");
  assert.equal(parseArtifactUrl("https://example.com/"), null);
});

test("each workdesk's folders and worktrees come from the saved state", () => {
  const places = workdeskPlaces({
    workspace: {
      canvases: [
        {
          id: "w1",
          scene: {
            projects: [
              {
                name: "app",
                path: "/code/app",
                worktrees: [
                  { name: "main", path: "/code/app", isPrimary: true },
                  { name: "feat/x", path: "/code/app-x" },
                ],
              },
            ],
          },
        },
        { id: "w2", scene: { projects: [] } },
      ],
    },
  });
  assert.deepEqual(places.get("w1"), [
    { path: "/code/app", label: "app" },
    { path: "/code/app-x", label: "app", branch: "feat/x" },
  ]);
  assert.deepEqual(places.get("w2"), []);
});

test("the watcher finds an artifact made outside Feynest, sees it change and sees it go", async () => {
  const root = tmp();
  const folder = path.join(root, "proj");
  fs.mkdirSync(folder);
  const changes: Array<{ workdeskId: string | null; keys: string[] }> = [];
  const service = new ArtifactService({
    feynestDir: path.join(root, ".feynest"),
    workdeskIds: () => ["w1"],
    places: () => [{ path: folder, label: "proj" }],
    onChanged: (c) => changes.push(c),
    debounceMs: 50,
  });
  const waitFor = async (what: string, ok: () => boolean) => {
    const until = Date.now() + 8000;
    while (!ok()) {
      if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  try {
    assert.deepEqual(await service.list("w1"), []);
    // macOS starts a folder's event stream a moment after the watch is made.
    await new Promise((r) => setTimeout(r, 500));
    // As another agent would: no artifacts/ folder yet, then one by hand.
    const dir = path.join(folder, "artifacts", "by-hand");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "index.html"), "<p>1</p>");
    fs.writeFileSync(path.join(dir, "artifact.json"), JSON.stringify({ schema: ARTIFACT_SCHEMA, id: "art_hand", title: "By hand", kind: "page", entry: "index.html", version: 0, size: 0 }));
    const key = artifactKey(fs.realpathSync(dir));
    await waitFor("the new artifact", () => changes.some((c) => c.keys.includes(key)));
    const found = service.summary(key)!;
    assert.equal(found.manifest.title, "By hand");
    assert.equal(found.unsaved, true);
    assert.deepEqual(found.place, { kind: "folder", folder, label: "proj" });
    assert.equal(service.lookup(key)?.dir, fs.realpathSync(dir));
    // An edit in place: the tile reloads on it.
    const n = changes.length;
    const stamp = (service as unknown as { entries: Map<string, { stamp: string }> }).entries.get(key)!.stamp;
    await new Promise((r) => setTimeout(r, 30));
    fs.writeFileSync(path.join(dir, "index.html"), "<p>2, longer</p>");
    await waitFor("the edit", () => changes.length > n && changes.slice(n).some((c) => c.keys.includes(key)));
    assert.notEqual((service as unknown as { entries: Map<string, { stamp: string }> }).entries.get(key)!.stamp, stamp);
    // And removed.
    fs.rmSync(dir, { recursive: true });
    await waitFor("the removal", () => service.summary(key) === null);
    // A tile naming a manifest outside every workdesk's roots gets nothing.
    const stray = await createArtifact(path.join(root, "elsewhere", "artifacts"), { title: "Stray" });
    assert.equal(await service.inspect(path.join(stray.dir, "artifact.json")), null);
    const loose = await createArtifact(service.fallbackRoot("w1"), { title: "Loose" });
    assert.equal((await service.inspect(path.join(loose.dir, "artifact.json")))?.place.kind, "none");
  } finally {
    service.close();
  }
});

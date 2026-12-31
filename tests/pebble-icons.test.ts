import test from "node:test";
import assert from "node:assert/strict";
import { PEBBLE_ART, PEBBLE_DEFS, type PebbleName } from "../src/icons/pebbles/pebbleArt";
import { finderIconName } from "../src/icons/pebbles/finderIcon";
import { isNews } from "../src/icons/pebbles/news";

const names = Object.keys(PEBBLE_ART) as PebbleName[];

test("every gradient or clip an icon paints with is defined once in the shared defs", () => {
  const defined = new Set([...PEBBLE_DEFS.matchAll(/id="([\w-]+)"/g)].map((m) => m[1]));
  for (const name of names) {
    for (const [, id] of PEBBLE_ART[name].matchAll(/url\(#([\w-]+)\)/g)) {
      assert.ok(defined.has(id), `${name} uses #${id}, which isn't in PEBBLE_DEFS`);
      assert.ok(id.startsWith("pb-"), `${name} uses #${id} without the pb- prefix`);
    }
  }
});

test("icon class names are all pb- prefixed, so the app's CSS can't reach into them", () => {
  for (const name of names) {
    for (const [, list] of PEBBLE_ART[name].matchAll(/class="([^"]*)"/g)) {
      for (const cls of list.split(/\s+/)) assert.ok(cls.startsWith("pb-"), `${name} has class ${cls}`);
    }
  }
});

test("every board tool on the rail, and every shape form, has a tool icon", () => {
  for (const tool of ["select", "hand", "text", "sticky", "section", "arrow", "pen", "file", "rect", "ellipse", "diamond"]) {
    assert.ok(`tl_${tool}` in PEBBLE_ART, `no icon for tool ${tool}`);
  }
  assert.ok("away" in PEBBLE_ART, "leaving-desk rail icon must be a PebbleIcon");
});

test("a file's Finder icon follows its kind, folders open or closed", () => {
  assert.equal(finderIconName("src", true), "fi_folder");
  assert.equal(finderIconName("src", true, true), "fi_folder_open");
  assert.equal(finderIconName("App.tsx", false), "fi_code");
  assert.equal(finderIconName("package.json", false), "fi_json");
  assert.equal(finderIconName(".env", false), "fi_json");
  assert.equal(finderIconName("README.MD", false), "fi_md");
  assert.equal(finderIconName("icon.PNG", false), "fi_image");
  assert.equal(finderIconName("privacy.pdf", false), "fi_pdf");
  assert.equal(finderIconName("demo.mov", false), "fi_video");
  assert.equal(finderIconName("chime.m4a", false), "fi_audio");
  assert.equal(finderIconName("build.tar.gz", false), "fi_archive");
  assert.equal(finderIconName("LICENSE", false), "fi_file");
  assert.equal(finderIconName("notes.", false), "fi_file");
  assert.equal(finderIconName("data.unknownext", false), "fi_file");
});

test("an icon nods only for news: something turning on or a count going up", () => {
  assert.equal(isNews(0, 1), true);
  assert.equal(isNews(2, 5), true);
  assert.equal(isNews(null, 3), true);
  assert.equal(isNews(false, true), true);
  assert.equal(isNews(5, 2), false, "a count going down isn't news");
  assert.equal(isNews(3, 0), false, "news clearing isn't news");
  assert.equal(isNews(4, 4), false);
  assert.equal(isNews(true, false), false);
});

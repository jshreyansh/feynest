import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  compactTitlePart,
  formatWindowTitle,
  getWorkspaceBaseName,
  pathBaseName,
  urlHostLabel,
} from "../src/titleModel";

describe("window title formatting", () => {
  it("shows active workdesk and view without Untitled or auto-save asterisk", () => {
    assert.equal(
      formatWindowTitle({
        workdeskName: "Feynest Launch",
        workspacePath: null,
        dirty: true,
        viewLabel: "Canvas",
      }),
      "Feynest Launch · Canvas — Feynest",
    );
  });

  it("includes open view detail for Grid tabs and Canvas panes", () => {
    assert.equal(
      formatWindowTitle({
        workdeskName: "Product",
        workspacePath: null,
        dirty: true,
        viewLabel: "Grid",
        detailLabel: "Tasks",
      }),
      "Product · Grid · Tasks — Feynest",
    );

    assert.equal(
      formatWindowTitle({
        workdeskName: "Product",
        workspacePath: null,
        dirty: false,
        viewLabel: "Canvas",
        detailLabel: "Memory",
      }),
      "Product · Canvas · Memory — Feynest",
    );
  });

  it("shows Manager when full-screen manager chat is active", () => {
    assert.equal(
      formatWindowTitle({
        workdeskName: "Tacit",
        workspacePath: null,
        dirty: true,
        viewLabel: "Manager",
      }),
      "Tacit · Manager — Feynest",
    );
  });

  it("falls back to Default (never Untitled) when no workdesk or file path is set", () => {
    assert.equal(
      formatWindowTitle({
        workdeskName: null,
        workspacePath: null,
        dirty: true,
        viewLabel: "Grid",
      }),
      "Default · Grid — Feynest",
    );
  });

  it("uses explicit saved file name when workdesk is Default and shows asterisk only when file is dirty", () => {
    assert.equal(
      formatWindowTitle({
        workdeskName: "Default",
        workspacePath: "/Users/me/Q1-Launch.feynest",
        dirty: true,
        viewLabel: "Canvas",
      }),
      "* Q1-Launch · Canvas — Feynest",
    );

    assert.equal(
      formatWindowTitle({
        workdeskName: "Default",
        workspacePath: "/Users/me/Q1-Launch.feynest",
        dirty: false,
        viewLabel: "Canvas",
      }),
      "Q1-Launch · Canvas — Feynest",
    );
  });

  it("deduplicates identical segments and truncates long details cleanly", () => {
    assert.equal(
      formatWindowTitle({
        workdeskName: "Grid",
        workspacePath: null,
        dirty: false,
        viewLabel: "Grid",
      }),
      "Grid — Feynest",
    );

    const longTitle = formatWindowTitle({
      workdeskName: "Launch",
      workspacePath: null,
      dirty: false,
      viewLabel: "Grid",
      detailLabel: "A very long browser tab title that keeps going well past forty two characters",
    });
    assert.ok(longTitle.endsWith("… — Feynest"));
    assert.equal(compactTitlePart("  hello\n   world  "), "hello world");
    assert.equal(getWorkspaceBaseName("/tmp/MyDesk.feynest"), "MyDesk");
    assert.equal(pathBaseName("/Users/openclaw/tacit/src/App.tsx"), "App.tsx");
    assert.equal(urlHostLabel("https://www.github.com/feynest/tacit"), "github.com");
  });
});

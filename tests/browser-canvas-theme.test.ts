import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  BROWSER_CANVAS_DARK,
  BROWSER_CANVAS_LIGHT,
  browserCanvasColor,
  isBrowserCanvasScheme,
  parseColorSchemeValue,
  resolvePageColorScheme,
} from "../shared/browser-canvas-theme";

describe("browser-canvas-theme", () => {
  it("defaults to light when neither CSS nor meta declares a color-scheme", () => {
    assert.equal(resolvePageColorScheme({ rootColorScheme: "normal", metaColorScheme: null, prefersDark: true }), "light");
    assert.equal(resolvePageColorScheme({ rootColorScheme: "normal", metaColorScheme: null, prefersDark: false }), "light");
    assert.equal(resolvePageColorScheme({ prefersDark: true }), "light");
  });

  it("respects explicit single-scheme CSS and meta declarations", () => {
    assert.equal(resolvePageColorScheme({ rootColorScheme: "dark", prefersDark: false }), "dark");
    assert.equal(resolvePageColorScheme({ rootColorScheme: "only dark", prefersDark: false }), "dark");
    assert.equal(resolvePageColorScheme({ rootColorScheme: "light", prefersDark: true }), "light");
    assert.equal(resolvePageColorScheme({ rootColorScheme: "only light", prefersDark: true }), "light");
    assert.equal(resolvePageColorScheme({ rootColorScheme: "normal", metaColorScheme: "dark", prefersDark: false }), "dark");
    assert.equal(resolvePageColorScheme({ rootColorScheme: "normal", metaColorScheme: "light", prefersDark: true }), "light");
  });

  it("follows prefersDark when light and dark are both supported", () => {
    assert.equal(resolvePageColorScheme({ rootColorScheme: "light dark", prefersDark: true }), "dark");
    assert.equal(resolvePageColorScheme({ rootColorScheme: "light dark", prefersDark: false }), "light");
    assert.equal(resolvePageColorScheme({ rootColorScheme: "dark light", prefersDark: true }), "dark");
    assert.equal(resolvePageColorScheme({ rootColorScheme: "normal", metaColorScheme: "light dark", prefersDark: true }), "dark");
    assert.equal(resolvePageColorScheme({ rootColorScheme: "normal", metaColorScheme: "light dark", prefersDark: false }), "light");
  });

  it("gives CSS :root color-scheme precedence over meta color-scheme", () => {
    assert.equal(resolvePageColorScheme({ rootColorScheme: "light", metaColorScheme: "dark", prefersDark: true }), "light");
    assert.equal(resolvePageColorScheme({ rootColorScheme: "dark", metaColorScheme: "light", prefersDark: false }), "dark");
  });

  it("ignores normal, empty, and unrecognized tokens cleanly", () => {
    assert.equal(parseColorSchemeValue("", true), null);
    assert.equal(parseColorSchemeValue("   ", true), null);
    assert.equal(parseColorSchemeValue("normal", true), null);
    assert.equal(parseColorSchemeValue("only", true), null);
    assert.equal(parseColorSchemeValue("unsupported", true), null);
  });

  it("maps schemes to Chromium's exact opaque Canvas colors", () => {
    assert.equal(browserCanvasColor("light"), BROWSER_CANVAS_LIGHT);
    assert.equal(browserCanvasColor(undefined), BROWSER_CANVAS_LIGHT);
    assert.equal(browserCanvasColor("dark"), BROWSER_CANVAS_DARK);
    assert.equal(isBrowserCanvasScheme("light"), true);
    assert.equal(isBrowserCanvasScheme("dark"), true);
    assert.equal(isBrowserCanvasScheme("auto"), false);
    assert.equal(isBrowserCanvasScheme(null), false);
  });
});

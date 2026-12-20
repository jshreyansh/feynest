import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const pkgSize = require("../scripts/check-package-size.cjs");

const ROOT = path.resolve(import.meta.dirname, "..");

test("package.json production dependencies exclude Vite-bundled UI and dead packages", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const prodDeps = Object.keys(pkg.dependencies ?? {});
  const leaked = prodDeps.filter((name) => pkgSize.BANNED_PACKAGES.has(name));
  assert.deepEqual(leaked, [], `Banned packages found in production dependencies: ${leaked.join(", ")}`);
  for (const required of ["@anthropic-ai/sdk", "adm-zip", "electron-updater", "node-pty", "ws"]) {
    assert.ok(prodDeps.includes(required), `Missing required runtime dependency: ${required}`);
  }
});

test("validateAsarPackages catches banned leaks, missing startup externals, and budget bloat", () => {
  const cleanSummary = {
    nodeModulesBytes: 6 * 1024 * 1024,
    nodeModules: [
      { name: "@anthropic-ai/sdk", bytes: 2.5 * 1024 * 1024 },
      { name: "node-pty", bytes: 2.4 * 1024 * 1024 },
      { name: "adm-zip", bytes: 200 * 1024 },
      { name: "ws", bytes: 150 * 1024 },
      { name: "electron-updater", bytes: 400 * 1024 },
    ],
  };
  const required = ["@anthropic-ai/sdk", "adm-zip", "node-pty", "ws"];

  assert.deepEqual(
    pkgSize.validateAsarPackages({ summary: cleanSummary, requiredExternals: required }),
    [],
  );

  // Catches startup crash when a required external (e.g. @anthropic-ai/sdk) is missing.
  const missingSdk = pkgSize.validateAsarPackages({
    summary: {
      nodeModulesBytes: 3 * 1024 * 1024,
      nodeModules: cleanSummary.nodeModules.filter((p) => p.name !== "@anthropic-ai/sdk"),
    },
    requiredExternals: required,
  });
  assert.equal(missingSdk.length, 1);
  assert.match(missingSdk[0], /@anthropic-ai\/sdk/);

  // Catches banned UI/dev packages leaking into app.asar.
  const withLeak = pkgSize.validateAsarPackages({
    summary: {
      nodeModulesBytes: 120 * 1024 * 1024,
      nodeModules: [...cleanSummary.nodeModules, { name: "monaco-editor", bytes: 98 * 1024 * 1024 }],
    },
    requiredExternals: required,
  });
  assert.ok(withLeak.some((e: string) => e.includes("monaco-editor")));
  assert.ok(withLeak.some((e: string) => e.includes("limit")));
});

test("extractExternalPackages parses ESM and CJS imports while ignoring Node builtins", () => {
  const sample = `
    import fs from "node:fs";
    import path from "path";
    import { app } from "electron";
    import Anthropic from "@anthropic-ai/sdk";
    import AdmZip from "adm-zip";
    const pty = require("node-pty");
    const ws = require("ws/lib/websocket");
    import local from "./local.js";
  `;
  assert.deepEqual(pkgSize.extractExternalPackages(sample), [
    "@anthropic-ai/sdk",
    "adm-zip",
    "node-pty",
    "ws",
  ]);
});

test("findViteOptionalPeerDepThrows catches Vite top-level optional-peer-dep throws (e.g. bundled ws)", () => {
  const tmpDir = fs.mkdtempSync(path.join(ROOT, ".tmp-pkg-check-"));
  try {
    fs.writeFileSync(
      path.join(tmpDir, "main.js"),
      'const x = {};\nthrow new Error(`Could not resolve "bufferutil" imported by "ws". Is it installed?`);\n',
    );
    const hits = pkgSize.findViteOptionalPeerDepThrows(tmpDir);
    assert.equal(hits.length, 1);
    assert.match(hits[0], /bufferutil.*ws/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

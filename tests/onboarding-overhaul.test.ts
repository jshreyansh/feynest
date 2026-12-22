import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ensureStarterFolder,
  inspectOnboardingFolder,
  trustOnboardingFolder,
} from "../electron/onboarding-starter";
import { isAppLocationSafeForCliRegistration } from "../electron/cli-integration";
import { starterPromptsForKind } from "../src/stores/onboardingStore";

function mkTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "feynest-onboarding-test-"));
}

describe("Onboarding overhaul (Blueprint v10)", () => {
  it("creates ~/Feynest Starter idempotently without overwriting user edits", () => {
    const fakeHome = mkTempDir();
    try {
      const first = ensureStarterFolder(fakeHome);
      assert.equal(first.created, true);
      assert.equal(first.name, "Feynest Starter");
      assert.ok(fs.existsSync(path.join(first.path, "README.md")));
      assert.ok(fs.existsSync(path.join(first.path, "product-brief.md")));
      assert.ok(fs.existsSync(path.join(first.path, "notes.md")));
      assert.ok(fs.existsSync(path.join(first.path, "demo.ts")));

      const notesPath = path.join(first.path, "notes.md");
      fs.writeFileSync(notesPath, "# My custom notes\n", "utf8");

      const second = ensureStarterFolder(fakeHome);
      assert.equal(second.created, false);
      assert.equal(fs.readFileSync(notesPath, "utf8"), "# My custom notes\n");
    } finally {
      fs.rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  it("classifies starter, code, and general Mac folders accurately", () => {
    const fakeHome = mkTempDir();
    try {
      const starter = ensureStarterFolder(fakeHome);
      assert.equal(inspectOnboardingFolder(starter.path, fakeHome).kind, "starter");

      const codeDir = path.join(fakeHome, "my-app");
      fs.mkdirSync(codeDir, { recursive: true });
      fs.writeFileSync(path.join(codeDir, "package.json"), '{"name":"my-app"}', "utf8");
      const codeInfo = inspectOnboardingFolder(codeDir, fakeHome);
      assert.equal(codeInfo.kind, "code");
      assert.equal(codeInfo.hasPackageJson, true);

      const generalDir = path.join(fakeHome, "Design Docs");
      fs.mkdirSync(generalDir, { recursive: true });
      fs.writeFileSync(path.join(generalDir, "brief.md"), "# Hello", "utf8");
      assert.equal(inspectOnboardingFolder(generalDir, fakeHome).kind, "general");
    } finally {
      fs.rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  it("pre-trusts a chosen folder for Claude and Codex while preserving explicit denials", () => {
    const fakeHome = mkTempDir();
    const projectDir = path.join(fakeHome, "sample-project");
    fs.mkdirSync(projectDir, { recursive: true });
    try {
      const first = trustOnboardingFolder({
        folder: projectDir,
        agents: ["claude", "codex"],
        home: fakeHome,
      });
      assert.deepEqual(
        first.map((r) => [r.agent, r.status]),
        [
          ["claude", "trusted"],
          ["codex", "trusted"],
        ],
      );

      // Second run reports already trusted
      const second = trustOnboardingFolder({
        folder: projectDir,
        agents: ["claude", "codex"],
        home: fakeHome,
      });
      assert.deepEqual(
        second.map((r) => [r.agent, r.status]),
        [
          ["claude", "already"],
          ["codex", "already"],
        ],
      );

      // Explicit Claude denial is never overwritten
      const deniedDir = path.join(fakeHome, "denied-project");
      fs.mkdirSync(deniedDir, { recursive: true });
      const claudeFile = path.join(fakeHome, ".claude.json");
      const parsed = JSON.parse(fs.readFileSync(claudeFile, "utf8")) as {
        projects: Record<string, Record<string, unknown>>;
      };
      parsed.projects[path.resolve(deniedDir)] = { hasTrustDialogAccepted: false };
      fs.writeFileSync(claudeFile, JSON.stringify(parsed, null, 2), "utf8");

      const deniedRes = trustOnboardingFolder({
        folder: deniedDir,
        agents: ["claude"],
        home: fakeHome,
      });
      assert.equal(deniedRes[0]?.status, "left_alone");
    } finally {
      fs.rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  it("blocks CLI auto-registration from mounted DMG or macOS AppTranslocation paths", () => {
    assert.equal(
      isAppLocationSafeForCliRegistration({
        platform: "darwin",
        isPackaged: true,
        exePath: "/Volumes/Feynest/Feynest.app/Contents/MacOS/Feynest",
        isInApplicationsFolder: false,
      }),
      false,
    );
    assert.equal(
      isAppLocationSafeForCliRegistration({
        platform: "darwin",
        isPackaged: true,
        exePath: "/private/var/folders/xx/AppTranslocation/ABC/d/Feynest.app/Contents/MacOS/Feynest",
        isInApplicationsFolder: false,
      }),
      false,
    );
    assert.equal(
      isAppLocationSafeForCliRegistration({
        platform: "darwin",
        isPackaged: true,
        exePath: "/Applications/Feynest.app/Contents/MacOS/Feynest",
        isInApplicationsFolder: true,
      }),
      true,
    );
    assert.equal(
      isAppLocationSafeForCliRegistration({
        platform: "darwin",
        isPackaged: false,
        exePath: "/Users/dev/tacit/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron",
      }),
      true,
    );
  });

  it("returns 3 tailored Magic First Prompts per folder kind", () => {
    assert.equal(starterPromptsForKind("starter", "Feynest Starter").length, 3);
    assert.equal(starterPromptsForKind("code", "acme-app").length, 3);
    assert.equal(starterPromptsForKind("general", "Notes").length, 3);
    assert.ok(starterPromptsForKind("code", "acme-app")[0].includes("acme-app"));
    assert.ok(starterPromptsForKind("starter", "Feynest Starter")[0].includes("product-brief.md"));
  });
});

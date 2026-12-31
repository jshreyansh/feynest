import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { buildMacInstallScript } from "../electron/mac-updater-script";

function createFakeBundle(bundlePath: string, version: string): void {
  const macosDir = path.join(bundlePath, "Contents", "MacOS");
  fs.mkdirSync(macosDir, { recursive: true });
  fs.writeFileSync(path.join(macosDir, "Feynest"), `#!/bin/sh\necho ${version}\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bundlePath, "Contents", "Info.plist"), `<string>${version}</string>\n`);
  // The installer refuses a bundle whose signature doesn't hold, so sign it (ad hoc).
  if (process.platform === "darwin") {
    fs.writeFileSync(
      path.join(bundlePath, "Contents", "Info.plist"),
      `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>Feynest</string><key>CFBundleIdentifier</key><string>test.feynest</string><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>`,
    );
    fs.mkdirSync(path.join(bundlePath, "Contents", "Resources"), { recursive: true });
    fs.writeFileSync(path.join(bundlePath, "Contents", "Resources", "model.bin"), "model");
    execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", bundlePath], { stdio: "ignore" });
  }
}

/** There's no codesign off macOS; the swap itself is still worth testing there. */
const codesignPath = process.platform === "darwin" ? undefined : "true";

function readFakeVersion(bundlePath: string): string {
  const plist = fs.readFileSync(path.join(bundlePath, "Contents", "Info.plist"), "utf8");
  return plist.match(/<string>\d[\d.]*<\/string>/)?.[0] ?? "";
}

function runBashScript(scriptPath: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn("bash", [scriptPath], { stdio: "ignore" });
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? -1));
  });
}

function scratch(): { dir: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-mac-install-"));
  return { dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test("install script swaps the app bundle cleanly once the target pid exits", async () => {
  if (process.platform === "win32") return;
  const { dir, cleanup } = scratch();
  try {
    const appsDir = path.join(dir, "Applications");
    const userData = path.join(dir, "Application Support", "feynest");
    const currentApp = path.join(appsDir, "Feynest.app");
    const stagingDir = path.join(userData, "pending-update");
    const newApp = path.join(stagingDir, "extracted", "Feynest.app");
    const logPath = path.join(userData, "updater.log");

    createFakeBundle(currentApp, "0.55.0");
    createFakeBundle(newApp, "0.55.1");

    // Spawn a short-lived dummy process for the installer to wait on.
    const waiter = spawn(process.execPath, ["-e", "setTimeout(() => {}, 250)"], { stdio: "ignore" });
    const scriptPath = path.join(stagingDir, "install.sh");
    fs.writeFileSync(
      scriptPath,
      buildMacInstallScript({
        pid: waiter.pid!,
        currentAppPath: currentApp,
        newAppPath: newApp,
        stagingDir,
        logPath,
        codesignPath,
        relaunch: false,
        waitTimeoutSeconds: 10,
      }),
      { mode: 0o755 },
    );

    const code = await runBashScript(scriptPath);
    assert.equal(code, 0);
    assert.equal(readFakeVersion(currentApp), "<string>0.55.1</string>");
    assert.equal(fs.existsSync(stagingDir), false);
    assert.equal(fs.existsSync(`${stagingDir}.lock`), false);
    assert.deepEqual(
      fs.readdirSync(appsDir).filter((entry) => entry.includes(".backup")),
      [],
    );
    const log = fs.readFileSync(logPath, "utf8");
    assert.match(log, /\[install\] installed successfully/);
  } finally {
    cleanup();
  }
});

test("two concurrent install scripts do not race or corrupt the .app bundle", async () => {
  if (process.platform === "win32") return;
  const { dir, cleanup } = scratch();
  try {
    const appsDir = path.join(dir, "Applications");
    const userData = path.join(dir, "Application Support", "feynest");
    const currentApp = path.join(appsDir, "Feynest.app");
    const stagingDir = path.join(userData, "pending-update");
    const newApp = path.join(stagingDir, "extracted", "Feynest.app");
    const logPath = path.join(userData, "updater.log");

    createFakeBundle(currentApp, "0.55.0");
    createFakeBundle(newApp, "0.55.1");

    const waiter = spawn(process.execPath, ["-e", "setTimeout(() => {}, 400)"], { stdio: "ignore" });
    const scriptPath = path.join(stagingDir, "install.sh");
    fs.writeFileSync(
      scriptPath,
      buildMacInstallScript({
        pid: waiter.pid!,
        currentAppPath: currentApp,
        newAppPath: newApp,
        stagingDir,
        logPath,
        codesignPath,
        relaunch: false,
        waitTimeoutSeconds: 10,
      }),
      { mode: 0o755 },
    );

    // Launch two concurrent installers against the same pid (the v0.55.1 bug).
    const [codeA, codeB] = await Promise.all([
      runBashScript(scriptPath),
      runBashScript(scriptPath),
    ]);

    assert.equal(codeA, 0);
    assert.equal(codeB, 0);
    assert.equal(readFakeVersion(currentApp), "<string>0.55.1</string>");
    assert.equal(fs.existsSync(path.join(currentApp, "Feynest.app")), false);
    assert.equal(fs.existsSync(stagingDir), false);
    assert.equal(fs.existsSync(`${stagingDir}.lock`), false);
    const log = fs.readFileSync(logPath, "utf8");
    assert.equal(log.match(/\[install\] installed successfully/g)?.length ?? 0, 1);
    assert.equal(log.match(/\[install\] skipped: another installer is already running/g)?.length ?? 0, 1);
  } finally {
    cleanup();
  }
});

test("pre-existing legacy .backup directory never causes mv nesting", async () => {
  if (process.platform === "win32") return;
  const { dir, cleanup } = scratch();
  try {
    const appsDir = path.join(dir, "Applications");
    const userData = path.join(dir, "Application Support", "feynest");
    const currentApp = path.join(appsDir, "Feynest.app");
    const stagingDir = path.join(userData, "pending-update");
    const newApp = path.join(stagingDir, "extracted", "Feynest.app");
    const logPath = path.join(userData, "updater.log");

    createFakeBundle(currentApp, "0.55.0");
    createFakeBundle(`${currentApp}.backup`, "0.54.0");
    createFakeBundle(newApp, "0.55.1");

    const scriptPath = path.join(stagingDir, "install.sh");
    fs.writeFileSync(
      scriptPath,
      buildMacInstallScript({
        pid: 999999,
        currentAppPath: currentApp,
        newAppPath: newApp,
        stagingDir,
        logPath,
        codesignPath,
        relaunch: false,
        waitTimeoutSeconds: 5,
      }),
      { mode: 0o755 },
    );

    const code = await runBashScript(scriptPath);
    assert.equal(code, 0);
    assert.equal(readFakeVersion(currentApp), "<string>0.55.1</string>");
    assert.equal(fs.existsSync(`${currentApp}.backup`), false);
  } finally {
    cleanup();
  }
});

test("missing staged app aborts before touching the installed bundle", async () => {
  if (process.platform === "win32") return;
  const { dir, cleanup } = scratch();
  try {
    const appsDir = path.join(dir, "Applications");
    const userData = path.join(dir, "Application Support", "feynest");
    const currentApp = path.join(appsDir, "Feynest.app");
    const stagingDir = path.join(userData, "pending-update");
    const newApp = path.join(stagingDir, "extracted", "Feynest.app");
    const logPath = path.join(userData, "updater.log");

    createFakeBundle(currentApp, "0.55.0");
    fs.mkdirSync(stagingDir, { recursive: true });

    const scriptPath = path.join(stagingDir, "install.sh");
    fs.writeFileSync(
      scriptPath,
      buildMacInstallScript({
        pid: 999999,
        currentAppPath: currentApp,
        newAppPath: newApp,
        stagingDir,
        logPath,
        codesignPath,
        relaunch: false,
        waitTimeoutSeconds: 5,
      }),
      { mode: 0o755 },
    );

    const code = await runBashScript(scriptPath);
    assert.notEqual(code, 0);
    assert.equal(readFakeVersion(currentApp), "<string>0.55.0</string>");
    assert.equal(fs.existsSync(`${stagingDir}.lock`), false);
    const log = fs.readFileSync(logPath, "utf8");
    assert.match(log, /staged app missing or incomplete/);
  } finally {
    cleanup();
  }
});

test("a damaged update never replaces the installed app, and is dropped", async () => {
  if (process.platform !== "darwin") return;
  const { dir, cleanup } = scratch();
  try {
    const currentApp = path.join(dir, "Applications", "Feynest.app");
    const stagingDir = path.join(dir, "Application Support", "feynest", "pending-update");
    const newApp = path.join(stagingDir, "extracted", "Feynest.app");
    const logPath = path.join(dir, "Application Support", "feynest", "updater.log");
    createFakeBundle(currentApp, "0.67.0");
    createFakeBundle(newApp, "0.68.0");
    // What two unpacks into one folder left on 2026-12-31: Contents/MacOS is there, a sealed file isn't.
    fs.rmSync(path.join(newApp, "Contents", "Resources", "model.bin"));

    const scriptPath = path.join(stagingDir, "install.sh");
    fs.writeFileSync(
      scriptPath,
      buildMacInstallScript({ pid: 999999, currentAppPath: currentApp, newAppPath: newApp, stagingDir, logPath, relaunch: false }),
      { mode: 0o755 },
    );
    assert.notEqual(await runBashScript(scriptPath), 0);
    assert.equal(readFakeVersion(currentApp), "<string>0.67.0</string>");
    execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", currentApp]);
    assert.equal(fs.existsSync(stagingDir), false);
    assert.match(fs.readFileSync(logPath, "utf8"), /the update is damaged; kept the installed app/);
  } finally {
    cleanup();
  }
});

test("stale lock from a dead installer pid is recovered automatically", async () => {
  if (process.platform === "win32") return;
  const { dir, cleanup } = scratch();
  try {
    const appsDir = path.join(dir, "Applications");
    const userData = path.join(dir, "Application Support", "feynest");
    const currentApp = path.join(appsDir, "Feynest.app");
    const stagingDir = path.join(userData, "pending-update");
    const newApp = path.join(stagingDir, "extracted", "Feynest.app");
    const logPath = path.join(userData, "updater.log");

    createFakeBundle(currentApp, "0.55.0");
    createFakeBundle(newApp, "0.55.1");

    // Simulate a dead lock holder.
    fs.mkdirSync(`${stagingDir}.lock`, { recursive: true });
    fs.writeFileSync(path.join(`${stagingDir}.lock`, "pid"), "999999\n");

    const scriptPath = path.join(stagingDir, "install.sh");
    fs.writeFileSync(
      scriptPath,
      buildMacInstallScript({
        pid: 999999,
        currentAppPath: currentApp,
        newAppPath: newApp,
        stagingDir,
        logPath,
        codesignPath,
        relaunch: false,
        waitTimeoutSeconds: 5,
      }),
      { mode: 0o755 },
    );

    const code = await runBashScript(scriptPath);
    assert.equal(code, 0);
    assert.equal(readFakeVersion(currentApp), "<string>0.55.1</string>");
  } finally {
    cleanup();
  }
});

test("main process and MacCustomUpdater guard quit re-entrancy and will-quit macrotask yield", () => {
  const mainSource = fs.readFileSync(path.join(process.cwd(), "electron/main.ts"), "utf8");
  const updaterSource = fs.readFileSync(path.join(process.cwd(), "electron/mac-updater.ts"), "utf8");

  // Regression guard for macOS will-quit microtask drop when all PTYs are asleep.
  assert.match(mainSource, /setImmediate\(\(\) => \{\s*app\.quit\(\);/);
  // Regression guard: clicking the Dock icon during teardown must not reopen a zombie window.
  assert.match(mainSource, /app\.on\("activate",\s*\(\)\s*=>\s*\{\s*if \(isQuitting\) return;/);
  // Regression guard: repeated quitAndInstall() calls must never spawn a second install.sh.
  assert.match(updaterSource, /quitAndInstall\(\): void \{\s*if \(!this\.pendingUpdate\) return;\s*if \(this\.installing\)/);
  // Every check goes through the one shared run, and the unpacked app is verified before it's staged.
  assert.match(updaterSource, /return this\.runCheck\(\);/);
  assert.equal(updaterSource.match(/this\.checkAndDownload\(\)/g)?.length, 1);
  assert.match(updaterSource, /await verifyBundle\([\s\S]*?renameSync\(tempDir, stagingDir\)/);
});

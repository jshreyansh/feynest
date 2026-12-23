/**
 * Packaging & release hardening checks (docs/architecture/logins-and-keys.md, Step 0).
 *
 * 1. In afterPack (before fuses & signing): verifies that the native universal
 *    `feynest-mcp` connector is bundled and executable on macOS, so agents do
 *    not depend on Electron's `RunAsNode` fuse.
 * 2. After signing (called by scripts/release-mac.mjs): verifies that Electron
 *    fuses read back hardened (`RunAsNode=0`, `EnableCookieEncryption=1`,
 *    `EnableNodeOptionsEnvironmentVariable=0`, `EnableNodeCliInspectArguments=0`)
 *    and that dangerous DYLD / library-validation entitlements are absent.
 */

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const FUSE_SENTINEL = Buffer.from("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX", "ascii");

const FUSE_INDEX = {
  RunAsNode: 0,
  EnableCookieEncryption: 1,
  EnableNodeOptionsEnvironmentVariable: 2,
  EnableNodeCliInspectArguments: 3,
};

const EXPECTED_FUSES = {
  RunAsNode: "0",
  EnableCookieEncryption: "1",
  EnableNodeOptionsEnvironmentVariable: "0",
  EnableNodeCliInspectArguments: "0",
};

const FORBIDDEN_ENTITLEMENTS = [
  "com.apple.security.cs.allow-dyld-environment-variables",
  "com.apple.security.cs.disable-library-validation",
];

/**
 * Checks that the packaged macOS app includes an executable native `feynest-mcp`
 * binary. Called from `afterPack`.
 */
function checkPackagedConnector(context) {
  if (context.electronPlatformName !== "darwin") return;
  const appPath = path.join(
    context.appOutDir,
    `${context.packager.appInfo.productFilename}.app`,
  );
  const connector = path.join(
    appPath,
    "Contents",
    "Resources",
    "feynest-bridge",
    "feynest-mcp",
  );
  if (!fs.existsSync(connector)) {
    throw new Error(
      `hardening check failed: native MCP connector is missing at ${connector} (required because RunAsNode fuse is off)`,
    );
  }
  const stat = fs.statSync(connector);
  if (!stat.isFile() || (stat.mode & 0o111) === 0) {
    throw new Error(`hardening check failed: ${connector} is not executable`);
  }
  const header = Buffer.alloc(4);
  const fd = fs.openSync(connector, "r");
  try {
    fs.readSync(fd, header, 0, 4, 0);
  } finally {
    fs.closeSync(fd);
  }
  const magic = header.readUInt32BE(0);
  // Mach-O 64-bit (little/big) or universal fat binary
  const validMachO = new Set([0xcafebabe, 0xbebafeca, 0xfeedfacf, 0xcffaedfe]);
  if (!validMachO.has(magic)) {
    throw new Error(
      `hardening check failed: ${connector} is not a valid Mach-O binary (magic=0x${magic.toString(16)})`,
    );
  }
  const expectedArch = context.arch === 3 ? "arm64" : context.arch === 1 ? "x86_64" : null;
  if (expectedArch) {
    const archs = execFileSync("/usr/bin/lipo", ["-archs", connector], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    })
      .trim()
      .split(/\s+/);
    if (!archs.includes(expectedArch)) {
      throw new Error(
        `hardening check failed: ${connector} lacks target arch ${expectedArch} (found: ${archs.join(", ")})`,
      );
    }
  }
  console.log(`packaged hardening: native feynest-mcp connector verified (${expectedArch ?? "mach-o"})`);
}

/**
 * Reads the Electron V1 fuse wire directly from a macOS `.app` bundle's
 * Electron Framework binary.
 */
function readElectronFuses(appPath) {
  const framework = path.join(
    appPath,
    "Contents",
    "Frameworks",
    "Electron Framework.framework",
    "Versions",
    "A",
    "Electron Framework",
  );
  if (!fs.existsSync(framework)) {
    throw new Error(`Electron Framework binary not found at ${framework}`);
  }
  const buf = fs.readFileSync(framework);
  const idx = buf.indexOf(FUSE_SENTINEL);
  if (idx < 0) {
    throw new Error(`Electron fuse sentinel not found in ${framework}`);
  }
  const version = buf[idx + FUSE_SENTINEL.length];
  const length = buf[idx + FUSE_SENTINEL.length + 1];
  if (version !== 1 || length < 4) {
    throw new Error(`Unexpected Electron fuse wire version=${version} length=${length}`);
  }
  const raw = buf
    .subarray(idx + FUSE_SENTINEL.length + 2, idx + FUSE_SENTINEL.length + 2 + length)
    .toString("ascii");
  return {
    version,
    length,
    raw,
    values: {
      RunAsNode: raw[FUSE_INDEX.RunAsNode],
      EnableCookieEncryption: raw[FUSE_INDEX.EnableCookieEncryption],
      EnableNodeOptionsEnvironmentVariable: raw[FUSE_INDEX.EnableNodeOptionsEnvironmentVariable],
      EnableNodeCliInspectArguments: raw[FUSE_INDEX.EnableNodeCliInspectArguments],
    },
  };
}

/**
 * Verifies hardened Electron fuses, executable `feynest-mcp`, and absence of
 * forbidden entitlements on a signed macOS `.app` bundle.
 */
function verifyHardenedApp(appPath) {
  const fuses = readElectronFuses(appPath);
  for (const [name, expected] of Object.entries(EXPECTED_FUSES)) {
    if (fuses.values[name] !== expected) {
      throw new Error(
        `Electron fuse ${name} is "${fuses.values[name]}", expected "${expected}" (raw=${fuses.raw})`,
      );
    }
  }

  const connector = path.join(
    appPath,
    "Contents",
    "Resources",
    "feynest-bridge",
    "feynest-mcp",
  );
  if (!fs.existsSync(connector) || (fs.statSync(connector).mode & 0o111) === 0) {
    throw new Error(`Native MCP connector missing or not executable at ${connector}`);
  }

  const targets = [appPath];
  const frameworksDir = path.join(appPath, "Contents", "Frameworks");
  if (fs.existsSync(frameworksDir)) {
    for (const entry of fs.readdirSync(frameworksDir, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.endsWith(".app")) {
        targets.push(path.join(frameworksDir, entry.name));
      }
    }
  }
  for (const target of targets) {
    const entitlementsXml = execFileSync(
      "codesign",
      ["-d", "--entitlements", ":-", target],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    for (const key of FORBIDDEN_ENTITLEMENTS) {
      if (entitlementsXml.includes(key)) {
        throw new Error(`Forbidden entitlement still present on ${target}: ${key}`);
      }
    }
  }

  return fuses;
}

module.exports = {
  checkPackagedConnector,
  readElectronFuses,
  verifyHardenedApp,
  EXPECTED_FUSES,
  FORBIDDEN_ENTITLEMENTS,
};

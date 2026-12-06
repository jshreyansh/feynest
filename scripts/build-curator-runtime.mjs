#!/usr/bin/env node
/**
 * Builds the local memory curator's runtime into resources/curator-runtime/
 * (gitignored): llama.cpp's llama-cli at the build the curator r2 freeze was
 * measured with, one self-contained binary per Mac architecture.
 *
 *   darwin-arm64/llama-cli   Apple silicon, Metal (shaders embedded)
 *   darwin-x64/llama-cli     Intel, CPU only
 *   llama.cpp-LICENSE.txt    MIT
 *   manifest.json            tag, commit and SHA-256 of every file
 *
 * At this tag llama-cli is the server-based CLI (tools/cli), the binary the r2
 * freeze was measured with, so the server code is built but only the llama-cli
 * target is. Static (no dylibs), no libcurl and no TLS: cpp-httplib is compiled
 * in without OpenSSL, so the binary cannot fetch anything from an https URL.
 * No -march=native (it runs on any Mac of its architecture). Each Mac build of
 * Feynest ships its own architecture's binary, signed and notarized with the app
 * (electron-builder.yml, extraResources). The curator's model is never bundled:
 * it downloads on the person's click (electron/curator-model.ts).
 *
 *   node scripts/build-curator-runtime.mjs [--check] [--arch arm64|x64]
 *
 * Building clones llama.cpp at the pinned tag into a scratch folder (outside
 * /tmp; FEYNEST_LLAMA_WORK overrides) and needs git, cmake and Xcode's command
 * line tools. --check only verifies what is already there (exit 1 if
 * anything is missing or differs), so a release can refuse to build without it.
 */
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "resources", "curator-runtime");
const REPO = "https://github.com/ggml-org/llama.cpp.git";
/** The build in docs/architecture/compounding-memory/curator-r2.md and curator-freeze-r2.json. */
const TAG = "b7690";
const COMMIT_PREFIX = "9ac2693a3";
const ARCHS = { arm64: { cmake: "arm64", metal: "ON" }, x64: { cmake: "x86_64", metal: "OFF" } };
const MANIFEST = "manifest.json";
const MIN_MACOS = "12.0";

const sha256 = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ["ignore", "pipe", "inherit"], encoding: "utf8", ...opts });

/** Only system libraries: nothing from Homebrew, no @rpath dylibs, and nothing that can download (curl, TLS). */
function linkProblems(binary) {
  const libs = run("otool", ["-L", binary]).split("\n").slice(1).map((l) => l.trim().split(" ")[0]).filter(Boolean);
  return libs.filter((l) => (!l.startsWith("/usr/lib/") && !l.startsWith("/System/Library/")) || /curl|ssl|crypto/i.test(l)).map((l) => `${binary}: links ${l}`);
}

/**
 * The binary runs on this Mac (Intel builds through Rosetta) and reports the
 * pinned commit. The depth-1 clone stamps build number 1 (llama.cpp counts
 * commits), so the commit, verified at clone time, is what identifies it.
 */
function versionProblems(binary, arch) {
  const want = `(${COMMIT_PREFIX.slice(0, 7)})`;
  const r = spawnSync("arch", [`-${ARCHS[arch].cmake}`, binary, "--version"], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" }, timeout: 30_000 });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`; // llama.cpp prints its version on stderr
  return /^version: \d+ /m.test(out) && out.includes(want) ? [] : [`${binary}: --version doesn't report ${want}`];
}

function check(archs) {
  const problems = [];
  const manifestPath = path.join(OUT, MANIFEST);
  if (!fs.existsSync(manifestPath)) return [`missing ${path.relative(ROOT, manifestPath)}; run node scripts/build-curator-runtime.mjs`];
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (manifest.tag !== TAG || !String(manifest.commit).startsWith(COMMIT_PREFIX)) problems.push(`manifest is for ${manifest.tag} ${manifest.commit}, not ${TAG} ${COMMIT_PREFIX}`);
  const want = ["llama.cpp-LICENSE.txt", ...archs.map((a) => `darwin-${a}/llama-cli`)];
  for (const rel of want) {
    const file = path.join(OUT, rel);
    if (!fs.existsSync(file)) { problems.push(`missing ${rel}`); continue; }
    if (manifest.files?.[rel] !== sha256(file)) { problems.push(`${rel} differs from the manifest`); continue; }
    const arch = rel.match(/^darwin-(\w+)\//)?.[1];
    if (arch) {
      const got = run("lipo", ["-archs", file]).trim();
      if (got !== ARCHS[arch].cmake) problems.push(`${rel} is ${got}, not ${ARCHS[arch].cmake}`);
      problems.push(...linkProblems(file), ...versionProblems(file, arch));
    }
  }
  return problems;
}

function build(archs) {
  const base = process.env.FEYNEST_LLAMA_WORK || path.join(os.homedir(), "Library", "Caches", "feynest-llama-build");
  fs.mkdirSync(base, { recursive: true });
  const work = fs.mkdtempSync(path.join(base, "build-"));
  try {
    const src = path.join(work, "llama.cpp");
    run("git", ["clone", "--depth", "1", "--branch", TAG, REPO, src], { stdio: "inherit" });
    const commit = run("git", ["-C", src, "rev-parse", "HEAD"]).trim();
    if (!commit.startsWith(COMMIT_PREFIX)) throw new Error(`${TAG} is ${commit}, not the pinned ${COMMIT_PREFIX}`);
    fs.mkdirSync(OUT, { recursive: true });
    const previous = fs.existsSync(path.join(OUT, MANIFEST)) ? JSON.parse(fs.readFileSync(path.join(OUT, MANIFEST), "utf8")) : null;
    const files = previous?.commit === commit ? { ...previous.files } : {};
    for (const arch of archs) {
      const dir = path.join(work, `build-${arch}`);
      run("cmake", ["-S", src, "-B", dir, "-DCMAKE_BUILD_TYPE=Release", `-DCMAKE_OSX_ARCHITECTURES=${ARCHS[arch].cmake}`, `-DCMAKE_OSX_DEPLOYMENT_TARGET=${MIN_MACOS}`,
        "-DBUILD_SHARED_LIBS=OFF", "-DLLAMA_CURL=OFF", "-DLLAMA_OPENSSL=OFF", "-DLLAMA_BUILD_BORINGSSL=OFF", "-DLLAMA_BUILD_LIBRESSL=OFF",
        "-DGGML_NATIVE=OFF", "-DGGML_OPENMP=OFF", `-DGGML_METAL=${ARCHS[arch].metal}`, "-DGGML_METAL_EMBED_LIBRARY=ON",
        "-DLLAMA_BUILD_TESTS=OFF", "-DLLAMA_BUILD_EXAMPLES=OFF", "-DLLAMA_BUILD_SERVER=ON", "-DLLAMA_BUILD_TOOLS=ON"], { stdio: "inherit" });
      run("cmake", ["--build", dir, "--config", "Release", "--target", "llama-cli", "-j", String(os.cpus().length)], { stdio: "inherit" });
      const rel = `darwin-${arch}/llama-cli`;
      fs.mkdirSync(path.join(OUT, `darwin-${arch}`), { recursive: true });
      fs.copyFileSync(path.join(dir, "bin", "llama-cli"), path.join(OUT, rel));
      fs.chmodSync(path.join(OUT, rel), 0o755);
      files[rel] = sha256(path.join(OUT, rel));
    }
    fs.copyFileSync(path.join(src, "LICENSE"), path.join(OUT, "llama.cpp-LICENSE.txt"));
    files["llama.cpp-LICENSE.txt"] = sha256(path.join(OUT, "llama.cpp-LICENSE.txt"));
    fs.writeFileSync(path.join(OUT, MANIFEST), JSON.stringify({ tag: TAG, commit, licence: "MIT", files }, null, 2) + "\n");
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
}

const argArch = process.argv.includes("--arch") ? process.argv[process.argv.indexOf("--arch") + 1] : null;
if (argArch && !ARCHS[argArch]) { console.error(`unknown --arch ${argArch}`); process.exit(2); }
const archs = argArch ? [argArch] : Object.keys(ARCHS);
if (!process.argv.includes("--check")) build(archs);
const problems = check(archs);
if (problems.length) {
  console.error(`curator runtime: ${problems.length} problem(s)\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log(`curator runtime: llama.cpp ${TAG} verified for ${archs.join(", ")}`);

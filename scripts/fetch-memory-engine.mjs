#!/usr/bin/env node
/**
 * Fetches what the memory engine's meaning search ships with into
 * resources/memory-engine/ (gitignored), checking every file against the
 * pinned hashes below:
 *
 *   model/                   all-MiniLM-L6-v2, int8-quantized ONNX, and its tokenizer
 *                            (Apache-2.0; Xenova/all-MiniLM-L6-v2 at a fixed revision)
 *   runtime/darwin-arm64/    onnxruntime-node + onnxruntime-common 1.22.0 (MIT), Apple silicon only
 *   runtime/darwin-x64/      the same for Intel Macs
 *
 * 1.22.0 is the last onnxruntime-node release with an Intel Mac build.
 * Each Mac build of Feynest takes the model and its own architecture's runtime
 * (electron-builder.yml, extraResources). Nothing is fetched at run time.
 *
 *   node scripts/fetch-memory-engine.mjs [--check]
 *
 * --check only verifies what is already there (exit 1 if anything is missing
 * or differs), so a release can refuse to build without it.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "resources", "memory-engine");
const MODEL_REVISION = "751bff37182d3f1213fa05d7196b954e230abad9";
const MODEL_BASE = `https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/${MODEL_REVISION}`;

const MODEL_FILES = [
  { from: "onnx/model_quantized.onnx", to: "model/model_quantized.onnx", sha256: "afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1" },
  { from: "tokenizer.json", to: "model/tokenizer.json", sha256: "da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0" },
];

const PACKAGES = [
  {
    name: "onnxruntime-node",
    version: "1.22.0",
    integrity: "sha512-QaAqr7PFekrmEsmu1rpw7OxJYyG+iACjNHoNtQIVt9Oh7st8WDPIIUe6KhF9l35HVJTJd9CV1rePoPmKhSV26g==",
    // Only what loading needs: the JS entry, and one architecture's binaries.
    keep: (file, arch) => file === "package.json" || file === "README.md" || file.startsWith("dist/") && file.endsWith(".js") || file.startsWith(`bin/napi-v6/darwin/${arch}/`),
  },
  {
    name: "onnxruntime-common",
    version: "1.22.0",
    integrity: "sha512-vcuaNWgtF2dGQu/EP5P8UI5rEPEYqXG2sPPe5j9lg2TY/biJF8eWklTMwlDO08iuXq48xJo0awqIpK5mPG+IxA==",
    keep: (file) => file === "package.json" || file === "README.md" || file.startsWith("dist/cjs/") && (file.endsWith(".js") || file === "dist/cjs/package.json"),
  },
];

const ARCHS = ["arm64", "x64"];
const MANIFEST = "manifest.json";

function sha256(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

async function download(url) {
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

function walk(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`unexpected link in package: ${full}`);
    if (entry.isDirectory()) out.push(...walk(full, base));
    else out.push(path.relative(base, full).split(path.sep).join("/"));
  }
  return out;
}

/** Every file under OUT with its hash, to check a tree later. */
function listTree() {
  const files = {};
  for (const rel of walk(OUT)) if (rel !== MANIFEST) files[rel] = sha256(path.join(OUT, rel));
  return files;
}

function check() {
  const manifestPath = path.join(OUT, MANIFEST);
  if (!fs.existsSync(manifestPath)) return ["resources/memory-engine is missing; run node scripts/fetch-memory-engine.mjs"];
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const problems = [];
  for (const file of MODEL_FILES) {
    const full = path.join(OUT, file.to);
    if (!fs.existsSync(full)) problems.push(`${file.to} is missing`);
    else if (sha256(full) !== file.sha256) problems.push(`${file.to} differs from the pinned file`);
  }
  const now = listTree();
  for (const [rel, hash] of Object.entries(manifest.files ?? {})) {
    if (now[rel] !== hash) problems.push(`${rel} ${now[rel] ? "changed" : "is missing"}`);
  }
  for (const rel of Object.keys(now)) if (!(rel in (manifest.files ?? {}))) problems.push(`${rel} is not from the fetch`);
  for (const arch of ARCHS) {
    const binding = path.join(OUT, "runtime", `darwin-${arch}`, "node_modules", "onnxruntime-node", "bin", "napi-v6", "darwin", arch, "onnxruntime_binding.node");
    if (!fs.existsSync(binding)) problems.push(`the ${arch} runtime is missing`);
  }
  return problems;
}

async function fetchAll() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-memory-engine-"));
  const staging = path.join(temp, "out");
  try {
    for (const file of MODEL_FILES) {
      const bytes = await download(`${MODEL_BASE}/${file.from}`);
      const hash = createHash("sha256").update(bytes).digest("hex");
      if (hash !== file.sha256) throw new Error(`${file.from}: sha256 ${hash}, expected ${file.sha256}`);
      fs.mkdirSync(path.dirname(path.join(staging, file.to)), { recursive: true });
      fs.writeFileSync(path.join(staging, file.to), bytes);
    }
    fs.writeFileSync(
      path.join(staging, "model", "NOTICE.txt"),
      `all-MiniLM-L6-v2 (sentence-transformers), ONNX export by Xenova, revision ${MODEL_REVISION}.\nLicensed under the Apache License 2.0: https://www.apache.org/licenses/LICENSE-2.0\n`,
    );
    for (const pkg of PACKAGES) {
      const tarball = await download(`https://registry.npmjs.org/${pkg.name}/-/${pkg.name}-${pkg.version}.tgz`);
      const [algorithm, expected] = pkg.integrity.split("-", 2);
      const actual = createHash(algorithm).update(tarball).digest("base64");
      if (actual !== expected) throw new Error(`${pkg.name}@${pkg.version}: integrity ${algorithm}-${actual}, expected ${pkg.integrity}`);
      const unpacked = path.join(temp, pkg.name);
      fs.mkdirSync(unpacked);
      const tgz = path.join(temp, `${pkg.name}.tgz`);
      fs.writeFileSync(tgz, tarball);
      execFileSync("tar", ["-xzf", tgz, "-C", unpacked]);
      const pkgRoot = path.join(unpacked, "package");
      const files = walk(pkgRoot);
      for (const arch of ARCHS) {
        const dest = path.join(staging, "runtime", `darwin-${arch}`, "node_modules", pkg.name);
        for (const rel of files.filter((f) => pkg.keep(f, arch))) {
          fs.mkdirSync(path.dirname(path.join(dest, rel)), { recursive: true });
          fs.copyFileSync(path.join(pkgRoot, rel), path.join(dest, rel));
        }
      }
      fs.writeFileSync(path.join(staging, "runtime", `${pkg.name}-LICENSE.txt`), `${pkg.name} ${pkg.version}: MIT License, Copyright (c) Microsoft Corporation.\n`);
    }
    fs.rmSync(OUT, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.renameSync(staging, OUT);
    fs.writeFileSync(
      path.join(OUT, MANIFEST),
      JSON.stringify({ modelRevision: MODEL_REVISION, packages: PACKAGES.map(({ name, version, integrity }) => ({ name, version, integrity })), files: listTree() }, null, 2) + "\n",
    );
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

if (process.argv.includes("--check")) {
  const problems = check();
  if (problems.length) {
    console.error(`memory engine resources: ${problems.join("; ")}`);
    process.exit(1);
  }
  console.log("memory engine resources: ok");
} else {
  await fetchAll();
  const problems = check();
  if (problems.length) throw new Error(problems.join("; "));
  console.log(`memory engine resources fetched to ${path.relative(ROOT, OUT)}`);
}

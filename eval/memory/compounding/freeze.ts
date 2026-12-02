/**
 * The tests other streams are judged by stay fixed: FROZEN.sha256 lists a
 * hash for the contract types, every fixture and every held-out file, and a
 * unit test fails when any of them changes, appears or disappears.
 *
 *   pnpm exec tsx eval/memory/compounding/freeze.ts           # check
 *   pnpm exec tsx eval/memory/compounding/freeze.ts --write   # re-freeze (only with the manager's OK; say why in the commit)
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ROOT = path.dirname(fileURLToPath(import.meta.url));
export const FROZEN_FILE = path.join(ROOT, "FROZEN.sha256");

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

export function frozenFiles(): string[] {
  return ["contracts.ts", ...walk(path.join(ROOT, "fixtures")), ...walk(path.join(ROOT, "heldout"))]
    .map((f) => path.relative(ROOT, path.resolve(ROOT, f)))
    .sort();
}

export function currentHashes(): string {
  return frozenFiles().map((f) => `${createHash("sha256").update(fs.readFileSync(path.join(ROOT, f))).digest("hex")}  ${f}`).join("\n") + "\n";
}

/** Lines that differ between the frozen list and the files now. */
export function frozenDiff(): string[] {
  const want = fs.existsSync(FROZEN_FILE) ? fs.readFileSync(FROZEN_FILE, "utf8").trim().split("\n") : [];
  const got = currentHashes().trim().split("\n");
  return [...want.filter((l) => !got.includes(l)).map((l) => `- ${l}`), ...got.filter((l) => !want.includes(l)).map((l) => `+ ${l}`)];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  if (process.argv.includes("--write")) {
    fs.writeFileSync(FROZEN_FILE, currentHashes());
    console.log(`froze ${frozenFiles().length} files`);
  } else {
    const d = frozenDiff();
    console.log(d.length ? d.join("\n") : `all ${frozenFiles().length} frozen files unchanged`);
    if (d.length) process.exitCode = 1;
  }
}

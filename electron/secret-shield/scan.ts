/**
 * What a commit or a push would add, and the secrets in it. Runs beside git in
 * the terminal (cli/git-shield.ts), with that terminal's own rights, so Feynest
 * itself never runs git on a folder an agent names.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { scanSecrets } from "../../shared/secret-scan";
import type { SecretPlace } from "../../shared/secret-ask";

export interface FoundSecret extends SecretPlace {
  /** SHA-256 of the value, so one allowed can be known again. The value goes nowhere. */
  value: string;
}

const NONE = /^0+$/;
const hashOf = (value: string) => createHash("sha256").update(value).digest("hex");
const MAX_OUTPUT = 256 * 1024 * 1024;
const git = (cwd: string, args: string[], timeout = 50_000): string => execFileSync("git", ["-c", "core.quotePath=false", ...args], { cwd, encoding: "utf8", maxBuffer: MAX_OUTPUT, timeout, stdio: ["ignore", "pipe", "ignore"] });
/** Every choice the person's git settings could make otherwise is made here: one could hide a line. */
const DIFF = ["-U0", "--inter-hunk-context=0", "--no-relative", "--full-index", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/", "--diff-filter=ACMRT"];

/** The secrets in a diff's added lines. What was there already isn't what this commit brings. `as` names the file when the diff can't. */
export function secretsInDiff(diff: string, as = ""): FoundSecret[] {
  const found = new Map<string, FoundSecret>();
  const lines = diff.split("\n");
  let path = as;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.startsWith("diff --git ")) path = as;
    else if (!path && line.startsWith("+++ ")) path = line.slice(4).replace(/\t$/, "").replace(/^"(.*)"$/, "$1").replace(/^b\//, "");
    const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!hunk) continue;
    let gone = Number(hunk[1] ?? 1);
    let added = Number(hunk[3] ?? 1);
    const text: string[] = [];
    while ((gone > 0 || added > 0) && i + 1 < lines.length) {
      const next = lines[i + 1];
      if (next.startsWith("-")) gone -= 1;
      else if (next.startsWith("+")) {
        added -= 1;
        text.push(next.slice(1));
      } else if (!next.startsWith("\\")) {
        // A line that was there already: kept as an empty one, for the count.
        gone -= 1;
        added -= 1;
        text.push("");
      }
      i += 1;
    }
    const block = text.join("\n");
    for (const hit of scanSecrets(path, block)) {
      const value = hashOf(block.slice(hit.start, hit.end));
      const key = `${path}\0${hit.rule}\0${value}`;
      if (!found.has(key)) found.set(key, { path, line: Number(hunk[2]) + hit.line - 1, rule: hit.rule, masked: hit.masked, value });
    }
  }
  return [...found.values()];
}

/** Files nobody writes a key into, and there can be many of them. */
const MEDIA = /\.(?:png|jpe?g|gif|webp|avif|ico|icns|bmp|tiff?|heic|psd|woff2?|ttf|otf|eot|mp[34]|m4[av]|mov|webm|wav|ogg|flac|zip|gz|tgz|bz2|xz|zst|7z|rar|jar|dmg|pdf|wasm|node|dylib|so|dll|exe)$/i;
/** What git's own look at a file goes by: a zero byte near the start. */
const PEEK = 8000;

/** What git showed only as "Binary files differ": its contents before and after. */
function unshown(diff: string): Array<{ path: string; from: string; to: string }> {
  const files: Array<{ path: string; from: string; to: string }> = [];
  for (const m of diff.matchAll(/^diff --git (.+)\n(?:(?!diff --git |index ).*\n)*index ([0-9a-f]+)\.\.([0-9a-f]+).*\nBinary files /gm)) {
    // "a/<path> b/<path>", and nothing is renamed: the second half is the path.
    files.push({ path: m[1].slice((m[1].length + 1) / 2).replace(/^"(.*)"$/, "$1").replace(/^b\//, ""), from: m[2], to: m[3] });
  }
  return files;
}

/** The secrets a diff command's output adds, with the text files that attributes kept out of it. */
function secretsIn(cwd: string, args: string[], timeout?: number): FoundSecret[] {
  const diff = git(cwd, args, timeout);
  const found = secretsInDiff(diff);
  for (const { path, from, to } of unshown(diff)) {
    if (MEDIA.test(path)) continue;
    // Only the start is read: a real binary can be huge.
    const peek = spawnSync("git", ["cat-file", "blob", to], { cwd, maxBuffer: PEEK, timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] });
    if (peek.stdout?.subarray(0, PEEK).includes(0)) continue;
    const added = NONE.test(from) ? git(cwd, ["cat-file", "blob", to]) : null;
    const hits = added === null ? secretsInDiff(git(cwd, ["diff", "--text", ...DIFF, from, to]), path) : scanSecrets(path, added).map((h) => ({ path, line: h.line, rule: h.rule, masked: h.masked, value: hashOf(added.slice(h.start, h.end)) }));
    found.push(...hits);
  }
  return found;
}

export const secretsInCommit = (cwd: string): FoundSecret[] => secretsIn(cwd, ["diff", "--cached", ...DIFF]);

/** `refs` is what git gives a pre-push hook. Each commit counts: a secret taken out again later is still sent. */
export function secretsInPush(cwd: string, remote: string, refs: string): FoundSecret[] {
  const found = new Map<string, FoundSecret>();
  for (const line of refs.split("\n")) {
    const [, local, , there] = line.trim().split(/\s+/);
    if (!local || !there || !/^[0-9a-f]+$/.test(local) || NONE.test(local)) continue;
    const not = [`--remotes=${remote.replace(/[*?[\\]/g, "")}`];
    if (/^[0-9a-f]+$/.test(there) && !NONE.test(there)) {
      try {
        git(cwd, ["cat-file", "-e", `${there}^{commit}`]);
        not.push(there);
      } catch {
        // Not fetched here: what the remote is known to have still counts.
      }
    }
    const range = [local, "--not", ...not, "--"];
    const hits = secretsIn(cwd, ["log", "-p", "--format=", ...DIFF, ...range]);
    try {
      // A merge shows nothing above: this is what was typed while resolving it. As text, since git's own side of it is gone afterwards.
      hits.push(...secretsIn(cwd, ["log", "--merges", "--remerge-diff", "--text", "--format=", ...DIFF, ...range], 15_000));
    } catch {
      // Git before 2.35 can't, and a long history can take too long: the commits themselves were looked at.
    }
    for (const hit of hits) found.set(`${hit.path}\0${hit.rule}\0${hit.value}`, hit);
  }
  return [...found.values()];
}

/** The repository, the same from each of its worktrees. */
export const repoOf = (cwd: string): string => git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).trim();

import fs from "fs";
import os from "os";
import path from "path";

/**
 * Feynest used to be called Tacit. On the first launch after the rename, bring
 * the old folders across so workdesks, memory and tasks carry over:
 *   ~/.tacit                                 -> ~/.feynest
 *   ~/Library/Application Support/tacit      -> .../feynest
 * (and the -dev pair for a development build). The old path is left as a link
 * to the new one, so anything still pointing there keeps working.
 *
 * Not done while the old app is running: it would keep writing to a folder
 * that has moved. The caller tells the person to quit it first.
 */

const MARKER = ".moved-from-tacit";

export interface RenamePair {
  from: string;
  to: string;
}

export function renamePairs(dev: boolean, appData: string, home = os.homedir()): RenamePair[] {
  const suffix = dev ? "-dev" : "";
  return [
    { from: path.join(home, `.tacit${suffix}`), to: path.join(home, `.feynest${suffix}`) },
    { from: path.join(appData, `tacit${suffix}`), to: path.join(appData, `feynest${suffix}`) },
  ];
}

function isLink(p: string): boolean {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

function exists(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/** The old app writes its pid on the second line of `<data dir>/port`. */
export function oldAppRunning(oldDataDir: string): boolean {
  try {
    const pid = Number(fs.readFileSync(path.join(oldDataDir, "port"), "utf8").split("\n")[1]);
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

export function needsMove({ from, to }: RenamePair): boolean {
  return exists(from) && !isLink(from) && !exists(path.join(to, MARKER));
}

/** Move `from` into `to`. Where both have the same file, the old one wins: it is the person's data. */
function merge(from: string, to: string): void {
  for (const name of fs.readdirSync(from)) {
    const a = path.join(from, name);
    const b = path.join(to, name);
    const aDir = fs.lstatSync(a).isDirectory();
    if (!exists(b)) {
      fs.renameSync(a, b);
    } else if (aDir && fs.lstatSync(b).isDirectory()) {
      merge(a, b);
      fs.rmSync(a, { recursive: true, force: true });
    } else {
      fs.rmSync(b, { recursive: true, force: true });
      fs.renameSync(a, b);
    }
  }
}

export function moveRenamedFolder(pair: RenamePair): "moved" | "skipped" {
  if (!needsMove(pair)) return "skipped";
  const { from, to } = pair;
  if (!exists(to)) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.renameSync(from, to);
  } else {
    merge(from, to);
    fs.rmSync(from, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(to, MARKER), `${new Date().toISOString()}\n`);
  try {
    fs.symlinkSync(to, from);
  } catch {
    // A link is a courtesy; the data has already moved.
  }
  return "moved";
}

/**
 * Returns "blocked" when the old app is still open and nothing was moved,
 * otherwise "done". Failures are logged and leave the old folders in place.
 */
export function migrateFromTacit(dev: boolean, appData: string, home = os.homedir()): "done" | "blocked" {
  const pairs = renamePairs(dev, appData, home).filter(needsMove);
  if (!pairs.length) return "done";
  if (oldAppRunning(path.join(home, dev ? ".tacit-dev" : ".tacit"))) return "blocked";
  for (const pair of pairs) {
    try {
      const result = moveRenamedFolder(pair);
      console.log(`[Feynest] ${result} ${pair.from} -> ${pair.to}`);
    } catch (err) {
      console.error(`[Feynest] could not move ${pair.from} -> ${pair.to}:`, err);
    }
  }
  return "done";
}

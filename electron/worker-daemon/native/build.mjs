import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const source = path.join(path.dirname(fileURLToPath(import.meta.url)), "feynest-worker-daemon.c");

/**
 * Builds the native macOS universal Worker Daemon helper binary beside the
 * Electron bundles (`dist-electron/feynest-worker-daemon`). Packaged apps copy
 * it into `Contents/Resources/worker-daemon/feynest-worker-daemon`, signed
 * with its own non-Keychain identifier so the daemon starts cleanly while
 * `Feynest.app` keeps `runAsNode: false`.
 *
 * Returns false on non-macOS hosts or when a C compiler is unavailable; dev
 * and non-macOS builds then fall back to `dist-electron/worker-daemon.cjs`.
 */
export function buildWorkerDaemonHelper(outfile) {
  if (process.platform !== "darwin") return false;
  fs.mkdirSync(path.dirname(outfile), { recursive: true });
  const staging = `${outfile}.building`;
  try {
    execFileSync(
      "cc",
      [
        "-O2",
        "-Wall",
        "-Wextra",
        "-Werror",
        "-arch",
        "arm64",
        "-arch",
        "x86_64",
        "-mmacosx-version-min=11.0",
        "-o",
        staging,
        source,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    fs.renameSync(staging, outfile);
    return true;
  } catch (error) {
    fs.rmSync(staging, { force: true });
    fs.rmSync(outfile, { force: true });
    const detail = error?.stderr?.toString().trim() || (error instanceof Error ? error.message : String(error));
    console.warn(`[worker-daemon] native helper was not built:\n${detail}`);
    return false;
  }
}

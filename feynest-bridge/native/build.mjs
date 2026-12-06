import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const source = path.join(path.dirname(fileURLToPath(import.meta.url)), "feynest-mcp.c");

/**
 * Builds the native connector (feynest-mcp.c) beside the bridge script, for
 * both Mac architectures. Agents get it in place of the Node bridge
 * (electron/agent-launch.ts findBridgeConnector).
 *
 * Returns false when it can't be built (not a Mac, no compiler): agents then
 * get the Node bridge, which works the same and costs more memory, so the
 * build goes on with a warning rather than failing.
 */
export function buildConnector(outfile) {
  if (process.platform !== "darwin") return false;
  fs.mkdirSync(path.dirname(outfile), { recursive: true });
  const staging = `${outfile}.building`;
  try {
    execFileSync("cc", ["-O2", "-Wall", "-Wextra", "-Werror", "-arch", "arm64", "-arch", "x86_64", "-mmacosx-version-min=11.0", "-o", staging, source], { stdio: ["ignore", "pipe", "pipe"] });
    fs.renameSync(staging, outfile);
    return true;
  } catch (error) {
    fs.rmSync(staging, { force: true });
    fs.rmSync(outfile, { force: true });
    const detail = error?.stderr?.toString().trim() || (error instanceof Error ? error.message : String(error));
    console.warn(`[feynest-bridge] the native connector was not built; agents get the Node bridge.\n${detail}`);
    return false;
  }
}

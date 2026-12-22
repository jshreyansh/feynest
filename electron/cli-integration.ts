import fs from "fs";
import path from "path";

import { FEYNEST_DIR } from "./state-persistence";

const CLI_INTEGRATION_FILE = path.join(FEYNEST_DIR, "cli-integration.json");

interface CliIntegrationState {
  autoRegister: boolean;
}

interface SyncCliIntegrationOnStartupOptions {
  autoRegisterEnabled: boolean;
  cliRegistered: boolean;
  /** False when running from a read-only DMG mount or macOS App Translocation path. */
  safeAppLocation?: boolean;
  registerCli: () => boolean;
  ensureSkills: () => boolean;
  persistAutoRegisterEnabled: (enabled: boolean) => void;
}

/**
 * Prevents auto-registering CLI PATH entries into ~/.zprofile when the user
 * launches a packaged macOS app directly from a mounted DMG (/Volumes/…) or
 * Gatekeeper AppTranslocation folder before moving Feynest to /Applications.
 */
export function isAppLocationSafeForCliRegistration(input: {
  platform: NodeJS.Platform;
  isPackaged: boolean;
  exePath: string;
  isInApplicationsFolder?: boolean;
}): boolean {
  if (!input.isPackaged) return true;
  if (input.platform !== "darwin") return true;
  const normalized = input.exePath.replace(/\\/g, "/");
  if (normalized.includes("/AppTranslocation/") || normalized.startsWith("/Volumes/")) {
    return false;
  }
  if (typeof input.isInApplicationsFolder === "boolean") {
    return input.isInApplicationsFolder;
  }
  return true;
}

export function readCliIntegrationState(
  filePath = CLI_INTEGRATION_FILE,
): CliIntegrationState {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf-8")) as Partial<CliIntegrationState>;
    if (typeof raw.autoRegister === "boolean") {
      return { autoRegister: raw.autoRegister };
    }
  } catch {
  }

  return { autoRegister: true };
}

export function writeCliIntegrationState(
  state: CliIntegrationState,
  filePath = CLI_INTEGRATION_FILE,
): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf-8");
  fs.renameSync(tmp, filePath);
}

export function syncCliIntegrationOnStartup({
  autoRegisterEnabled,
  cliRegistered,
  safeAppLocation = true,
  registerCli,
  ensureSkills,
  persistAutoRegisterEnabled,
}: SyncCliIntegrationOnStartupOptions): void {
  ensureSkills();

  if (!autoRegisterEnabled || !safeAppLocation) {
    return;
  }

  if (cliRegistered) {
    return;
  }

  const registered = registerCli();
  if (!registered) {
    return;
  }

  persistAutoRegisterEnabled(true);
}

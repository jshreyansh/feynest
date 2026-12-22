import type { IpcMain, IpcMainInvokeEvent } from "electron";
import type { ArtifactSummary, ArtifactVersion } from "../shared/artifacts";
import type { ArtifactCheckOptions, ArtifactCheckReport } from "../shared/artifact-check";
import { exportOptionsFor, type ArtifactExportFormat, type ArtifactExportResult } from "../shared/artifact-export";
import { listVersions, restoreVersion, saveVersion, setAllowInternet } from "./artifact-store";
import { readLastCheckReport } from "./artifact-check";
import type { ArtifactService } from "./artifacts";

/**
 * `window.feynest.artifacts` (docs/architecture/artifacts.md, piece 6). Only
 * the app's own window may call; every artifact is named by the key main
 * gave it, never by a path the window makes up, except `inspect`, which
 * main checks is one of a workdesk's before it answers.
 */

const PERSON = { agent: "person" } as const;

export interface ArtifactsIpcOptions {
  ipcMain: IpcMain;
  service: ArtifactService;
  isAppSender: (event: IpcMainInvokeEvent) => boolean;
  reveal: (dir: string) => void;
  trash: (dir: string) => Promise<void>;
  /** Draws the artifact's thumbnail now (piece 12); resolves when written. */
  captureThumbnail: (key: string) => Promise<boolean>;
  /** Runs honest multi-viewport verification and writes `.versions/check.json`. */
  checkArtifact?: (key: string, opts: ArtifactCheckOptions) => Promise<ArtifactCheckReport>;
  /** Exports an artifact via native save/open dialog into a format suited to its kind. */
  exportArtifact?: (key: string, format: ArtifactExportFormat) => Promise<ArtifactExportResult>;
}

const isKey = (k: unknown): k is string => typeof k === "string" && /^[0-9a-f]{24}$/.test(k);
const isWorkdeskId = (w: unknown): w is string => typeof w === "string" && w.length > 0 && w.length <= 200;

export function registerArtifactsIpc(opts: ArtifactsIpcOptions): void {
  const { ipcMain, service, isAppSender } = opts;
  const known = (event: IpcMainInvokeEvent, key: unknown) => {
    if (!isAppSender(event)) throw new Error("Artifacts are only for the app's window");
    if (!isKey(key)) throw new Error("No such artifact");
    const found = service.lookup(key);
    if (!found) throw new Error("No such artifact");
    return { key, ...found };
  };

  ipcMain.handle("artifacts:list", (event, workdeskId: unknown): Promise<ArtifactSummary[]> => {
    if (!isAppSender(event) || !isWorkdeskId(workdeskId)) throw new Error("Invalid artifacts request");
    return service.list(workdeskId);
  });

  ipcMain.handle("artifacts:inspect", (event, manifestPath: unknown, workdeskId: unknown): Promise<ArtifactSummary | null> | null => {
    if (!isAppSender(event) || typeof manifestPath !== "string" || manifestPath.length > 4096) return null;
    return service.inspect(manifestPath, isWorkdeskId(workdeskId) ? workdeskId : undefined);
  });

  ipcMain.handle("artifacts:get", (event, key: unknown): ArtifactSummary | null => {
    known(event, key);
    return service.summary(key as string);
  });

  ipcMain.handle("artifacts:versions", (event, key: unknown): Promise<ArtifactVersion[]> => {
    const a = known(event, key);
    return listVersions(a.dir);
  });

  ipcMain.handle("artifacts:save-version", async (event, key: unknown, note: unknown) => {
    const a = known(event, key);
    const version = await saveVersion(a.dir, { by: PERSON, note: typeof note === "string" ? note.slice(0, 200) : "Saved" });
    await service.touched(a.key);
    void opts.captureThumbnail(a.key);
    return version;
  });

  ipcMain.handle("artifacts:restore", async (event, key: unknown, n: unknown) => {
    const a = known(event, key);
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 1) throw new Error("No such version");
    const version = await restoreVersion(a.dir, n, PERSON);
    await service.touched(a.key);
    void opts.captureThumbnail(a.key);
    return version;
  });

  ipcMain.handle("artifacts:set-allow-internet", async (event, key: unknown, on: unknown) => {
    const a = known(event, key);
    if (typeof on !== "boolean") throw new Error("Invalid switch");
    if (on && a.manifest.origin === "imported") throw new Error("An imported artifact stays offline");
    await setAllowInternet(a.dir, on);
    return service.touched(a.key);
  });

  ipcMain.handle("artifacts:reveal", (event, key: unknown) => {
    const a = known(event, key);
    opts.reveal(a.dir);
  });

  ipcMain.handle("artifacts:trash", async (event, key: unknown) => {
    const a = known(event, key);
    await opts.trash(a.dir);
    return true;
  });

  ipcMain.handle("artifacts:thumbnail", async (event, key: unknown) => {
    const a = known(event, key);
    await opts.captureThumbnail(a.key);
    return service.summary(a.key)?.thumbnail ?? null;
  });

  ipcMain.handle("artifacts:last-check", async (event, key: unknown): Promise<ArtifactCheckReport | null> => {
    const a = known(event, key);
    return readLastCheckReport(a.dir);
  });

  ipcMain.handle("artifacts:check", async (event, key: unknown, rawOpts?: unknown): Promise<ArtifactCheckReport> => {
    const a = known(event, key);
    if (!opts.checkArtifact) throw new Error("Artifact checks aren't available");
    const input = rawOpts && typeof rawOpts === "object" ? (rawOpts as Record<string, unknown>) : {};
    const parsed: ArtifactCheckOptions = {
      version: typeof input.version === "number" && Number.isSafeInteger(input.version) && input.version >= 1 ? input.version : undefined,
      checkLight: typeof input.checkLight === "boolean" ? input.checkLight : undefined,
      checkPhone: typeof input.checkPhone === "boolean" ? input.checkPhone : undefined,
      checkTile: typeof input.checkTile === "boolean" ? input.checkTile : undefined,
      states: Array.isArray(input.states) ? input.states.filter((s): s is string => typeof s === "string").slice(0, 8) : undefined,
      settleMs: typeof input.settleMs === "number" && Number.isFinite(input.settleMs) ? input.settleMs : undefined,
    };
    return opts.checkArtifact(a.key, parsed);
  });

  ipcMain.handle("artifacts:export", async (event, key: unknown, format: unknown): Promise<ArtifactExportResult> => {
    const a = known(event, key);
    if (!opts.exportArtifact) throw new Error("Artifact export isn't available");
    if (typeof format !== "string") throw new Error("Unsupported export format");
    const allowed = exportOptionsFor(a.manifest.kind, a.manifest.entry);
    if (!allowed.some((opt) => opt.format === format)) {
      throw new Error(`Export format "${format}" isn't supported for this artifact`);
    }
    return opts.exportArtifact(a.key, format as ArtifactExportFormat);
  });
}

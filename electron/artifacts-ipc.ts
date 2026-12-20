import type { IpcMain, IpcMainInvokeEvent } from "electron";
import type { ArtifactSummary, ArtifactVersion } from "../shared/artifacts";
import { listVersions, restoreVersion, saveVersion, setAllowInternet } from "./artifact-store";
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
}

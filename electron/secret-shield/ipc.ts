/** Secret Shield for the app's window: what's waiting, the answer, and the switch. */
import fs from "node:fs";
import path from "node:path";
import { secretAnswerWords, type SecretShield } from "./allow-once";
import { useGitHooks, writeGitHooks } from "./hooks";

export interface ShieldStatus {
  enabled: boolean;
  /** Node.js runs the check; without it there's none to turn on. */
  available: boolean;
}

/** Sets up the hooks for terminals opened from here on. `node` is found once the login shell has been read. */
export function startSecretShield(dir: string, script: string, node: () => Promise<{ path: string; asNode: boolean } | null>, failed: (why: string) => void): () => Promise<boolean> {
  const ready = (async () => {
    if (process.platform === "win32" || !fs.existsSync(script)) return null;
    const found = await node();
    if (!found) return null;
    writeGitHooks(dir, { node: found.path, script, asNode: found.asNode });
    return dir;
  })().catch((err: unknown) => {
    failed(err instanceof Error ? err.message : String(err));
    return null;
  });
  useGitHooks(ready);
  return async () => (await ready) !== null;
}

/** So the next clean check tells us, and one waiting for what was taken out goes away. */
export function markAsking(dir: string, asking: boolean): void {
  try {
    if (asking) fs.writeFileSync(path.join(dir, "asking"), "");
    else fs.rmSync(path.join(dir, "asking"), { force: true });
  } catch {
    // The card stays until it's answered.
  }
}

export function registerSecretShieldIpc(deps: {
  handle: (channel: string, fn: (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown) => void;
  allowed: (event: Electron.IpcMainInvokeEvent) => boolean;
  shield: SecretShield;
  dir: string;
  available: () => Promise<boolean>;
  tell: (terminalId: string, text: string) => Promise<void>;
}): void {
  const off = path.join(deps.dir, "off");
  const on = (channel: string, fn: (...args: unknown[]) => unknown) =>
    deps.handle(channel, (event, ...args) => {
      if (!deps.allowed(event)) throw new Error("Secret Shield is only for the app window");
      return fn(...args);
    });
  const status = async (): Promise<ShieldStatus> => ({ enabled: !fs.existsSync(off), available: await deps.available() });
  on("secret-shield:list", () => deps.shield.all());
  on("secret-shield:answer", (id, decision) => {
    if (typeof id !== "string" || id.length > 64 || (decision !== "once" && decision !== "keep")) throw new Error("That isn't an answer");
    const ask = deps.shield.answer(id, decision);
    if (ask) void deps.tell(ask.terminalId, secretAnswerWords(ask, decision)).catch(() => undefined);
    return ask !== null;
  });
  on("secret-shield:status", status);
  on("secret-shield:set-enabled", (enabled) => {
    if (typeof enabled !== "boolean") throw new Error("Secret Shield is on or off");
    fs.mkdirSync(deps.dir, { recursive: true });
    if (enabled) fs.rmSync(off, { force: true });
    else {
      fs.writeFileSync(off, "");
      deps.shield.clear();
    }
    return status();
  });
}

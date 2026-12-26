import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  isHostAgentType,
  type HostMobileStatusV1,
  type PullOnWakeIntentV1,
} from "../shared/host-contract";
import type { ChatEvent } from "../shared/chat-events";
import type { MobileFolder, MobilePullIntent, RelayConfig } from "../shared/mobile-protocol";
import type { ManagerRef, SpawnAgentResult, WorkdeskRef } from "../electron/mobile-bridge/bridge";
import type { SocketLike } from "../electron/mobile-bridge/relay-client";
import { MobileService, type SecretBox } from "../electron/mobile-bridge/service";
import type { HostAgentManager } from "./host-agents";

export interface HostMobileControllerDeps {
  hostDir: string;
  hostId: string;
  hostLabel: string;
  agents: HostAgentManager;
  listAuthorizedFolders: () => string[];
  listPullIntents: () => PullOnWakeIntentV1[];
  cancelPullIntent: (intentId: string) => PullOnWakeIntentV1 | null;
  relay?: () => RelayConfig | null;
  connect?: (url: string) => SocketLike;
  secrets?: SecretBox | null;
  log?: (line: string) => void;
}

export function folderIdForPath(realFolder: string): string {
  return `folder-${createHash("sha256").update(realFolder).digest("hex").slice(0, 12)}`;
}

function toMobilePullIntent(intent: PullOnWakeIntentV1): MobilePullIntent {
  return {
    intentId: intent.intentId,
    requestId: intent.intentId,
    terminalId: intent.terminalId,
    ...(intent.remoteBranch ? { remoteBranch: intent.remoteBranch } : {}),
    ...(intent.commitOid ? { commitOid: intent.commitOid } : {}),
    status: intent.status,
    createdAt: intent.createdAt,
    expiresAt: intent.expiresAt,
    updatedAt: intent.updatedAt,
    ...(intent.resultBranch ? { resultBranch: intent.resultBranch } : {}),
    ...(intent.resultWorktreePath ? { worktreeLabel: path.basename(intent.resultWorktreePath) } : {}),
    ...(intent.reason ? { reason: intent.reason } : {}),
  };
}

function hasPersistedEnabledMobile(hostDir: string): boolean {
  const file = path.join(hostDir, "mobile.json");
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) return false;
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { enabled?: unknown };
    return parsed?.enabled === true;
  } catch {
    return false;
  }
}

export class HostMobileController {
  readonly workdeskId: string;
  private service: MobileService | null = null;
  private closing = false;

  constructor(private readonly deps: HostMobileControllerDeps) {
    this.workdeskId = `always-on:${deps.hostId}`;
  }

  /** Resumes mobile relay if previously enabled in `<dataDir>/host/mobile.json` or explicitly opted in. */
  async init(enableOnStart = false): Promise<void> {
    if (this.closing) return;
    if (enableOnStart) {
      await this.setEnabled(true);
      return;
    }
    if (hasPersistedEnabledMobile(this.deps.hostDir)) {
      const svc = this.ensureService();
      await svc.resume();
    }
  }

  private folderEntries(): Array<{ folderId: string; realPath: string; folder: MobileFolder }> {
    const folders = this.deps.listAuthorizedFolders();
    return folders.map((realPath, index) => {
      const folderId = folderIdForPath(realPath);
      const projectName = path.basename(realPath) || realPath;
      return {
        folderId,
        realPath,
        folder: {
          folderId,
          projectName,
          isPrimary: index === 0,
        },
      };
    });
  }

  private buildThreads(): ManagerRef[] {
    const entries = this.folderEntries();
    const byPath = new Map(entries.map((entry) => [entry.realPath, entry]));
    const sessions = this.deps.agents.listAgents();
    return sessions.map((session, index) => {
      const folderEntry = byPath.get(session.cwd);
      return {
        terminalId: session.sessionKey,
        workdeskId: this.workdeskId,
        workdeskName: "Always-on",
        name: session.name,
        agent: session.agent,
        chat: true,
        canChat: true,
        isManager: index === 0,
        ...(folderEntry
          ? { folderId: folderEntry.folderId, folderName: folderEntry.folder.projectName }
          : { folderName: path.basename(session.cwd) || session.cwd }),
      };
    });
  }

  private buildWorkdesks(): WorkdeskRef[] {
    const entries = this.folderEntries();
    const threads = this.buildThreads();
    return [
      {
        workdeskId: this.workdeskId,
        name: "Always-on",
        active: true,
        managerId: threads[0]?.terminalId ?? null,
        folders: entries.map((entry) => entry.folder),
        threads,
        noteCount: 0,
      },
    ];
  }

  private ensureService(): MobileService {
    if (this.service) return this.service;
    const svc = new MobileService({
      dir: this.deps.hostDir,
      secrets: this.deps.secrets ?? null,
      ...(this.deps.relay ? { relay: this.deps.relay } : {}),
      ...(this.deps.connect ? { connect: this.deps.connect } : {}),
      managers: async () => this.buildThreads(),
      workdesks: async () => this.buildWorkdesks(),
      spawnAgent: async (req): Promise<SpawnAgentResult> => {
        if (req.workdeskId !== this.workdeskId) {
          return { ok: false, refusal: "unknown_workdesk" };
        }
        const folder = this.folderEntries().find((entry) => entry.folderId === req.folderId);
        if (!folder) {
          return { ok: false, refusal: "unknown_folder" };
        }
        if (!isHostAgentType(req.agent)) {
          return { ok: false, refusal: "unsupported", detail: "Host supports claude, codex, antigravity, and opencode." };
        }
        try {
          const started = await this.deps.agents.startAgent({
            agent: req.agent,
            cwd: folder.realPath,
            ...(req.name ? { name: req.name } : {}),
            ...(req.prompt ? { prompt: req.prompt } : {}),
          });
          const thread: ManagerRef = {
            terminalId: started.sessionKey,
            workdeskId: this.workdeskId,
            workdeskName: "Always-on",
            name: started.name,
            agent: started.agent,
            chat: true,
            canChat: true,
            folderId: folder.folderId,
            folderName: folder.folder.projectName,
          };
          return { ok: true, thread };
        } catch (error) {
          return {
            ok: false,
            refusal: "not_running",
            detail: error instanceof Error ? error.message : String(error),
          };
        }
      },
      startChat: async (terminalId) => {
        try {
          await this.deps.agents.wakeAgent(terminalId);
          return { ok: true };
        } catch (error) {
          return {
            ok: false,
            refusal: "not_running",
            detail: error instanceof Error ? error.message : String(error),
          };
        }
      },
      configureChat: async (terminalId, change) => {
        try {
          this.deps.agents.configureAgent(terminalId, change);
          return { ok: true };
        } catch (error) {
          return {
            ok: false,
            refusal: "malformed",
            detail: error instanceof Error ? error.message : String(error),
          };
        }
      },
      listPullIntents: () => this.deps.listPullIntents().map(toMobilePullIntent),
      cancelPullOnWake: async (intentId) => {
        try {
          const cancelled = this.deps.cancelPullIntent(intentId);
          if (!cancelled) return { ok: false, refusal: "unknown_pull_intent" };
          return { ok: true, intent: toMobilePullIntent(cancelled) };
        } catch (error) {
          return { ok: false, refusal: "malformed", detail: error instanceof Error ? error.message : String(error) };
        }
      },
      chat: this.deps.agents.asBridgeChat(),
      changed: () => {},
      log: this.deps.log,
    });
    if (!svc.status().macName || svc.status().macName !== this.deps.hostLabel) {
      svc.setMacName(this.deps.hostLabel);
    }
    this.service = svc;
    return svc;
  }

  status(): HostMobileStatusV1 {
    if (!this.service) {
      return {
        enabled: false,
        relay: "off",
        hostName: this.deps.hostLabel,
        roomId: null,
        pairedDevices: 0,
        devices: [],
        pairing: null,
      };
    }
    const current = this.service.status();
    return {
      enabled: current.enabled,
      relay: current.relay,
      hostName: current.macName,
      roomId: this.service.roomId,
      pairedDevices: current.devices.length,
      devices: current.devices.map((d) => ({
        deviceId: d.deviceId,
        name: d.name,
        pairedAt: d.pairedAt,
        ...(d.lastSeenAt ? { lastSeenAt: d.lastSeenAt } : {}),
        online: d.online === true,
      })),
      pairing: current.pairing,
    };
  }

  async setEnabled(enabled: boolean): Promise<HostMobileStatusV1> {
    if (this.closing) throw new Error("Host is stopping");
    if (!enabled && !this.service) return this.status();
    const svc = this.ensureService();
    await svc.setEnabled(enabled);
    return this.status();
  }

  async startPairing(): Promise<HostMobileStatusV1> {
    if (this.closing) throw new Error("Host is stopping");
    const svc = this.ensureService();
    if (!svc.status().enabled) {
      await svc.setEnabled(true);
    }
    svc.startPairing();
    return this.status();
  }

  cancelPairing(): HostMobileStatusV1 {
    if (!this.service) return this.status();
    this.service.cancelPairing();
    return this.status();
  }

  onAgentEvent(sessionKey: string, event: ChatEvent): void {
    this.service?.onChatEvent(sessionKey, event);
  }

  onAgentsChanged(): void {
    this.service?.onWorkdesksChanged();
  }

  onPullIntentsChanged(): void {
    this.service?.onPullIntentsChanged();
  }

  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    if (this.service) {
      await this.service.shutdown();
    }
  }
}

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomBytes, randomUUID } from "node:crypto";
import {
  HOST_SCHEMA_V1,
  isValidHostId,
  type HostAgentDetailV1,
  type HostAgentSessionV1,
  type HostIdentityV1,
  type HostMobileStatusV1,
  type HostStatusV1,
  type PullOnWakeIntentV1,
} from "../shared/host-contract";
import type { SettleAskResult } from "../shared/chat-events";
import type { RelayConfig } from "../shared/mobile-protocol";
import type { ChatLaunch, ChatStartRequest } from "../electron/manager-chat/chat-engine";
import type { SpawnFn } from "../electron/manager-chat/drivers";
import type { SocketLike } from "../electron/mobile-bridge/relay-client";
import type { SecretBox } from "../electron/mobile-bridge/service";
import { ProjectStore } from "../headless-runtime/project-store";
import { CloudRegistry } from "../electron/cloud-sessions/cloud-registry";
import { HandoffService } from "../electron/cloud-sessions/handoff-service";
import { HostAgentManager } from "./host-agents";
import { HostMobileController } from "./host-mobile";
import { PullOnWakeQueue, validatePullIntentInput, type PullIntentInput } from "./pull-queue";

export interface HostCoreOptions {
  dataDir: string;
  folders?: string[];
  projectStore?: ProjectStore;
  cloudRegistry?: CloudRegistry;
  label?: string;
  spawn?: SpawnFn;
  prepare?: (request: ChatStartRequest) => Promise<ChatLaunch>;
  agentStopTimeoutMs?: number;
  enableMobile?: boolean;
  mobileRelay?: () => RelayConfig | null;
  mobileConnect?: (url: string) => SocketLike;
  mobileSecrets?: SecretBox | null;
  log?: (line: string) => void;
}
export function atomicHostJson(file: string, value: unknown): void {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    const fd = fs.openSync(temporary, "wx", 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(value, null, 2) + "\n"); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temporary, file);
    const dir = fs.openSync(path.dirname(file), "r"); try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
  } finally { fs.rmSync(temporary, { force: true }); }
}
function privateDirectory(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(dir).isDirectory() || fs.lstatSync(dir).isSymbolicLink()) throw new Error("Host directory must be a real directory");
  fs.chmodSync(dir, 0o700);
}
function readPrivate(file: string): string {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0) throw new Error("Host credentials must be private regular files");
  return fs.readFileSync(file, "utf8");
}
export class HostCore {
  readonly hostDir: string;
  readonly identity: HostIdentityV1;
  readonly token: string;
  readonly projectStore: ProjectStore;
  private registry: CloudRegistry;
  get cloudRegistry(): CloudRegistry { return this.registry; }
  readonly handoffs: HandoffService;
  readonly pullQueue: PullOnWakeQueue;
  readonly agents: HostAgentManager;
  readonly mobile: HostMobileController;
  private readonly folders = new Map<string, string>();
  private readonly pinnedFolders = new Map<string, string>();
  private drain: Promise<void> | null = null;
  private drainRequested = false;
  private closing = false;
  constructor(readonly options: HostCoreOptions) {
    this.hostDir = path.join(path.resolve(options.dataDir), "host"); privateDirectory(this.hostDir);
    const identityFile = path.join(this.hostDir, "identity.json");
    try { this.identity = JSON.parse(readPrivate(identityFile)); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      this.identity = { schema: HOST_SCHEMA_V1, hostId: randomUUID(), label: options.label ?? os.hostname(), platform: ["darwin", "linux", "win32"].includes(process.platform) ? process.platform as "darwin" | "linux" | "win32" : "unknown", createdAt: Date.now() };
      atomicHostJson(identityFile, this.identity);
    }
    if (this.identity.schema !== HOST_SCHEMA_V1 || !isValidHostId(this.identity.hostId) || typeof this.identity.label !== "string" || !Number.isSafeInteger(this.identity.createdAt)) throw new Error("Invalid host identity");
    const tokenFile = path.join(this.hostDir, "token");
    try { this.token = readPrivate(tokenFile).trim(); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      this.token = randomBytes(32).toString("base64url");
      const fd = fs.openSync(tokenFile, "wx", 0o600); try { fs.writeFileSync(fd, this.token + "\n"); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    }
    if (!/^[A-Za-z0-9_-]{43,128}$/.test(this.token)) throw new Error("Invalid host token");
    this.projectStore = options.projectStore ?? new ProjectStore();
    this.registry = options.cloudRegistry ?? new CloudRegistry(path.join(options.dataDir, "cloud-executions.json"));
    this.refreshRegistrations();
    this.handoffs = new HandoffService({ journalFile: path.join(this.hostDir, "handoffs.sqlite"), worktreeRoot: path.join(this.hostDir, "worktrees"), getExecution: (id) => this.cloudRegistry.get(id), quiesce: async () => { throw new Error("Host imports do not launch or interrupt agents"); } });
    this.pullQueue = new PullOnWakeQueue(this.hostDir);
    this.pullQueue.recoverInterrupted();
    this.agents = new HostAgentManager({
      hostDir: this.hostDir,
      hostId: this.identity.hostId,
      authorizeFolder: (cwd) => this.authorizeFolder(cwd),
      refreshFolders: () => this.refreshRegistrations(),
      spawn: options.spawn,
      prepare: options.prepare,
      stopTimeoutMs: options.agentStopTimeoutMs,
      onEvent: (sessionKey, event) => this.mobile?.onAgentEvent(sessionKey, event),
      onChanged: () => this.mobile?.onAgentsChanged(),
      log: options.log,
    });
    this.mobile = new HostMobileController({
      hostDir: this.hostDir,
      hostId: this.identity.hostId,
      hostLabel: this.identity.label,
      agents: this.agents,
      listAuthorizedFolders: () => this.listAuthorizedFolders(),
      listPullIntents: () => this.pullQueue.list(),
      cancelPullIntent: (intentId) => {
        const existing = this.pullQueue.get(intentId);
        if (!existing) return null;
        return this.pullQueue.cancel(intentId);
      },
      relay: options.mobileRelay,
      connect: options.mobileConnect,
      secrets: options.mobileSecrets,
      log: options.log,
    });
  }
  /** Desktop may save folders and executions while the daemon remains running. */
  private refreshRegistrations(): void {
    const projects = this.options.projectStore ?? new ProjectStore();
    if (!this.options.projectStore) {
      try {
        const saved = JSON.parse(fs.readFileSync(path.join(this.options.dataDir, "state.json"), "utf8"));
        const canvases = saved?.workspace?.canvases ?? saved?.canvases;
        const topScene = Array.isArray(saved?.scene?.projects) ? saved.scene.projects : null;
        const canvasProjects = Array.isArray(canvases)
          ? canvases.flatMap((canvas: { scene?: { projects?: unknown }; projects?: unknown }) => canvas?.scene?.projects ?? canvas?.projects ?? [])
          : null;
        const list = Array.isArray(saved)
          ? saved
          : (topScene || canvasProjects)
            ? [...(topScene ?? []), ...(canvasProjects ?? [])]
            : null;
        if (!Array.isArray(list)) throw new Error("Unsupported project state format");
        const seenIds = new Set<string>();
        for (const project of list) {
          if (!project || typeof project.path !== "string" || !Array.isArray(project.worktrees) || project.worktrees.some((w: { path?: unknown; terminals?: unknown }) => typeof w.path !== "string" || !Array.isArray(w.terminals))) throw new Error("Invalid project state");
          if (typeof project.id === "string") {
            if (seenIds.has(project.id)) continue;
            seenIds.add(project.id);
          }
          projects.addProject({ ...project, worktrees: project.worktrees.map((worktree: { terminals: Array<{ ptyId: unknown }> }) => ({ ...worktree, terminals: worktree.terminals.map((terminal) => ({ ...terminal, ptyId: null })) })) });
        }
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      for (const previous of this.projectStore.getProjects()) this.projectStore.removeProject(previous.id);
      for (const project of projects.getProjects()) this.projectStore.addProject(project);
    }
    this.folders.clear();
    for (const folder of this.options.folders ?? []) this.registerFolder(folder);
    for (const project of projects.getProjects()) {
      this.registerFolderIfPresent(project.path);
      for (const worktree of project.worktrees) this.registerFolderIfPresent(worktree.path);
    }
    if (!this.options.cloudRegistry) this.registry = new CloudRegistry(path.join(this.options.dataDir, "cloud-executions.json"));
  }
  private registerFolderIfPresent(folder: string): void {
    try {
      this.registerFolder(folder);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") return;
      throw error;
    }
  }
  private registerFolder(folder: string): void {
    if (!path.isAbsolute(folder) || folder.includes("\0")) throw new Error("Registered folder must be absolute");
    const resolved = fs.realpathSync(folder);
    if (!fs.statSync(resolved).isDirectory()) throw new Error("Registered folder must exist");
    const key = path.resolve(folder); const pinned = this.pinnedFolders.get(key);
    if (pinned && pinned !== resolved) throw new Error("Registered folder changed. Folder is not authorized");
    this.pinnedFolders.set(key, resolved); this.folders.set(key, resolved);
  }
  authorizeFolder(cwd: string): string {
    if (typeof cwd !== "string" || !path.isAbsolute(cwd)) throw new Error("Folder is not authorized");
    const resolvedInput = path.resolve(cwd);
    const registered = this.folders.get(resolvedInput);
    if (registered) {
      if (fs.realpathSync(cwd) !== registered) throw new Error("Folder is not authorized");
      return registered;
    }
    const realInput = fs.realpathSync(cwd);
    for (const [key, real] of this.folders) {
      if (real === realInput && fs.realpathSync(key) === real) {
        return real;
      }
    }
    throw new Error("Folder is not authorized");
  }
  listAuthorizedFolders(): string[] {
    this.refreshRegistrations();
    return [...new Set(this.folders.values())];
  }
  listAgents(): HostAgentSessionV1[] {
    return this.agents.listAgents();
  }
  startAgent(input: unknown): Promise<HostAgentSessionV1> {
    if (this.closing) throw new Error("Host is stopping");
    return this.agents.startAgent(input);
  }
  getAgentDetail(sessionKey: string): HostAgentDetailV1 | null {
    return this.agents.getAgentDetail(sessionKey);
  }
  sendAgentMessage(sessionKey: string, input: unknown): Promise<HostAgentSessionV1> {
    if (this.closing) throw new Error("Host is stopping");
    return this.agents.sendMessage(sessionKey, input);
  }
  stopAgent(sessionKey: string): Promise<HostAgentSessionV1 | null> {
    return this.agents.stopAgent(sessionKey);
  }
  answerAgent(sessionKey: string, input: unknown): { result: SettleAskResult; session: HostAgentSessionV1 } {
    if (this.closing) throw new Error("Host is stopping");
    return this.agents.answerAgent(sessionKey, input);
  }
  initMobile(enableOnStart?: boolean): Promise<void> {
    return this.mobile.init(enableOnStart ?? this.options.enableMobile === true);
  }
  getMobileStatus(): HostMobileStatusV1 {
    return this.mobile.status();
  }
  setMobileEnabled(enabled: boolean): Promise<HostMobileStatusV1> {
    if (this.closing) throw new Error("Host is stopping");
    return this.mobile.setEnabled(enabled);
  }
  startMobilePairing(): Promise<HostMobileStatusV1> {
    if (this.closing) throw new Error("Host is stopping");
    return this.mobile.startPairing();
  }
  cancelMobilePairing(): HostMobileStatusV1 {
    return this.mobile.cancelPairing();
  }
  validateIntent(input: unknown): asserts input is PullIntentInput {
    validatePullIntentInput(input);
    this.refreshRegistrations();
    const folder = this.authorizeFolder(input.cwd);
    const launch = this.cloudRegistry.getLaunchRequest(input.terminalId);
    if (!launch || this.authorizeFolder(launch.cwd) !== folder) throw new Error("Terminal is not registered for this folder");
    const terminal = this.projectStore.getTerminal(input.terminalId);
    if (terminal && this.authorizeFolder(terminal.worktreePath) !== folder) throw new Error("Terminal workdesk does not match folder");
  }
  enqueue(input: unknown): PullOnWakeIntentV1 {
    if (this.closing) throw new Error("Host is stopping");
    this.validateIntent(input);
    const intent = this.pullQueue.enqueue({ ...input, cwd: path.resolve(input.cwd) });
    this.mobile.onPullIntentsChanged();
    return intent;
  }
  drainPullIntents(): Promise<void> {
    if (this.closing) return Promise.resolve();
    this.drainRequested = true;
    if (this.drain) return this.drain;
    this.drain = Promise.resolve().then(async () => {
      do { this.drainRequested = false; await this.runDrain(); } while (this.drainRequested && !this.closing);
    }).finally(() => { this.drain = null; });
    return this.drain;
  }
  private async runDrain(): Promise<void> {
    this.pullQueue.expireStale();
    for (const pending of this.pullQueue.list()) {
      if (this.closing || !["pending", "waiting_host", "accepted"].includes(pending.status)) continue;
      let current = this.pullQueue.get(pending.intentId)!;
      if (current.status !== pending.status) continue;
      try {
        const { terminalId, cwd, remoteBranch, commitOid, mode, worktreeName, importOutboxSlugs, expectedOwnershipEpoch, expiresAt } = current;
        this.validateIntent({ terminalId, cwd, remoteBranch, commitOid, mode, worktreeName, importOutboxSlugs, expectedOwnershipEpoch, expiresAt });
        if (this.cloudRegistry.get(terminalId)?.ownership.epoch !== expectedOwnershipEpoch) throw new Error("Ownership epoch changed. Review before import.");
        if (current.expiresAt <= Date.now()) { this.pullQueue.expireStale(); continue; }
        if (current.status !== "accepted") current = this.pullQueue.markState(current.intentId, "accepted", {}, current.status);
        current = this.pullQueue.markState(current.intentId, "running", {}, "accepted");
        const worktreeRoot = path.join(this.hostDir, "worktrees");
        if (fs.existsSync(worktreeRoot) && fs.lstatSync(worktreeRoot).isSymbolicLink()) throw new Error("Worktree root cannot be a symbolic link");
        const result = await this.handoffs.executeBringToMac({ terminalId, cwd, remoteBranch, commitOid, mode, worktreeName, importOutboxSlugs });
        this.pullQueue.markState(current.intentId, result.ok ? "completed" : "needs_review", {
          ...(result.worktreePath ? { resultWorktreePath: result.worktreePath } : {}), ...(result.branch ? { resultBranch: result.branch } : {}),
          reason: result.ok ? "Imported in isolation. Remote work was not cancelled." : "Import needs review. Inspect the repository and handoff journal before retrying.",
        }, "running");
        this.mobile.onPullIntentsChanged();
      } catch {
        const persisted = this.pullQueue.get(current.intentId);
        if (persisted && ["pending", "waiting_host", "accepted", "running"].includes(persisted.status)) {
          this.pullQueue.markState(current.intentId, "needs_review", { reason: "Import held for review. Check folder access, ownership epoch, remote availability, and partial imports." }, persisted.status);
          this.mobile.onPullIntentsChanged();
        }
      }
    }
  }
  status(baseUrl: string, startedAt: number): HostStatusV1 {
    const now = Date.now();
    const liveAgents = this.agents.activeCount();
    const liveTerminals = this.projectStore.listTerminals().filter((t) => t.ptyId !== null).length + liveAgents;
    const mobileStatus = this.mobile.status();
    return {
      schema: HOST_SCHEMA_V1,
      state: "running",
      hostId: this.identity.hostId,
      label: this.identity.label,
      baseUrl,
      isLocal: ["127.0.0.1", "localhost", "[::1]"].includes(new URL(baseUrl).hostname),
      version: "1.0.0",
      platform: this.identity.platform,
      pid: process.pid,
      uptimeMs: Math.max(0, now - startedAt),
      activeTerminals: liveTerminals,
      activeAgents: liveAgents,
      activeHandoffs: this.pullQueue.list().filter((intent) => intent.status === "running").length,
      pendingPullIntents: this.pullQueue.list().filter((i) => ["pending", "waiting_host", "accepted", "running"].includes(i.status)).length,
      mobileEnabled: mobileStatus.enabled,
      mobileRelayState: mobileStatus.relay,
      pairedDevices: mobileStatus.pairedDevices,
      checkedAt: now,
    };
  }
  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    if (this.drain) await this.drain;
    await this.mobile.close();
    await this.agents.close();
    this.pullQueue.close();
    this.handoffs.machine.close();
  }
}

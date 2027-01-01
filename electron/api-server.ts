import { REACTION_NAMES, type ChatReactionEmoji, type ChatReactionName } from "../shared/chat-reactions";
import { validateMessageAttachments } from "./workdesk-bridge/bridge-service.js";
import { APPROVED_WORKERS, CODING_WORKERS, delegationDenied, launchPolicy, requireActor, requireOwnedNode, requireRealFolderScope } from "./delegation-policy";
import { reportProcedureApplied } from "./procedure-feedback";
import { getProcedure, observeProcedureEnvironment, recheckProcedureDrift } from "./procedure-serving";
import type { BrowserActRules } from "../shared/browser-permission";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "http";
import path from "node:path";
import type { BrowserWindow } from "electron";
import type { PtyManager } from "./pty-manager";
import type { ProjectScanner } from "./project-scanner";
import { getApiDiff } from "./git-diff";
import type { TelemetryService } from "./telemetry-service";
import { buildGitWorktreeRemoveArgs } from "../axiom/src/cleanup";
import {
  buildGitWorktreeAddArgs,
  validateWorktreePath,
} from "../axiom/src/spawn";
import type { TaskStore } from "./task-store";
import type { TaskRunner, TaskTerminal } from "./task-runner";
import { REQUESTS_MAX, type CanvasRequests } from "./canvas-requests";
import { parseCanvasChange, parseCanvasDelete, parseCanvasDraw, parseCanvasRead, type CanvasAsk, type CanvasRequest } from "../shared/canvas-ops";
import { TaskError, columnOf, sortTasks } from "../shared/task";
import { parseNewTask } from "../shared/task-ops";
import { sendToWindow } from "./window-events";
import {
  createDefaultComposerSubmitDeps,
  submitComposerRequest,
} from "./composer-submit";
import type { ComposerSubmitRequest, TrackedHandoffStatus } from "../src/types";
import type { RecallService } from "./recall-service";
import { passesFilters as passesRecallFilters, type RecallDoc, type RecallHit, type RecallQuery } from "../shared/recall";
import { DefaultMemoryEngine, fuseRecallHits, sessionRecallDoc, searchMemory, type MemoryEngine } from "./memory-engine";
import { createApiAuthToken, isAuthorizedBearer } from "./api-auth";
import type { ConnectedBrowserBroker } from "./connected-browser-broker";
import { BrowserService, checkBrowserCaller, type BrowserTileContext, type GuestPage } from "./browser-service";
import type { AgentLoginCandidate, CredentialSource } from "../shared/browser-logins";
import type { AgentActivityTracker } from "./agent-activity";
import { deriveAgentRowState, hasRuntime, type AgentRowState, type LivenessView, type WatchUntil } from "../shared/agent-activity";
import type { NodeWatches } from "./node-watches";
import type { WakeOutbox } from "./wake-outbox";
import { READ_ONLY_BROWSER_ACTIONS } from "../shared/browser-controller";
import { TERMINAL_ID_HEADER, TERMINAL_TOKEN_HEADER, terminalCredentials } from "./terminal-credentials";
import { CONNECTED_BROWSER_PROTOCOL_VERSION } from "../shared/browser-connection";
import { NodePromptSender, type PromptTargetNode } from "./node-prompt";
import { BridgeEndpoint, bridgeCallerFrom } from "../feynest-bridge/src/endpoint";
import {
  askAlongWire,
  handOffAlongWire,
  sendAlongWires,
  type WireDirection,
  type WireEnd,
  type WireSender,
  wireMessageText,
} from "./wire-message";
import { WireAsks, interruptedText, questionText, type PendingAsk } from "./wire-asks";
import { notManagerText } from "../shared/manager-role";
import { TrackedHandoffs, restartReminder, trackedNotice, type TrackedHandoff } from "./tracked-handoff";
import { WireStateFile, WIRE_STATE_VERSION, type WireState } from "./wire-state";
import { isTrustAgent, resolveTrustedParentRepo, trustAxiomFolder } from "./agent-folder-trust";
import { folderKey, notAFolderHere, pickFolder } from "../shared/workdesk-folders";
import { loadRole } from "../axiom/src/roles/loader";
import { AxiomStatusFeed, readAxiomStatus, workerNeedsYou } from "./axiom-wire-status";
import { readFinalAssistantReply } from "./reply-transcript";
import type { Reach } from "../shared/task";
import { canReadFinalReply } from "../shared/agent-reply";
import { snapshotSaysBusy, WireMailbox, type MailItem } from "./wire-mailbox";
import { envelopePreview, stepFromMessage } from "../shared/wire-envelope";
import { findAgentAdapter, watchConfidenceFor } from "../shared/agent-adapters";
import { busyStateOf, closeNode } from "./node-close";
import { managerEndRun, managerStartRun, type RunTracker } from "./run-tracker";
import { WorkerAdmission } from "./worker-admission";
import type { NodeEventLog } from "./node-events";
import { holdConnectionOpen, WAIT_IDLE_TIMEOUT_MS, waitForNodes } from "./node-wait";
import type { CaptureEvent, CaptureNodeRef } from "../shared/capture";
import type { WebReadTracker } from "./web-read-tracker";
import { journalWriteEvent, type JournalProvenance } from "./memory-notes";
import type { MemoryPlace, MemoryStore } from "./memory-store";
import type { ArtifactTools } from "./artifact-tools";
import type { WorkdeskBridgeService } from "./workdesk-bridge/bridge-service";
import type { WorkdeskMessageArtifactRef, WorkdeskMessageCard } from "../shared/workdesk-links";
import {
  BRIEF_BUDGET_WITH_NATIVE,
  MEMORY_SCOPES,
  buildBrief,
  kindFromLegacyType,
  slugify,
  type Brief,
  type LaunchBrief,
  type MemoryKind,
  type MemoryNote,
  type MemoryScope,
} from "../shared/memory";
import type { WorkerCaps } from "../shared/worker-cap";
import type { CloseInProgress } from "./delegation-lifecycle";
import type { DelegationStore } from "./delegation-store";
import { listUncommittedFiles, verifyWorktreeMerge } from "./merge-verifier";
import { copyWorktreeFiles } from "./worktree-lifecycle";
import type { SecretShield } from "./secret-shield/allow-once";
import {
  normalizeToolPack,
  packCanWrite,
  toolPackForRole,
  type ToolPackId,
} from "../shared/mcp-tool-packs";
import { delegationRowFacts, type IsolationMode } from "../shared/delegation";
import { BUG_AREAS, type BugArea } from "../shared/bug-report";
import type { BugReportService } from "./bug-reports/service";

interface IsolatedWorktree {
  repoPath: string;
  worktreePath: string;
  branch: string;
  baseBranch: string;
  /** What the checkout it branched from had that no commit has. */
  uncommitted: string[];
  /** What went wrong copying its .env files and the folder's own list, which git doesn't carry. */
  envProblems: string[];
}

/** What a caller of spawnWorker does around the launch, inside the worker limit's queue. */
interface SpawnSteps {
  /** The launch is allowed. Returns the folder to open in, when it isn't the one asked for. */
  prepare(callerFolder: string | undefined): Promise<string | undefined>;
  opened(result: { id: string; name?: string; folder?: string }): Promise<void>;
  /** Nothing was opened after all: undo `prepare`. */
  refused(): Promise<void>;
}

const worktreeGit = new Map<string, Promise<void>>();
export function changeWorktrees(repo: string, args: string[], timeout = 60_000): Promise<void> {
  const key = path.resolve(repo);
  const run = () => new Promise<void>((done, failed) => {
    // A separate process group lets timeout cancel git hooks/children too.
    const child = spawn("git", args, {
      cwd: key, detached: process.platform !== "win32", stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-65_536); });
    const timer = setTimeout(() => {
      try {
        if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") console.warn("[worktrees] could not kill timed-out git", error);
      }
      failed(new Error(`git worktree command timed out after ${timeout}ms`));
    }, timeout);
    child.once("error", error => { clearTimeout(timer); failed(error); });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      if (code === 0) done();
      else failed(new Error(`git ${args[0]} failed (${signal ?? code}): ${stderr.trim()}`));
    });
  });
  const mine = (worktreeGit.get(key) ?? Promise.resolve()).then(run);
  let settled!: Promise<void>;
  settled = mine
    .catch(() => undefined)
    .finally(() => {
      if (worktreeGit.get(key) === settled) worktreeGit.delete(key);
    });
  worktreeGit.set(key, settled);
  return mine;
}

export function pendingWorktreeGitCount(): number {
  return worktreeGit.size;
}

function gitRead(repo: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => execFile("git", args,
    { cwd: repo, encoding: "utf8", timeout: 5000 },
    (error, stdout) => error ? reject(error) : resolve(stdout.trim())));
}

/** The working tree a folder is in, however deep; null outside git. */
async function gitCheckoutOf(folder: string): Promise<string | null> {
  try {
    return await gitRead(folder, ["rev-parse", "--show-toplevel"]) || null;
  } catch {
    return null;
  }
}

interface ApiServerDeps {
  /** Main checks live provider/chat permission modes that renderer metadata cannot prove. */
  authorizeWorkerLaunch?: (parent: string, type: string, approved: boolean) => Promise<void>;
  getWindow: () => BrowserWindow | null;
  /**
   * Terminals running as a chat (electron/manager-chat/chat-engine.ts), which
   * have no PTY. A message sent to one goes into the chat, whose agent takes it
   * after the turn it's in, or starts a turn with it when idle.
   */
  chat?: {
    running(terminalId: string): boolean;
    isBusy?(terminalId: string): boolean;
    send(terminalId: string, text: string, opts?: { fromHost?: boolean }): boolean;
    /** It takes a message sent mid-turn into that turn (Codex steers); the others run it as the next turn. */
    steers(terminalId: string): boolean;
    /** Its last message failed and goes again shortly; one sent now takes its place and starts a turn. */
    waitingToRetry?(terminalId: string): boolean;
    /** Final assistant reply text from the live chat transcript (Antigravity & Custom ACP). */
    lastReply?(terminalId: string): { text: string; turn?: string } | null;
    /** The agent's reaction on the person's latest message; false when there's none to react to. */
    react?(terminalId: string, emoji: ChatReactionEmoji): boolean;
  };
  /** What agents are doing, in their terminals and chats alike (electron/agent-activity.ts). */
  activity?: Pick<AgentActivityTracker, "runningJobs" | "busyState" | "refresh" | "activity"> & {
    declareBackgroundJob?: (terminalId: string, job: { job?: string; kind: "finite" | "service"; label: string }) => { ok: boolean; declared: { name: string; class: "finite" | "service" } };
  };
  /** Host-owned non-blocking watches (T-108 Phase 2). */
  watches?: NodeWatches;
  /** Unified host-owned wake outbox (T-108 Phase 2). */
  wakeOutbox?: WakeOutbox;
  /** Durable delegation ledger & attempt protocol (Phase 2). */
  delegations?: DelegationStore;
  /** Registers a worker terminal's MCP tool pack before its process starts. */
  registerToolPack?: (terminalId: string, pack: ToolPackId | null) => void;
  /** Cancels a delegation and stops its worker; false when it had finished. */
  cancelDelegation?: (delegationId: string, reason: string) => boolean;
  /** An agent is closing a worker on purpose; `manager` when it manages the workdesk. */
  delegationClosing?: (targetId: string, by: string, manager: boolean) => CloseInProgress;
  /** An agent's message went into another agent; the turn and state are the receiver's from just before. */
  delegationPrompted?: (subscriberId: string, targetId: string, seqBefore: number | undefined, wasBusy: boolean) => void;
  /** An agent was told how another's work came out. */
  delegationDelivered?: (items: Array<{ subscriberId: string; targetId: string }>) => void;
  /** Resolves a worker terminal's assigned MCP tool pack (for native connector). */
  resolveToolPack?: (terminalId: string | null) => ToolPackId;
  /** The agent the person assigned to curate memory, if any (electron/curator-agent-runner.ts). */
  curatorAgent?: () => {
    terminal: string;
    authorize(caller: string | null): Promise<void>;
    read(caller: string | null): unknown;
    submit(caller: string | null, job: unknown, judgments: unknown): unknown;
  } | null;
  /** Main-owned metadata and live PTY ownership when the window is closed. */
  savedTaskTerminal?: (id: string) => Omit<TaskTerminal, "running" | "agent"> | null;
  /** A webContents by id (Electron's webContents.fromId): a browser tile's page. */
  pageById: (id: number) => GuestPage | null;
  /** Puts text on the clipboard for an agent's paste; returns how to put back what was there. */
  clipboardFor: (text: string) => () => void;
  /** An agent is driving a browser tile: Feynest's window keeps drawing at full rate a while. */
  markWindowActive?: () => void;
  holdWindowActive?: () => () => void;
  /** Whether the window's keyboard is on this tile's page: its focused element is that tile. */
  pageHasKeyboard?: (pageId: number) => Promise<boolean>;
  /** A screenshot's PNG (base64) on white, as a JPEG at most this wide (Electron's nativeImage). */
  jpegOf?: (pngBase64: string, width: number, quality: number) => { data: string; width: number; height: number };
  /** An agent took a browser screenshot (a JPEG, base64): its chat can show it on the paired phone. */
  onBrowserScreenshot?: (terminalId: string, shot: { data: string; mime: string; width?: number; height?: number }) => void;
  ptyManager: PtyManager;
  projectScanner: ProjectScanner;
  telemetryService: TelemetryService;
  taskStore: TaskStore;
  tasks: TaskRunner;
  dataUrlToPngBuffer: (dataUrl: string) => Buffer;
  /** A picture in one of the workdesk's folders, small, as a data URL; null when it isn't one. */
  pictureDataUrl: (filePath: string) => string | null;
  /** What agents have asked the person to allow on the canvas. */
  canvasRequests: CanvasRequests;
  /** Commits and pushes that hold a secret (electron/secret-shield). */
  secretShield?: SecretShield;
  /** The folder's own list of files to copy into a new worktree (Folder settings). */
  copyFilesFor?: (repo: string) => Promise<readonly string[]>;
  /** Whether a file is in one of the workdesk's folders, so it may be shown on its canvas. */
  fileOnWorkdesk: (filePath: string) => boolean;
  /** Where the last picture of the canvas each agent asked for is kept. */
  canvasPicturesDir: string;
  recallService: RecallService;
  connectedBrowserBroker: ConnectedBrowserBroker;
  /**
   * Records text one agent typed into another terminal, attributed to the
   * sender, and keeps the prompt hook from filing its echo as the user's.
   */
  recordAgentPrompt: (input: {
    targetTerminalId: string;
    by: CaptureNodeRef;
    text: string;
  }) => void;
  /** A terminal was launched through the CLI with this prompt; the person didn't type it there. */
  noteLaunchPrompt: (terminalId: string, text: string) => void;
  /** Appends an entry to the decision record, attributed to main. */
  recordDecision: (event: CaptureEvent) => void;
  /** How many workers a manager may have open; shared/worker-cap.ts. */
  workerCaps: WorkerCaps;
  /** Worker state changes (T3.5); terminals feed it from telemetry. */
  nodeEvents: NodeEventLog;
  /** The open run (T4.1); see electron/run-tracker.ts. */
  runs: Pick<RunTracker, "current" | "start" | "end" | "adoptRecentAuto" | "refused">;
  /** Which terminals read web content, for journal writes (SHR-63). */
  webReads: Pick<WebReadTracker, "provenance">;
  /** Which agent a node runs; the record's `harness`. */
  harnessOf: (ref: string) => string | null;
  /**
   * Where what the wires are waiting on is kept across restarts
   * (electron/wire-state.ts).
   */
  wireStatePath: string;
  /** Feynest's memory (shared/memory.ts, electron/memory-store.ts). */
  memoryStore: MemoryStore;
  /**
   * What the artifact tools do (electron/artifact-tools.ts). There is no
   * publish route: sending an artifact off the Mac is only ever the person's.
   */
  artifactTools?: ArtifactTools;
  /** Cross-workdesk Manager links & messaging (electron/workdesk-bridge/bridge-service.ts). */
  workdeskBridge?: WorkdeskBridgeService;
  /** Fallback resolver for which workdesk a terminal is Manager of (including background workdesks). */
  resolveManagerWorkdeskId?: (terminalId: string) => string | null;
  /** If a receiving Manager explicitly sends a message back to its pending requester, resolve that card in place. */
  tryCompleteLinkedReply?: (
    fromWorkdeskId: string,
    toWorkdeskId: string,
    reply: string,
    attachments?: WorkdeskMessageArtifactRef[],
    inReplyTo?: string,
  ) => Promise<WorkdeskMessageCard | null>;
  /**
   * The engine behind recall and query_memory (electron/memory-engine.ts).
   * Absent means the default engine: today's search.
   */
  memoryEngine?: MemoryEngine;
  /** Fired whenever a browser tile's driver/ask state updates (e.g. Notch Island). */
  onBrowserDriverChange?: () => void;
  /** Encrypted logins store for agent blind sign-in (Step 1). */
  loginStore?: CredentialSource & {
    listForAgent?(input: { identityId: string; pageUrl: string; workdeskId?: string }): { site: string | null; logins: AgentLoginCandidate[] };
  };
  /** Prompts Touch ID on macOS for bank/payment or Touch-ID-only sign-ins. */
  promptTouchId?: (reason: string) => Promise<{ ok: boolean; available: boolean }>;
  /** Marks a host as "Signed in here" after a saved-login sign-in succeeds. */
  onSignedIn?: (identityId: string, site: string) => void;
  /** Optional Sync-from-Chrome refresh before falling back to saved logins. */
  trySyncBeforeSignIn?: (identityId: string, site: string) => Promise<void>;
  /** In-app bug reporter (read-only diagnose + draft-only agent routes; NEVER publish). */
  bugReports?: () => BugReportService | null;
}

/** A connection quiet for this long is dropped; wait_for_nodes gets longer. */
const API_IDLE_TIMEOUT_MS = 30_000;
/** Below this a picture says how to get a closer one. */
const CANVAS_PICTURE_FAR = 0.4;
/** How many picture files are drawn into one picture of the canvas. */
const CANVAS_PICTURES_MAX = 24;
/** A tool call's arguments (a drawing, a long note) may be larger than an API body. */
const BRIDGE_BODY_MAX = 16 * 1024 * 1024;
const WAIT_NODES_ROUTE = /^\/terminal\/[^/]+\/wait-nodes$/;
const SECRET_CHECK_ROUTE = /^\/terminal\/[^/]+\/secret-check$/;
const CANVAS_READ_ROUTE = /^\/terminal\/[A-Za-z0-9._-]{1,128}\/canvas\/read$/;
const CANVAS_DO_ROUTE = /^\/terminal\/([A-Za-z0-9._-]{1,128})\/canvas\/(draw|change|delete)$/;
const START_TASK_ROUTE = /^\/terminal\/[^/]+\/start-task$/;
const END_TASK_ROUTE = /^\/terminal\/[^/]+\/end-task$/;

const BROWSER_CONNECTOR_ROUTES = new Set([
  "/browser-connect/complete",
  "/browser-connect/tab",
  "/browser-connect/poll",
  "/browser-connect/result",
  "/browser-connect/revoke",
]);

function isBrowserConnectorRoute(method: string, pathname: string): boolean {
  return method === "POST" && BROWSER_CONNECTOR_ROUTES.has(pathname);
}

/** What a read-only wire to a browser still allows. */


interface BrowserBinding {
  browserId: string | null;
  access: "read" | "drive" | null;
}

export class ApiServer {
  private server: http.Server | null = null;
  private deps: ApiServerDeps;
  private readonly authToken = createApiAuthToken();
  /** Agents' browser actions, carried out here in main (electron/browser-service.ts). */
  readonly browser: BrowserService;

  private readonly nodePrompts = new NodePromptSender({
    findNode: (id, workdeskId) => this.findNode(id, workdeskId),
    deliver: async (delivery) => {
      const result = await this.submitToTerminal({
        terminalId: delivery.terminalId,
        ptyId: delivery.ptyId,
        terminalType: delivery.terminalType as ComposerSubmitRequest["terminalType"],
        worktreePath: delivery.worktreePath,
        text: delivery.text,
        images: [],
      });
      return { ok: result.ok, detail: result.ok ? undefined : (result.detail ?? result.error) };
    },
    recordPrompt: ({ target, by, text }) =>
      this.deps.recordAgentPrompt({
        targetTerminalId: target,
        by: `terminal:${by}`,
        text,
      }),
  });

  private readonly workerAdmission: WorkerAdmission;

  /** Messages along wires to agents that are mid-turn (electron/wire-mailbox.ts). */
  readonly wireMailbox: WireMailbox;
  /** Questions asked over wires whose answers go back (electron/wire-asks.ts). */
  private readonly wireAsks: WireAsks;
  /** Hand-offs tracked by Axiom's result contract (electron/tracked-handoff.ts). */
  private readonly trackedHandoffs: TrackedHandoffs;
  private readonly axiomStatus = new AxiomStatusFeed();
  private readonly mailboxSweep: ReturnType<typeof setInterval>;
  /** Last turn state seen per terminal, to notice a turn ending. */
  private readonly lastTurnState = new Map<string, string | undefined>();
  /** Questions a busy chat took, to be answered by the turn after the one it's in. */
  private readonly chatAsksWaiting = new Map<string, Array<{ askId: string; text: string; from: CaptureNodeRef }>>();
  /** Agents between their terminal and their chat, or being restarted; true once the process they leave is gone. */
  private readonly movingAgents = new Map<string, boolean>();
  private readonly wireStateFile: WireStateFile;
  /** What was saved when the app last closed, until the first restart takes it in. */
  private savedWireState: WireState | null;
  private wireStateSave: ReturnType<typeof setTimeout> | null = null;
  /**
   * Whether the window is up and has said so (wires:window-ready). Until it
   * is, nothing is delivered: delivery needs the canvas to find terminals.
   */
  private windowReady = false;
  /** Set by a restart, told to the window once it is ready. */
  private restartFollowUp: { interrupted: PendingAsk[]; problem?: string } | null = null;
  /** While a restart's follow-up runs, messages to agents are held with the rest. */
  private followingUpRestart = false;
  /** Set as the app quits: what was saved then is what the next start gets. */
  private wireStateFrozen = false;
  /** Saving failed and the user was told; said once until it works again. */
  private wireStateSaveFailed = false;

  private readonly memoryEngine: MemoryEngine;

  constructor(deps: ApiServerDeps) {
    this.deps = deps;
    this.memoryEngine = deps.memoryEngine ?? new DefaultMemoryEngine();
    this.browser = new BrowserService({
      context: async (cardId) => (await this.execRenderer(`window.__tcApi.browserActionContext(${JSON.stringify(cardId)})`)) as BrowserTileContext,
      pageById: (id) => this.deps.pageById(id),
      hostWebContents: () => this.deps.getWindow()?.webContents ?? null,
      connected: (bindingId, action, params) => this.deps.connectedBrowserBroker.execute(bindingId, action, params),
      record: (entry) => this.deps.recordDecision({ kind: "browser_action", ...entry } as CaptureEvent),
      fileAllowed: (filePath) => this.deps.fileOnWorkdesk(filePath),
      clipboardFor: (text) => this.deps.clipboardFor(text),
      windowActive: () => this.deps.markWindowActive?.(),
      holdWindowActive: () => this.deps.holdWindowActive?.() ?? (() => {}),
      ...(this.deps.pageHasKeyboard ? { pageHasKeyboard: this.deps.pageHasKeyboard } : {}),
      ...(this.deps.jpegOf ? { jpegOf: this.deps.jpegOf } : {}),
      notify: (cardId, state) => {
        sendToWindow(this.deps.getWindow(), "browser:driver", { cardId, ...state });
        this.deps.onBrowserDriverChange?.();
      },
      actionsChanged: (entry) => sendToWindow(this.deps.getWindow(), "browser:action", entry),
      levels: async (cardId, actor) =>
        (await this.execRenderer(`window.__tcApi.browserAgentLevels(${JSON.stringify(cardId)}, ${JSON.stringify(actor)})`)) as BrowserActRules,
      // The person's words for the task the agent is on: a risky step they go against asks.
      taskOf: (actor) => (actor.startsWith("terminal:") ? this.deps.tasks.wordsOf(actor.slice("terminal:".length)) : null),
      // The window keeps it (src/browser/browserApprovals.ts) and lists it, to be taken back.
      keepApproval: (approval) => { void this.execRenderer(`window.__tcApi.keepBrowserApproval(${JSON.stringify(approval)})`).catch(() => {}); },
      onLateAskAnswered: (ask, answer) => {
        if (answer === "deny" || !ask.actor.startsWith("terminal:")) return;
        const terminalId = ask.actor.slice("terminal:".length);
        if (!this.deps.chat?.running(terminalId)) return;
        const notice = `[Browser permission granted (${answer}): "${ask.what}". Retry and complete that browser step now.]`;
        this.deps.chat.send(terminalId, notice, { fromHost: true });
      },
      wake: async (cardId) => { await this.execRenderer(`window.__tcApi.wakeBrowserTile(${JSON.stringify(cardId)})`); },
      sleep: async (cardId) => { await this.execRenderer(`window.__tcApi.sleepBrowserTile(${JSON.stringify(cardId)})`).catch(() => {}); },
      ...(this.deps.loginStore ? { loginStore: this.deps.loginStore } : {}),
      ...(this.deps.promptTouchId ? { promptTouchId: this.deps.promptTouchId } : {}),
      ...(this.deps.onSignedIn ? { onSignedIn: this.deps.onSignedIn } : {}),
      ...(this.deps.trySyncBeforeSignIn ? { trySyncBeforeSignIn: this.deps.trySyncBeforeSignIn } : {}),
    });
    this.wireStateFile = new WireStateFile(deps.wireStatePath);
    const loaded = this.wireStateFile.load();
    this.savedWireState = loaded.state;
    if (loaded.problem) this.restartFollowUp = { interrupted: [], problem: loaded.problem };
    this.wireMailbox = new WireMailbox({
      isReady: (id) => this.deps.chat?.running(id) === true,
      isBusy: (terminalId) => snapshotSaysBusy(this.deps.telemetryService.getTerminalSnapshot(terminalId)),
      turnStartedAt: (terminalId) =>
        Date.parse(this.deps.telemetryService.getTerminalSnapshot(terminalId)?.turn_started_at ?? "") || null,
      deliver: (item) => this.typeMailItem(item),
      changed: (terminalId, view) => {
        sendToWindow(this.deps.getWindow(), "wire-mailbox:changed", {
          terminalId,
          waiting: view.waiting.map(({ id, from, preview, at }) => ({ id, from, preview, at })),
          held: view.held,
        });
        this.scheduleWireStateSave();
      },
      lost: (tag, why) => this.deps.tasks.mailFailed(tag, why),
      now: () => Date.now(),
    });
    this.wireAsks = new WireAsks({
      onStillWorking: (ask) => sendToWindow(this.deps.getWindow(), "wire:notice", { message: `${ask.targetTitle} is still working on your question. The answer is still awaited.` }),
      isTargetWorking: (id) => this.deps.chat?.isBusy?.(id) === true || this.deps.activity?.busyState(this.deps.telemetryService.getTerminalSnapshot(id)?.provider, id) === "busy" || snapshotSaysBusy(this.deps.telemetryService.getTerminalSnapshot(id)),
      readReply: (ask) => {
        const snapshot = this.deps.telemetryService.getTerminalSnapshot(ask.targetId);
        const disk = readFinalAssistantReply({
          sessionId: snapshot?.session_id ?? "",
          provider: snapshot?.provider ?? "unknown",
          cwd: ask.cwd,
        });
        if (disk.status === "ready" || disk.status === "mid-task") return disk;
        if (this.deps.chat?.running(ask.targetId)) {
          const live = this.deps.chat.lastReply?.(ask.targetId);
          if (live) return { status: "ready", text: live.text, ...(live.turn ? { turn: live.turn } : {}) };
        }
        return disk;
      },
      answer: async (ask, text) => {
        const asker = await this.findNode(ask.askerId);
        if (!asker || asker.kind !== "terminal" || (asker.ptyId == null && !this.takesMailWithoutPty(ask.askerId)) || !asker.terminalType || !asker.worktreePath) {
          const msg = `${ask.askerId} is unavailable; the answer from ${ask.targetTitle} (${ask.targetId}) was not delivered.`;
          console.warn(`[wire-asks] ${msg}`);
          sendToWindow(this.deps.getWindow(), "wire:notice", { message: msg });
          throw new Error(msg);
        }
        const delivered = await this.deliverAlongWire({
          terminalId: asker.id,
          ptyId: asker.ptyId ?? null,
          terminalType: asker.terminalType,
          worktreePath: asker.worktreePath,
          text,
          from: `terminal:${ask.targetId}`,
        });
        if (!delivered.ok) throw new Error(delivered.detail ?? "Ask answer delivery failed");
        if (!delivered.queued && text.startsWith("[Answer from ") && this.deps.watches) {
          this.deps.wakeOutbox?.recordHandledEpisode(ask.askerId, this.deps.watches.episodeKeyOf(ask.targetId), "ask");
        }
      },
      now: () => Date.now(),
      wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      changed: () => this.scheduleWireStateSave(),
    });
    this.trackedHandoffs = new TrackedHandoffs({
      writeFile: (file, content) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, content, "utf8");
      },
      readFile: (file) => {
        try {
          return fs.readFileSync(file, "utf8");
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
          throw err;
        }
      },
      modifiedAt: (file) => {
        try {
          return fs.statSync(file).mtimeMs;
        } catch {
          return null;
        }
      },
      tellSender: (handoff, text) => this.tellTerminal(handoff.senderId, text, `terminal:${handoff.targetId}`, { strict: true }),
      tellTarget: (handoff, text) => this.tellTerminal(handoff.targetId, text, `terminal:${handoff.senderId}`, { strict: true }),
      flag: (handoff, outcome, reason) =>
        sendToWindow(this.deps.getWindow(), "wire:tracked-flag", {
          senderTitle: handoff.senderTitle,
          targetTitle: handoff.targetTitle,
          outcome,
          reason: reason ?? null,
          report: path.join(handoff.dir, "report.md"),
        }),
      record: (handoff, state, reason) => {
        this.deps.recordDecision({
          kind: "tracked_handoff",
          from: `terminal:${handoff.senderId}`,
          to: `terminal:${handoff.targetId}`,
          handoff_id: handoff.id,
          state,
          ...(reason ? { stuck_reason: reason } : {}),
          dir: handoff.dir,
          by: `terminal:${handoff.targetId}`,
        });
        this.sendHandoffStatus(handoff, state === "completed" ? "done" : state);
      },
      now: () => Date.now(),
      join: (...parts) => path.join(...parts),
      changed: () => this.scheduleWireStateSave(),
    });
    // Turn ends arrive as telemetry changes (main.ts calls
    // onTerminalSnapshot), but a signal can be missed; this catches
    // anything left waiting, and gives up on answers that never came.
    this.mailboxSweep = setInterval(() => {
      if (!this.windowReady) return;
      for (const terminalId of this.wireMailbox.terminalsWithMail()) void this.wireMailbox.poke(terminalId);
      void this.wireAsks.sweep().catch((err) => console.warn("[wire-asks] sweep failed", err));
      void this.trackedHandoffs.sweep().catch((err) => console.warn("[tracked-handoff] sweep failed", err));
      const now = Date.now();
      const statuses = this.deps.telemetryService
        .axiomWorkers()
        .map((worker) => {
          const status = readAxiomStatus(worker);
          if (!status) return null;
          const needsYou = workerNeedsYou(
            status.status,
            this.deps.telemetryService.getTerminalSnapshot(worker.terminalId),
            this.axiomStatus.seenFor(worker.terminalId, now),
          );
          return needsYou ? { ...status, needsYou } : status;
        })
        .filter((s) => s !== null);
      for (const status of this.axiomStatus.changes(statuses)) {
        sendToWindow(this.deps.getWindow(), "wire:axiom-status", status);
      }
    }, 3_000);
    this.mailboxSweep.unref?.();
    this.workerAdmission = new WorkerAdmission({
      caps: deps.workerCaps,
      count: () => this.execRenderer("window.__tcApi.countManagerWorkers()"),
      recordRefusal: ({ kind, managerId, open, limit }) =>
        deps.recordDecision({
          kind: "spawn_refused",
          node_kind: kind === "terminals" ? "terminal" : "browser",
          by: `terminal:${managerId}`,
          open,
          limit,
        }),
    });
  }

  /** The person approved a manager's plan, which named this many workers, or none. */
  planApproved(terminalId: string, workers: number | null): void {
    this.workerAdmission.planApproved(terminalId, workers);
  }

  /** The person wrote to it again. With the plan's workers done, this is the next piece of work. */
  planMayBeOver(terminalId: string): void {
    if (!this.deps.delegations?.list({ subscriberId: terminalId, activeOnly: true }).some((rec) => rec.kind === "worker")) this.workerAdmission.planEnded(terminalId);
  }

  planFull(terminalId: string): boolean {
    return this.workerAdmission.planFull(terminalId);
  }

  getAuthToken(): string {
    return this.authToken;
  }

  start(): Promise<number> {
    return new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) =>
        this.handleRequest(req, res),
      );
      this.server.timeout = API_IDLE_TIMEOUT_MS;
      this.server.listen(0, "127.0.0.1", () => {
        const addr = this.server!.address();
        const port = typeof addr === "object" && addr ? addr.port : 0;
        resolve(port);
      });
      this.server.on("error", reject);
    });
  }

  stop() {
    clearInterval(this.mailboxSweep);
    this.bridge?.close();
    this.server?.close();
  }

  private async handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ) {
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    const method = req.method ?? "GET";
    const pathname = url.pathname;

    res.setHeader("Content-Type", "application/json");

    try {
      if (!this.isAuthorized(req) && !isBrowserConnectorRoute(method, pathname)) {
        res.setHeader("WWW-Authenticate", "Bearer");
        res.writeHead(401);
        res.end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }
      if (method === "POST" && pathname === "/mcp") {
        await this.serveBridge(req, res);
        return;
      }
      if (method === "POST" && WAIT_NODES_ROUTE.test(pathname)) {
        holdConnectionOpen(req.socket, res, WAIT_IDLE_TIMEOUT_MS, API_IDLE_TIMEOUT_MS);
      }
      const body =
        method === "POST" || method === "PUT" || method === "DELETE"
          ? await this.readBody(req)
          : null;
      // Which terminal is calling, when it proved it (electron/terminal-credentials.ts).
      const caller = terminalCredentials.verify(req.headers[TERMINAL_ID_HEADER], req.headers[TERMINAL_TOKEN_HEADER]);
      // One that says it's a terminal and can't prove it isn't let through as if it had said nothing.
      if (!caller && method !== "GET" && (req.headers[TERMINAL_ID_HEADER] || req.headers[TERMINAL_TOKEN_HEADER])) {
        throw Object.assign(new Error("This terminal's Feynest credentials aren't valid. Restart the terminal and try again."), { status: 403, code: "invalid_terminal_credentials" });
      }
      const result = await this.route(method, pathname, url, body, caller);
      res.writeHead(200);
      res.end(JSON.stringify(result));
    } catch (err: any) {
      const status = err.status ?? 500;
      res.writeHead(status);
      // A typed `code` travels with deliberate refusals (err.status set), so
      // an agent can branch on it; Node's own error codes stay internal.
      const code = err.status && typeof err.code === "string" ? err.code : undefined;
      res.end(JSON.stringify({ error: err.message ?? "Internal error", ...(code ? { code } : {}) }));
    }
  }

  /**
   * The tools an agent's native connector asks for (feynest-bridge/src/endpoint.ts).
   * A tool's call to Feynest is routed in-process, as the terminal the
   * connector proved it is: the same routes, refusals and errors the Node
   * bridge met over HTTP.
   */
  private readonly bridge = new BridgeEndpoint({
    resolveToolPack: (tid) => this.deps.resolveToolPack?.(tid) ?? "full",
    api: (caller) => async <T,>(method: string, apiPath: string, body?: unknown): Promise<T> => {
      const url = new URL(apiPath, "http://127.0.0.1");
      const sendsBody = method === "POST" || method === "PUT" || method === "DELETE";
      try {
        // Through JSON both ways, as over HTTP: routes and tools see plain data.
        const input = sendsBody ? (body === undefined ? {} : JSON.parse(JSON.stringify(body))) : null;
        const result = await this.route(method, url.pathname, url, input, caller.verified);
        return (result === undefined ? null : JSON.parse(JSON.stringify(result))) as T;
      } catch (err: any) {
        const status = err?.status ?? 500;
        const code = err?.status && typeof err.code === "string" ? err.code : undefined;
        const text = JSON.stringify({ error: err?.message ?? "Internal error", ...(code ? { code } : {}) });
        throw new Error(`Feynest API ${method} ${apiPath} failed: ${status} ${text}`);
      }
    },
  });

  private async serveBridge(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    // A tool call may run for minutes (wait_for_nodes, browser_wait).
    holdConnectionOpen(req.socket, res, 0, API_IDLE_TIMEOUT_MS);
    const body = await this.readBody(req, BRIDGE_BODY_MAX);
    const verified = terminalCredentials.verify(req.headers[TERMINAL_ID_HEADER], req.headers[TERMINAL_TOKEN_HEADER]);
    const caller = bridgeCallerFrom(req.headers, verified);
    const answer = await this.bridge.handle(caller, body);
    const text = answer.body === null ? "" : JSON.stringify(answer.body);
    res.writeHead(answer.status, { "Content-Length": Buffer.byteLength(text) });
    res.end(text);
  }

  private isAuthorized(req: http.IncomingMessage): boolean {
    return isAuthorizedBearer(req.headers.authorization, this.authToken);
  }

  private async route(
    method: string,
    pathname: string,
    url: URL,
    body: any,
    /** The terminal the request proved it comes from; null when it didn't. */
    caller: string | null = null,
  ): Promise<any> {
    // Agent mutation routes never take their actor from an unverified URL.
    const actorRoute = /^\/terminal\/([^/]+)\/(?!custom-title$)/.exec(pathname);
    if ((method !== "GET" || pathname.endsWith("/workdesk-links")) && actorRoute) requireActor(caller, actorRoute[1]);
    if (caller && method !== "GET" && /^\/(?:project|worktree|board)(?:\/|$)/.test(pathname)) {
      await this.requireWorkspaceManager(caller);
    }
    if (method === "POST" && pathname === "/browser-connect/complete") {
      return this.browserConnectComplete(body);
    }
    if (method === "POST" && pathname === "/browser-connect/tab") {
      return this.browserConnectTab(body);
    }
    if (method === "POST" && pathname === "/browser-connect/poll") {
      return this.browserConnectPoll(body);
    }
    if (method === "POST" && pathname === "/browser-connect/result") {
      return this.browserConnectResult(body);
    }
    if (method === "POST" && pathname === "/browser-connect/revoke") {
      return this.browserConnectRevoke(body);
    }
    if (method === "POST" && pathname === "/project/add") {
      return this.projectAdd(body);
    }
    if (method === "GET" && pathname === "/project/list") {
      return this.projectList();
    }
    if (method === "DELETE" && pathname.match(/^\/project\/[^/]+$/)) {
      const id = pathname.split("/")[2];
      return this.projectRemove(id);
    }
    if (method === "POST" && pathname.match(/^\/project\/[^/]+\/rescan$/)) {
      const id = pathname.split("/")[2];
      return this.projectRescan(id);
    }

    if (method === "GET" && pathname === "/worktree/list") {
      const repoPath = url.searchParams.get("repo");
      return this.worktreeList(repoPath);
    }
    if (method === "POST" && pathname === "/worktree/create") {
      return this.worktreeCreate(body);
    }
    if (method === "POST" && pathname === "/worktree/verify-merge") {
      // It runs a command: only for the manager, who has to prove it (checked above).
      if (!caller) throw Object.assign(new Error("Only the workdesk's manager can verify a merge, with its own terminal's credentials."), { status: 403, code: "not_workspace_manager" });
      return this.worktreeVerifyMerge(body, caller);
    }
    if (method === "DELETE" && pathname === "/worktree") {
      return this.worktreeRemove(url);
    }

    // Bug reporter agent routes: strictly read-only diagnose + draft-only upsert.
    // There is intentionally NO publish, approve, upload, or picture-removal route.
    if (method === "GET" && pathname === "/bug-reports/diagnose") {
      const svc = this.deps.bugReports?.();
      if (!svc) {
        throw Object.assign(new Error("Bug reporting is not ready yet."), { status: 503, code: "bug_reports_unavailable" });
      }
      const rawArea = url.searchParams.get("area") ?? undefined;
      const area =
        rawArea && (BUG_AREAS as readonly string[]).includes(rawArea)
          ? (rawArea as BugArea)
          : undefined;
      return svc.diagnoseForAgent(area);
    }
    if (method === "GET" && pathname === "/bug-reports/draft") {
      if (!caller) {
        throw Object.assign(new Error("Valid terminal credentials are required."), { status: 403, code: "invalid_terminal_credentials" });
      }
      const svc = this.deps.bugReports?.();
      if (!svc) {
        throw Object.assign(new Error("Bug reporting is not ready yet."), { status: 503, code: "bug_reports_unavailable" });
      }
      return { draft: svc.getAgentDraft(caller) };
    }
    if (method === "POST" && pathname === "/bug-reports/draft") {
      if (!caller) {
        throw Object.assign(new Error("Valid terminal credentials are required to draft a bug report."), { status: 403, code: "invalid_terminal_credentials" });
      }
      const pack = this.deps.resolveToolPack?.(caller) ?? "full";
      if (pack !== "full") {
        throw Object.assign(new Error("bug_report is only available in the full tool pack."), { status: 403, code: "tool_pack_denied" });
      }
      const svc = this.deps.bugReports?.();
      if (!svc) {
        throw Object.assign(new Error("Bug reporting is not ready yet."), { status: 503, code: "bug_reports_unavailable" });
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw Object.assign(new Error("Request body must be a JSON object."), { status: 400, code: "invalid_request" });
      }
      const title = typeof body.title === "string" ? body.title.trim() : "";
      const description = typeof body.body === "string" ? body.body.trim() : "";
      if (!title || title.length > 200) {
        throw Object.assign(new Error("title is required (1-200 characters)."), { status: 400, code: "invalid_request" });
      }
      if (!description || description.length > 8000) {
        throw Object.assign(new Error("body is required (1-8000 characters)."), { status: 400, code: "invalid_request" });
      }
      const area =
        typeof body.area === "string" && (BUG_AREAS as readonly string[]).includes(body.area)
          ? (body.area as BugArea)
          : undefined;
      const includeDiagnostics =
        typeof body.includeDiagnostics === "boolean" ? body.includeDiagnostics : undefined;
      return svc.upsertAgentDraft({
        terminalId: caller,
        title,
        body: description,
        area,
        includeDiagnostics,
      });
    }

    if (method === "GET" && pathname === "/delegations") {
      const subscriberId = url.searchParams.get("subscriber") ?? undefined;
      const workdeskId = url.searchParams.get("workdesk") ?? undefined;
      const activeOnly = url.searchParams.get("active") === "1" || url.searchParams.get("active") === "true";
      return { delegations: this.deps.delegations?.list({ subscriberId, workdeskId, activeOnly }) ?? [] };
    }
    if (method === "POST" && pathname === "/delegations/cancel") {
      const delegationId = typeof body?.delegationId === "string" ? body.delegationId.trim() : "";
      if (!delegationId) throw Object.assign(new Error("delegationId is required"), { status: 400 });
      const reason = typeof body?.reason === "string" && body.reason.trim() ? body.reason.trim().slice(0, 200) : "Cancelled";
      await this.requireDelegationOwner(caller, delegationId);
      return { ok: this.deps.cancelDelegation?.(delegationId, reason) ?? false, delegationId };
    }

    if (method === "POST" && pathname === "/terminal/create") {
      return this.terminalCreate(body, caller);
    }
    if (method === "GET" && pathname === "/terminal/list") {
      const worktree = url.searchParams.get("worktree");
      return this.terminalList(worktree);
    }
    if (method === "GET" && pathname.match(/^\/terminal\/[^/]+\/status$/)) {
      const id = pathname.split("/")[2];
      return this.terminalStatus(id);
    }
    if (method === "GET" && pathname.match(/^\/terminal\/[^/]+\/output$/)) {
      const id = pathname.split("/")[2];
      const lines = parseInt(url.searchParams.get("lines") ?? "50", 10);
      return this.terminalOutput(id, lines);
    }
    if (method === "DELETE" && pathname.match(/^\/terminal\/[^/]+$/)) {
      const id = pathname.split("/")[2];
      if (caller) return this.closeNodeFor(caller, { kind: "terminal", id });
      return this.terminalDestroy(id);
    }
    if (
      method === "PUT" &&
      pathname.match(/^\/terminal\/[^/]+\/custom-title$/)
    ) {
      const id = pathname.split("/")[2];
      return this.terminalSetCustomTitle(id, body);
    }

    if (method === "GET" && pathname.match(/^\/telemetry\/terminal\/[^/]+$/)) {
      const id = pathname.split("/")[3];
      return this.terminalTelemetry(id);
    }
    if (
      method === "GET" &&
      pathname.match(/^\/telemetry\/terminal\/[^/]+\/events$/)
    ) {
      const id = pathname.split("/")[3];
      const limit = parseInt(url.searchParams.get("limit") ?? "50", 10);
      const cursor = url.searchParams.get("cursor") ?? undefined;
      return this.terminalTelemetryEvents(id, limit, cursor);
    }
    if (method === "GET" && pathname.match(/^\/telemetry\/workflow\/[^/]+$/)) {
      const id = pathname.split("/")[3];
      const repoPath = url.searchParams.get("repo");
      return this.workflowTelemetry(id, repoPath);
    }

    if (method === "GET" && pathname.startsWith("/diff/")) {
      const worktreePath = decodeURIComponent(pathname.slice("/diff/".length));
      const summary = url.searchParams.has("summary");
      return this.getDiff(worktreePath, summary);
    }

    if (method === "GET" && pathname === "/api/memory/index") {
      const worktree = url.searchParams.get("worktree");
      return this.memoryIndex(worktree);
    }

    if (method === "GET" && pathname === "/state") {
      return this.getState();
    }

    const board = /^\/board\/(tasks|notes)(?:\/([A-Za-z0-9._-]{1,128}))?$/.exec(pathname);
    if (board) return this.board(method, board[1] as "tasks" | "notes", board[2] ?? null, body);

    if (method === "GET" && pathname === "/browser/list") {
      return this.browserList();
    }
    if (method === "POST" && pathname === "/browser/create") {
      return this.browserCreate(body);
    }
    if (method === "PUT" && pathname.match(/^\/browser\/[^/]+$/)) {
      const id = pathname.split("/")[2];
      return this.browserUpdate(id, body, caller);
    }
    if (method === "DELETE" && pathname.match(/^\/browser\/[^/]+$/)) {
      const id = pathname.split("/")[2];
      return this.browserRemove(id);
    }
    // An agent's browser action, on the browser it names among those wired to it
    // (or the one wired most recently); and the list of them.
    if (method === "POST" && pathname === "/browser/action") {
      return this.browserActionOnMine(body, caller);
    }
    if (method === "POST" && pathname === "/browser/logins/list") {
      return this.browserListLogins(body, caller);
    }
    if (method === "POST" && pathname === "/browser/sign-in") {
      return this.browserSignIn(body, caller);
    }
    if (method === "GET" && pathname === "/browser/mine") {
      return this.myBrowsers(caller);
    }
    if (method === "POST" && pathname.match(/^\/browser\/[^/]+\/action$/)) {
      const id = pathname.split("/")[2];
      return this.browserAction(id, body, caller);
    }
    if (method === "GET" && pathname.match(/^\/terminal\/[^/]+\/browser-binding$/)) {
      const id = pathname.split("/")[2];
      return this.terminalBrowserBinding(id);
    }
    if (method === "POST" && pathname.match(/^\/node\/[^/]+\/[^/]+\/emit$/)) {
      const parts = pathname.split("/");
      return this.nodeEmit(parts[2], parts[3], body, caller);
    }
    if (method === "POST" && pathname.match(/^\/terminal\/[^/]+\/remember$/)) {
      const id = pathname.split("/")[2];
      return this.terminalRemember(id, body);
    }
    if (method === "GET" && pathname === "/workspace/nodes") {
      return this.workspaceNodes(caller ?? url.searchParams.get("for"), url.searchParams.get("all") === "1");
    }
    if (method === "GET" && pathname.match(/^\/workspace\/node\/[^/]+\/[^/]+$/)) {
      const parts = pathname.split("/");
      return this.workspaceNodeState(parts[3], parts[4], caller ?? url.searchParams.get("for"));
    }
    if (method === "GET" && pathname === "/workspace/summary") {
      return this.workspaceSummary(caller ?? url.searchParams.get("for"));
    }
    if (method === "POST" && pathname.match(/^\/terminal\/[^/]+\/forget$/)) {
      return this.terminalForget(pathname.split("/")[2], body);
    }
    if (method === "POST" && pathname.match(/^\/terminal\/[^/]+\/handover$/)) {
      return this.terminalHandover(pathname.split("/")[2], body);
    }
    if (method === "GET" && pathname.match(/^\/terminal\/[^/]+\/memory$/)) {
      return this.terminalMemory(pathname.split("/")[2], url.searchParams.get("q") ?? "", url.searchParams.get("scope"), url.searchParams.get("history") === "true", url.searchParams.get("recheck") === "true");
    }
    if (method === "GET" && pathname === "/workspace/memory-query") {
      const scope = url.searchParams.get("scope") ?? "workspace";
      const query = url.searchParams.get("q") ?? "";
      const worktree = url.searchParams.get("worktree");
      return this.workspaceMemoryQuery(scope, query, worktree);
    }
    if (method === "POST" && WAIT_NODES_ROUTE.test(pathname)) {
      return this.waitForNodesFor(pathname.split("/")[2], body);
    }
    if (method === "POST" && pathname.match(/^\/terminal\/[^/]+\/watch$/)) {
      return this.watchNodeFor(pathname.split("/")[2], body);
    }
    if (method === "POST" && pathname.match(/^\/terminal\/[^/]+\/unwatch$/)) {
      return this.unwatchNodeFor(pathname.split("/")[2], body);
    }
    if (method === "GET" && pathname.match(/^\/terminal\/[^/]+\/workdesk-links$/)) {
      return this.terminalListLinkedWorkdesks(pathname.split("/")[2]);
    }
    if (method === "POST" && pathname.match(/^\/terminal\/[^/]+\/workdesk-links\/message$/)) {
      return this.terminalMessageLinkedWorkdesk(pathname.split("/")[2], body);
    }
    if (method === "POST" && pathname.match(/^\/terminal\/[^/]+\/report-background$/)) {
      return this.reportBackgroundFor(pathname.split("/")[2], body);
    }
    if (method === "POST" && pathname.match(/^\/terminal\/[^/]+\/react$/)) {
      return this.reactFor(pathname.split("/")[2], body);
    }
    if (method === "POST" && SECRET_CHECK_ROUTE.test(pathname)) {
      try {
        return this.deps.secretShield?.check(pathname.split("/")[2], body) ?? { allowed: false };
      } catch (err) {
        throw Object.assign(err as Error, { status: 400, code: "bad_secret_check" });
      }
    }
    if (method === "POST" && CANVAS_READ_ROUTE.test(pathname)) {
      return this.readCanvas(pathname.split("/")[2], body);
    }
    const canvasDo = method === "POST" ? CANVAS_DO_ROUTE.exec(pathname) : null;
    if (canvasDo) return this.changeCanvas(canvasDo[1], canvasDo[2] as "draw" | "change" | "delete", body);
    // Tasks, for an agent: always its own workdesk's, and its changes are its own.
    const taskRoute = /^\/terminal\/([A-Za-z0-9._-]{1,128})\/tasks(?:\/([A-Za-z0-9-]{1,128})(?:\/([a-z-]+))?)?$/.exec(pathname);
    if (taskRoute) {
      return this.terminalTasks(method, taskRoute[1], taskRoute[2] ?? null, taskRoute[3] ?? null, body);
    }
    if (method === "POST" && START_TASK_ROUTE.test(pathname)) {
      return this.startRunFor(pathname.split("/")[2], body);
    }
    if (method === "POST" && END_TASK_ROUTE.test(pathname)) {
      return this.endRunFor(pathname.split("/")[2]);
    }
    if (method === "POST" && pathname.match(/^\/terminal\/[^/]+\/close-node$/)) {
      const id = pathname.split("/")[2];
      return this.closeNodeFor(id, body);
    }
    if (method === "POST" && pathname.match(/^\/terminal\/[^/]+\/send-prompt$/)) {
      const id = pathname.split("/")[2];
      return this.sendPromptToNode(id, body);
    }
    if (method === "POST" && pathname.match(/^\/terminal\/[^/]+\/ask$/)) {
      return this.askConnected(pathname.split("/")[2], body);
    }
    if (method === "POST" && pathname.match(/^\/terminal\/[^/]+\/hand-off$/)) {
      return this.handOffConnected(pathname.split("/")[2], body);
    }
    if (method === "POST" && pathname.match(/^\/terminal\/[^/]+\/send-to-connected$/)) {
      const id = pathname.split("/")[2];
      return this.sendToConnected(id, body);
    }
    if (method === "POST" && pathname.match(/^\/terminal\/[^/]+\/spawn-terminal$/)) {
      const id = pathname.split("/")[2];
      return this.spawnTerminal(id, body);
    }
    if (method === "POST" && pathname.match(/^\/terminal\/[^/]+\/spawn-browser$/)) {
      const id = pathname.split("/")[2];
      return this.spawnBrowser(id, body);
    }
    if (method === "GET" && pathname.match(/^\/terminal\/[^/]+\/browser-profiles$/)) {
      const id = pathname.split("/")[2];
      return this.listBrowserProfiles(id);
    }
    {
      const art = method === "POST" ? pathname.match(/^\/terminal\/([^/]+)\/artifact\/(create|update|get|screenshot|check|craft)$/) : null;
      if (art) return this.artifactTool(decodeURIComponent(art[1]), art[2] as "create" | "update" | "get" | "screenshot" | "check" | "craft", body, caller);
    }
    if (method === "POST" && pathname.match(/^\/terminal\/[^/]+\/spawn-note$/)) {
      const id = pathname.split("/")[2];
      return this.spawnNote(id, body);
    }
    if (method === "POST" && pathname.match(/^\/terminal\/[^/]+\/update-note$/)) {
      const id = pathname.split("/")[2];
      return this.updateNote(id, body);
    }
    if (method === "POST" && pathname.match(/^\/terminal\/[^/]+\/focus-node$/)) {
      const id = pathname.split("/")[2];
      return this.focusNode(id, body);
    }
    if (method === "POST" && pathname.match(/^\/terminal\/[^/]+\/present-tour$/)) {
      const id = pathname.split("/")[2];
      return this.presentTour(id, body);
    }
    if (method === "POST" && pathname.match(/^\/terminal\/[^/]+\/arrange-nodes$/)) {
      const id = pathname.split("/")[2];
      return this.arrangeNodes(id, body);
    }
    if (method === "POST" && pathname.match(/^\/terminal\/[^/]+\/group-in-section$/)) {
      const id = pathname.split("/")[2];
      return this.groupInSection(id, body);
    }
    // Memory curation by the assigned agent: only that terminal, with its own credentials.
    const curation = /^\/terminal\/([A-Za-z0-9._-]{1,128})\/curation$/.exec(pathname);
    if (curation && (method === "GET" || method === "POST")) {
      if (!caller || caller !== curation[1]) throw Object.assign(new Error("curation requires the calling terminal's credentials"), { status: 403 });
      const agent = this.deps.curatorAgent?.() ?? null;
      if (!agent || agent.terminal !== caller) throw Object.assign(new Error("This terminal isn't the assigned memory curator"), { status: 403 });
      await agent.authorize(caller);
      return method === "GET" ? agent.read(caller) : agent.submit(caller, body?.job, body?.judgments);
    }
    if (method === "POST" && pathname.match(/^\/terminal\/[^/]+\/procedure-applied$/)) {
      const id = pathname.split("/")[2];
      if (!caller || caller !== id) throw Object.assign(new Error("procedure feedback requires the calling terminal's credentials"), { status: 403 });
      if (!body || !["name", "receipt", "task", "attempt"].every(k => typeof body[k] === "string" && body[k].trim()) ||
        !Number.isSafeInteger(body.version) || body.version < 1 || !(MEMORY_SCOPES as readonly unknown[]).includes(body.scope)) {
        throw Object.assign(new Error("scope, name, version, receipt, task and attempt are required"), { status: 400 });
      }
      const terminal = await this.taskTerminal(caller);
      if (!terminal) throw Object.assign(new Error("calling terminal is unavailable"), { status: 403 });
      const place: MemoryPlace = { workdeskId: terminal.workdesk, ...(terminal.worktree
        ? this.deps.memoryStore.placeOf(terminal.worktree) : { folder: null, worktree: null }) };
      const task = this.deps.taskStore.get(terminal.workdesk, body.task);
      return reportProcedureApplied(this.deps.memoryStore, place, caller, {
        scope: body.scope, name: body.name, version: body.version, receipt: body.receipt, task: body.task, attempt: body.attempt,
      }, task, observeProcedureEnvironment(place));
    }
    if (method === "POST" && pathname.match(/^\/terminal\/[^/]+\/procedure$/)) {
      const id = pathname.split("/")[2];
      if (!caller || caller !== id) throw Object.assign(new Error("procedure lookup requires the calling terminal's credentials"), { status: 403 });
      if (!body || typeof body.name !== "string" || !body.name.trim() || !(MEMORY_SCOPES as readonly unknown[]).includes(body.scope)) {
        throw Object.assign(new Error("name and a valid scope are required"), { status: 400 });
      }
      const terminal = await this.taskTerminal(caller);
      if (!terminal) throw Object.assign(new Error("calling terminal is unavailable"), { status: 403 });
      const place: MemoryPlace = { workdeskId: terminal.workdesk, ...(terminal.worktree
        ? this.deps.memoryStore.placeOf(terminal.worktree) : { folder: null, worktree: null }) };
      return { procedure: getProcedure(this.deps.memoryStore, place, body.scope, body.name, observeProcedureEnvironment(place), caller) };
    }
    if (method === "POST" && pathname.match(/^\/terminal\/[^/]+\/recall$/)) {
      return this.recall(pathname.split("/")[2], body);
    }
    if (method === "POST" && pathname.match(/^\/terminal\/[^/]+\/connect-nodes$/)) {
      const id = pathname.split("/")[2];
      return this.connectNodes(id, body);
    }
    if (method === "POST" && pathname.match(/^\/terminal\/[^/]+\/log-activity$/)) {
      const id = pathname.split("/")[2];
      return this.logActivity(id, body);
    }

    throw Object.assign(new Error("Not found"), { status: 404 });
  }

  private async execRenderer(code: string): Promise<any> {
    const win = this.deps.getWindow();
    if (!win)
      throw Object.assign(new Error("No active window"), { status: 503 });

    // Hold background throttling off while any renderer-relayed workdesk or
    // agent action runs (e.g. spawn_terminal, list_nodes, send_prompt_to_node)
    // so minimized or hidden Feynest windows never stall background workdesks.
    const release = this.deps.holdWindowActive?.();
    try {
      // Wrap in renderer-side try-catch so the actual error message survives
      // instead of Electron's generic "Script failed to execute" wrapper.
      const wrapped = `(async()=>{try{return await(${code})}catch(e){return{__tcErr:true,message:e.message,stack:e.stack}}})()`;
      const result = await win.webContents.executeJavaScript(wrapped);
      if (result && result.__tcErr) {
        throw Object.assign(new Error(result.message), { status: 500 });
      }
      return result;
    } finally {
      release?.();
    }
  }

  private readBody(req: http.IncomingMessage, max = 1024 * 1024): Promise<any> {
    return new Promise((resolve, reject) => {
      let data = "";
      req.on("data", (chunk: string) => {
        data += chunk;
        if (Buffer.byteLength(data, "utf8") > max) {
          reject(
            Object.assign(new Error("Request body too large"), { status: 413 }),
          );
        }
      });
      req.on("end", () => {
        try {
          resolve(data ? JSON.parse(data) : {});
        } catch {
          reject(Object.assign(new Error("Invalid JSON"), { status: 400 }));
        }
      });
      req.on("error", reject);
    });
  }

  private async projectAdd(body: any) {
    const dirPath = body?.path;
    if (!dirPath)
      throw Object.assign(new Error("path is required"), { status: 400 });

    const scanned = this.deps.projectScanner.scan(dirPath);
    if (!scanned)
      throw Object.assign(new Error("Not a git repository"), { status: 400 });

    const projectData = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: scanned.name,
      path: scanned.path,
      position: { x: 0, y: 0 },
      collapsed: false,
      zIndex: 0,
      worktrees: scanned.worktrees.map((wt: any, i: number) => ({
        id: `${Date.now()}-wt-${i}`,
        name: wt.branch,
        path: wt.path,
        position: { x: 0, y: i * 400 },
        collapsed: false,
        terminals: [],
      })),
    };

    await this.execRenderer(
      `window.__tcApi.addProject(${JSON.stringify(projectData)})`,
    );
    return {
      id: projectData.id,
      name: projectData.name,
      worktrees: projectData.worktrees.length,
    };
  }

  private async projectList() {
    return this.execRenderer(`window.__tcApi.getProjects()`);
  }

  private async projectRemove(id: string) {
    await this.execRenderer(
      `window.__tcApi.removeProject(${JSON.stringify(id)})`,
    );
    return { ok: true };
  }

  private async projectRescan(projectId: string) {
    const projects = await this.execRenderer(`window.__tcApi.getProjects()`);
    const project = projects.find((p: any) => p.id === projectId);
    if (!project)
      throw Object.assign(new Error("Project not found"), { status: 404 });

    const worktrees = this.deps.projectScanner.listWorktrees(project.path);
    await this.execRenderer(
      `window.__tcApi.syncWorktrees(${JSON.stringify(project.path)}, ${JSON.stringify(worktrees)})`,
    );
    return { ok: true, worktrees: worktrees.length };
  }

  private worktreeList(repoPath: string | null) {
    if (!repoPath) {
      throw Object.assign(new Error("repo query parameter is required"), {
        status: 400,
      });
    }
    const repo = path.resolve(repoPath);
    return this.deps.projectScanner.listWorktrees(repo);
  }

  private async worktreeCreate(body: any) {
    const repoInput = body?.repo ?? body?.repoPath;
    const branch = body?.branch as string | undefined;
    const requestedPath = body?.path ?? body?.worktreePath;
    const baseBranch = body?.baseBranch as string | undefined;
    if (!repoInput) {
      throw Object.assign(new Error("repo is required"), { status: 400 });
    }
    if (!branch) {
      throw Object.assign(new Error("branch is required"), { status: 400 });
    }

    const repo = path.resolve(repoInput);
    const resolvedWorktree = validateWorktreePath(
      repo,
      requestedPath
        ? path.resolve(requestedPath)
        : path.join(repo, ".worktrees", branch.replace(/[\\/]/g, "-")),
    );
    const base = baseBranch?.trim() || await this.getCurrentBranch(repo);

    await changeWorktrees(repo, buildGitWorktreeAddArgs(branch, resolvedWorktree, base));

    const worktrees = await this.syncRepoWorktrees(repo);
    return {
      path: resolvedWorktree,
      branch,
      base_branch: base,
      worktrees,
    };
  }

  private async worktreeRemove(url: URL) {
    const repoInput = url.searchParams.get("repo");
    const worktreeInput = url.searchParams.get("path");
    if (!repoInput) {
      throw Object.assign(new Error("repo query parameter is required"), {
        status: 400,
      });
    }
    if (!worktreeInput) {
      throw Object.assign(new Error("path query parameter is required"), {
        status: 400,
      });
    }
    const forceParam = url.searchParams.get("force");
    const force = forceParam === "1" || forceParam === "true";

    const repo = path.resolve(repoInput);
    const resolvedWorktree = validateWorktreePath(repo, worktreeInput);
    const args = force
      ? buildGitWorktreeRemoveArgs(resolvedWorktree)
      : ["worktree", "remove", resolvedWorktree];
    await changeWorktrees(repo, args);

    const worktrees = await this.syncRepoWorktrees(repo);
    return { ok: true, path: resolvedWorktree, worktrees };
  }

  private async getCurrentBranch(repoPath: string): Promise<string> {
    try { return await gitRead(repoPath, ["rev-parse", "--abbrev-ref", "HEAD"]); }
    catch { return "main"; }
  }

  private async syncRepoWorktrees(repo: string) {
    const worktrees = this.deps.projectScanner.listWorktrees(repo);
    try {
      await this.execRenderer(
        `window.__tcApi.syncWorktrees(${JSON.stringify(repo)}, ${JSON.stringify(worktrees)})`,
      );
    } catch {
      // Renderer may not be ready or project may not be tracked in UI; the
      // git operation already succeeded and the scan reflects on-disk state.
    }
    return worktrees;
  }

  private async terminalCreate(body: any, caller: string | null = null) {
    const worktree = body?.worktree ?? body?.folder;
    const type = body?.type ?? "shell";
    const prompt = body?.prompt as string | undefined;
    const autoApprove = body?.autoApprove as boolean | undefined;
    const parentTerminalId = body?.parentTerminalId as string | undefined;
    const workflowId = body?.workflowId as string | undefined;
    const assignmentId = body?.assignmentId as string | undefined;
    const repoPath = typeof body?.repoPath === "string" ? body.repoPath : undefined;
    if (!worktree)
      throw Object.assign(new Error("Say which of this workdesk's folders it opens in (--folder)"), {
        status: 400,
      });
    if (body?.requester !== undefined) requireActor(caller, body.requester);
    const requester = caller ? await this.taskTerminal(caller) : null;
    if (caller && !requester) delegationDenied("unknown_actor", "The calling terminal is no longer on this workdesk.");
    const byAgent = requester !== null;
    if (byAgent && prompt && !findAgentAdapter(type)) throw Object.assign(new Error("Shell/lazygit takes no opening prompt."), { status: 400, code: "prompt_not_supported" });
    if (byAgent && parentTerminalId && parentTerminalId !== requester.id) delegationDenied("not_owner", "A worker's parent must be its actual caller.");
    if (byAgent && autoApprove === true && requester.autoApprove !== true) delegationDenied("policy_escalation", "A worker cannot enable Full Access when its parent does not have it.");
    const admit = <R>(open: () => Promise<R>): Promise<R> => byAgent ? this.workerAdmission.admit("terminals", requester.id, open, { planned: Boolean(findAgentAdapter(type)) }) : open();

    const projects = (await this.execRenderer(`window.__tcApi.getProjects()`)) as Array<{ id: string; worktrees: Array<{ id: string; path: string }> }>;
    // One of this workdesk's folders, or a folder inside one: never anywhere else.
    const folders = projects.flatMap((p) => p.worktrees.map((w) => ({ projectId: p.id, worktreeId: w.id, path: w.path })));
    const picked = typeof worktree === "string" ? pickFolder(folders, worktree) : null;
    if (!picked) {
      throw Object.assign(new Error(notAFolderHere(String(worktree), folders)), {
        status: 404,
      });
    }
    const { projectId, worktreeId, path: dir } = picked;

    // A Axiom worker starts in a folder its agent hasn't seen, and would sit
    // at the agent's "trust this folder?" question (electron/agent-folder-trust.ts).
    let folderTrust: ReturnType<typeof trustAxiomFolder> | null = null;

    const parent = byAgent ? requester.id : null;
    const terminal = await admit(async () => {
      const live = byAgent ? await this.taskTerminal(requester.id) : null;
      if (byAgent && !live) delegationDenied("unknown_actor", "The caller closed while this launch waited.");
      const delegation = live ? await launchPolicy(live, type, (id) => this.taskTerminal(id), false, dir) : undefined;
      if (live) requireRealFolderScope(live, dir);
      if (live) await this.deps.authorizeWorkerLaunch?.(live.id, type, false);
      if (delegation && autoApprove === false) delegation.autoApprove = false;
      if ((!live || live.manager) && isTrustAgent(type)) {
        const parentRepo = resolveTrustedParentRepo(
          dir,
          folders.map((f) => f.path),
          repoPath,
        );
        if (parentRepo) {
          folderTrust = trustAxiomFolder({ agent: type, repo: parentRepo, folder: dir });
        }
      }
      if (folderTrust?.status === "failed") console.warn(`[folder-trust] couldn't trust ${dir} for ${type}: ${folderTrust.detail}`);
      return this.execRenderer(
        `window.__tcApi.addTerminal(${JSON.stringify(projectId)}, ${JSON.stringify(worktreeId)}, ${JSON.stringify(type)}, ${JSON.stringify(prompt)}, ${JSON.stringify(delegation?.autoApprove ?? !!autoApprove)}, ${JSON.stringify(parent)}, ${JSON.stringify(workflowId && assignmentId && repoPath ? { workflowId, assignmentId, repoPath } : null)}, ${JSON.stringify({ ...delegation, origin: byAgent ? "agent" : "user" })})`,
      );
    });

    if (prompt) this.deps.noteLaunchPrompt(terminal.id, prompt);
    this.deps.telemetryService.registerTerminal({
      terminalId: terminal.id,
      worktreePath: dir,
      provider: isTrustAgent(type) ? type : "unknown",
      workflowId,
      assignmentId,
      repoPath,
    });
    return {
      id: terminal.id,
      type: terminal.type,
      title: terminal.title,
      folder: dir,
      ...(folderTrust ? { folder_trust: folderTrust } : {}),
    };
  }

  private async terminalList(worktreePath: string | null) {
    const projects = await this.execRenderer(`window.__tcApi.getProjects()`);
    const terminals: any[] = [];

    for (const p of projects) {
      for (const w of p.worktrees) {
        if (worktreePath && w.path !== worktreePath) continue;
        for (const t of w.terminals) {
          terminals.push({
            id: t.id,
            title: t.title,
            type: t.type,
            status: t.status,
            ptyId: t.ptyId,
            worktree: w.path,
            project: p.name,
          });
        }
      }
    }
    return terminals;
  }

  private async terminalStatus(terminalId: string) {
    const terminal = await this.execRenderer(
      `window.__tcApi.getTerminal(${JSON.stringify(terminalId)})`,
    );
    if (!terminal)
      throw Object.assign(new Error("Terminal not found"), { status: 404 });
    return { id: terminal.id, status: terminal.status, ptyId: terminal.ptyId };
  }

  private async terminalOutput(terminalId: string, lines: number) {
    const terminal = await this.execRenderer(
      `window.__tcApi.getTerminal(${JSON.stringify(terminalId)})`,
    );
    if (!terminal)
      throw Object.assign(new Error("Terminal not found"), { status: 404 });
    if (!terminal.ptyId) return { id: terminalId, lines: [] };
    const output = this.deps.ptyManager.getOutput(terminal.ptyId, lines);
    return { id: terminalId, lines: output };
  }

  private async terminalDestroy(terminalId: string) {
    const terminal = await this.execRenderer(
      `window.__tcApi.getTerminal(${JSON.stringify(terminalId)})`,
    );
    if (!terminal)
      throw Object.assign(new Error("Terminal not found"), { status: 404 });
    if (terminal.ptyId) {
      this.deps.ptyManager.destroy(terminal.ptyId);
    }
    await this.execRenderer(
      `window.__tcApi.removeTerminal(${JSON.stringify(terminal.projectId)}, ${JSON.stringify(terminal.worktreeId)}, ${JSON.stringify(terminalId)})`,
    );
    return { ok: true };
  }

  private async terminalSetCustomTitle(terminalId: string, body: any) {
    const customTitle = body?.customTitle;
    if (typeof customTitle !== "string")
      throw Object.assign(new Error("customTitle is required"), {
        status: 400,
      });

    await this.execRenderer(
      `window.__tcApi.setCustomTitle(${JSON.stringify(terminalId)}, ${JSON.stringify(customTitle)})`,
    );
    return { ok: true };
  }

  private async terminalTelemetry(terminalId: string) {
    const snapshot = this.deps.telemetryService.getTerminalSnapshot(terminalId);
    if (!snapshot) {
      throw Object.assign(new Error("Telemetry terminal not found"), {
        status: 404,
      });
    }
    return snapshot;
  }

  private async terminalTelemetryEvents(
    terminalId: string,
    limit: number,
    cursor?: string,
  ) {
    return this.deps.telemetryService.listTerminalEvents({
      terminalId,
      limit,
      cursor,
    });
  }

  private async workflowTelemetry(workflowId: string, repoPath: string | null) {
    if (!repoPath) {
      throw Object.assign(new Error("repo query parameter is required"), {
        status: 400,
      });
    }
    const snapshot = this.deps.telemetryService.getWorkflowSnapshot(
      repoPath,
      workflowId,
    );
    if (!snapshot) {
      throw Object.assign(new Error("Workflow telemetry not found"), {
        status: 404,
      });
    }
    return snapshot;
  }

  private async memoryIndex(worktree: string | null) {
    if (!worktree) {
      throw Object.assign(new Error("worktree query parameter is required"), {
        status: 400,
      });
    }

    const { getMemoryDirForWorktree, scanMemoryDir } =
      await import("./memory-service.js");
    const { generateEnhancedIndex } =
      await import("./memory-index-generator.js");

    const memDir = getMemoryDirForWorktree(worktree);
    const graph = scanMemoryDir(memDir);
    const index = generateEnhancedIndex(graph.nodes);
    return { index };
  }

  private async getDiff(worktreePath: string, summary: boolean) {
    try {
      return summary ? await getApiDiff(worktreePath, true) : await getApiDiff(worktreePath, false);
    } catch (err: any) {
      throw Object.assign(new Error(`Failed to get diff: ${err.message}`), {
        status: 400,
      });
    }
  }

  private async getState() {
    return this.execRenderer(`window.__tcApi.getProjects()`);
  }

  /** A terminal on any workdesk, as tasks see it: whose it is, where it works, what can be typed into. */
  /** The terminal that's a workdesk's manager now, or null. */
  async managerOf(workdesk: string): Promise<string | null> {
    const win = this.deps.getWindow();
    if (!win || win.isDestroyed() || win.webContents.isCrashed()) return null;
    const id = await this.execRenderer(`window.__tcApi.workdeskManagerOf(${JSON.stringify(workdesk)})`);
    return typeof id === "string" && id ? id : null;
  }

  async taskTerminal(id: string): Promise<Omit<TaskTerminal, "running" | "agent"> | null> {
    const win = this.deps.getWindow();
    if (!win || win.isDestroyed() || win.webContents.isCrashed()) {
      return this.deps.savedTaskTerminal?.(id) ?? null;
    }
    return (await this.execRenderer(`window.__tcApi.taskTerminal(${JSON.stringify(id)})`)) as Omit<TaskTerminal, "running" | "agent"> | null;
  }

  /**
   * A brief, an answer or a message about a task, typed in when the agent's
   * turn is over; into a chat, which queues it itself. With no tag it's about
   * no task of the agent's own (a notice to a manager).
   */
  async deliverForTask(to: TaskTerminal, text: string, tag: string): Promise<{ status: "delivered" | "queued" | "failed"; detail?: string }> {
    const moving = this.isMoving(to.id);
    if (!moving && this.deps.chat?.running(to.id)) {
      // Untagged, it's about no task of its own: its next turn isn't read as one.
      if (!tag) this.deps.tasks.spokenTo(to.id);
      return this.deps.chat.send(to.id, text, { fromHost: true })
        ? { status: "delivered" }
        : { status: "failed", detail: `${to.name} isn't taking messages right now` };
    }
    if ((to.ptyId == null && !moving) || !to.worktree) return { status: "failed", detail: `${to.name} isn't running` };
    const sent = await this.deliverAlongWire({ terminalId: to.id, ptyId: to.ptyId ?? null, terminalType: to.type, worktreePath: to.worktree, text, from: "app:tasks", tag });
    return { status: sent.queued ? "queued" : sent.ok ? "delivered" : "failed", ...(sent.detail ? { detail: sent.detail } : {}) };
  }

  /**
   * Read the final reply text of a terminal (disk transcript, DB, or live chat
   * engine transcript for Antigravity/Custom ACP). Used by NodeWatches to attach
   * a sanitized snippet to watch wakes.
   */
  readReplySummary(terminalId: string): string | null {
    const snapshot = this.deps.telemetryService.getTerminalSnapshot(terminalId);
    const cwd = snapshot?.worktree_path ?? "";
    const disk = readFinalAssistantReply({
      sessionId: snapshot?.session_id ?? "",
      provider: snapshot?.provider ?? "unknown",
      cwd,
    });
    if (disk.status === "ready") return disk.text;
    if (this.deps.chat?.running(terminalId)) {
      return this.deps.chat.lastReply?.(terminalId)?.text ?? null;
    }
    return null;
  }

  /** Allows main.ts to attach `NodeWatches` and `WakeOutbox` after ApiServer construction. */
  attachWatchSystem(watches: NodeWatches, wakeOutbox: WakeOutbox): void {
    this.deps.watches = watches;
    this.deps.wakeOutbox = wakeOutbox;
  }

  /** Why an agent can't be opened here, as the dock says it; null when it can, or isn't known. */
  async cantOpenAgent(type: string): Promise<string | null> {
    return (await this.execRenderer(`window.__tcApi.agentMissing(${JSON.stringify(type)})`)) as string | null;
  }

  /** An agent that asked another over a wire, and hasn't its answer yet. */
  awaitsAnswer(terminalId: string): boolean {
    return this.wireAsks.awaitedBy(terminalId);
  }

  async reachesAgent(from: string, to: string): Promise<boolean> {
    return (await this.wiresOf(from))?.ends.some((e) => e.id === to && (e.can ?? []).includes("ask")) ?? false;
  }

  /**
   * You approved an agent's request for another (TaskRunner.doReach). The
   * words it's opened with, or sent, are the ones you were shown.
   */
  async reachForTask(requester: string, what: Reach): Promise<string> {
    const wires = await this.wiresOf(requester);
    if (!wires) throw new Error("The agent that asked isn't on the open workdesk");
    if (what.open) {
      const type = what.open;
      if (!APPROVED_WORKERS.has(type)) throw new Error("Unsupported approved worker type");
      if (!CODING_WORKERS.has(type)) {
        const id = await this.openWorker(requester, { type });
        return `${what.name} is open as terminal ${id}, wired from you. Its purpose: ${what.message}. No command was run; use send_prompt_to_node for a shell command.`;
      }
      const back = what.answer && canReadFinalReply(type);
      const prompt = back ? questionText(wires.sender, what.message) : wireMessageText(what.message, wires.sender, type);
      // Named by what it was asked, not by the wire's wrapping around it.
      const id = await this.openWorker(requester, { type, prompt, nameFrom: what.message });
      const at = await this.findNode(id);
      if (back) {
        const ask = { id: randomUUID(), askerId: requester, askerTitle: wires.sender.title, targetId: id, targetTitle: what.name, question: what.message, cwd: at?.worktreePath ?? "", at: Date.now() };
        // It starts with the question, so its first turn is the answer.
        this.wireAsks.register(ask);
        this.wireAsks.started(ask.id);
      }
      return `${what.name} is open as terminal ${id}, wired from you, and has your message. ${back ? "Its answer arrives here as a message." : what.answer ? "Feynest can't read this kind of agent's answer, so it won't come back by itself." : ""}`.trim();
    }
    const to = what.to!;
    const wired = (await this.execRenderer(`window.__tcApi.wireForTask(${JSON.stringify(requester)}, ${JSON.stringify(to)})`)) as { ok: boolean; error?: string };
    if (!wired.ok) throw new Error(wired.error ?? `${what.name} couldn't be wired`);
    if (!(await this.reachesAgent(requester, to))) throw new Error(`They're joined by a plain link, which carries nothing. Make it live first.`);
    const sent = what.answer
      ? ((await this.askConnected(requester, { to, question: what.message })) as { ok: boolean; reason?: string; answer?: string })
      : ((await this.sendToConnected(requester, { to, message: what.message })) as { ok: boolean; delivered: Array<{ reason?: string }> });
    if (!sent.ok) throw new Error(`Wired, but not sent: ${("reason" in sent ? sent.reason : "delivered" in sent ? sent.delivered[0]?.reason : "") || "its terminal refused it"}`);
    return `You're wired to ${what.name} now. ${"answer" in sent && sent.answer ? sent.answer : `${what.name} has your message.`}`;
  }

  /** Opens a terminal as one agent's worker, within the limit, with the first words it's given. */
  private async openWorker(requester: string, opts: { type: string; prompt?: string; position?: unknown; connectTo?: unknown; nameFrom?: string }): Promise<string> {
    const result = await this.spawnWorker(requester, { ...opts, approved: true });
    if (!result?.ok || typeof result.id !== "string") throw new Error(result?.reason ?? "It couldn't be opened");
    return result.id;
  }

  /** Backs the task tools: everything is checked in the runner against the terminal's own workdesk and try. */
  private async terminalTasks(method: string, terminalId: string, ref: string | null, act: string | null, body: any) {
    const { tasks } = this.deps;
    try {
      if (method === "GET" && !ref) return await tasks.agentList(terminalId);
      if (method === "GET" && ref && !act) return await tasks.agentGet(terminalId, ref);
      if (method === "POST" && !ref) return await tasks.agentCreate(terminalId, body);
      if (method === "POST" && ref) {
        switch (act) {
          case "take":
            return await tasks.agentTake(terminalId, ref, body?.part);
          case "report":
            return await tasks.agentReport(terminalId, ref, body);
          case "finish":
            return await tasks.agentFinish(terminalId, ref, body);
          case "ask":
            return await tasks.agentAsk(terminalId, ref, body, "decide");
          case "approve":
            return await tasks.agentAsk(terminalId, ref, body, "approve");
          case "request-agent":
            return await tasks.agentRequest(terminalId, ref, body);
          case "withdraw":
            return await tasks.agentWithdraw(terminalId, ref, body?.request);
          case "suggest":
            return await tasks.agentSuggest(terminalId, ref, body);
          case "hand-over":
            return await tasks.agentHandOver(terminalId, ref, body);
          case "apply-suggestion":
            return await tasks.agentApplySuggestion(terminalId, ref, body);
        }
      }
    } catch (err) {
      throw asHttp(err);
    }
    throw Object.assign(new Error("Not found"), { status: 404 });
  }

  /**
   * The open workdesk's tasks and notes, for the CLI in a plain shell: to read
   * and to add, nothing more. Working on a task is done from a terminal on the
   * workdesk, as itself.
   */
  private async board(method: string, what: "tasks" | "notes", id: string | null, body: any) {
    try {
      const workdesk = (await this.execRenderer("window.__tcApi.getActiveCanvasId()")) as string;
      if (what === "tasks") {
        if (method === "GET" && !id) return { tasks: sortTasks(this.deps.taskStore.list(workdesk)).map((t) => ({ ...t, column: columnOf(t) })) };
        if (method === "GET" && id) {
          const task = this.deps.taskStore.find(workdesk, id);
          if (!task) throw new TaskError("There's no such task on the open workdesk", 404);
          return { task: { ...task, column: columnOf(task) } };
        }
        if (method === "POST" && !id) {
          const task = this.deps.taskStore.create(workdesk, parseNewTask(body), "user");
          return { task: { ...task, column: columnOf(task) } };
        }
      } else {
        if (method === "GET" && !id) return { notes: await this.execRenderer("window.__tcApi.listNotes()") };
        if (method === "GET" && id) {
          const note = await this.execRenderer(`window.__tcApi.getNodeState("note", ${JSON.stringify(id)})`);
          if (!note) throw new TaskError("There's no such note on the open workdesk", 404);
          return { note };
        }
        if (method === "POST" && !id) {
          const text = typeof body?.text === "string" ? body.text.trim().slice(0, 20_000) : "";
          if (!text) throw new TaskError("A note needs words");
          return { note: await this.execRenderer(`window.__tcApi.addNote(${JSON.stringify(text)}, ${JSON.stringify(typeof body?.by === "string" ? body.by.slice(0, 128) : null)})`) };
        }
      }
    } catch (err) {
      throw asHttp(err);
    }
    throw Object.assign(new Error("Not found"), { status: 404 });
  }

  // Browser tiles only exist in the renderer's Zustand store (unlike tasks,
  // which are file-backed and owned here) — every route round-trips through
  // execRenderer/window.__tcApi rather than touching a main-process store.

  private async browserList() {
    const cards = await this.execRenderer(`window.__tcApi.listBrowserCards()`);
    return { cards };
  }

  private async browserCreate(body: any) {
    const url = body?.url;
    if (!url) {
      throw Object.assign(new Error("url is required"), { status: 400 });
    }
    const x = typeof body?.x === "number" ? body.x : undefined;
    const y = typeof body?.y === "number" ? body.y : undefined;
    const id = await this.execRenderer(
      `window.__tcApi.addBrowserCard(${JSON.stringify(url)}, ${JSON.stringify(x)}, ${JSON.stringify(y)})`,
    );
    return { id };
  }

  /**
   * Moves or resizes a tile, or sends it to a URL. Going somewhere is a
   * browser action like any other: only a terminal that proved who it is,
   * along a wire that may drive the page. Its profile is the person's to
   * change, never this route's.
   */
  private async browserUpdate(id: string, body: any, caller: string | null) {
    const patch = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
    const unknown = Object.keys(patch).filter((k) => !["x", "y", "w", "h", "url"].includes(k));
    if (unknown.length) {
      throw Object.assign(new Error(`Only x, y, w, h and url can be changed here, not ${unknown.join(", ")}. A tile's profile is changed by the person in Feynest.`), { status: 400, code: "field_not_allowed" });
    }
    const place: Record<string, number> = {};
    for (const k of ["x", "y", "w", "h"]) {
      if (patch[k] === undefined) continue;
      if (typeof patch[k] !== "number" || !Number.isFinite(patch[k] as number)) throw Object.assign(new Error(`${k} must be a number`), { status: 400 });
      place[k] = patch[k] as number;
    }
    if (patch.url !== undefined) {
      if (typeof patch.url !== "string" || !patch.url) throw Object.assign(new Error("url must be a URL"), { status: 400 });
      const actor = await this.resolveBrowserActionActor(id, caller, undefined, "navigate");
      await this.browser.drive(id, "navigate", { url: patch.url }, actor);
    }
    if (Object.keys(place).length) {
      await this.execRenderer(`window.__tcApi.updateBrowserCard(${JSON.stringify(id)}, ${JSON.stringify(place)})`);
    }
    return { ok: true };
  }

  private async browserRemove(id: string) {
    await this.execRenderer(
      `window.__tcApi.removeBrowserCard(${JSON.stringify(id)})`,
    );
    return { ok: true };
  }

  private async browserAction(id: string, body: any, caller: string | null) {
    const action = body?.action;
    if (typeof action !== "string") {
      throw Object.assign(new Error("action is required"), { status: 400 });
    }
    const params = body?.params ?? {};
    if (!params || typeof params !== "object" || Array.isArray(params)) {
      throw Object.assign(new Error("params must be an object"), { status: 400 });
    }
    const actor = await this.resolveBrowserActionActor(id, caller, body?.actor, action);

    // Lets the canvas visually pulse the connection while a browser-bridge
    // tool call is actually in flight (see src/canvas/ConnectionLayer.tsx,
    // src/stores/bridgeActivityStore.ts). Keyed by requestId, not just
    // browserId, so a stale "end" from an earlier call can't clear a pulse
    // for a newer one that started on the same browser tile before it.
    const requestId = randomUUID();
    const win = this.deps.getWindow();
    sendToWindow(win, "browser-bridge:call", {
      phase: "start",
      requestId,
      browserId: id,
      action,
    });

    try {
      const result = await this.browser.drive(id, action, params, actor);
      if (action === "screenshot") this.shareScreenshot(actor, result);
      sendToWindow(win, "browser-bridge:call", {
        phase: "end",
        requestId,
        browserId: id,
        action,
        ok: true,
      });
      return result;
    } catch (err) {
      sendToWindow(win, "browser-bridge:call", {
        phase: "end",
        requestId,
        browserId: id,
        action,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }

  /** Passes an agent's browser screenshot on (to the paired phone); never fails the call. */
  private shareScreenshot(actor: string, result: unknown): void {
    if (!this.deps.onBrowserScreenshot || !actor.startsWith("terminal:")) return;
    const shot = result as { data?: unknown; width?: unknown; height?: unknown } | null;
    if (!shot || typeof shot.data !== "string" || !shot.data) return;
    try {
      this.deps.onBrowserScreenshot(actor.slice("terminal:".length), {
        data: shot.data,
        mime: "image/jpeg",
        ...(typeof shot.width === "number" ? { width: shot.width } : {}),
        ...(typeof shot.height === "number" ? { height: shot.height } : {}),
      });
    } catch {
      // The phone's copy is a nicety; the agent's call already worked.
    }
  }

  /**
   * Who may drive this browser: only an agent's terminal that proved who it
   * is (electron/terminal-credentials.ts), and only along a wire to it. A
   * call that doesn't prove its terminal, or names another one than it
   * proved, is refused: the launch token alone says nothing about which
   * terminal is asking.
   */
  private async resolveBrowserActionActor(browserId: string, caller: string | null, claimed: unknown, action: string): Promise<string> {
    const actor = checkBrowserCaller(caller, claimed);
    const terminalId = actor.slice("terminal:".length);
    const binding = (await this.terminalBrowsers(terminalId)).find((b) => b.browserId === browserId);
    // The wire is the permission: a terminal reaches only the browsers it is
    // wired to, along the wire's direction, and a read-only wire allows
    // reading and nothing that changes the page.
    if (!binding) {
      throw Object.assign(
        new Error("This terminal isn't wired to that browser. Ask the user to draw a wire from it to the browser."),
        { status: 403, code: "not_wired" },
      );
    }
    if (binding.access === "read" && !READ_ONLY_BROWSER_ACTIONS.has(action as never)) {
      throw Object.assign(
        new Error(`The wire to this browser is read-only, so "${action}" is refused. browser_read still works; ask the user to let the wire drive the page if you need to.`),
        { status: 403, code: "read_only" },
      );
    }
    return `terminal:${terminalId}`;
  }

  private browserConnectComplete(body: any) {
    const browser = body?.browser;
    if (browser !== "chrome" && browser !== "edge" && browser !== "brave") {
      throw Object.assign(new Error("Supported browser identity is required"), { status: 400 });
    }
    if (
      typeof body?.code !== "string" ||
      typeof body?.profileLabel !== "string" ||
      typeof body?.extensionId !== "string" ||
      typeof body?.protocolVersion !== "number"
    ) {
      throw Object.assign(new Error("Complete browser pairing details are required"), { status: 400 });
    }
    return this.deps.connectedBrowserBroker.registry.completePairing(body?.code, {
      browser,
      profileLabel: body?.profileLabel,
      extensionId: body?.extensionId,
      protocolVersion: body?.protocolVersion ?? CONNECTED_BROWSER_PROTOCOL_VERSION,
    });
  }

  private browserConnectTab(body: any) {
    if (
      typeof body?.connectionId !== "string" ||
      typeof body?.token !== "string" ||
      !body?.tab ||
      !Array.isArray(body?.capabilities)
    ) {
      throw Object.assign(new Error("Connection, tab, and capabilities are required"), { status: 400 });
    }
    return this.deps.connectedBrowserBroker.registry.authorizeTab(
      body?.connectionId,
      body?.token,
      body?.tab,
      body?.capabilities,
    );
  }

  private browserConnectPoll(body: any) {
    this.requireBrowserConnectionCredentials(body);
    return this.deps.connectedBrowserBroker.poll(
      body?.connectionId,
      body?.token,
      body?.waitMs,
    );
  }

  private browserConnectResult(body: any) {
    this.requireBrowserConnectionCredentials(body);
    if (
      typeof body?.commandId !== "string" ||
      !body?.result ||
      typeof body.result.ok !== "boolean"
    ) {
      throw Object.assign(new Error("A valid browser command result is required"), { status: 400 });
    }
    this.deps.connectedBrowserBroker.settle(
      body?.connectionId,
      body?.token,
      body?.commandId,
      body?.result,
    );
    return { ok: true };
  }

  private browserConnectRevoke(body: any) {
    this.requireBrowserConnectionCredentials(body);
    this.deps.connectedBrowserBroker.revokeConnection(body.connectionId, body.token);
    return { ok: true };
  }

  private requireBrowserConnectionCredentials(body: any): void {
    if (typeof body?.connectionId !== "string" || typeof body?.token !== "string") {
      throw Object.assign(new Error("Browser connection credentials are required"), { status: 400 });
    }
  }

  private async terminalBrowserBinding(terminalId: string) {
    return this.execRenderer(
      `window.__tcApi.getBrowserBindingForTerminal(${JSON.stringify(terminalId)})`,
    );
  }

  /** Every browser a terminal is wired to, the most recently wired first. */
  private async terminalBrowsers(terminalId: string): Promise<Array<{ browserId: string; access: "read" | "drive"; title: string; url: string }>> {
    return ((await this.execRenderer(`window.__tcApi.getBrowserBindingsForTerminal(${JSON.stringify(terminalId)})`)) ?? []) as Array<{ browserId: string; access: "read" | "drive"; title: string; url: string }>;
  }

  private async myBrowsers(caller: string | null) {
    const actor = checkBrowserCaller(caller, undefined);
    const mine = await this.terminalBrowsers(actor.slice("terminal:".length));
    return {
      browsers: mine.map((b, i) => {
        const state = this.browser.driverOf(b.browserId);
        return { browser: b.browserId, title: b.title, url: b.url, access: b.access, ...(i === 0 ? { default: true } : {}), ...(state.driver ? { driving: state.driver === actor ? "you" : state.driver } : {}), ...(state.held ? { held: state.held } : {}) };
      }),
    };
  }

  /** Resolves the verified terminal actor and wired browser tile for a request. */
  private async resolveWiredBrowser(body: any, caller: string | null): Promise<{ actor: string; browserId: string; access: "read" | "drive" }> {
    const actor = checkBrowserCaller(caller, body?.actor);
    const mine = await this.terminalBrowsers(actor.slice("terminal:".length));
    if (!mine.length) throw Object.assign(new Error("No browser is wired to this terminal. Ask the user to draw a wire from it to a browser, or open one with spawn_browser."), { status: 403, code: "not_wired" });
    const want = typeof body?.browser === "string" ? body.browser.trim() : "";
    let chosen = mine[0];
    if (want) {
      const exact = mine.find((b) => b.browserId === want);
      const words = want.toLowerCase();
      const loose = mine.filter((b) => b.title.toLowerCase().includes(words) || b.url.toLowerCase().includes(words));
      const list = mine.map((b) => `${b.browserId} "${b.title || b.url}"`).join("; ");
      if (exact) chosen = exact;
      else if (loose.length === 1) chosen = loose[0];
      else if (loose.length > 1) throw Object.assign(new Error(`"${want}" matches more than one of your browsers: ${list}. Name one by its id.`), { status: 400, code: "ambiguous_browser" });
      else throw Object.assign(new Error(`None of your browsers is "${want}". Yours: ${list}.`), { status: 404, code: "no_such_browser" });
    }
    return { actor, browserId: chosen.browserId, access: chosen.access === "read" ? "read" : "drive" };
  }

  /** browser: a tile's id, or words from its title or address; none means the one wired most recently. */
  private async browserActionOnMine(body: any, caller: string | null) {
    const { actor, browserId } = await this.resolveWiredBrowser(body, caller);
    return this.browserAction(browserId, { ...body, actor }, caller);
  }

  private async browserListLogins(body: any, caller: string | null) {
    const { actor, browserId } = await this.resolveWiredBrowser(body, caller);
    return this.browser.listLogins(browserId, actor);
  }

  private async browserSignIn(body: any, caller: string | null) {
    const { actor, browserId, access } = await this.resolveWiredBrowser(body, caller);
    if (access === "read") {
      throw Object.assign(
        new Error("This wire to the browser is read-only, so signing in is not allowed on it."),
        { status: 403, code: "read_only" },
      );
    }
    const loginId = typeof body?.loginId === "string" && body.loginId.trim() ? body.loginId.trim() : undefined;
    const username = typeof body?.username === "string" && body.username.trim() ? body.username.trim() : undefined;
    return this.browser.signIn(browserId, actor, { ...(loginId ? { loginId } : {}), ...(username ? { username } : {}) });
  }

  /**
   * Backs the emit_event MCP tool (feynest-bridge/src/mcp-server.ts): fans a
   * named event out to every node connected to `kind`/`id` on the canvas,
   * applying each target's built-in reaction — terminals get it as a new
   * prompt (reusing the same submitComposerRequest pipeline the wire-up
   * notice already uses), browsers navigate if payload.url is set (reusing
   * browserUpdate). Only terminals actually emit in practice — a browser
   * tile has no agent of its own to decide to — but the route stays kind-
   * general rather than hardcoding "terminal" as the only valid source.
   */
  private async nodeEmit(kind: string, id: string, body: any, caller: string | null) {
    if (kind !== "terminal" && kind !== "browser") {
      throw Object.assign(new Error(`Unsupported node kind: ${kind}`), {
        status: 400,
      });
    }
    const type = body?.type;
    if (!type || typeof type !== "string") {
      throw Object.assign(new Error("type is required"), { status: 400 });
    }
    const payload = (body?.payload ?? {}) as Record<string, unknown>;

    if (kind === "terminal") {
      const summary = typeof payload.summary === "string" ? payload.summary : typeof payload.message === "string" ? payload.message : type;
      this.deps.watches?.noteExplicitReport(id, summary);
    }

    const connected = (await this.execRenderer(
      `window.__tcApi.getConnectionsForNode(${JSON.stringify(kind)}, ${JSON.stringify(id)})`,
    )) as Array<
      (
        | {
            kind: "terminal";
            id: string;
            ptyId: number | null;
            terminalType: string | null;
            worktreePath: string | null;
          }
        | { kind: "browser"; id: string }
        | { kind: "note"; id: string }
      ) & { direction: WireDirection; can: string[] }
    >;

    const win = this.deps.getWindow();
    const notified: Array<{ kind: string; id: string; ok: boolean; reason?: string }> = [];

    for (const target of connected) {
      // A wire runs the way it was drawn unless it was made two-way; an
      // event doesn't travel up one that points at the emitter.
      if (target.direction === "from_it") {
        notified.push({
          kind: target.kind,
          id: target.id,
          ok: false,
          reason: "the wire runs the other way, into you",
        });
        continue;
      }
      // Notes are connectable so their provenance is visible on the canvas,
      // but they hold no agent and no view — there is nothing for an event
      // to do to one. Skipped before the pulse so a note never lights up as
      // if it received something.
      if (target.kind === "note") {
        notified.push({
          kind: "note",
          id: target.id,
          ok: false,
          reason: "notes do not receive events",
        });
        continue;
      }

      const requestId = randomUUID();
      const pulseBase = {
        requestId,
        sourceKind: kind,
        sourceId: id,
        targetKind: target.kind,
        targetId: target.id,
        type,
      };
      const preview =
        typeof payload.message === "string"
          ? payload.message.replace(/\s+/g, " ").trim().slice(0, 80)
          : type;
      sendToWindow(win, "canvas-bridge:event", { phase: "start", ...pulseBase, preview });

      try {
        if (target.kind === "terminal") {
          if (!target.ptyId || !target.terminalType || !target.worktreePath) {
            notified.push({
              kind: "terminal",
              id: target.id,
              ok: false,
              reason: "target terminal not ready",
            });
            sendToWindow(win, "canvas-bridge:event", {
              phase: "end",
              ...pulseBase,
              ok: false,
            });
            continue;
          }
          const message =
            typeof payload.message === "string"
              ? payload.message
              : JSON.stringify(payload);
          // A shell runs what it's given, so it gets the message bare: the
          // label would become part of the command.
          const isAgent = findAgentAdapter(target.terminalType) !== null;
          const request: ComposerSubmitRequest = {
            terminalId: target.id,
            ptyId: target.ptyId,
            terminalType:
              target.terminalType as ComposerSubmitRequest["terminalType"],
            worktreePath: target.worktreePath,
            text: isAgent ? `[Event: ${type} from ${kind}:${id}] ${message}` : message,
            images: [],
          };
          const result = await this.submitToTerminal(request);
          if (result.ok) {
            this.deps.recordAgentPrompt({
              targetTerminalId: target.id,
              by: `${kind}:${id}` as CaptureNodeRef,
              text: request.text,
            });
          }
          notified.push({
            kind: "terminal",
            id: target.id,
            ok: result.ok,
            reason: result.ok ? undefined : (result.detail ?? result.error),
          });
        } else {
          const url = typeof payload.url === "string" ? payload.url : null;
          if (!url) {
            notified.push({
              kind: "browser",
              id: target.id,
              ok: false,
              reason: "no payload.url to navigate to",
            });
          } else if (!target.can.includes("drive")) {
            notified.push({
              kind: "browser",
              id: target.id,
              ok: false,
              reason: "the wire to this browser is read-only",
            });
          } else {
            // Checked as the caller's own navigation: its wire to this browser, its credential.
            await this.browserUpdate(target.id, { url }, caller);
            notified.push({ kind: "browser", id: target.id, ok: true });
          }
        }
        sendToWindow(win, "canvas-bridge:event", {
          phase: "end",
          ...pulseBase,
          ok: true,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        sendToWindow(win, "canvas-bridge:event", {
          phase: "end",
          ...pulseBase,
          ok: false,
          error: message,
        });
        notified.push({ kind: target.kind, id: target.id, ok: false, reason: message });
      }
    }

    return { ok: true, notified };
  }

  /**
   * Where a terminal's memory lives: its workdesk, and the repository (and
   * linked worktree) of the folder it works in.
   */
  private async memoryPlaceFor(terminalId: string): Promise<MemoryPlace> {
    const [{ worktreePath }, workdeskId] = await Promise.all([
      this.execRenderer(`window.__tcApi.getWorktreePathForTerminal(${JSON.stringify(terminalId)})`) as Promise<{ worktreePath: string | null }>,
      this.execRenderer("window.__tcApi.getActiveCanvasId()") as Promise<string | null>,
    ]);
    const place = worktreePath ? this.deps.memoryStore.placeOf(worktreePath) : { folder: null, worktree: null };
    return { workdeskId: workdeskId ?? null, ...place };
  }

  /**
   * Backs the remember MCP tool: a note in Feynest's memory, in the scope the
   * agent picks (folder by default), updated in place when the name is
   * reused. Who wrote it and whether web content reached them first go on
   * the note and in the record; a note shaped by the web, or an agent's
   * note about the person, waits for their approval.
   */
  private async terminalRemember(terminalId: string, body: any) {
    const name = body?.name;
    const description = body?.description;
    const noteBody = body?.body;
    if (typeof name !== "string" || !name.trim() || typeof description !== "string" || typeof noteBody !== "string" || !noteBody.trim()) {
      throw Object.assign(new Error("name, description and body (non-empty strings) are required"), { status: 400 });
    }
    const requested = body?.scope;
    if (requested !== undefined && !(MEMORY_SCOPES as readonly string[]).includes(requested)) {
      throw Object.assign(new Error(`scope must be one of ${MEMORY_SCOPES.join(", ")}`), { status: 400 });
    }
    const kind: MemoryKind | null =
      typeof body?.kind === "string" ? kindFromLegacyType(body.kind) : kindFromLegacyType(typeof body?.type === "string" ? body.type : "fact");
    if (!kind || kind === "handover" || kind === "event") {
      throw Object.assign(new Error("kind must be preference, decision, howto, fact or reference"), { status: 400 });
    }

    const place = await this.memoryPlaceFor(terminalId);
    let scope: MemoryScope = (requested as MemoryScope | undefined) ?? "folder";
    // A terminal with no folder (the manager at home) keeps folder notes on its workdesk.
    if (scope === "folder" && !place.folder) scope = "workdesk";
    if (scope === "worktree" && !place.worktree) {
      return { ok: false, reason: "this terminal isn't in a linked worktree; use scope folder for the repository" };
    }

    const expected = body?.version;
    if (expected !== undefined && (!Number.isInteger(expected) || expected < 0)) {
      throw Object.assign(new Error("version must be the note's version you read (0 for a new note)"), { status: 400 });
    }

    const keep = typeof body?.keep === "string" && body.keep.trim() ? slugify(body.keep) : null;
    const provenance = this.journalProvenance(terminalId);
    // "This doesn't replace that": undo the link first, so the write below can't make it again.
    if (keep && scope === "you") {
      return { ok: false, reason: "Notes about the person are theirs to change; tell them instead." };
    }
    const kept = keep ? this.deps.memoryStore.unsupersede(scope, place, name, keep, { by: provenance.node, reason: "the agent said this note doesn't replace it" }) : null;
    const result = this.deps.memoryStore.write(
      scope,
      place,
      {
        name,
        kind,
        description,
        body: noteBody,
        author: provenance.node,
        harness: provenance.harness,
        tainted: provenance.tainted,
        sources: provenance.session ? [`session:${provenance.session}`] : [],
        replaces: typeof body?.replaces === "string" && body.replaces.trim() ? body.replaces : null,
      },
      undefined,
      // An agent's new note without `replaces` may correct another: Feynest guesses, and says so below.
      { ...(expected === undefined ? {} : { expectedVersion: expected }), inferReplaces: !keep },
    );
    if (result.action === "add" || result.action === "update") {
      this.deps.recordDecision(
        journalWriteEvent(provenance, { tool: "remember", scope, title: result.name, file: result.filePath ? path.basename(result.filePath) : result.name }),
      );
    }
    return {
      ok: result.action === "add" || result.action === "update" || (result.action === "skip" && result.reason === "unchanged"),
      ...result,
      ...(result.status === "pending"
        ? { note: result.scope === "you" ? "Saved; it waits for the person's approval before agents see it." : "Saved; web content reached you this turn, so it waits for the person's approval." }
        : {}),
      ...(result.reason === "duplicate" ? { note: `Already remembered as "${result.name}"; update that one instead.` } : {}),
      ...(result.replaced?.inferred
        ? {
            replaced_note: `This reads as a correction of "${result.replaced.name}", so that note is now outdated (kept, not served). If it isn't, call remember again with name "${result.name}" and keep: "${result.replaced.name}".`,
          }
        : {}),
      ...(result.possiblyReplaces?.length
        ? {
            possibly_replaces: `This may replace ${result.possiblyReplaces.map((p) => `"${p.name}" (${p.description})`).join(" or ")}. Both are live now. If this one makes it wrong, call remember again with the same name and replaces: "<that name>".`,
          }
        : {}),
      ...(kept ? { kept: kept.ok ? `"${keep}" is live again; this note no longer replaces it.` : `Nothing undone: ${"detail" in kept && kept.detail ? kept.detail : kept.reason}` } : {}),
    };
  }

  /** Backs the forget MCP tool: retires a note (archived, kept). The person's notes about themselves are theirs to retire. */
  private async terminalForget(terminalId: string, body: any) {
    const name = body?.name;
    const scope = body?.scope;
    if (typeof name !== "string" || !(MEMORY_SCOPES as readonly string[]).includes(scope)) {
      throw Object.assign(new Error(`name and scope (${MEMORY_SCOPES.join(", ")}) are required`), { status: 400 });
    }
    if (scope === "you") {
      return { ok: false, reason: "Notes about the person are theirs to retire; tell them what's wrong instead, or remember a correction (it waits for their approval)." };
    }
    const place = await this.memoryPlaceFor(terminalId);
    const done = this.deps.memoryStore.forget(scope, place, name);
    if (done) {
      const provenance = this.journalProvenance(terminalId);
      this.deps.recordDecision(journalWriteEvent(provenance, { tool: "forget", scope, title: slugify(name), file: slugify(name) }));
    }
    return done ? { ok: true } : { ok: false, reason: `no ${scope} note named ${slugify(name)}` };
  }

  /** Backs update_handover: the workdesk's handover, rewritten whole by its manager. */
  private async terminalHandover(terminalId: string, body: any) {
    await this.requireWorkspaceManager(terminalId);
    const text = body?.body;
    if (typeof text !== "string" || !text.trim()) {
      throw Object.assign(new Error("body is required"), { status: 400 });
    }
    const place = await this.memoryPlaceFor(terminalId);
    if (!place.workdeskId) return { ok: false, reason: "no workdesk is open" };
    const provenance = this.journalProvenance(terminalId);
    const result = this.deps.memoryStore.write("workdesk", place, {
      name: "handover",
      kind: "handover",
      description: "Workdesk handover",
      body: text,
      author: provenance.node,
      harness: provenance.harness,
      tainted: provenance.tainted,
      sources: provenance.session ? [`session:${provenance.session}`] : [],
    });
    if (result.action === "add" || result.action === "update") {
      this.deps.recordDecision(journalWriteEvent(provenance, { tool: "update_handover", scope: "workdesk", title: "handover", file: "handover.md" }));
    }
    return { ok: true, ...result };
  }

  /** Every live note a terminal can see: about the person, its workdesk, folder and worktree, and its folder's CLI memories. */
  private memoryNotesAt(place: MemoryPlace): MemoryNote[] {
    const store = this.deps.memoryStore;
    return [
      ...store.list("you", place),
      ...store.list("workdesk", place),
      ...store.list("folder", place),
      ...store.list("worktree", place),
      ...(place.folder ? store.claudeMemory(place.folder) : []),
    ];
  }

  /** Backs query_memory: the notes a terminal can see, narrowed by scope and words. */
  private async terminalMemory(terminalId: string, query: string, scope: string | null, history = false, recheck = false) {
    const place = await this.memoryPlaceFor(terminalId);
    const notes = this.memoryNotesAt(place).filter((n) => !scope || n.scope === scope);
    const result = await searchMemory(this.memoryEngine, query, { notes, limit: 30, sources: ["note"], includeOutdated: history, includeRecheck: recheck, audience: { workdesk: place.workdeskId ?? null, folder: place.folder ?? null, worktree: place.worktree ?? null } });
    return {
      abstained: result.abstained, coverage: result.coverage,
      results: result.hits.flatMap((hit) => (hit.source === "note" ? [compactNote(hit.note)] : [])),
    };
  }

  /**
   * The memory brief for an agent about to start (shared/memory.ts
   * buildBrief): what it should know from every scope it is in, with its own
   * CLI's memory left out (it loads that itself) and other CLIs' memory in.
   * Best effort: a renderer that can't answer yet gives a brief from the
   * folder alone.
   */
  /** What each agent was told at its latest launch. */
  private readonly launchBriefs = new Map<string, LaunchBrief>();

  launchBrief(terminalId: string): LaunchBrief | null {
    return this.launchBriefs.get(terminalId) ?? null;
  }

  /** Releases all per-terminal in-memory maps when a terminal/chat closes. */
  forgetTerminal(terminalId: string): void {
    this.launchBriefs.delete(terminalId);
    this.lastTurnState.delete(terminalId);
    this.chatAsksWaiting.delete(terminalId);
    this.movingAgents.delete(terminalId);
    this.deps.secretShield?.forget(terminalId);
    this.workerAdmission.planEnded(terminalId);
  }

  async memoryBriefFor(terminalId: string, harness: string | null, cwd: string | null): Promise<Brief | null> {
    const store = this.deps.memoryStore;
    let place: MemoryPlace = { workdeskId: null, folder: null, worktree: null };
    let manager = false;
    try {
      const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("renderer timeout")), 5000));
      const terminal = await Promise.race([this.taskTerminal(terminalId), timeout]);
      if (terminal) {
        place = { workdeskId: terminal.workdesk, ...(terminal.worktree
          ? store.placeOf(terminal.worktree) : { folder: null, worktree: null }) };
        manager = terminal.manager;
      }
    } catch {
      // The terminal may not be on the canvas yet; its folder still counts.
    }
    if (!place.folder && cwd) place = { ...place, ...store.placeOf(cwd) };
    const native: Record<string, MemoryNote[]> = place.folder ? { "claude-memory": store.claudeMemory(place.folder) } : {};
    // Reuse one snapshot for rendering and ledger versions; never reread a
    // newer title after rendering the old one.
    const notes = {
      you: store.list("you", place), workdesk: store.list("workdesk", place),
      folder: store.list("folder", place), worktree: store.list("worktree", place),
    };
    const environment = observeProcedureEnvironment(place);
    for (const note of Object.values(notes).flat()) recheckProcedureDrift(store, place, note, environment);
    const brief = buildBrief({
      ...notes,
      environment,
      includeProcedureTitle: (note) => store.recordEvent(note.scope, place, {
        type: "served", note: note.name, version: note.version, by: `terminal:${terminalId}`,
        evidence: note.evidence, detail: { surface: "brief-title" },
      }, { servedProcedureVersion: note.version }),
      harness,
      role: manager ? "manager" : "worker",
      lean: !manager,
      native,
      folderLabel: place.folder ? path.basename(place.folder) : null,
      worktreeLabel: place.worktree ? path.basename(place.worktree) : null,
      digest: manager ? this.deps.recallService.digest() : null,
      budget: harness === "claude" && (native["claude-memory"]?.length ?? 0) > 0 ? BRIEF_BUDGET_WITH_NATIVE : undefined,
    });
    const byKey = new Map<string, MemoryNote>();
    for (const list of [notes.you, notes.workdesk, notes.worktree, ...Object.values(native), notes.folder]) {
      for (const note of list) byKey.set(`${note.scope}/${note.name}`, note);
    }
    const item = (key: string, listed: boolean) => {
      const note = byKey.get(key);
      const [scope, ...rest] = key.split("/");
      return { scope: (note?.scope ?? scope) as MemoryScope, name: note?.name ?? rest.join("/"), description: note?.description ?? rest.join("/"), native: note?.native ?? null, listed };
    };
    this.launchBriefs.set(terminalId, {
      at: new Date().toISOString(),
      harness,
      words: brief.text.split(/\s+/).filter(Boolean).length,
      items: [...brief.included.map((k) => item(k, false)), ...brief.listed.map((k) => item(k, true))],
      omitted: brief.omitted,
    });
    // Always, even with nothing saved yet: the how-to is what gets the first
    // notes written.
    return brief;
  }

  /**
   * Backs the list_nodes MCP tool — open to any terminal, no gating. With
   * `forTerminalId`, each node also says whether and which way it is wired
   * to that terminal, what the wire is for and what it may do there.
   */
  private async workspaceNodes(forTerminalId: string | null, all: boolean) {
    // An agent sees what it is wired to; the workdesk manager, which reaches
    // every node in its workdesk (open or background), sees everything, as does anyone who asks.
    let isCallerManager = false;
    if (!all && forTerminalId) {
      const actor = await this.taskTerminal(forTerminalId).catch(() => null);
      isCallerManager = actor?.manager === true;
      if (!isCallerManager && !actor) {
        isCallerManager = Boolean(
          await this.execRenderer(`window.__tcApi.isWorkspaceManager(${JSON.stringify(forTerminalId)})`),
        );
      }
    }
    const everything = all || !forTerminalId || isCallerManager;
    const nodes = (await this.execRenderer(
      `window.__tcApi.listWorkspaceNodes(${JSON.stringify(forTerminalId)}, ${JSON.stringify(everything)})`,
    )) as unknown;
    if (!Array.isArray(nodes)) return nodes;
    return nodes.map((node: { kind?: string; id: string; type?: string | null }) => {
      const state = node.kind === "terminal" ? this.agentState(node.id, node.type, forTerminalId) : null;
      return state ? { ...node, state } : node;
    });
  }

  /**
   * What an agent is doing, in the same words everywhere in the app. Null for
   * a plain terminal. A node's `status` is only what its screen shows.
   */
  private agentState(id: string, type: string | null | undefined, caller: string | null | undefined): AgentRowState | null {
    if (!this.deps.activity || !findAgentAdapter(type ?? "")) return null;
    const handed = this.deps.delegations?.list({ targetId: id }) ?? [];
    const rec = handed.find((r) => r.subscriberId === caller) ?? handed[0];
    return deriveAgentRowState({
      activity: this.deps.activity.activity(id),
      ...(rec ? delegationRowFacts(rec) : {}),
      now: Date.now(),
    });
  }

  /** The turn an agent is on, and whether it's busy, for before something is sent to it. */
  private turnNow(id: string): { seq: number | undefined; busy: boolean } {
    return {
      seq: this.deps.activity?.activity(id)?.turn.seq,
      busy: this.deps.chat?.isBusy?.(id) === true || snapshotSaysBusy(this.deps.telemetryService.getTerminalSnapshot(id)),
    };
  }

  /** One agent's words reached another: an answer closes what it was about, anything else is more work. */
  private agentHeard(id: string, message: { from: string; text: string }, before: { seq: number | undefined; busy: boolean }): void {
    if (!message.from.startsWith("terminal:")) return;
    const from = message.from.slice("terminal:".length);
    if (message.text.startsWith("[Answer from ")) this.deps.delegationDelivered?.([{ subscriberId: id, targetId: from }]);
    else this.deps.delegationPrompted?.(from, id, before.seq, before.busy);
  }

  /** Agents read and draw on their own workdesk's canvas, and it has to be the open one. */
  private async requireOpenWorkdesk(terminalId: string): Promise<void> {
    const { here } = (await this.execRenderer(`window.__tcApi.workdeskManager(${JSON.stringify(terminalId)})`)) as { here: boolean };
    if (!here) throw Object.assign(new Error("Your workdesk isn't open in Feynest, so its canvas can't be reached."), { status: 403 });
  }

  /**
   * Resolves a terminal's owning workdesk whether that workdesk is currently
   * open in the window or running in the background. Refuses deleted/unknown
   * terminals with 403.
   */
  private async requireKnownWorkdesk(terminalId: string) {
    const caller = await this.taskTerminal(terminalId).catch(() => null);
    if (!caller || !caller.workdesk) {
      throw Object.assign(new Error("Your workdesk isn't open in Feynest, so its canvas can't be reached."), { status: 403 });
    }
    return caller;
  }

  /**
   * Backs draw, change_drawing and delete_drawing. Any agent, on its own
   * workdesk. Drawing new things, and changing its own, doesn't ask: it can
   * always be undone. Changing what isn't its own follows who may change it
   * (src/board/boardAccess.ts), and may wait on the person.
   */
  private async changeCanvas(terminalId: string, what: "draw" | "change" | "delete", body: unknown) {
    const refuse = (message: string, status = 400) => Object.assign(new Error(message), { status });
    const run = async (fn: string, args: unknown) => {
      await this.requireOpenWorkdesk(terminalId);
      const done = (await this.execRenderer(`window.__tcApi.${fn}(${JSON.stringify(terminalId)}, ${JSON.stringify(args)})`)) as { text: string } | { error: string } | { ask: CanvasAsk };
      if ("error" in done) throw refuse(done.error);
      if (!("ask" in done)) return done;
      // Not its own: the person is asked, and the agent told that. It hears the answer as a message.
      // Kept with the task its agent is on now, in case it moves on before the answer.
      const task = this.deps.tasks.workingOn(terminalId);
      const request = this.deps.canvasRequests.ask({ ...done.ask, ...(task ? { task } : {}) });
      if (!request) throw refuse(`Not asked: ${REQUESTS_MAX} changes already wait on the user, the most there can be, so this one wasn't added. Nothing has changed. Don't retry now; tell the user Needs you is full.`, 409);
      const names = request.titles.slice(0, 3).map((t) => JSON.stringify(t)).join(", ");
      return { text: `Not yet: ${request.kind === "delete" ? "deleting" : "changing"} ${names} needs the user's yes, and they've been asked (${request.id}). Nothing has changed. Their answer arrives here as a message, and the change is made for you if they allow it, so don't wait, ask again or do it another way. Tell the user you've asked.` };
    };
    if (what === "draw") {
      const req = parseCanvasDraw(body);
      if ("error" in req) throw refuse(req.error);
      for (const item of req.items) if (item.path && !this.deps.fileOnWorkdesk(item.path)) throw refuse(`${item.path} isn't a file in one of this workdesk's folders.`);
      return run("agentDraws", req);
    }
    if (what === "change") {
      const req = parseCanvasChange(body);
      if ("error" in req) throw refuse(req.error);
      return run("agentChanges", req.changes);
    }
    const req = parseCanvasDelete(body);
    if ("error" in req) throw refuse(req.error);
    return run("agentDeletes", req.ids);
  }

  /**
   * Backs read_canvas: any agent, its own workdesk's canvas only. The picture
   * is also kept as a file, one per terminal, for a CLI that can't show one.
   */
  private async readCanvas(terminalId: string, body: unknown) {
    const ask = parseCanvasRead(body);
    if ("error" in ask) throw Object.assign(new Error(ask.error), { status: 400 });
    const me = JSON.stringify(terminalId);
    const id = JSON.stringify(ask.id);
    await this.requireOpenWorkdesk(terminalId);
    const read = (await this.execRenderer(`window.__tcApi.readCanvas(${me}, ${id})`)) as { canvas: string; pictures: Array<{ id: string; path: string }> } | null;
    if (!read) throw Object.assign(new Error(`There's nothing on the canvas with the id ${ask.id}.`), { status: 404 });
    if (!ask.picture) return { canvas: read.canvas };
    const pictures: Record<string, string> = {};
    for (const tile of read.pictures.slice(0, CANVAS_PICTURES_MAX)) {
      const url = this.deps.pictureDataUrl(tile.path);
      if (url) pictures[tile.id] = url;
    }
    const made = (await this.execRenderer(`window.__tcApi.pictureOfCanvas(${me}, ${id}, ${JSON.stringify(pictures)})`)) as { png: string; scale: number } | null;
    if (!made) return { canvas: read.canvas, picture: null };
    const png = this.deps.dataUrlToPngBuffer(made.png);
    const file = path.join(this.deps.canvasPicturesDir, `${terminalId}.png`);
    fs.mkdirSync(this.deps.canvasPicturesDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, png, { mode: 0o600 });
    // Too far out to read the words: say how to get closer.
    const far = made.scale < CANVAS_PICTURE_FAR ? `\n\nThe picture is zoomed out to ${Math.round(made.scale * 100)}%. Read one section or drawing by its id for a closer one.` : "";
    return { canvas: `${read.canvas}${far}`, picture: { file, png: png.toString("base64") } };
  }

  /** You said yes to what an agent asked to do on the canvas. */
  async applyCanvasRequest(request: CanvasRequest, always: boolean): Promise<{ text: string } | { error: string }> {
    try {
      await this.requireOpenWorkdesk(request.terminalId);
      return (await this.execRenderer(`window.__tcApi.applyCanvasRequest(${JSON.stringify(request)}, ${JSON.stringify(always)})`)) as { text: string } | { error: string };
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  }

  /** Backs the get_node_state MCP tool — open to any terminal, no gating. */
  private async workspaceNodeState(kind: string, id: string, caller?: string | null) {
    const actor = caller ? await this.requireKnownWorkdesk(caller) : null;
    const workdeskId = actor?.workdesk ?? ((await this.execRenderer("window.__tcApi.getActiveCanvasId()")) as string);
    if (kind === "pin" || kind === "task" || kind === "note") {
      const task = kind === "note" ? null : this.deps.taskStore.get(workdeskId, id);
      if (task) return { ...task, kind: "task", work: task.kind, column: columnOf(task) };
      return this.execRenderer(`window.__tcApi.getNodeState("note", ${JSON.stringify(id)}, ${JSON.stringify(workdeskId)})`);
    }
    if (kind !== "terminal" && kind !== "browser") {
      throw Object.assign(new Error(`Unsupported node kind: ${kind}`), {
        status: 400,
      });
    }
    const state = (await this.execRenderer(
      workdeskId
        ? `window.__tcApi.getNodeState(${JSON.stringify(kind)}, ${JSON.stringify(id)}, ${JSON.stringify(workdeskId)})`
        : `window.__tcApi.getNodeState(${JSON.stringify(kind)}, ${JSON.stringify(id)})`,
    )) as { type?: string | null } | null;
    if (kind !== "terminal" || !state) return state;
    // `status` is the tile's display state, which follows screen output: a
    // silent `sleep 60` shows "waiting". `busy` is what close_node decides
    // by, so the two can't disagree (9 Oct).
    await this.deps.activity?.refresh(id);
    const jobs = state.type === "shell" ? [] : (this.deps.activity?.runningJobs(id) ?? []);
    const act = this.deps.activity?.activity(id) ?? null;
    const inChat = this.deps.chat?.running(id) === true;
    const confidence = watchConfidenceFor(state.type, inChat);
    const agentState = this.agentState(id, state.type, caller);
    const callerWatches = caller && this.deps.watches ? this.deps.watches.watchesFor(caller, id) : undefined;
    return {
      ...state,
      ...(agentState ? { state: agentState } : {}),
      busy: this.terminalBusyState(state.type, id),
      ...(act ? { turn: act.turn, work: act.work } : {}),
      jobs,
      confidence,
      ...(callerWatches !== undefined ? { watches: callerWatches } : {}),
      ...(jobs.length > 0 ? { background_jobs: jobs } : {}),
    };
  }

  /** A node on the caller's workdesk (active or background) by id alone, with what the manager tools need. */
  private async findNode(id: string, workdeskId?: string): Promise<PromptTargetNode | null> {
    const node = (await this.execRenderer(
      workdeskId
        ? `window.__tcApi.findPromptTarget(${JSON.stringify(id)}, ${JSON.stringify(workdeskId)})`
        : `window.__tcApi.findPromptTarget(${JSON.stringify(id)})`,
    )) as PromptTargetNode | null;
    if (node && node.kind === "terminal" && node.ptyId == null) {
      const livePty = this.deps.ptyManager?.findByTerminal?.(id);
      if (livePty !== undefined) return { ...node, ptyId: livePty };
    }
    return node;
  }

  private terminalBusyState(terminalType: string | null | undefined, id: string) {
    return this.deps.activity?.busyState(terminalType, id) ?? busyStateOf(terminalType, this.deps.telemetryService.getTerminalSnapshot(id));
  }

  /**
   * Backs the get_workspace_summary MCP tool — the orientation call a
   * freshly-assigned (or freshly-swapped) workspace manager makes first.
   * Combines live renderer counts with the workspace memory scope's most
   * recently written journal entries, so "pick up where the last agent
   * left off" is a real read, not aspirational.
   */
  private async workspaceSummary(callerTerminalId?: string | null) {
    const actor = callerTerminalId ? await this.requireKnownWorkdesk(callerTerminalId) : null;
    const canvasId =
      actor?.workdesk ??
      ((await this.execRenderer("window.__tcApi.getActiveCanvasId()")) as string);
    const liveSummary = (await this.execRenderer(
      `window.__tcApi.getWorkspaceLiveSummary(${JSON.stringify(canvasId)})`,
    )) as {
      terminalCount: number;
      browserCount: number;
      noteCount: number;
      connectionCount: number;
      statusCounts: Record<string, number>;
      /** Paths of the files shown on the canvas. */
      files?: string[];
    };

    const { getMemoryDirForWorkspace, scanMemoryDir } = await import(
      "./memory-service.js"
    );
    const memDir = getMemoryDirForWorkspace(canvasId);
    let recentJournal: Array<{
      name: string;
      description: string;
      mtime: number;
    }> = [];
    try {
      const graph = scanMemoryDir(memDir);
      recentJournal = graph.nodes
        .filter((n) => n.fileName !== "MEMORY.md")
        .sort((a, b) => b.mtime - a.mtime)
        .slice(0, 10)
        .map((n) => ({
          name: n.name,
          description: n.description,
          mtime: n.mtime,
        }));
    } catch {
      // No journal directory yet — a freshly-assigned PM with nothing
      // written is a normal, expected state, not an error.
    }

    // The digest is what turns this from "what is on the canvas" into "what has
    // been going on here" — what the user keeps asking for, and what was tried
    // and dropped. A fresh holder needs that before it needs a node count.
    const desk = this.deps.memoryStore.list("workdesk", { workdeskId: canvasId });
    const handover = desk.find((n) => n.kind === "handover" && n.status === "active")?.body ?? null;
    const recentActivity = desk
      .filter((n) => n.kind === "event" && n.status === "active")
      .sort((a, b) => b.updated.localeCompare(a.updated))
      .slice(0, 10)
      .map((n) => ({ name: n.name, description: n.description, at: n.updated }));
    const workdeskNotes = desk
      .filter((n) => n.kind !== "event" && n.kind !== "handover" && n.status === "active")
      .map(compactNote);
    // Where a worker can be opened (spawn_terminal's folder).
    const projects = (await this.execRenderer(`window.__tcApi.getProjects(${JSON.stringify(canvasId)})`)) as Array<{ worktrees: Array<{ path: string }> }>;
    const folders = [...new Set(projects.flatMap((p) => p.worktrees.map((w) => w.path)))];
    return { ...liveSummary, folders, handover, workdeskNotes, recentActivity, recentJournal, digest: this.deps.recallService.digest() };
  }

  /**
   * Backs the `recall` MCP tool. Open to any terminal, like query_memory:
   * reading what already happened grants nothing, and a sub-agent that can
   * check whether an approach was already abandoned is strictly better than
   * one that repeats it.
   */
  private async recall(terminalId: string, body: any) {
    const query: RecallQuery = {
      text: typeof body?.query === "string" ? body.query : undefined,
      kinds: Array.isArray(body?.kinds) ? body.kinds : undefined,
      node: typeof body?.node === "string" ? body.node : undefined,
      since: typeof body?.since === "string" ? body.since : undefined,
      includeInjected: body?.include_injected === true,
      limit: typeof body?.limit === "number" ? Math.min(body.limit, 50) : 12,
    };
    // Memory notes are searched with the record, unless only record kinds were asked for.
    let notes: MemoryNote[] = [];
    let place: MemoryPlace = { workdeskId: null, folder: null, worktree: null };
    {
      try {
        place = await this.memoryPlaceFor(terminalId);
        if (!query.kinds || (query.kinds as readonly string[]).includes("note")) notes = this.memoryNotesAt(place).filter((n) => !n.tainted && (n.status === "active" || body?.include_history === true && n.status === "outdated" || body?.include_recheck === true && n.status === "recheck"));
      } catch {
        notes = [];
      }
    }
    query.workdesk = place.workdeskId ?? null;
    const now = Date.now();
    const ranked = this.memoryEngine.isDefault || !query.text?.trim()
      ? { hits: this.deps.recallService.query(query, now, notes.map(noteRecallDoc)) }
      : await this.recallWithEngine(query, notes, now, place, body?.include_history === true, body?.include_recheck === true);
    const hits = ranked.hits;
    return {
      ...("coverage" in ranked ? { coverage: ranked.coverage, abstained: hits.length === 0 } : {}),
      results: hits.map((h) => ({
        at: h.doc.at,
        kind: h.doc.kind,
        origin: h.doc.origin,
        summary: h.doc.summary,
        nodes: h.doc.nodes,
        why: h.why,
      })),
    };
  }

  /**
   * Recall with a chosen memory engine: the record ranked as always, the
   * notes (and, from an engine that indexes them, past sessions) ranked by
   * the engine, the two merged by rank. The same structural gates apply to
   * both, and the engine only sees the notes this terminal can.
   */
  private async recallWithEngine(query: RecallQuery, notes: MemoryNote[], now: number, place: MemoryPlace, history = false, recheck = false) {
    const limit = query.limit ?? 20;
    const record = this.deps.recallService.query(query, now);
    const candidates = notes.filter((n) => passesRecallFilters(noteRecallDoc(n), query));
    const wantsMemory = !query.kinds || (query.kinds as readonly string[]).includes("note");
    if (!wantsMemory && !this.memoryEngine.ranksRecord) return { hits: record };
    const result = await searchMemory(this.memoryEngine, query.text ?? "", {
      notes: wantsMemory ? candidates : [],
      records: this.memoryEngine.ranksRecord ? record : undefined,
      includeOutdated: history, includeRecheck: recheck,
      limit,
      sources: wantsMemory ? ["note", "session"] : ["note"],
      audience: { workdesk: place.workdeskId ?? null, folder: place.folder ?? null, worktree: place.worktree ?? null },
    });
    const why = [`ranked by the ${this.memoryEngine.name} memory engine`];
    const memory = result.hits.flatMap((hit): RecallHit[] => {
      if (hit.source === "note") return [{ doc: noteRecallDoc(hit.note), score: hit.score, why: ["memory note", ...why] }];
      const doc = sessionRecallDoc(hit.id, hit.session);
      // A session is about no node and no actor: those filters, and a kinds list, leave it out.
      return passesRecallFilters(doc, query) && !query.kinds ? [{ doc, score: hit.score, why: ["past session", ...why] }] : [];
    });
    return { hits: fuseRecallHits(this.memoryEngine.ranksRecord ? result.records ?? [] : record, memory, limit), coverage: result.coverage };
  }

  /** Backs the query_memory MCP tool — open to any terminal, no gating
   * (read access is low-risk; only mutation is PM-gated). Defaults to the
   * workspace scope; pass scope=worktree&worktree=<path> for the older
   * per-worktree scope instead. */
  private async workspaceMemoryQuery(
    scope: string,
    query: string,
    worktree: string | null,
  ) {
    const { getMemoryDirForWorktree, getMemoryDirForWorkspace, scanMemoryDir } =
      await import("./memory-service.js");

    let memDir: string;
    if (scope === "worktree") {
      if (!worktree) {
        throw Object.assign(
          new Error("worktree query parameter is required when scope=worktree"),
          { status: 400 },
        );
      }
      memDir = getMemoryDirForWorktree(worktree);
    } else {
      const canvasId = (await this.execRenderer(
        "window.__tcApi.getActiveCanvasId()",
      )) as string;
      memDir = getMemoryDirForWorkspace(canvasId);
    }

    let graph;
    try {
      graph = scanMemoryDir(memDir);
    } catch {
      return { results: [] };
    }

    const q = query.trim().toLowerCase();
    const results = graph.nodes
      .filter((n) => n.fileName !== "MEMORY.md")
      .filter(
        (n) =>
          q.length === 0 ||
          n.name.toLowerCase().includes(q) ||
          n.description.toLowerCase().includes(q) ||
          n.body.toLowerCase().includes(q),
      )
      .map((n) => ({
        name: n.name,
        description: n.description,
        type: n.type,
        body: n.body,
        mtime: n.mtime,
      }));

    return { results };
  }

  /** Resolves the workdesk a Manager belongs to, whether open or in the background. */
  private async requireAnyWorkdeskManager(terminalId: string): Promise<string> {
    const isActiveManager = Boolean(
      await this.execRenderer(`window.__tcApi.isWorkspaceManager(${JSON.stringify(terminalId)})`),
    );
    if (isActiveManager) {
      const activeId = await this.execRenderer("window.__tcApi.getActiveCanvasId()");
      if (typeof activeId === "string" && activeId.trim()) return activeId.trim();
    }
    const { here, manager } = (await this.execRenderer(
      `window.__tcApi.workdeskManager(${JSON.stringify(terminalId)})`,
    )) as { here: boolean; manager: string | null };
    if (!here) {
      const liveWorkdeskId = (await this.execRenderer(
        `window.__tcApi.workdeskOfManager?.(${JSON.stringify(terminalId)}) ?? null`,
      )) as string | null;
      if (typeof liveWorkdeskId === "string" && liveWorkdeskId.trim()) {
        return liveWorkdeskId.trim();
      }
      const fallback = this.deps.resolveManagerWorkdeskId?.(terminalId) ?? null;
      if (fallback) return fallback;
    }
    throw Object.assign(new Error(notManagerText(here, manager)), {
      status: 403,
      code: "not_workspace_manager",
    });
  }

  private async terminalListLinkedWorkdesks(terminalId: string): Promise<unknown> {
    const workdeskId = await this.requireAnyWorkdeskManager(terminalId);
    if (!this.deps.workdeskBridge) {
      throw Object.assign(new Error("Workdesk links are not available."), { status: 503 });
    }
    return {
      workdeskId,
      links: this.deps.workdeskBridge.listLinkedForAgent(workdeskId),
    };
  }

  private async terminalMessageLinkedWorkdesk(terminalId: string, body: any): Promise<unknown> {
    const fromWorkdeskId = await this.requireAnyWorkdeskManager(terminalId);
    if (!this.deps.workdeskBridge) {
      throw Object.assign(new Error("Workdesk links are not available."), { status: 503 });
    }
    const targetWorkdeskId = typeof body?.workdeskId === "string" ? body.workdeskId.trim() : "";
    const targetHostId = typeof body?.hostId === "string" && body.hostId.trim() ? body.hostId.trim() : "self";
    const message = typeof body?.message === "string" ? body.message : "";
    const attachments = validateMessageAttachments(body?.attachments);
    if (!targetWorkdeskId) {
      throw Object.assign(new Error("workdeskId is required."), { status: 400 });
    }
    if (targetHostId === "self" && message.trim() && this.deps.tryCompleteLinkedReply) {
      const resolved = await this.deps.tryCompleteLinkedReply(
        fromWorkdeskId,
        targetWorkdeskId,
        message.trim(),
        attachments,
        typeof body?.inReplyTo === "string" ? body.inReplyTo : undefined,
      );
      if (resolved) return resolved;
    }
    return this.deps.workdeskBridge.sendMessage({
      fromWorkdeskId,
      to: { hostId: targetHostId, workdeskId: targetWorkdeskId },
      body: message,
      attachments,
    });
  }

  /** Shared gate for every PM-only mutating route below — live per-call
   * check against the active canvas's workspaceManagerTerminalId (renderer-
   * side state), not a session-time capability, so a role reassignment
   * mid-session takes effect on the very next call. */
  private async requireWorkspaceManager(terminalId: string): Promise<void> {
    const isManager = (await this.execRenderer(
      `window.__tcApi.isWorkspaceManager(${JSON.stringify(terminalId)})`,
    )) as boolean;
    if (!isManager) {
      const { here, manager } = (await this.execRenderer(`window.__tcApi.workdeskManager(${JSON.stringify(terminalId)})`)) as { here: boolean; manager: string | null };
      throw Object.assign(new Error(notManagerText(here, manager)), { status: 403, code: "not_workspace_manager" });
    }
  }

  /**
   * Types text into one terminal and submits it — the path emit_event and
   * send_prompt_to_node share.
   */
  private submitToTerminal(request: ComposerSubmitRequest) {
    return submitComposerRequest(
      request,
      createDefaultComposerSubmitDeps(
        process.platform as "darwin" | "win32" | "linux",
        this.deps.dataUrlToPngBuffer,
        (ptyId: number, data: string) => this.deps.ptyManager.write(ptyId, data),
      ),
    );
  }

  /** Backs the send_prompt_to_node MCP tool. Works on both active and background workdesks. */
  private async sendPromptToNode(terminalId: string, body: any) {
    const actor = await this.requireKnownWorkdesk(terminalId);
    const manager = actor.manager;
    if (!manager) requireOwnedNode(terminalId, await this.findNode(typeof body?.id === "string" ? body.id : "", actor.workdesk));
    if (body?.watch !== undefined && typeof body.watch !== "boolean") throw new Error("watch must be a boolean");
    const before = this.turnNow(body?.id);
    const result = await this.nodePrompts.send(terminalId, body, { isManager: manager, workdeskId: actor.workdesk });
    if (result?.ok && typeof body?.id === "string") {
      // One sent twice went in once.
      const promptEpisode = result.duplicate ? undefined : this.deps.watches?.notePromptSent(body.id, before.busy, { seqAtPrompt: before.seq });
      if (!result.duplicate) this.deps.delegationPrompted?.(terminalId, body.id, before.seq, before.busy);
      if (body.watch !== false && this.deps.watches) {
        const target = await this.findNode(body.id, actor.workdesk);
        this.deps.watches.register({ subscriberId: terminalId, targetId: body.id, targetTitle: (await this.taskTerminal(body.id).catch(() => null))?.name ?? body.id, workdesk: actor.workdesk, until: "settled", includeWaiting: false, confidence: watchConfidenceFor(target?.terminalType ?? "shell", false), sinceEpisode: promptEpisode });
      }
    }
    return result;
  }

  private async wiresOf(terminalId: string) {
    const wires = (await this.execRenderer(
      `window.__tcApi.getWiresOfTerminal(${JSON.stringify(terminalId)})`,
    )) as { sender: WireSender; ends: WireEnd[] } | null;
    // A chat has no PTY, and takes messages all the same.
    if (wires) for (const end of wires.ends) if (end.kind === "terminal" && end.ptyId == null && this.takesMailWithoutPty(end.id)) end.chat = true;
    return wires;
  }

  /** Between its terminal and its chat: what's sent to it waits in its mailbox for the one that comes up. */
  private isMoving(terminalId: string): boolean {
    return this.deps.telemetryService.getTerminalSnapshot(terminalId)?.moving === true;
  }

  private takesMailWithoutPty(terminalId: string): boolean {
    return this.deps.chat?.running(terminalId) === true || this.isMoving(terminalId);
  }

  /** Backs the send_to_connected MCP tool: open to any terminal, gated by the wire. */
  /** Types one waiting message into its agent and records it as a prompt. */
  private async typeMailItem(item: MailItem): Promise<{ ok: boolean; detail?: string }> {
    // It went into its chat while this waited.
    if (this.deps.chat?.running(item.terminalId)) {
      const sent = this.sendIntoChat(item.terminalId, item);
      if (sent.ok && item.tag) this.deps.tasks.mailDelivered(item.tag, item.terminalId);
      return sent;
    }
    let target = item.target;
    if (!target) {
      // Queued before a restart: the terminal has a new PTY now.
      const node = await this.findNode(item.terminalId);
      if (!node || node.kind !== "terminal" || node.ptyId == null || !node.terminalType || !node.worktreePath) {
        return { ok: false, detail: "that terminal isn't running on the open canvas" };
      }
      target = { ptyId: node.ptyId, terminalType: node.terminalType, worktreePath: node.worktreePath };
    }
    // Said before it goes in: its turn starts as soon as it has.
    if (!item.tag) this.deps.tasks.spokenTo(item.terminalId);
    const before = this.turnNow(item.terminalId);
    const result = await this.submitToTerminal({
      terminalId: item.terminalId,
      ptyId: target.ptyId,
      terminalType: target.terminalType as ComposerSubmitRequest["terminalType"],
      worktreePath: target.worktreePath,
      text: item.text,
      images: [],
    });
    if (!result.ok) return { ok: false, detail: result.detail ?? result.error };
    this.deps.recordAgentPrompt({ targetTerminalId: item.terminalId, by: item.from, text: item.text });
    this.agentHeard(item.terminalId, item, before);
    if (item.askId) this.wireAsks.started(item.askId);
    if (item.tag) this.deps.tasks.mailDelivered(item.tag, item.terminalId);
    return { ok: true };
  }

  /**
   * A terminal's telemetry changed (main.ts). A turn that just ended may
   * answer a question asked over a wire, and lets the next waiting message
   * go; a terminal that exited takes nothing more.
   */
  onTerminalSnapshot(terminalId: string, snapshot: { turn_state?: string; derived_status?: string; last_hook_error?: string } & LivenessView): void {
    // While agents are being stopped and started again (onAgentsStopping),
    // an exit isn't a closing; nothing is delivered until the window is back.
    if (!this.windowReady) return;
    if (snapshot.moving) {
      // The turn it was in ended with its process, not with an answer: a
      // question it was on stays open for the turn it goes on with.
      const gone = !hasRuntime(snapshot);
      this.movingAgents.set(terminalId, gone || this.movingAgents.get(terminalId) === true);
      const finished = !gone && snapshot.turn_state === "turn_complete" && this.lastTurnState.get(terminalId) !== "turn_complete";
      if (gone || finished) this.lastTurnState.set(terminalId, snapshot.turn_state);
      // It finished just before its process stopped: that is an answer.
      if (finished) void this.wireAsks.turnEnded(terminalId, snapshot.last_hook_error).catch((err) => console.warn("[wire-asks] turnEnded failed", err));
      if (gone) this.keepChatAsks(terminalId);
      return;
    }
    const moved = this.movingAgents.get(terminalId) === true;
    this.movingAgents.delete(terminalId);
    if (snapshot.derived_status === "exited") {
      this.lastTurnState.delete(terminalId);
      this.chatAsksWaiting.delete(terminalId);
      void this.wireAsks.targetGone(terminalId).catch((err) => console.warn("[wire-asks] targetGone failed", err));
      for (const item of this.wireMailbox.waiting(terminalId)) if (item.askId) this.wireAsks.dropped(item.askId);
      this.wireMailbox.forget(terminalId);
      return;
    }
    if (moved) {
      this.lastTurnState.set(terminalId, snapshot.turn_state);
      this.wireMailbox.moved(terminalId, { hold: !snapshot.chat_alive });
      return;
    }
    const before = this.lastTurnState.get(terminalId);
    this.lastTurnState.set(terminalId, snapshot.turn_state);
    const ended = snapshot.turn_state === "turn_complete" || snapshot.turn_state === "turn_aborted";
    if (ended && before !== snapshot.turn_state) {
      // Read the answer before anything else is typed in and starts a turn.
      // A question a chat queued behind that turn is being answered now.
      void this.wireAsks
        .turnEnded(terminalId, snapshot.turn_state === "turn_complete" ? snapshot.last_hook_error : undefined)
        .catch((err) => console.warn("[wire-asks] turnEnded failed", err))
        .then(() => {
          const waiting = this.chatAsksWaiting.get(terminalId);
          const next = waiting?.shift();
          if (!waiting?.length) this.chatAsksWaiting.delete(terminalId);
          if (next) this.wireAsks.started(next.askId);
          return this.wireMailbox.poke(terminalId);
        });
      return;
    }
    void this.wireMailbox.poke(terminalId);
  }

  /** Questions a chat held behind its turn went with its process: they wait for the next one. */
  private keepChatAsks(terminalId: string): void {
    const waiting = this.chatAsksWaiting.get(terminalId) ?? [];
    this.chatAsksWaiting.delete(terminalId);
    for (const { askId, text, from } of waiting) {
      void this.wireMailbox.submit({ ...this.heldMail(terminalId, text, from), askId });
    }
  }

  /**
   * Every agent was restarted: the app started, or the window reloaded and
   * took its terminals with it (main.ts, did-finish-load). Waiting messages,
   * including those saved when the app last closed, are held until each
   * agent has had a turn (electron/wire-mailbox.ts); questions being
   * answered were interrupted; tracked hand-offs carry on. The askers and
   * receivers are told once the window is ready.
   */
  /**
   * The window is about to reload or the app to quit: every agent is about
   * to be stopped. Their exits aren't closings, so nothing waiting for them
   * is dropped until the window is back (onWindowReady).
   */
  onAgentsStopping(): void {
    this.windowReady = false;
  }

  /** The app is quitting: what is waiting is saved before the agents stop. */
  prepareToQuit(): void {
    this.onAgentsStopping();
    this.saveWireStateNow();
    this.wireStateFrozen = true;
  }

  onAgentsRestarted(): void {
    this.windowReady = false;
    const saved = this.savedWireState;
    this.savedWireState = null;
    this.wireMailbox.holdAfterRestart(saved?.mail ?? []);
    const interrupted = this.wireAsks.restart(saved?.asks);
    if (saved) this.trackedHandoffs.restore(saved.handoffs);
    this.deps.watches?.restart(saved?.watches);
    this.restartFollowUp = {
      interrupted: [...(this.restartFollowUp?.interrupted ?? []), ...interrupted],
      ...(this.restartFollowUp?.problem ? { problem: this.restartFollowUp.problem } : {}),
    };
    this.scheduleWireStateSave();
  }

  /**
   * The window has loaded and listens for wire events (wires:window-ready).
   * After a restart: askers whose questions were interrupted are told, and
   * agents with tracked hand-offs still open are reminded, both held like
   * the rest; then the window is told what is waiting.
   */
  async onWindowReady(): Promise<void> {
    this.windowReady = true;
    const followUp = this.restartFollowUp;
    this.restartFollowUp = null;
    if (followUp) {
      this.followingUpRestart = true;
      for (const ask of followUp.interrupted) {
        this.wireMailbox.enqueueHeld(this.heldMail(ask.askerId, interruptedText(ask), `terminal:${ask.targetId}`));
      }
      // Results written while the app was closed are picked up first.
      await this.trackedHandoffs.sweep().catch((err) => console.warn("[tracked-handoff] sweep failed", err));
      for (const handoff of this.trackedHandoffs.all()) {
        this.wireMailbox.enqueueHeld(this.heldMail(handoff.targetId, restartReminder(handoff), `terminal:${handoff.senderId}`));
      }
      this.followingUpRestart = false;
    }
    this.wireMailbox.resend();
    for (const handoff of this.trackedHandoffs.all()) this.sendHandoffStatus(handoff, "working");
    if (followUp) {
      const held = this.wireMailbox
        .heldTerminals()
        .map((terminalId) => ({ terminalId, waiting: this.wireMailbox.waiting(terminalId).length }));
      if (held.length > 0 || followUp.problem) {
        sendToWindow(this.deps.getWindow(), "wire:restart-summary", {
          held,
          ...(followUp.problem ? { problem: followUp.problem } : {}),
        });
      }
    }
  }

  /** Types into an agent; during a restart's follow-up, held with the rest instead. */
  private async tellTerminal(
    terminalId: string,
    text: string,
    from: CaptureNodeRef,
    opts?: { strict?: boolean },
  ): Promise<void> {
    if (this.followingUpRestart) {
      this.wireMailbox.enqueueHeld(this.heldMail(terminalId, text, from));
      return;
    }
    await this.typeIntoTerminal(terminalId, text, from, opts);
  }

  /** How a tracked hand-off is going, for the label on its wire. */
  private sendHandoffStatus(handoff: TrackedHandoff, status: TrackedHandoffStatus["status"]): void {
    sendToWindow(this.deps.getWindow(), "wire:handoff-status", {
      senderId: handoff.senderId,
      targetId: handoff.targetId,
      status,
    } satisfies TrackedHandoffStatus);
  }

  private heldMail(terminalId: string, text: string, from: CaptureNodeRef): MailItem {
    return { id: randomUUID(), terminalId, text, from, preview: envelopePreview(text), at: Date.now() };
  }

  private scheduleWireStateSave(): void {
    if (this.wireStateSave) return;
    this.wireStateSave = setTimeout(() => {
      this.wireStateSave = null;
      this.saveWireStateNow();
    }, 200);
  }

  /** Writes what the wires are waiting on; also called as the app quits. */
  saveWireStateNow(): void {
    if (this.wireStateSave) {
      clearTimeout(this.wireStateSave);
      this.wireStateSave = null;
    }
    // Not taken in yet (the window never loaded): what was saved stands.
    if (this.savedWireState || this.wireStateFrozen) return;
    try {
      this.wireStateFile.save({
        version: WIRE_STATE_VERSION,
        mail: this.wireMailbox.allWaiting(),
        asks: this.wireAsks.snapshot(),
        handoffs: this.trackedHandoffs.all(),
        watches: this.deps.watches?.snapshot() ?? [],
      });
      this.wireStateSaveFailed = false;
    } catch (err) {
      console.error("[wire-state] couldn't save what the wires are waiting on", err);
      if (!this.wireStateSaveFailed) {
        this.wireStateSaveFailed = true;
        sendToWindow(this.deps.getWindow(), "wire:notice", {
          message: `Feynest couldn't save what its wires are waiting on (${err instanceof Error ? err.message : String(err)}); if it restarts now, that is lost.`,
        });
      }
    }
  }

  /** Whether a finished turn of `fromId` already went to `toId` as an ask's answer. */
  replyAlreadyAnswered(fromId: string, toId: string, key: string): boolean {
    return this.wireAsks.alreadyAnswered(fromId, toId, key);
  }

  /** The waiting badge's Discard: questions in it are answered as dropped. */
  discardWaiting(terminalId: string): number {
    for (const item of this.wireMailbox.waiting(terminalId)) if (item.askId) this.wireAsks.dropped(item.askId);
    return this.wireMailbox.discard(terminalId);
  }

  /**
   * Hands text to a terminal at the end of a wire. An agent gets it through
   * its mailbox, so it waits if the agent is mid-turn; a shell gets it at
   * once, because it runs it. Recording happens when it is actually typed.
   */
  async deliverAlongWire(delivery: {
    terminalId: string;
    /** Null for a chat, which has none. */
    ptyId: number | null;
    terminalType: string;
    worktreePath: string;
    text: string;
    from: CaptureNodeRef;
    askId?: string;
    tag?: string;
  }): Promise<{ ok: boolean; detail?: string; queued?: boolean; waiting?: number }> {
    const moving = this.isMoving(delivery.terminalId);
    // A chat queues behind the turn it's in, and starts one when idle, by itself.
    if (!moving && this.deps.chat?.running(delivery.terminalId)) return this.sendIntoChat(delivery.terminalId, delivery);
    if (delivery.ptyId == null && !moving) return { ok: false, detail: "that terminal isn't running" };
    const item: MailItem = {
      id: randomUUID(),
      terminalId: delivery.terminalId,
      // Moving, where it goes is looked up once it's there.
      ...(delivery.ptyId == null || moving ? {} : { target: { ptyId: delivery.ptyId, terminalType: delivery.terminalType, worktreePath: delivery.worktreePath } }),
      text: delivery.text,
      from: delivery.from,
      preview: envelopePreview(delivery.text),
      at: Date.now(),
      ...(delivery.askId ? { askId: delivery.askId } : {}),
      ...(delivery.tag ? { tag: delivery.tag } : {}),
    };
    if (!findAgentAdapter(delivery.terminalType)) return this.typeMailItem(item);
    const result = await this.wireMailbox.submit(item);
    return result.status === "queued"
      ? { ok: true, queued: true, waiting: result.waiting }
      : { ok: result.ok, detail: result.detail };
  }

  /** Sends a message into an agent's chat, as whoever it's from. */
  private sendIntoChat(id: string, message: { text: string; from: string; askId?: string; tag?: string }): { ok: boolean; detail?: string; queued?: boolean; waiting?: number } {
    const chat = this.deps.chat!;
    const busy = snapshotSaysBusy(this.deps.telemetryService.getTerminalSnapshot(id)) && chat.waitingToRetry?.(id) !== true;
    if (!message.tag) this.deps.tasks.spokenTo(id);
    // Its turn can begin inside send.
    const before = this.turnNow(id);
    const ok = chat.send(id, message.text, { fromHost: true });
    if (!ok) return { ok: false, detail: "the chat isn't taking messages right now (it may be compacting); try again shortly" };
    const from = message.from as CaptureNodeRef;
    this.deps.recordAgentPrompt({ targetTerminalId: id, by: from, text: message.text });
    this.agentHeard(id, message, before);
    if (message.askId) {
      // Its answer is the reply of the turn that takes the question: this one
      // when it steers or is idle, else the next, once this one ends.
      if (busy && !chat.steers(id)) this.chatAsksWaiting.set(id, [...(this.chatAsksWaiting.get(id) ?? []), { askId: message.askId, text: message.text, from }]);
      else this.wireAsks.started(message.askId);
    }
    return busy ? { ok: true, queued: true, waiting: 1 } : { ok: true };
  }

  /** The pulse along a wire while something is on its way. */
  private wirePulse(sourceId: string) {
    const win = this.deps.getWindow();
    return (event: { phase: "start" | "end"; requestId: string; targetKind: string; targetId: string; ok?: boolean; preview?: string }) =>
      sendToWindow(win, "canvas-bridge:event", { ...event, sourceKind: "terminal", sourceId, type: "message" });
  }

  /**
   * A message arriving at a note or task over a wire. A note has it added to
   * its text; a task keeps it in its conversation, as from whoever sent it.
   */
  private async deliverToNote(id: string, senderId: string, senderTitle: string, text: string): Promise<{ ok: boolean; detail?: string }> {
    const task = this.deps.taskStore.all().find((t) => t.id === id);
    if (!task) {
      return (await this.execRenderer(
        `window.__tcApi.appendToNote(${JSON.stringify(id)}, ${JSON.stringify(senderTitle)}, ${JSON.stringify(text)})`,
      )) as { ok: boolean; detail?: string };
    }
    try {
      await this.deps.tasks.say(task.workdesk, task.id, text, `terminal:${senderId}`, senderTitle);
      return { ok: true };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  }

  /** Backs the ask MCP tool. */
  private askConnected(terminalId: string, body: any) {
    return askAlongWire(
      {
        wiresOf: (id) => this.wiresOf(id),
        deliverQuestion: async ({ ask, ...delivery }) => {
          if (ask) {
            this.wireAsks.register({
              ...ask,
              targetId: delivery.terminalId,
              cwd: delivery.worktreePath,
              at: Date.now(),
            });
          }
          return this.deliverAlongWire({ ...delivery, from: `terminal:${terminalId}`, ...(ask ? { askId: ask.id } : {}) });
        },
        answersComeBack: (terminalType, targetId) =>
          canReadFinalReply(terminalType) || (typeof targetId === "string" && this.deps.chat?.running(targetId) === true),
        pulse: this.wirePulse(terminalId),
        newId: () => randomUUID(),
      },
      terminalId,
      body,
    );
  }

  /** Types text into a terminal found by id, through its mailbox if it's an agent. */
  private async typeIntoTerminal(
    terminalId: string,
    text: string,
    from: CaptureNodeRef,
    opts?: { strict?: boolean },
  ): Promise<void> {
    const node = await this.findNode(terminalId);
    if (!node || node.kind !== "terminal" || (node.ptyId == null && !this.takesMailWithoutPty(terminalId)) || !node.terminalType || !node.worktreePath) {
      const msg = `${terminalId} is unavailable; a message for it was not delivered.`;
      console.warn(`[wires] ${msg}`);
      if (opts?.strict) {
        sendToWindow(this.deps.getWindow(), "wire:notice", { message: msg });
        throw new Error(msg);
      }
      return;
    }
    const delivered = await this.deliverAlongWire({
      terminalId,
      ptyId: node.ptyId ?? null,
      terminalType: node.terminalType,
      worktreePath: node.worktreePath,
      text,
      from,
    });
    if (opts?.strict && !delivered.ok) {
      throw new Error(delivered.detail ?? `Wire delivery to ${terminalId} failed.`);
    }
  }

  /** Backs the hand_off MCP tool. */
  private handOffConnected(terminalId: string, body: any) {
    return handOffAlongWire(
      {
        wiresOf: (id) => this.wiresOf(id),
        deliverToTerminal: (delivery) => this.deliverAlongWire({ ...delivery, from: `terminal:${terminalId}` }),
        track: ({ id, sender, end, work, why }) => {
          const handoff: TrackedHandoff = {
            id,
            senderId: sender.id,
            senderTitle: sender.title,
            targetId: end.id,
            targetTitle: end.title ?? end.id,
            dir: path.join(end.worktreePath!, ".axiom", "handoffs", id),
            startedAt: Date.now(),
          };
          let role: { name: string; description: string; body: string } | null = null;
          let roleProblem: string | undefined;
          if (end.axiomRole) {
            try {
              const definition = loadRole(end.axiomRole, end.worktreePath!);
              role = { name: definition.name, description: definition.description, body: definition.body };
            } catch (err) {
              // The work still goes, without the role; the sender is told.
              console.warn(`[tracked-handoff] role ${end.axiomRole} couldn't be loaded`, err);
              roleProblem = `The wire's role "${end.axiomRole}" couldn't be loaded (${err instanceof Error ? err.message : String(err)}), so the task sheet doesn't include it.`;
            }
          }
          this.trackedHandoffs.start({ handoff, work, why, role });
          this.sendHandoffStatus(handoff, "working");
          this.deps.recordDecision({
            kind: "tracked_handoff",
            from: `terminal:${sender.id}`,
            to: `terminal:${end.id}`,
            handoff_id: id,
            state: "started",
            dir: handoff.dir,
            by: `terminal:${sender.id}`,
          });
          return { notice: trackedNotice(handoff, why), dir: handoff.dir, ...(roleProblem ? { roleProblem } : {}) };
        },
        pulse: this.wirePulse(terminalId),
        newId: () => randomUUID(),
      },
      terminalId,
      body,
    );
  }

  private sendToConnected(terminalId: string, body: any) {
    const win = this.deps.getWindow();
    return sendAlongWires(
      {
        wiresOf: (id) => this.wiresOf(id),
        deliverToTerminal: (delivery) =>
          this.deliverAlongWire({ ...delivery, from: `terminal:${terminalId}` }),
        appendToNote: (noteId, source, text) => this.deliverToNote(noteId, terminalId, source, text),
        pulse: (event) =>
          sendToWindow(win, "canvas-bridge:event", {
            ...event,
            sourceKind: "terminal",
            sourceId: terminalId,
            type: "message",
          }),
        newId: () => randomUUID(),
      },
      terminalId,
      body,
    );
  }

  /** Backs the start_task MCP tool. */
  private async startRunFor(terminalId: string, body: any) {
    await this.requireAnyWorkdeskManager(terminalId);
    return managerStartRun(this.deps.runs, `terminal:${terminalId}`, body?.goal);
  }

  /** Backs the end_task MCP tool. */
  private async endRunFor(terminalId: string) {
    await this.requireAnyWorkdeskManager(terminalId);
    return managerEndRun(this.deps.runs, `terminal:${terminalId}`);
  }

  /** Backs the wait_for_nodes MCP tool: any agent on its own open workdesk. */
  private async waitForNodesFor(terminalId: string, body: any) {
    await this.requireOpenWorkdesk(terminalId);
    return waitForNodes(
      {
        findNode: (nodeId) => this.findNode(nodeId),
        log: this.deps.nodeEvents,
        isInChat: (nodeId) => this.deps.chat?.running(nodeId) === true,
      },
      body,
    );
  }

  /**
   * Backs the watch_node MCP tool (T-108 Phase 2): non-blocking watch on a
   * node on the caller's open workdesk. Manager may watch any terminal on its
   * workdesk; non-managers may only watch nodes they started or have a wire to ask.
   */
  private async watchNodeFor(terminalId: string, body: any) {
    const actor = await this.requireKnownWorkdesk(terminalId);
    if (!this.deps.watches) {
      throw Object.assign(new Error("Node watches are not enabled in this session."), { status: 503, code: "watches_unavailable" });
    }
    const targetId = typeof body?.id === "string" ? body.id.trim() : "";
    if (!targetId) {
      throw Object.assign(new Error("id is required (a terminal id from list_nodes or spawn_terminal)."), { status: 400, code: "invalid_id" });
    }
    const untilRaw = body?.until;
    if (untilRaw !== undefined && untilRaw !== "settled" && untilRaw !== "turn_end") {
      throw Object.assign(new Error('until must be "settled" or "turn_end".'), { status: 400, code: "invalid_until" });
    }
    const includeWaitingRaw = body?.include_waiting;
    if (includeWaitingRaw !== undefined && typeof includeWaitingRaw !== "boolean") {
      throw Object.assign(new Error("include_waiting must be a boolean."), { status: 400, code: "invalid_include_waiting" });
    }
    const node = await this.findNode(targetId, actor.workdesk);
    if (!node) {
      throw Object.assign(new Error(`No node with id "${targetId}" on this canvas.`), { status: 404, code: "not_found" });
    }
    if (node.kind !== "terminal") {
      throw Object.assign(new Error(`"${targetId}" is a ${node.kind}; only terminals can be watched.`), { status: 400, code: "not_a_terminal" });
    }
    const isManager = actor.manager;
    if (!isManager) {
      const startedByCaller = node.startedBy === `terminal:${terminalId}`;
      const wiredToAsk = startedByCaller ? true : (actor.here ? await this.reachesAgent(terminalId, targetId) : false);
      if (!startedByCaller && !wiredToAsk) {
        throw Object.assign(
          new Error(`Only the workdesk manager, the agent that started "${targetId}", or an agent wired to ask it may watch it.`),
          { status: 403, code: "watch_not_permitted" },
        );
      }
    }
    const workdesk = actor.workdesk;
    await this.deps.activity?.refresh(targetId);
    const inChat = this.deps.chat?.running(targetId) === true;
    const confidence = watchConfidenceFor(node.terminalType, inChat);
    const meta = await this.taskTerminal(targetId).catch(() => null);
    return this.deps.watches.register({
      subscriberId: terminalId,
      targetId,
      targetTitle: meta?.name ?? targetId,
      workdesk,
      until: (untilRaw as WatchUntil | undefined) ?? "settled",
      includeWaiting: includeWaitingRaw === true,
      confidence,
    });
  }

  /** Backs the unwatch_node MCP tool: cancels a watch owned by the caller. */
  private async unwatchNodeFor(terminalId: string, body: any) {
    await this.requireKnownWorkdesk(terminalId);
    if (!this.deps.watches) {
      throw Object.assign(new Error("Node watches are not enabled in this session."), { status: 503, code: "watches_unavailable" });
    }
    const watchId = typeof body?.watch_id === "string" ? body.watch_id.trim() : "";
    if (!watchId) {
      throw Object.assign(new Error("watch_id is required."), { status: 400, code: "invalid_watch_id" });
    }
    const removed = this.deps.watches.unwatch(terminalId, watchId);
    if (!removed) {
      throw Object.assign(new Error(`No active watch "${watchId}" owned by this terminal.`), { status: 404, code: "watch_not_found" });
    }
    return { ok: true, watch_id: watchId };
  }

  /**
   * Backs the report_background MCP tool (T-108 Phase 3): lets any agent
   * declare whether its background process is a finite job (holds "settled")
   * or a long-running service (settles immediately as "left running").
   */
  private async reportBackgroundFor(terminalId: string, body: any) {
    await this.requireKnownWorkdesk(terminalId);
    const kind = body?.kind;
    if (kind !== "finite" && kind !== "service") {
      throw Object.assign(new Error('kind must be "finite" or "service".'), { status: 400, code: "invalid_kind" });
    }
    const label = typeof body?.label === "string" ? body.label.replace(/\s+/g, " ").trim().slice(0, 120) : "";
    if (!label) {
      throw Object.assign(new Error("label is required (short description of the background process)."), { status: 400, code: "invalid_label" });
    }
    const job = typeof body?.job === "string" ? body.job.replace(/\s+/g, " ").trim().slice(0, 120) : undefined;
    if (!this.deps.activity?.declareBackgroundJob) {
      throw Object.assign(new Error("Background job reporting is unavailable."), { status: 503, code: "activity_unavailable" });
    }
    const res = this.deps.activity.declareBackgroundJob(terminalId, { ...(job ? { job } : {}), kind, label });
    const act = this.deps.activity.activity(terminalId);
    if (act) this.deps.watches?.observeActivity(terminalId, act, []);
    return res;
  }

  /** Backs the react_to_message MCP tool (T-147): an agent's light reaction on what the person last sent it. */
  private async reactFor(terminalId: string, body: any) {
    const name = body?.reaction;
    if (typeof name !== "string" || !Object.hasOwn(REACTION_NAMES, name)) {
      throw Object.assign(new Error(`reaction must be one of: ${Object.keys(REACTION_NAMES).join(", ")}.`), { status: 400, code: "invalid_reaction" });
    }
    if (!this.deps.chat?.react || !this.deps.chat.running(terminalId)) {
      throw Object.assign(new Error("Only an agent running as a chat can react to a message."), { status: 409, code: "not_a_chat" });
    }
    if (!this.deps.chat.react(terminalId, REACTION_NAMES[name as ChatReactionName])) {
      throw Object.assign(new Error("There's no message from the user to react to."), { status: 409, code: "no_message" });
    }
    return { ok: true };
  }

  /** Backs the close_node MCP tool: managers can close any agent-started node; non-managers can only close nodes they started themselves. */
  private async closeNodeFor(terminalId: string, body: any) {
    let isManager: boolean;
    let workdeskId: string | undefined;
    if (body?.kind === "browser") {
      await this.requireOpenWorkdesk(terminalId);
      isManager = Boolean(
        await this.execRenderer(
          `window.__tcApi.isWorkspaceManager(${JSON.stringify(terminalId)})`,
        ),
      );
    } else {
      const actor = await this.requireKnownWorkdesk(terminalId);
      isManager = actor.manager;
      workdeskId = actor.workdesk;
    }
    return closeNode(
      {
        findNode: (id) => this.findNode(id, workdeskId),
        busyState: async (node) => {
          // What it left running may have ended, or begun, since the last look.
          await this.deps.activity?.refresh(node.id);
          return this.terminalBusyState(node.terminalType, node.id);
        },
        runningJobs: (node) => (node.terminalType === "shell" ? [] : (this.deps.activity?.runningJobs(node.id) ?? [])),
        close: async (input) => {
          // Said before the close: its process can end before the close is answered.
          const parts = input.kind === "terminal"
            ? [this.deps.delegationClosing?.(input.id, terminalId, isManager), this.deps.wakeOutbox?.beginClose(terminalId, input.id)]
            : [];
          let result: { ok: boolean; reason?: string } | undefined;
          try {
            result = await this.execRenderer(
              `window.__tcApi.closeNode(${JSON.stringify({
                requesterTerminalId: terminalId,
                ...input,
              })})`,
            );
          } finally {
            if (result?.ok && input.kind === "terminal") this.deps.watches?.dropFor(terminalId, input.id);
            for (const part of parts) {
              if (result?.ok) part?.done();
              else part?.failed();
            }
          }
          // A terminal's close arrives from telemetry when its process exits;
          // a browser has no process Feynest watches, so it is noted here.
          if (result?.ok && input.kind === "browser") {
            this.deps.nodeEvents.append(`browser:${input.id}`, "closed");
          }
          return result ?? { ok: false };
        },
      },
      terminalId,
      body,
      { isManager },
    );
  }

  /** Whoever delegated the work, or the manager of the workdesk it's on. */
  private async requireDelegationOwner(caller: string | null, delegationId: string): Promise<void> {
    if (!caller) throw Object.assign(new Error("Cancelling a delegation needs the calling terminal's own credentials."), { status: 403, code: "unknown_actor" });
    const rec = this.deps.delegations?.get(delegationId);
    if (rec?.subscriberId === caller) return;
    const actor = await this.taskTerminal(caller);
    if (rec && actor?.manager && actor.workdesk === rec.workdeskId) return;
    // The same answer for one that isn't there: ids of other workdesks' work stay unknown.
    throw Object.assign(new Error("That isn't a delegation you can cancel. Only whoever delegated it, or its workdesk's manager, can."), { status: 403, code: "not_delegation_owner" });
  }

  private async worktreeVerifyMerge(body: any, caller: string) {
    const repoPath = typeof body?.repoPath === "string" ? body.repoPath.trim() : "";
    const worktreePath = typeof body?.worktreePath === "string" ? body.worktreePath.trim() : "";
    if (!repoPath || !worktreePath) {
      throw Object.assign(new Error("repoPath and worktreePath are required"), { status: 400 });
    }
    const actor = await this.requireKnownWorkdesk(caller);
    await this.projectHolding(worktreePath, actor.workdesk);
    const targetBranch = typeof body?.targetBranch === "string" && body.targetBranch.trim() ? body.targetBranch.trim() : undefined;
    const verifyCommand = typeof body?.verifyCommand === "string" && body.verifyCommand.trim() ? body.verifyCommand.trim() : undefined;
    const timeoutMs = typeof body?.timeoutMs === "number" && Number.isFinite(body.timeoutMs) ? body.timeoutMs : undefined;
    return verifyWorktreeMerge({ repoPath, worktreePath, targetBranch, verifyCommand, timeoutMs });
  }

  /** Creates a clean isolated git worktree for a parallel worker and syncs it to the renderer. */
  private async provisionIsolatedWorktree(repo: string, folder: string, labelHint: string, workdeskId?: string): Promise<IsolatedWorktree> {
    const project = await this.projectHolding(folder, workdeskId);
    const slug = slugify(labelHint || "worker").slice(0, 24) || "worker";
    const suffix = randomUUID().slice(0, 6);
    // A flat name cannot collide with an existing `feynest` ref namespace.
    const branch = `feynest-worker-${slug}-${randomUUID()}`;
    const wtPath = validateWorktreePath(repo, path.join(repo, ".worktrees", `${slug}-${suffix}`));
    const baseBranch = await this.getCurrentBranch(repo);
    const uncommitted = (await listUncommittedFiles(repo)).filter((file) => !file.startsWith(".worktrees/"));
    fs.mkdirSync(path.dirname(wtPath), { recursive: true });
    const made: IsolatedWorktree = { repoPath: repo, worktreePath: wtPath, branch, baseBranch, uncommitted, envProblems: [] };
    try {
      await changeWorktrees(repo, buildGitWorktreeAddArgs(branch, wtPath, baseBranch));
      const own = (await this.deps.copyFilesFor?.(repo).catch(() => [])) ?? [];
      made.envProblems = await copyWorktreeFiles(repo, wtPath, [...new Set([".env", ".env.local", ".env.development.local", ...own])]).then(
        (copy) => copy.warnings,
        (err: unknown) => [err instanceof Error ? err.message : String(err)],
      );
      await this.showWorktrees(project, workdeskId);
    } catch (err) {
      await this.discardIsolatedWorktree(made, workdeskId);
      throw err;
    }
    return made;
  }

  /** The workdesk's project a folder belongs to. Refused before anything is made in a folder that isn't one of its own. */
  private async projectHolding(folder: string, workdeskId?: string): Promise<string> {
    const projects = (await this.execRenderer(
      workdeskId
        ? `window.__tcApi.getProjects(${JSON.stringify(workdeskId)})`
        : "window.__tcApi.getProjects()",
    )) as Array<{ path?: string; worktrees: Array<{ path: string }> }>;
    const folders = projects.flatMap((p) => p.worktrees.map((w) => ({ projectId: p.path ?? w.path, worktreeId: w.path, path: w.path })));
    const found = pickFolder(folders, folder);
    if (!found) throw Object.assign(new Error(notAFolderHere(folder, folders)), { status: 400, code: "not_a_workdesk_folder" });
    return found.projectId;
  }

  private async showWorktrees(project: string, workdeskId?: string): Promise<void> {
    const worktrees = this.deps.projectScanner.listWorktrees(project);
    await this.execRenderer(
      workdeskId
        ? `window.__tcApi.syncWorktrees(${JSON.stringify(project)}, ${JSON.stringify(worktrees)}, ${JSON.stringify(workdeskId)})`
        : `window.__tcApi.syncWorktrees(${JSON.stringify(project)}, ${JSON.stringify(worktrees)})`,
    );
  }

  /** Takes back a worktree made for a worker that never opened: nothing has been done in it. */
  private async discardIsolatedWorktree({ repoPath, worktreePath, branch }: IsolatedWorktree, workdeskId?: string): Promise<void> {
    // Each on its own: one that was only half made may have a branch and no folder.
    for (const args of [buildGitWorktreeRemoveArgs(worktreePath), ["branch", "-D", branch]]) {
      await changeWorktrees(repoPath, args).catch((err: unknown) => {
        console.warn(`[spawn] couldn't remove the unused worktree ${worktreePath}: ${err instanceof Error ? err.message : String(err)}`);
      });
    }
    await this.projectHolding(repoPath, workdeskId).then((project) => this.showWorktrees(project, workdeskId)).catch(() => undefined);
  }

  /** Backs the spawn_terminal MCP tool. Works on both active and background workdesks. */
  private async spawnTerminal(terminalId: string, body: any) {
    const actor = await this.requireKnownWorkdesk(terminalId);
    const workdeskId = actor.workdesk;
    const connectTo = body?.connectTo;
    if (connectTo !== undefined && !(connectTo?.kind === "terminal" && connectTo?.id === terminalId)) {
      if (!actor.manager) await this.requireWorkspaceManager(terminalId);
    }
    const type = typeof body?.type === "string" ? body.type : "shell";
    const prompt = typeof body?.prompt === "string" && body.prompt.trim() ? body.prompt : undefined;
    // Only an agent is launched with its first message; a shell or lazygit
    // opened and the prompt was silently dropped.
    if (prompt && !findAgentAdapter(type)) {
      throw Object.assign(
        new Error(
          `A ${type} terminal doesn't take an opening prompt. Spawn it without one, then use send_prompt_to_node to type a command into it.`,
        ),
        { status: 400, code: "prompt_not_supported" },
      );
    }
    // Where it opens: one of this workdesk's folders, never just any path.
    // Checked to be a plain absolute path here; the renderer, which knows the
    // workdesk's folders, refuses one that isn't among them.
    let folder: string | undefined;
    if (body?.folder !== undefined && body?.folder !== null && body?.folder !== "") {
      const key = folderKey(body.folder);
      if (!key) throw Object.assign(new Error("folder must be an absolute path to one of this workdesk's folders"), { status: 400, code: "bad_folder" });
      folder = key;
    }
    // Its name, as the manager gives it: one line, kept on the agent wherever it's shown.
    const name = typeof body?.name === "string" && body.name.trim() ? body.name.replace(/\s+/g, " ").trim().slice(0, 80) : undefined;
    if (body?.watch !== undefined && typeof body.watch !== "boolean") {
      throw Object.assign(new Error("watch must be a boolean."), { status: 400, code: "invalid_watch" });
    }
    const watch = body?.watch === true || (body?.watch !== false && Boolean(prompt));

    // Phase 2: role-scoped MCP tool packs, parallel-writer auto-isolation, and guardrails.
    const role = typeof body?.role === "string" ? body.role.trim() : undefined;
    const toolPack: ToolPackId = normalizeToolPack(body?.tool_pack ?? toolPackForRole(role));
    if (body?.isolate != null && !["auto", "worktree", "shared"].includes(body.isolate)) {
      throw Object.assign(new Error('isolate must be "auto", "worktree" or "shared".'), { status: 400, code: "invalid_isolate" });
    }
    const isolateOpt = (body?.isolate ?? "auto") as "auto" | "worktree" | "shared";
    const limitNotes: string[] = [];
    const limit = (key: "max_duration_minutes" | "max_turns", max: number): number | undefined => {
      const asked = body?.[key];
      if (asked == null) return undefined;
      if (!Number.isInteger(asked) || asked < 1) {
        throw Object.assign(new Error(`${key} must be a whole number, 1 or more. Nothing was started.`), { status: 400, code: "invalid_limit" });
      }
      if (asked > max) limitNotes.push(`${key} was reduced from ${asked} to ${max}, the most there is.`);
      return Math.min(asked, max);
    };
    const maxMinutes = limit("max_duration_minutes", 480);
    const maxDurationMs = maxMinutes && maxMinutes * 60_000;
    const maxTurns = limit("max_turns", 200);

    // An agent whose pack changes nothing can share a checkout with anyone.
    const isWriter = Boolean(findAgentAdapter(type)) && packCanWrite(toolPack);
    let isolationMode: IsolationMode = "shared_single_writer";
    let isolatedInfo: IsolatedWorktree | null = null;
    const warnings: string[] = [];
    let delegationMeta: { delegation_id?: string; attempt_id?: string } = {};

    // The worker's id is settled here so its tools are limited before it can start.
    const newTerminalId = `${Date.now()}-${randomUUID().slice(0, 8)}`;
    const result = await this.spawnWorker(
      terminalId,
      { type: body?.type, prompt, position: body?.position, connectTo: connectTo?.kind === "terminal" && connectTo?.id === terminalId ? undefined : connectTo, folder, newTerminalId, ...(name ? { name } : {}) },
      {
        // Runs once the launch is allowed: a refused one leaves nothing on disk.
        prepare: async (callerFolder) => {
          if (toolPack !== "full") this.deps.registerToolPack?.(newTerminalId, toolPack);
          const base = folder ?? callerFolder;
          if (!isWriter) return undefined;
          const checkout = base ? await gitCheckoutOf(base) : null;
          if (!base || !checkout) {
            isolationMode = "non_git";
            if (isolateOpt === "auto" && prompt) warnings.push(`${base ?? "The folder"} isn't in a git repository, so this worker has no worktree of its own: it shares the folder with anyone else working there.`);
            if (isolateOpt === "worktree") {
              throw Object.assign(
                new Error(`${base ?? "The folder"} isn't in a git repository, so an isolated worktree cannot be created. Retry with isolate: "shared" or "auto" if you want to run in the shared folder.`),
                { status: 409 },
              );
            }
            return undefined;
          }
          const writers = this.deps.delegations?.activeWritersInFolder(checkout, { sameCheckout: () => true }) ?? [];
          const checkouts = new Map(await Promise.all(writers.map(async (writer) => {
            const folder = (writer.worktreePath ?? writer.cwd)!;
            return [folder, await gitCheckoutOf(folder) ?? path.resolve(folder)] as const;
          })));
          // A writer registered during the async reads is conservatively a conflict.
          const others = this.deps.delegations?.activeWritersInFolder(checkout, { sameCheckout: (a, b) => !checkouts.has(a) || checkouts.get(a) === b }) ?? [];
          if (isolateOpt === "worktree" || (isolateOpt === "auto" && Boolean(prompt) && others.length > 0)) {
            try {
              const made = await this.provisionIsolatedWorktree(checkout, base, name ?? role ?? type, workdeskId);
              isolatedInfo = made;
              isolationMode = "worktree";
              if (made.envProblems.length > 0) {
                warnings.push(`Not every file git doesn't carry (.env and the folder's copy list) was copied from ${checkout} (${made.envProblems.join("; ")}), so what needs them may fail there.`);
              }
              if (made.uncommitted.length > 0) {
                warnings.push(`${checkout} has ${made.uncommitted.length} uncommitted file(s) that the new worktree doesn't have (${made.uncommitted.slice(0, 5).join(", ")}${made.uncommitted.length > 5 ? ", ..." : ""}). Commit them first if the worker needs them.`);
              }
              return made.worktreePath;
            } catch (err) {
              if ((err as { status?: number }).status) throw err;
              const reason = err instanceof Error ? err.message : String(err);
              if (isolateOpt === "worktree") {
                throw Object.assign(
                  new Error(`Could not create requested isolated worktree (${reason}). Stopped instead of falling back to the shared checkout — fix the worktree issue or retry with isolate: "shared".`),
                  { status: 409 },
                );
              }
              // Two writers in one checkout is what this is for: never fall back to it quietly.
              throw Object.assign(
                new Error(`Another agent is already writing in this checkout, and Feynest could not auto-create worktree for this one (${reason}). Nothing was started. Fix the worktree problem, wait for the other agent, or pass isolate: "shared" to run beside it in the same files.`),
                { status: 409, code: "isolation_failed" },
              );
            }
          }
          if (isolateOpt === "shared") {
            isolationMode = "shared_explicit";
            if (others.length > 0) warnings.push(`Shared checkout warning: ${others.length} other active writer(s) (${others.map((w) => w.targetTitle).join(", ")}) are already running in ${checkout}.`);
          }
          return undefined;
        },
        // Before the next spawn is looked at, so two together can't both count as the only writer.
        opened: async (opened) => {
          const rec = this.deps.delegations?.beginAttempt({
            kind: "worker",
            workdeskId: workdeskId || "default",
            subscriberId: terminalId,
            targetId: opened.id,
            targetTitle: name ?? opened.name ?? opened.id,
            cwd: opened.folder ?? folder,
            ...(isolatedInfo ? {
              repoPath: isolatedInfo.repoPath,
              worktreePath: isolatedInfo.worktreePath,
              branch: isolatedInfo.branch,
              baseBranch: isolatedInfo.baseBranch,
            } : {}),
            isolationMode,
            toolPack,
            // An agent opened without a prompt hasn't been given its work yet.
            initialState: prompt || !findAgentAdapter(type) ? "running" : "queued",
            // It's new: its first turn is this work.
            ...(findAgentAdapter(type) ? { turnSeq: 1, ...(prompt ? { promptedAt: Date.now() } : {}) } : {}),
            ...(maxDurationMs ? { maxDurationMs } : {}),
            ...(maxTurns ? { maxTurns } : {}),
          });
          if (rec) delegationMeta = { delegation_id: rec.delegationId, attempt_id: rec.attemptId };
        },
        refused: async () => {
          this.deps.registerToolPack?.(newTerminalId, null);
          if (isolatedInfo) await this.discardIsolatedWorktree(isolatedInfo, workdeskId);
        },
      },
    );
    if (result?.ok === false && result.code === "not_a_workdesk_folder") throw Object.assign(new Error(result.reason ?? "That isn't a folder this workdesk has"), { status: 400, code: result.code });

    const isolated = isolatedInfo as IsolatedWorktree | null;
    const phase2Disclosure = {
      ...delegationMeta,
      isolation_mode: isolationMode,
      ...(isolated ? {
        isolated: true,
        worktree_path: isolated.worktreePath,
        branch: isolated.branch,
        base_branch: isolated.baseBranch,
      } : { isolated: false }),
      tool_pack: toolPack,
      ...(maxMinutes || maxTurns ? { limits: { ...(maxMinutes ? { max_duration_minutes: maxMinutes } : {}), ...(maxTurns ? { max_turns: maxTurns } : {}) } } : {}),
      ...(limitNotes.length > 0 ? { limit_note: limitNotes.join(" ") } : {}),
      ...(warnings.length > 0 ? { checkout_warning: warnings.join(" ") } : {}),
    };

    if (watch && result?.ok && typeof result.id === "string" && this.deps.watches) {
      const workdesk = workdeskId;
      const sinceEpisode = prompt ? this.deps.watches.episodeOf(result.id) : undefined;
      const confidence = watchConfidenceFor(type, false);
      const registered = this.deps.watches.register({
        subscriberId: terminalId,
        targetId: result.id,
        targetTitle: name ?? (await this.taskTerminal(result.id).catch(() => null))?.name ?? result.id,
        workdesk,
        until: "settled",
        includeWaiting: false,
        confidence,
        ...(sinceEpisode ? { sinceEpisode } : {}),
      });
      return {
        ...result,
        ...phase2Disclosure,
        watch_id: registered.watch_id,
        watch_state: registered.state,
        confidence: registered.confidence,
        ...(registered.note ? { watch_note: registered.note } : {}),
      };
    }
    return { ...result, ...phase2Disclosure };
  }

  private async spawnWorker(terminalId: string, { type, prompt, position, connectTo, folder, name, nameFrom, newTerminalId, approved = false }: { approved?: boolean; type?: string; prompt?: string; position?: unknown; connectTo?: unknown; folder?: string; name?: string; nameFrom?: string; newTerminalId?: string }, steps?: SpawnSteps): Promise<{ ok?: boolean; id?: unknown; reason?: string; code?: string; folder?: string }> {
    const initialCaller = await this.taskTerminal(terminalId);
    if (!initialCaller) delegationDenied("unknown_actor", "The caller is no longer on this workdesk.");
    await launchPolicy(initialCaller, type ?? "shell", (id) => this.taskTerminal(id), approved, folder);
    const result = await this.workerAdmission.admit("terminals", terminalId, async () => {
      const caller = await this.taskTerminal(terminalId);
      if (!caller) delegationDenied("unknown_actor", "The caller is no longer on this workdesk.");
      const delegation = await launchPolicy(caller, type ?? "shell", (id) => this.taskTerminal(id), approved, folder);
      requireRealFolderScope(caller, folder);
      await this.deps.authorizeWorkerLaunch?.(caller.id, type ?? "shell", approved);
      if (connectTo !== undefined && !caller.manager) await this.requireWorkspaceManager(terminalId);
      const inheritWorkdeskTrust = async (targetDir: string | undefined) => {
        if (!caller.manager || !targetDir || !isTrustAgent(type)) return;
        const projects = (await this.execRenderer(
          caller.workdesk
            ? `window.__tcApi.getProjects(${JSON.stringify(caller.workdesk)})`
            : "window.__tcApi.getProjects()",
        ).catch(() => [])) as Array<{
          worktrees?: Array<{ path?: string }>;
        }>;
        const candidateRepos = projects.flatMap((p) =>
          (p.worktrees ?? [])
            .map((w) => w.path)
            .filter((p): p is string => typeof p === "string" && p.length > 0),
        );
        const parentRepo = resolveTrustedParentRepo(targetDir, candidateRepos);
        if (!parentRepo) return;
        const outcome = trustAxiomFolder({ agent: type, repo: parentRepo, folder: targetDir });
        if (outcome.status === "failed") {
          console.warn(`[folder-trust] couldn't trust ${targetDir} for ${type}: ${outcome.detail}`);
        }
      };
      const openIn = (at: string | undefined) => this.execRenderer(`window.__tcApi.spawnTerminal(${JSON.stringify({ requesterTerminalId: terminalId, type, prompt, position, connectTo, ...delegation, ...(newTerminalId ? { newTerminalId } : {}), ...(at ? { folder: at } : {}), ...(name ? { name } : {}), ...(nameFrom ? { nameFrom } : {}) })})`);
      if (!steps) {
        await inheritWorkdeskTrust(folder);
        return openIn(folder);
      }
      let opened: { ok?: boolean; id?: unknown; name?: unknown; folder?: string } | null = null;
      try {
        const targetDir = (await steps.prepare(caller.worktree ?? undefined)) ?? folder;
        await inheritWorkdeskTrust(targetDir);
        opened = await openIn(targetDir);
      } finally {
        if (!opened?.ok || typeof opened.id !== "string") await steps.refused();
      }
      if (opened?.ok && typeof opened.id === "string") {
        await steps.opened({ id: opened.id, ...(typeof opened.name === "string" ? { name: opened.name } : {}), ...(opened.folder ? { folder: opened.folder } : {}) });
      }
      return opened;
    }, { planned: !approved && Boolean(findAgentAdapter(type ?? "shell")) }) as { ok?: boolean; id?: unknown; reason?: string; code?: string; folder?: string };
    // The opening prompt is the manager speaking, as with send_prompt_to_node.
    // Recorded here, attributed to it; the worker's prompt hook (Claude,
    // Codex) then drops its echo instead of filing it as the user's.
    if (prompt && result?.ok && typeof result.id === "string") {
      this.deps.recordAgentPrompt({
        targetTerminalId: result.id,
        by: `terminal:${terminalId}`,
        text: prompt,
      });
      this.deps.watches?.notePromptSent(result.id, false, { seqAtPrompt: 0, launching: true });
    }
    return result;
  }

  /** Backs the spawn_browser MCP tool: any agent on its own open workdesk (wiring to another node still requires the workdesk manager). */
  private async spawnBrowser(terminalId: string, body: any) {
    await this.requireOpenWorkdesk(terminalId);
    const url = body?.url;
    if (!url || typeof url !== "string") {
      throw Object.assign(new Error("url is required"), { status: 400 });
    }
    const profile = body?.profile;
    if (profile !== undefined && typeof profile !== "string") {
      throw Object.assign(new Error("profile must be a string"), { status: 400 });
    }
    const connectTo = body?.connectTo;
    const wiresAnotherNode =
      connectTo !== undefined &&
      !(connectTo?.kind === "terminal" && connectTo?.id === terminalId);
    if (wiresAnotherNode) {
      await this.requireWorkspaceManager(terminalId);
    }
    return this.workerAdmission.admit("browsers", terminalId, async () => {
      const result = await this.execRenderer(
        `window.__tcApi.spawnBrowser(${JSON.stringify({
          requesterTerminalId: terminalId,
          url,
          position: body?.position,
          connectTo: wiresAnotherNode ? connectTo : undefined,
          // A profile name or id. Resolved in the renderer, where the identity
          // registry and this canvas's default both live — never defaulted here.
          profile,
        })})`,
      );
      if (result?.ok && typeof result.id === "string") {
        this.deps.nodeEvents.append(`browser:${result.id}`, "spawned");
      }
      return result;
    });
  }

  /** Backs the list_browser_profiles MCP tool: any agent on its own open workdesk. */
  private async listBrowserProfiles(terminalId: string) {
    await this.requireOpenWorkdesk(terminalId);
    return this.execRenderer(`window.__tcApi.listAgentBrowserProfiles()`);
  }

  /** Backs the spawn_note MCP tool: any agent on its own open workdesk. */
  private async spawnNote(terminalId: string, body: any) {
    const noteBody = body?.body;
    if (typeof noteBody !== "string") {
      throw Object.assign(new Error("body is required"), { status: 400 });
    }
    await this.requireOpenWorkdesk(terminalId);
    return this.execRenderer(
      `window.__tcApi.spawnNote(${JSON.stringify({
        requesterTerminalId: terminalId,
        body: noteBody,
        position: body?.position,
        open: body?.open === true,
        focus: body?.focus === true,
        callout: typeof body?.callout === "string" ? body.callout.slice(0, 140) : undefined,
      })})`,
    );
  }

  /**
   * Backs create_artifact, update_artifact, get_artifact and
   * screenshot_artifact. They write files, so only a terminal that proved it
   * is itself, on its own workdesk. A new artifact's tile goes next to its
   * agent when the workdesk is open; the files are made either way.
   */
  private async artifactTool(terminalId: string, what: "create" | "update" | "get" | "screenshot" | "check" | "craft", body: any, caller: string | null) {
    const refuse = (message: string, status = 400) => Object.assign(new Error(message), { status });
    if (!caller || caller !== terminalId) throw refuse("Artifact tools need the calling terminal's own credentials", 403);
    const tools = this.deps.artifactTools;
    if (!tools) throw refuse("Artifacts aren't available in this Feynest", 503);
    const terminal = await this.taskTerminal(caller);
    if (!terminal) throw refuse("calling terminal is unavailable", 403);
    const who = { id: terminal.id, name: terminal.name, type: terminal.type, workdesk: terminal.workdesk, worktree: terminal.worktree };
    const input = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const brief = (a: { manifest: { id: string; title: string; kind: string; entry: string; version: number; size: number }; dir: string; manifestPath: string }) => ({
      id: a.manifest.id, title: a.manifest.title, kind: a.manifest.kind, entry: a.manifest.entry, version: a.manifest.version, size: a.manifest.size, dir: a.dir,
    });
    if (what === "get") return tools.get(who, input);
    if (what === "craft") return tools.craft(input);
    if (what === "screenshot") {
      const shot = await tools.screenshot(who, input);
      return { png: shot.png.toString("base64"), width: shot.width, height: shot.height, artifact: brief(shot.artifact) };
    }
    if (what === "check") {
      const checked = await tools.check(who, input);
      return {
        report: checked.report,
        png: checked.contactSheetPng.toString("base64"),
        artifact: brief(checked.artifact),
      };
    }
    if (what === "update") {
      const done = await tools.update(who, input);
      return { artifact: brief(done.artifact), version: done.version?.n ?? null, written: done.written, removed: done.removed };
    }
    const made = await tools.create(who, input);
    let tile: unknown = null;
    if (input.place_tile !== false) {
      try {
        await this.requireOpenWorkdesk(terminalId);
        tile = await this.execRenderer(`window.__tcApi.placeArtifactTile(${JSON.stringify({
          requesterTerminalId: terminalId,
          path: made.artifact.manifestPath,
          title: made.artifact.manifest.title,
          focus: input.focus === true,
        })})`);
      } catch (err: any) {
        tile = { placed: false, why: err?.message ?? String(err) };
      }
    }
    return { artifact: brief(made.artifact), where: made.where, version: made.version.n, tile };
  }

  /** Backs the update_note MCP tool: any agent on its own open workdesk. */
  private async updateNote(terminalId: string, body: any) {
    const id = typeof body?.id === "string" ? body.id.trim() : "";
    const noteBody = body?.body;
    if (!id || typeof noteBody !== "string") {
      throw Object.assign(new Error("id and body are required"), { status: 400 });
    }
    await this.requireOpenWorkdesk(terminalId);
    return this.execRenderer(
      `window.__tcApi.updateNote(${JSON.stringify({
        requesterTerminalId: terminalId,
        id,
        body: noteBody,
        append: body?.append === true,
        open: body?.open === true,
        focus: body?.focus === true,
        callout: typeof body?.callout === "string" ? body.callout.slice(0, 140) : undefined,
      })})`,
    );
  }

  /** Backs the focus_node MCP tool: any agent on its own open workdesk. */
  private async focusNode(terminalId: string, body: any) {
    const id = typeof body?.id === "string" ? body.id.trim() : "";
    if (!id) {
      throw Object.assign(new Error("id is required"), { status: 400 });
    }
    const validKinds = new Set(["note", "terminal", "browser", "file", "drawing", "section"]);
    const kind = typeof body?.kind === "string" && validKinds.has(body.kind) ? body.kind : undefined;
    const mode = body?.mode === "open" ? "open" : "canvas";
    const callout = typeof body?.callout === "string" ? body.callout.slice(0, 140) : undefined;
    await this.requireOpenWorkdesk(terminalId);
    return this.execRenderer(
      `window.__tcApi.focusNode(${JSON.stringify({
        requesterTerminalId: terminalId,
        id,
        kind,
        mode,
        callout,
      })})`,
    );
  }

  /** Backs the present_tour MCP tool: any agent on its own open workdesk. */
  private async presentTour(terminalId: string, body: any) {
    if (!Array.isArray(body?.stops) || body.stops.length === 0 || body.stops.length > 30) {
      throw Object.assign(new Error("stops must be an array of 1 to 30 tour stops"), { status: 400 });
    }
    const validKinds = new Set(["note", "terminal", "browser", "file", "drawing", "section"]);
    const stops = body.stops
      .filter((s: any) => s && typeof s.id === "string" && s.id.trim().length > 0)
      .map((s: any) => ({
        id: s.id.trim(),
        ...(typeof s.kind === "string" && validKinds.has(s.kind) ? { kind: s.kind } : {}),
        ...(s.mode === "open" || s.mode === "canvas" ? { mode: s.mode } : {}),
        ...(typeof s.title === "string" ? { title: s.title.slice(0, 120) } : {}),
        ...(typeof s.note === "string" ? { note: s.note.slice(0, 320) } : {}),
        ...(typeof s.callout === "string" ? { callout: s.callout.slice(0, 140) } : {}),
      }));
    if (stops.length === 0) {
      throw Object.assign(new Error("stops must include at least one valid id"), { status: 400 });
    }
    await this.requireOpenWorkdesk(terminalId);
    return this.execRenderer(
      `window.__tcApi.presentTour(${JSON.stringify({
        requesterTerminalId: terminalId,
        title: typeof body?.title === "string" ? body.title.slice(0, 120) : undefined,
        stops,
        autoPlay: body?.autoPlay === true,
        stepMs: typeof body?.stepMs === "number" && Number.isFinite(body.stepMs) ? body.stepMs : undefined,
      })})`,
    );
  }

  /** Backs the arrange_nodes MCP tool: any agent on its own open workdesk (1-click undoable). */
  private async arrangeNodes(terminalId: string, body: any) {
    await this.requireOpenWorkdesk(terminalId);
    const validLayouts = new Set(["row", "column", "grid", "cluster"]);
    const validScopes = new Set(["notes", "terminals", "browsers", "drawings", "files", "all"]);
    const ids = Array.isArray(body?.ids)
      ? body.ids.filter((x: unknown): x is string => typeof x === "string" && x.trim().length > 0).slice(0, 100)
      : undefined;
    const scope = typeof body?.scope === "string" && validScopes.has(body.scope) ? body.scope : undefined;
    const layout = typeof body?.layout === "string" && validLayouts.has(body.layout) ? body.layout : "grid";
    const gap = typeof body?.gap === "number" && Number.isFinite(body.gap) ? body.gap : undefined;
    const columns = typeof body?.columns === "number" && Number.isFinite(body.columns) ? body.columns : undefined;
    const origin =
      body?.origin && typeof body.origin.x === "number" && typeof body.origin.y === "number"
        ? { x: body.origin.x, y: body.origin.y }
        : undefined;
    return this.execRenderer(
      `window.__tcApi.arrangeNodes(${JSON.stringify({
        requesterTerminalId: terminalId,
        ids,
        scope,
        layout,
        gap,
        columns,
        origin,
        focus: body?.focus !== false,
      })})`,
    );
  }

  /** Backs the group_in_section MCP tool: any agent on its own open workdesk (1-click undoable). */
  private async groupInSection(terminalId: string, body: any) {
    const ids = Array.isArray(body?.ids)
      ? body.ids.filter((x: unknown): x is string => typeof x === "string" && x.trim().length > 0).slice(0, 100)
      : [];
    const title = typeof body?.title === "string" ? body.title.trim().slice(0, 120) : "";
    if (ids.length === 0 || !title) {
      throw Object.assign(new Error("ids (non-empty array) and title are required"), { status: 400 });
    }
    const validLayouts = new Set(["row", "column", "grid", "cluster"]);
    const arrange = typeof body?.arrange === "string" && validLayouts.has(body.arrange) ? body.arrange : undefined;
    const gap = typeof body?.gap === "number" && Number.isFinite(body.gap) ? body.gap : undefined;
    await this.requireOpenWorkdesk(terminalId);
    return this.execRenderer(
      `window.__tcApi.groupInSection(${JSON.stringify({
        requesterTerminalId: terminalId,
        ids,
        title,
        color: typeof body?.color === "string" ? body.color.slice(0, 32) : undefined,
        arrange,
        gap,
        focus: body?.focus !== false,
      })})`,
    );
  }

  /** Backs the connect_nodes MCP tool. */
  private async connectNodes(terminalId: string, body: any) {
    await this.requireOpenWorkdesk(terminalId);
    const source = body?.source;
    const target = body?.target;
    if (!source?.kind || !source?.id || !target?.kind || !target?.id) {
      throw Object.assign(
        new Error("source and target ({kind, id}) are required"),
        { status: 400 },
      );
    }
    const manager = Boolean(await this.execRenderer(`window.__tcApi.isWorkspaceManager(${JSON.stringify(terminalId)})`));
    const validKinds = new Set(["terminal", "browser", "note", "task"]);
    for (const end of [source, target]) {
      if (!validKinds.has(end.kind) || typeof end.id !== "string") throw Object.assign(new Error("Invalid endpoint."), { status: 400 });
      const node = await this.findNode(end.id);
      if (!node || node.kind !== end.kind) throw Object.assign(new Error("Endpoint is not on the open workdesk."), { status: 404 });
      if (!manager) requireOwnedNode(terminalId, node, end.kind === "terminal");
    }
    // terminalId is forwarded so the decision record attributes the wire to
    // the agent that asked for it rather than to the user — see CaptureActor.
    return this.execRenderer(
      `window.__tcApi.connectNodes(${JSON.stringify(source)}, ${JSON.stringify(target)}, ${JSON.stringify(terminalId)})`,
    );
  }

  /**
   * Backs the log_activity MCP tool — the workdesk's continuous journal,
   * distinct from the curated/deduped `remember` tool: one file per entry
   * (no name/slug to dedupe against, append-only), so mtime ordering
   * naturally gives chronological order for free — the same assumption
   * workspaceSummary's recentJournal and workspaceMemoryQuery both already
   * make. Open to any agent on its own open workdesk; every entry records
   * full author provenance.
   */
  private async logActivity(terminalId: string, body: any) {
    await this.requireOpenWorkdesk(terminalId);
    const event = body?.event;
    const detail = typeof body?.detail === "string" ? body.detail : "";
    if (typeof event !== "string" || event.length === 0) {
      throw Object.assign(new Error("event is required"), { status: 400 });
    }
    const canvasId = (await this.execRenderer("window.__tcApi.getActiveCanvasId()")) as string;
    const provenance = this.journalProvenance(terminalId);
    const now = new Date();
    const result = this.deps.memoryStore.write(
      "workdesk",
      { workdeskId: canvasId },
      {
        name: `activity-${now.toISOString().replace(/[:.]/g, "-")}`,
        kind: "event",
        description: event,
        body: detail || event,
        author: provenance.node,
        harness: provenance.harness,
        tainted: provenance.tainted,
      },
      now.toISOString(),
    );
    this.deps.recordDecision(
      journalWriteEvent(provenance, { tool: "log_activity", scope: "workdesk", title: event, file: result.filePath ? path.basename(result.filePath) : result.name }),
    );
    return { ok: true, filePath: result.filePath };
  }

  /**
   * Who is writing a shared note, and whether web content reached them first
   * (SHR-63): stamped on the note and recorded, as it can't be worked out
   * later. Nothing acts on `tainted` yet; T7 will.
   */
  private journalProvenance(terminalId: string): JournalProvenance {
    const node = `terminal:${terminalId}` as const;
    const snapshot = this.deps.telemetryService.getTerminalSnapshot(terminalId);
    return {
      node,
      harness: this.deps.harnessOf(node) ?? snapshot?.provider ?? null,
      session: snapshot?.session_id ?? null,
      context: this.deps.runs.current()?.run_id ?? null,
      ...this.deps.webReads.provenance(terminalId),
    };
  }
}

function requireRepoQuery(url: URL): string {
  const repo = url.searchParams.get("repo");
  if (!repo) {
    throw Object.assign(new Error("repo query parameter is required"), {
      status: 400,
    });
  }
  return repo;
}

/** A refusal from the tasks, with its own status. */
function asHttp(err: unknown): Error {
  if (err instanceof TaskError) return Object.assign(new Error(err.message), { status: err.status });
  return err instanceof Error ? err : new Error(String(err));
}

/** A note as an agent reads it in a list. */
function compactNote(note: MemoryNote) {
  return {
    name: note.name,
    scope: note.scope,
    kind: note.kind,
    description: note.description,
    body: note.body,
    updated: note.updated,
    author: note.author,
    ...(note.native ? { from: note.native } : {}),
  };
}

/** A memory note as a recall document, searched with the record. */
function noteRecallDoc(note: MemoryNote): RecallDoc {
  return {
    id: `memory:${note.scope}/${note.native ? `${note.native}/` : ""}${note.name}`,
    at: note.updated,
    kind: "note",
    origin: "memory",
    text: `${note.name} ${note.description} ${note.body}`,
    nodes: /^terminal:/.test(note.author) ? [note.author] : [],
    actor: note.author,
    summary: `[${note.scope}${note.native ? `, from ${note.native}` : ""}] ${note.native ? "" : `\`${note.name}\` `}${note.description}: ${note.body.replace(/\s+/g, " ").slice(0, 300)}`,
  };
}

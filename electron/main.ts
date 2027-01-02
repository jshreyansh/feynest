import { accountIdOfSessionFile } from "../src/toolbar/sessionReaderModel";
import { MobileHistory, type HistoryFolder } from "./mobile-bridge/history";
import { EMPTY_TRANSCRIPT, reduceChat } from "../shared/chat-transcript";
import { registerSubagentIpc } from "./manager-chat/subagent-ipc";
import { DesktopAnalyticsService } from "./desktop-analytics";
import { antigravitySummariesDbPath } from "./antigravity-session";
import { flushChatStateFiles, flushChatStateFilesSync } from "./manager-chat/chat-state-file";
import { DurableApprovalLedger } from "./manager-chat/approval-ledger";
import { pipeChatPointerStore } from "./manager-chat/daemon-pipe-process";
import {
  DisposableWindowTrayController,
  createElectronTrayFactory,
  resolveDisposableWindowFlag,
} from "./disposable-window-tray";
import { MainWindowOpenTracker } from "./window-open-state";
import { MobileSnapshotCache } from "./mobile-bridge/state-snapshot";
import { createWindowlessMobileAdapters } from "./mobile-bridge/windowless-actions";
import { isTrustAgent } from "./agent-folder-trust";
import { readFeatherweightFlagsFromDisk, runStartupPhases } from "./startup-phases";
import { HandoffService, validateMoveRequest, validateBringRequest, validateListRemoteBranchesRequest, validateHandoffId } from "./cloud-sessions/handoff-service";
import { PullOnWakeService } from "./cloud-sessions/pull-on-wake-service";
import { AlwaysOnHostClient } from "./cloud-sessions/host-client";
import { CloudRegistry, validateCloudTerminalId, validateCloudLaunchRequest, validateCloudPatch, type CloudExecutionPatch } from "./cloud-sessions/cloud-registry";
import { getAllVendorCloudProfiles } from "../shared/execution-target";
import { buildClaudeCloudPtyLaunch, checkClaudeCloudRepoReady, parseClaudeCloudOutput, sendClaudeCloudFollowUp, teleportClaudeCloudSession } from "./cloud-sessions/claude-cloud-service";
import { buildAgyCloudPtyLaunch, parseAgyCloudOutput } from "./cloud-sessions/agy-cloud-launch";
import { AgentCapabilitiesCache } from "./agent-capabilities-cache";
import { FsThumbnails, registerThumbnailIpc } from "./fs-thumbnail";
import { HistoryPolicy } from './history-policy';
import { HistoryService } from './history-service';
import { registerHistoryIpc } from './history-ipc';
import { registerProIpc } from "./pro-client/ipc";
import { ProService } from "./pro-client/service";
import { proConfig } from "./pro-client/config";
import { ProSessionStore } from "./pro-client/session-store";
import { deviceSigner } from "./pro-client/device-signer";
import { BugReportStore } from "./bug-reports/store";
import { BugReportCaptureManager } from "./bug-reports/capture";
import { BugReportClient } from "./bug-reports/client";
import { BugReportService } from "./bug-reports/service";
import { registerBugReportIpc } from "./bug-reports/ipc";
import { deriveReleaseChannel, extractAllowlistedCountsFromSnapshot } from "./bug-reports/diagnose";
import { extractScrubNamesFromSnapshot } from "./bug-reports/scrub";
import { NotchAggregator, type SavedTerminalMeta } from "./notch-island/notch-aggregator";
import { NotchIslandController, getNotchProdHtmlPath } from "./notch-island/notch-window";
import type { NotchJumpTarget, NotchUsageRow } from "../shared/notch-island";
import { observeProcedureEnvironment } from "./procedure-serving";
import { reconcileProcedureOutcomes } from "./procedure-feedback";
import {
  app,
  utilityProcess,
  BrowserWindow,
  clipboard,
  webContents,
  crashReporter,
  ipcMain,
  dialog,
  Menu,
  Tray,
  nativeImage,
  nativeTheme,
  shell,
  safeStorage,
  systemPreferences,
  protocol,
  net,
  session,
  powerMonitor,
  Notification,
} from "electron";
import https from "https";
import path from "path";
import fs from "fs";
import { createHash, randomUUID } from "node:crypto";
import { serveLocalFile } from "./local-media-response";
import { saveWorkdeskMedia } from "./workdesk-media";
import AdmZip from "adm-zip";
import os from "os";
import { fileURLToPath, pathToFileURL } from "url";
import { AgentApiKeyStore } from "./agent-api-key-store";
import { FeynestLoginStore, PendingSaveOfferStore, promptMacTouchId } from "./browser-logins";
import { importSelectedChromeLogins, previewChromeLogins } from "./browser-chrome-logins";
import {
  extractExactOriginSite,
  isChromeManagedSignInHost,
  type SaveBrowserLoginInput,
} from "../shared/browser-logins";
import { backupUnencryptedCookiesBeforeEncryption } from "./cookie-encryption-backup";
import { PtyManager, OutputBatcher, type PtyCreateOptions } from "./pty-manager";
import { AgentActivityTracker } from "./agent-activity";
import { AgentSleeper } from "./agent-sleep";
import { DelegationStore } from "./delegation-store";
import { WorkdeskRegistry } from "./workdesk-registry";
import { DelegationLifecycle, restartWakes } from "./delegation-lifecycle";
import { ActivityPublisher } from "./activity-publisher";
import { TurnStore } from "./turn-store";
import { resolveWorkerDaemonHelperPath, WorkerDaemonClient } from "./worker-daemon/client";
import {
  readWorkerDaemonStatus,
  workerDaemonEnabled,
  workerDaemonEnvOverride,
  writeWorkerDaemonPreference,
} from "./worker-daemon/gate";
import { normalizeToolPack, TOOL_PACK_ENV, type ToolPackId } from "../shared/mcp-tool-packs";
import type { DaemonSessionMeta } from "./worker-daemon/protocol";
import { ProjectScanner } from "./project-scanner";
import { StatePersistence, FEYNEST_DIR } from "./state-persistence";
import { SnapshotHistory } from "./snapshot-history";
import { GitFileWatcher } from "./git-watcher";
import { FileTreeWatcher } from "./file-tree-watcher";
import {
  SessionWatcher,
  resolveSessionFile,
  type SessionType,
} from "./session-watcher";
import {
  readFinalAssistantReply,
  type FinalReplyResult,
} from "./reply-transcript";
import { ApiServer } from "./api-server";
import { BrowserConnectionRegistry } from "./browser-connection-registry";
import { ConnectedBrowserBroker } from "./connected-browser-broker";
import {
  defaultChromeRoot,
  discoverChromeProfiles,
  importChromeProfilesAsIdentities,
} from "./browser-profile-import";
import { stageChromeLocalStorage } from "./browser-site-storage-import";
import { syncChromeProfiles } from "./browser-profile-sync";
import { BrowserLocalSignInStore, LocalSignInTracker } from "./browser-local-signins";
import { isLoginCookieName, siteKeyForHost } from "../shared/browser-local-signins";
import { ChromeLoginWatch, openInChromeProfile } from "./chrome-login-watch";
import {
  CHROME_AUTO_SYNC_EVERY_MS,
  readChromeSyncRequests,
  readChromeSyncSources,
  type ChromeSyncDue,
} from "../shared/browser-profile-sync";
import {
  resolveIdentityClearPartition,
  validateChromeProfileImportRequest,
  validateOrphanPartitionDiffRequest,
  validateOrphanPartitionEraseRequest,
} from "./browser-profile-ipc";
import {
  BrowserPartitionStore,
  resolvePartitionDirectory,
} from "./browser-partition-store";
import { BrowserObservationStore } from "./browser-observation-store";
import { resolvePopupDisposition } from "./browser-popup";
import { pageEvents } from "./browser-page-events";
import {
  chromeIdentity,
  parseAcceptCh,
  SIGN_IN_ORIGINS_HINTS,
  withChromeHeaders,
  type ChromeIdentity,
} from "./browser-chrome-identity";
import {
  buildBrowserContextMenu,
  type BrowserContextMenuAction,
} from "./browser-context-menu";
import { isGuestCopyChord, resolveGuestShortcut } from "./browser-guest-shortcuts";
import { resolveDownloadSavePath } from "./browser-downloads";
import { BROWSER_OBSERVATION_CHANNEL } from "../shared/browser-observation";
import {
  identityIdFromPartition,
  isValidBrowserIdentityId,
  partitionForBrowserIdentity,
} from "../shared/browser-profile-import";
import { registerCanvasIpc } from "./canvas-ipc";
import { STOP_HOLD_MS, type GuestPage } from "./browser-service";
import { PageErrors, pinContext, type PinPage } from "./browser-pin";
import { readPinPoint } from "../shared/browser-pin";
import { isBrowserAnswer } from "../shared/browser-permission";
import { terminalCredentials } from "./terminal-credentials";
import { drawingRequestEntry } from "../shared/canvas-ops";
import { CanvasRequests } from "./canvas-requests";
import { SecretShield } from "./secret-shield/allow-once";
import { markAsking, registerSecretShieldIpc, startSecretShield } from "./secret-shield/ipc";
import { TaskStore } from "./task-store";
import { TaskFiles } from "./task-files";
import { TaskRunner, type TaskTerminal } from "./task-runner";
import { isTaskWakeStillValid, ManagerNotices, renderTaskWakeLine } from "./manager-notices";
import { WakeOutbox } from "./wake-outbox";
import { promoteWake } from "./wake-promote";
import { NodeWatches } from "./node-watches";
import { TaskEvidence } from "./task-evidence";
import { landedState } from "./task-landed";
import { registerTaskIpc } from "./task-ipc";
import { WorkdeskLinkStore } from "./workdesk-bridge/link-store";
import { WorkdeskBridgeService } from "./workdesk-bridge/bridge-service";
import { WorkdeskReplyTracker, type PendingWorkdeskReply } from "./workdesk-bridge/reply-tracker";
import { registerWorkdeskLinksIpc } from "./workdesk-bridge/links-ipc";
import type { WorkdeskMessageArtifactRef } from "../shared/workdesk-links";
import { ScheduleStore } from "./schedules/store";
import { ScheduleRunner } from "./schedules/scheduler";
import { registerSchedulesIpc } from "./schedules/schedules-ipc";
import { pruneOrphanedScheduleWorktrees } from "./schedules/worktree";
import { checkScheduleCli, executeScheduleSession } from "./schedules/session-executor";
import { MemoryNightlyTidyService } from "./memory-nightly-tidy";
import { ArchitectureMaps } from "./architecture-map";
import { RepeatOffers } from "./repeat-offers";
import { verifyTaskFinish } from "./task-verifier";
import { proofFile } from "./task-proof-files";
import { snapshotSaysBusy } from "./wire-mailbox";
import { sendToWindow } from "./window-events";
import { detectCli, isCliRunningUnder } from "./process-detector";
import { ensureCliLauncher } from "./cli-launchers";
import { getAgentShimDir, getTerminalExtraPathEntries } from "./agent-shims";
import { findBridgeConnector, prepareBridgeLaunch, resolveBridgeExecPath } from "./agent-launch";
import { MemoryStore } from "./memory-store";
import { createMemoryEngine, loadMemoryEngineConfig } from "./memory-engine";
import { BuiltinMemoryEngine } from "./memory-search/client";
import { registerMemoryIpc } from "./memory-ipc";
import { detectAgents, locateCommand, runVersion } from "./agent-detect";
import { writeShellIntegrationFiles } from "./shell-integration";
import {
  FEYNEST_MCP_SERVER_NAME,
  applyLaunchPlan,
  findAgentAdapter,
  isAgentTerminalType,
  makeBridgeDescriptor,
  watchConfidenceFor,
} from "../shared/agent-adapters";
import {
  ACP_REGISTRY_ID_RE,
  CUSTOM_AGENT_ID_RE,
  type CustomAgentInput,
} from "../shared/custom-agents";
import {
  AcpRegistryClient,
  CustomAgentStore,
  detectRunnerAvailability,
} from "./custom-agents";
import type { AcpMcpServer } from "./manager-chat/acp-driver";
import {
  PROFILE_ID_RE,
  mergeProfileArgs,
  type HarnessProfileInput,
  type ModelConnectionInput,
} from "../shared/harness-profiles";
import { HarnessProfileStore } from "./harness-profiles";
import { FolderConfigStore } from "./folder-config-store";
import { applyFolderFix, checkFolder } from "./folder-checkup";
import {
  copyWorktreeFiles,
  ensureWorktreesGitExcluded,
  getWorktreeDirtyStatus,
  getWorktreeSummary,
  mergeWorktreeIntoPrimary,
  resolveRegisteredWorktree,
  runWorktreeScriptCommand,
} from "./worktree-lifecycle";
import {
  buildWorktreeEnvVars,
  sanitizeBaseBranch,
  sanitizeLocalFolderSettings,
  scriptRequiresTrust,
  type LocalFolderSettings,
} from "../shared/folder-config";
import { ModelDiscoveryService } from "./model-discovery";
import type { ModelDiscoveryRequest } from "../shared/model-discovery";
import { autoCompactSetting } from "../shared/auto-compact";
import { autoCompactLaunch } from "./auto-compact-launch";
import { deliveredText } from "../shared/wire-envelope";
import { parseWireSendRequest } from "./wire-send";
import {
  isCliRegistered,
  registerCli,
  unregisterCli,
} from "./cli-registration";
import {
  ensureSkillLinks,
  getSkillsSourceDir,
  installSkillLinks,
  provisionIsolatedAccountHooks,
} from "./skill-manager";
import {
  isAppLocationSafeForCliRegistration,
  readCliIntegrationState,
  syncCliIntegrationOnStartup,
  writeCliIntegrationState,
} from "./cli-integration";
import {
  ensureStarterFolder,
  inspectOnboardingFolder,
  trustOnboardingFolder,
} from "./onboarding-starter";
import {
  inspectAccountIdentity,
  inspectReadOnlyHarnessSummaries,
  runGuidedAccountLogin,
} from "./accounts/account-inspector";
import {
  checkProjectInstructions,
  setUpProjectInstructions,
} from "./project-instructions";
import { buildLaunchSpec, getLoginShellEnv } from "./pty-launch.js";
import { spawn as spawnChild } from "node:child_process";
import { registerContextIpc } from "./manager-chat/context-ipc";
import { ChatEngine, chatAgentCommand, chatSettingsChange, type ChatAgent } from "./manager-chat/chat-engine";
import { FALLBACK_DISABLED } from "../shared/chat-failure";
import { chatJobStore } from "./manager-chat/job-store";
import { chatOutboxStore } from "./manager-chat/outbox-store";
import { chatReactionStore } from "./manager-chat/reaction-store";
import { isReaction } from "../shared/chat-reactions";
import { JOB_ID } from "../shared/chat-jobs";
import { findSessionFile, isSessionFile } from "./manager-chat/session-file";
import { downloadableFont } from "../shared/font-registry";
import { timelineToChatEvents } from "../shared/chat-history";
import { chatLimitStore } from "./manager-chat/chat-limits";
import { antigravityAnswerStore } from "./manager-chat/antigravity-driver";
import { chatModeStore } from "./manager-chat/chat-modes";
import { ChatAttachments, type AttachmentInfo } from "./manager-chat/chat-attachments";
import { ViewedImages } from "./manager-chat/viewed-images";
import { FileTiles } from "./file-tiles";
import { attachmentKind, baseName } from "../shared/chat-attachments";
import { ChatEventBatcher } from "../shared/chat-event-batch";
import { CHAT_ANSWER_LIMITS, type ApprovalDecision, type SettleAskResult } from "../shared/chat-events";
import {
  createDefaultComposerSubmitDeps,
  submitComposerRequest,
} from "./composer-submit";
import {
  collectUsage,
  collectUsageRange,
  collectHeatmapData,
  collectWorkdeskActivity,
  collectWeekShareCard,
  collectAccountAnalytics,
  invalidateUsageSummaryCache,
  prewarmUsage,
  setAccountAttributionResolver,
  setAccountUsageDirsResolver,
} from "./usage-collector";
import {
  MultiDeviceUsageAggregator,
  createRemoteHostsUsageAdapter,
  toRelayQuotaProvider,
  type MultiDeviceUsageQueryInput,
  toRelayAccount,
  toRelayApiConnection,
  toRelayReadOnlyHarness,
  type LocalUsageAccounts,
} from "./usage-relay";
import type { UsageRelayQuotaProviderV1 } from "../shared/usage-relay";
import {
  ACCOUNT_CRIT_THRESHOLD,
  ACCOUNT_WARN_THRESHOLD,
  buildAccountUsageReport,
  computeTimeToLimitForecast,
  isParallelAccountHarnessId,
  isValidAccountId,
  type AccountEventRecord,
  type AccountReportExportInput,
  type AccountReportFormat,
  type StartAccountLoginInput,
  type TimeToLimitForecast,
} from "../shared/accounts";
import { AccountRegistry } from "./accounts/account-registry";
import { LaunchLedger } from "./accounts/launch-ledger";
import { QuotaHub } from "./accounts/quota-hub";
import { buildGitWorktreeRemoveArgs } from "../axiom/src/cleanup";
import {
  installDownloadedUpdate,
  setupAutoUpdater,
  stopAutoUpdater,
} from "./auto-updater";
import {
  initAuthSync,
  verifyAuthInBackground,
  login,
  logout,
  getAuthUser,
  getDeviceId,
  handleAuthCallback,
  onAuthStateChange,
  isLoggedIn,
} from "./auth";
import { MobileService, macName as defaultMacName, type MobileStatus } from "./mobile-bridge/service";
import { chatTasks } from "./mobile-bridge/thread";
import {
  sortMobileTasks,
  taskAsksForTerminal,
  toMobileArtifactSummary,
  toMobileScheduleDetail,
  toMobileScheduleSummary,
  toMobileTaskDetail,
  toMobileTaskSummary,
  toMobileWorkdeskLink,
  toMobileWorkdeskLinkMessage,
  toMobileWorkdeskLinkTarget,
} from "./mobile-bridge/workdesk-data";
import { thenOnDone } from "./workdesk-bridge/then-on-done";
import { activeTries, canResume, currentTries, isLive, reopen as reopenTask } from "../shared/task";
import { saysLooksGood } from "../shared/mobile-protocol";
import { resolveArtifactFile, thumbnailPath } from "./artifact-store";
import { MOBILE_LIMITS } from "../shared/mobile-protocol";
import { cleanGrants, type RemoteCommand, type RemoteResult } from "../shared/host-protocol";
import { toFileUrl } from "./file-url";
import {
  queryCloudUsage,
  queryCloudUsageRange,
  queryCloudHeatmap,
  backfillHistory,
  flushSyncQueue,
  syncRecentRecords,
} from "./usage-sync";
import type {
  ComposerSubmitRequest,
  ComposerSupportedTerminalType,
} from "../src/types";
import { getProjectDiff } from "./git-diff";
import { ChangeWalkthroughs } from "./change-walkthrough";
import { verifyWorktreeMerge } from "./merge-verifier";
import { searchFileContents, searchSessionContents } from "./search-handlers";
import {
  invalidateSessionIndexForFile,
  listSessionsForProjects,
  listSessionsForProjectsPaged,
  type SessionSearchEntry,
} from "./session-search-index";
import {
  buildSessionHistoryScope,
  diffSessionHistoryScopes,
} from "./session-history-events.ts";
import type { SessionHistoryChangedEvent } from "../shared/sessions.ts";
import {
  checkoutGitRef,
  createCommit,
  discardFiles,
  getGitBranches,
  getGitCommitDetail,
  getGitLog,
  getGitStatus,
  gitPull,
  gitPush,
  initGitRepo,
  isGitRepo,
  stageFiles,
  unstageFiles,
  amendCommit,
  listStashes,
  createStash,
  applyStash,
  popStash,
  dropStash,
  createBranch,
  deleteBranch,
  renameBranch,
  listTags,
  createTag,
  deleteTag,
  listRemotes,
  addRemote,
  removeRemote,
  renameRemote,
  gitFetch,
  gitMerge,
  gitMergeAbort,
  gitRebase,
  gitRebaseAbort,
  gitRebaseContinue,
  gitCherryPick,
  gitCherryPickAbort,
  getMergeState,
  getFileDiff,
  stageHunk,
  unstageHunk,
  getBlame,
} from "./git-info";
import { parseNulSeparatedGitPaths } from "./git-paths";
import { HIDDEN_DIRS, describeFsError, listDirectory, listWorktreeFiles } from "./file-listing";
import { createMenu } from "./menu";
import { readNativeMenuState } from "../shared/native-menu";
import { taskTerminalFromSnapshot } from "./task-terminal-snapshot";
import { handleGuestSelectAll, isSelectAllShortcutInput, routeSelectAll } from "./select-all-shortcut";
import { isReloadShortcutInput } from "./reload-shortcut";
import {
  createReloadLimiter,
  HANG_RELOAD_AFTER_MS,
  RELOAD_AFTER_GONE_MS,
  ORPHAN_SWEEP_AFTER_MS,
  shouldReloadAfterGone,
} from "./window-recovery";
import { TelemetryService } from "./telemetry-service";
import { createRenderDiagnosticsLogger } from "./render-diagnostics";
import { RenderThrottlingCoordinator } from "./render-throttling-coordinator";
import { HookReceiver } from "./hook-receiver";
import { CaptureService, getCaptureDir, makeRecordPrivate } from "./capture-service";
import { TranscriptKeeper } from "./transcript-keeper";
import { MemoryCuratorController, storeContext } from "./memory-curator";
import { curatorWhy, reviewItems } from "./curator-review";
import type { CuratorReviewAct } from "../shared/curator";
import { MemoryCuratorService } from "./memory-curator-service";
import { CuratorModelStore, developmentModelPath } from "./curator-model";
import { llamaPicker, llamaJudge, resolveLlamaRuntime } from "./curator-llama";
import { LocalCuratorRunner } from "./curator-local-runner";
import { AgentCuratorRunner } from "./curator-agent-runner";
import { CuratorSetup } from "./curator-setup";
import { EpisodeService } from "./episode-service";
import { EpisodeStore } from "./episode-store";
import { RunTracker } from "./run-tracker";
import {
  InjectedTextTracker,
  detectHarnessText,
  type CaptureEntry,
  type CaptureEvent,
  type CaptureReference,
  type CaptureTextSource,
} from "../shared/capture";
import { ManagerRoleLog, getManagerRoleLogPath } from "./manager-role-log";
import { isWorkspaceManagerBriefing } from "../shared/manager-role";
import { DEFAULT_CONTEXT_POLICY, MANAGER_CONTEXT_POLICY } from "../shared/chat-context";
import { findAntigravityConversation } from "./antigravity-session";
import { workerCapsFor } from "../shared/worker-cap";
import { estimatePlan } from "../shared/plan-estimate";
import { NodeEventLog } from "./node-events";
import { RecordNodes } from "./record-nodes";
import { RecallService } from "./recall-service";
import { getMemoryDirForWorkspace } from "./memory-service";
import { isAppNavigation, isSafeExternalUrl, isEmbeddedAuthBlockedUrl } from "./external-url";
import { WorkspaceSavePathRegistry } from "./workspace-save-path";
import {
  findBestClaudeSession,
  findBestCodexSession,
  findBestKimiSession,
  findBestOpenCodeSession,
  findBestWuuSession,
  readClaudeSessionPermissionMode,
  readCodexSessionBypassState,
  readLatestCodexSessionId,
} from "./session-discovery";
import { waitForSessionDiscoveryPoll, waitForCliDetection } from "./session-discovery";
import { AgentService, type AgentConfig } from "./agent-service";
import { OpenCodeActivity } from "./opencode-activity";
import { WebReadTracker } from "./web-read-tracker";
import {
  HandoffTracker,
  MAX_DROPPED_FILES,
  describeDroppedFile,
  fileDropEvent,
  isAgentHarness,
  loadHandoffKey,
} from "./handoff-tracker";
import { getOpenCodeDbPath, loadOpenCodeReplay } from "./opencode-session";
import { SessionScanner } from "./session-scanner.ts";
import { SessionListPublisher } from "./session-list.ts";
import { CheckpointStore, reposInside } from "./checkpoints";
import { lastUndoableTurn, resolveTurnRequest, TurnCheckpoints } from "./turn-checkpoints";
import { AttentionNotifier } from "./attention-notifier";
import type { AttentionTarget } from "../shared/attention";
import { detectInstalledEditors, openInEditor, runDetached } from "./editor-launcher";
import type { EditorInfo, EditorOpenResult } from "../shared/editors";
import type { RenderDiagnosticEventInput } from "../shared/render-diagnostics";
import { migrateFromTacit } from "./rename-migration";
import { ArtifactService } from "./artifacts";
import {
  ARTIFACT_SCHEME_PRIVILEGES,
  artifactPartitionForWorkdesk,
  createArtifactSandboxRegistry,
  guardArtifactContents,
  installArtifactThumbnails,
  isArtifactPartition,
  isArtifactSession,
  prepareArtifactWebview,
  type ArtifactSandboxRegistry,
} from "./artifact-sandbox";
import {
  PAPER_SCHEME_PRIVILEGES,
  PaperSnapshotStore,
  installPaperProtocol,
} from "./paper-protocol";
import {
  SurfaceLifecycleController,
  registerSurfaceLifecycleIpc,
} from "./surface-lifecycle";
import { captureArtifact, captureThumbnail } from "./artifact-capture";
import { checkArtifact } from "./artifact-check";
import { exportArtifact } from "./artifact-export";
import { ArtifactTools } from "./artifact-tools";
import { registerArtifactsIpc } from "./artifacts-ipc";
import { ARTIFACT_PARTITION } from "../shared/artifacts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const isDev = !!process.env.VITE_DEV_SERVER_URL;
// Feynest used to be called Tacit: bring its folders across once, before
// anything opens them. A throwaway test copy with its own folder skips this.
if (!(isDev && process.env.FEYNEST_DEV_USER_DATA)) {
  if (migrateFromTacit(isDev, app.getPath("appData")) === "blocked") {
    app.whenReady().then(() => {
      dialog.showMessageBoxSync({
        type: "info",
        message: "Quit Tacit first",
        detail: "Tacit is still open. Quit it, then open Feynest again, and your workdesks, memory and tasks come across.",
        buttons: ["OK"],
      });
      app.exit(0);
    });
  }
}
// Development only: lets a test drive Feynest's own window as a person would
// (clicks and keys into tiles), on a port that exists only when asked for.
if (isDev && /^\d{4,5}$/.test(process.env.FEYNEST_DEV_UI_CDP_PORT ?? "")) {
  app.commandLine.appendSwitch("remote-debugging-port", process.env.FEYNEST_DEV_UI_CDP_PORT!);
  app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
}
// Retain the cross-site browser input compatibility override until true
// occlusion is verified. PTY output no longer disables background throttling,
// so hidden/minimized windows can rest independently of running agents.
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
// Cap Chromium's disposable HTTP and media disk caches per session/partition
// so multi-profile browser Partitions don't grow unbounded into gigabytes.
// Cookies, localStorage, and IndexedDB are unaffected.
app.commandLine.appendSwitch("disk-cache-size", String(128 * 1024 * 1024));
app.commandLine.appendSwitch("media-cache-size", String(64 * 1024 * 1024));
// Development only: also keep timers and rendering at full rate in the
// background, so a recording or test runs as if in front.
if (isDev && process.env.FEYNEST_DEV_RECORDING === "1") {
  app.commandLine.appendSwitch("disable-renderer-backgrounding");
  app.commandLine.appendSwitch("disable-background-timer-throttling");
}
if (isDev) {
  // A throwaway copy for testing gets its own folder, so it never shares
  // browser profiles, cookies or locks with the dev app the person uses.
  const own = process.env.FEYNEST_DEV_USER_DATA;
  app.setPath("userData", own && path.isAbsolute(own) ? own : path.join(app.getPath("appData"), "feynest-dev"));
  // Dev tests often isolate ~/.feynest-dev by setting a throwaway HOME that has
  // no ~/Library/Keychains. Without --use-mock-keychain, macOS blocks the main
  // thread with a modal "Keychain Not Found: feynest Key" alert. Never enabled
  // in packaged builds.
  if (
    process.platform === "darwin" &&
    !fs.existsSync(path.join(os.homedir(), "Library", "Keychains"))
  ) {
    app.commandLine.appendSwitch("use-mock-keychain");
  }
}

// One-time pre-migration backup of unencrypted Cookies databases before
// Chromium opens any partition with EnableCookieEncryption enabled.
try {
  const backup = backupUnencryptedCookiesBeforeEncryption(app.getPath("userData"));
  if (!backup.alreadyDone && backup.backedUp.length > 0) {
    console.info(`[cookie-backup] backed up ${backup.backedUp.length} cookie database(s) before encryption`);
  }
} catch (error) {
  console.warn("[cookie-backup] pre-encryption backup skipped:", error);
}

// Capture main / renderer / GPU process crashes into local minidumps. Required
// before any window opens so main-process crashes are still recorded. We do
// not upload anywhere — dumps live under app.getPath('crashDumps') for users
// (or us) to attach to bug reports manually.
crashReporter.start({
  productName: "Feynest",
  uploadToServer: false,
  compress: true,
});

// Custom scheme for serving tasks' pictures from disk. Renderer-side
// `<img src="tc-attachment://local/<abs-path>">` resolves through the handler
// registered after app.whenReady. Must be declared as privileged BEFORE the
// app is ready, otherwise Chromium treats it as opaque and blocks subresources.
protocol.registerSchemesAsPrivileged([
  {
    scheme: "tc-attachment",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      bypassCSP: true,
    },
  },
  // Artifacts' pages, each its own origin, in a sandbox of their own
  // (electron/artifact-sandbox.ts). No bypassCSP: their CSP holds.
  ARTIFACT_SCHEME_PRIVILEGES,
  // Living Paper main-process snapshots (electron/paper-protocol.ts).
  PAPER_SCHEME_PRIVILEGES,
]);
const skipLock = isDev || !!process.env.FEYNEST_SKIP_LOCK;
const gotLock = skipLock || app.requestSingleInstanceLock();
if (!gotLock) {
  console.error(
    "[Feynest] Another instance is already running. Quitting.\n" +
      "  Kill the old process first: pkill -f Electron",
  );
  app.quit();
}

const PORT_FILE = path.join(FEYNEST_DIR, "port");
/** Generated shell startup files; see electron/shell-integration.ts. */
const SHELL_INTEGRATION_DIR = path.join(FEYNEST_DIR, "shell-integration");

function perfLog(label: string, details: Record<string, unknown>) {
  if (!isDev) return;
  console.log(`[Perf] ${label}`, details);
}

function writePortFile(port: number, authToken: string) {
  fs.mkdirSync(path.dirname(PORT_FILE), { recursive: true });
  const tempPath = `${PORT_FILE}.tmp`;
  fs.writeFileSync(tempPath, `${port}\n${process.pid}\n${authToken}`, {
    encoding: "utf-8",
    mode: 0o600,
  });
  fs.renameSync(tempPath, PORT_FILE);
}

function cleanupPortFile() {
  try {
    fs.unlinkSync(PORT_FILE);
  } catch {}
}

function emitSessionHistoryChanged(payload: SessionHistoryChangedEvent) {
  const projectDirs = payload.projectDirs
    .map((dir) => dir.trim())
    .filter(Boolean);
  if (projectDirs.length === 0) {
    return;
  }

  sendToWindow(mainWindow, "session-history:changed", {
    ...payload,
    projectDirs,
  });
}

let mainWindow: BrowserWindow | null = null;
const mainWindowOpenTracker = new MainWindowOpenTracker({
  onChange: (open) => {
    if (!open) {
      attention.windowGone();
    }
    chatEngine.onWindowOpenChanged(open);
    syncDisposableTrayStatus();
    void mobileService?.notifyWindowStateChanged(open);
  },
});
function isMainWindowOpen(): boolean {
  return mainWindowOpenTracker.isOpen();
}
/**
 * Terminals outlive the window (T-22): closing it, reopening it from the
 * Dock, a reload and a crashed page all keep the agents running, and the
 * new page reattaches to them (`terminal:attach`). Each page load is one
 * generation; a terminal no page of the current generation has started or
 * reattached belongs to a tile that's gone, and is stopped after a while.
 */
let rendererGeneration = 0;
/** Agents are started (and restarted) only by the app starting, never by a window. */
let agentsStartedOnce = false;
/** The API server listens once for the app's life, not once per window load. */
let apiServerStarted: Promise<number> | null = null;
let orphanSweepTimer: ReturnType<typeof setTimeout> | null = null;
const rendererReloads = createReloadLimiter({ max: 3, windowMs: 60_000 });
const terminalToolPacks = new Map<string, ToolPackId>();
const workerDaemonPrefPath = path.join(FEYNEST_DIR, "worker-daemon-pref.json");
const workerDaemonHelperPath = resolveWorkerDaemonHelperPath({
  isPackaged: app.isPackaged,
  resourcesPath: process.resourcesPath,
  distElectronDir: __dirname,
});
const workerDaemonScriptPath = path.join(__dirname, "worker-daemon.cjs");
const workerDaemonAvailable = Boolean(
  workerDaemonHelperPath || ((!app.isPackaged || process.platform !== "darwin") && fs.existsSync(workerDaemonScriptPath)),
);
const workerDaemonEnv = workerDaemonEnvOverride();
let workerDaemonActive = workerDaemonEnabled(process.env, {
  prefPath: workerDaemonPrefPath,
  available: workerDaemonAvailable,
});
/** Null only when the daemon is unavailable or hard-disabled via FEYNEST_WORKER_DAEMON=0. */
const workerDaemonClient =
  workerDaemonAvailable && workerDaemonEnv !== "off"
    ? new WorkerDaemonClient({
        socketPath: path.join(FEYNEST_DIR, "worker-daemon.sock"),
        metaPath: path.join(FEYNEST_DIR, "worker-daemon.json"),
        helperBinaryPath: workerDaemonHelperPath,
        daemonScriptPath: workerDaemonScriptPath,
        isPackaged: app.isPackaged,
        log: (line) => dbg(line),
      })
    : null;
// Workers that outlive the app keep the credentials they were started with.
if (workerDaemonClient) terminalCredentials.usePersistedSecret(path.join(FEYNEST_DIR, "terminal-credentials.key"));
const ptyManager = new PtyManager(workerDaemonClient ? { daemon: workerDaemonClient } : {});
const featherweightStartupFlags = readFeatherweightFlagsFromDisk({ feynestDir: FEYNEST_DIR }).flags;
ptyManager.setDaemonUserTerminalsEnabled(
  workerDaemonActive && featherweightStartupFlags.daemonUserTerminals,
);
/** Settled once workers that outlived the last launch have been found. Tiles wait for it, or they'd start a second one. */
let survivorsFound: Promise<void> = Promise.resolve();
/** What became of each delegation's worker at this start: `<subscriber>|<target>`. */
const survivedRestart = new Set<string>();
const restartReported = new Set<string>();
const outputBatcher = new OutputBatcher((ptyId, data) => {
  sendToWindow(mainWindow, "terminal:output", ptyId, data);
});
const projectScanner = new ProjectScanner();
const statePersistence = new StatePersistence();
const workdeskRegistry = new WorkdeskRegistry({
  loadSnapshot: () => statePersistence.load(),
});
const delegationStore = new DelegationStore({
  file: path.join(FEYNEST_DIR, "delegations.json"),
  onChange: () => {
    sendToWindow(mainWindow, "delegations:changed", null);
  },
  onGuardrailTrip: (trip) => {
    delegationLifecycle.guardrailTripped(trip);
    const rec = delegationStore.get(trip.delegationId);
    wakeOutbox.enqueue({
      key: `guardrail:${trip.attemptId}`,
      subscriberId: trip.subscriberId,
      workdesk: rec?.workdeskId ?? "",
      source: "watch",
      targetId: trip.targetId,
      text: `Guardrail tripped for ${trip.targetTitle} (${trip.targetId}): ${trip.reason} It was stopped.`,
      group: "watch",
      meta: { kind: "guardrail", targetTitle: trip.targetTitle, delegationId: trip.delegationId, attemptId: trip.attemptId },
    });
  },
  log: (line) => dbg(line),
});
const delegationLifecycle: DelegationLifecycle = new DelegationLifecycle({
  store: delegationStore,
  activityOf: (id) => agentActivity.activity(id),
  refresh: (id) => agentActivity.refresh(id),
  interrupt: (id) => {
    if (chatEngine.isRunning(id)) {
      chatEngine.interrupt(id);
      return;
    }
    const ptyId = ptyManager.findByTerminal(id);
    // Escape is how each of these CLIs stops a turn from its keyboard. A sleeping one has none, and writing would wake it.
    if (ptyId !== undefined && !ptyManager.isAsleep(ptyId)) ptyManager.write(ptyId, "\x1b");
  },
  terminate: (id) => {
    if (chatEngine.isRunning(id)) {
      chatEngine.stop(id);
      return;
    }
    const ptyId = ptyManager.findByTerminal(id);
    if (ptyId === undefined || ptyManager.isAsleep(ptyId)) return;
    void ptyManager.destroy(ptyId).catch((error) => dbg(`[delegations] couldn't end ${id}: ${error instanceof Error ? error.message : String(error)}`));
  },
  log: (line) => dbg(line),
});
const guardrailTimer = setInterval(() => {
  delegationStore.checkGuardrails();
}, 30_000);
guardrailTimer.unref?.();
/** Files shown as tiles: only inside a workdesk's folders, as last saved. */
const fsThumbnails = new FsThumbnails(() => statePersistence.workdeskFolders(), nativeImage);
const fileTiles = new FileTiles(() => statePersistence.workdeskFolders());
// Artifacts (docs/architecture/artifacts.md): which each workdesk has, kept
// current by watching their folders; the sandbox serves them after ready.
const artifactService = new ArtifactService({
  feynestDir: FEYNEST_DIR,
  workdeskIds: () => statePersistence.workdeskIds(),
  places: (workdeskId) => statePersistence.workdeskPlaces(workdeskId),
  onChanged: (change) => sendToWindow(mainWindow, "artifacts:changed", change),
});
statePersistence.onPlacesChanged = () => artifactService.syncWatches();
const artifactViewersDir = path.join(__dirname, "artifact-viewers");
const artifactKitDir = path.join(__dirname, "artifact-kit");
let artifactSandboxSession: Electron.Session | null = null;
let artifactSandboxes: ArtifactSandboxRegistry | null = null;
let surfaceLifecycle: SurfaceLifecycleController | null = null;
const artifactThumbnail = async (key: string): Promise<boolean> => {
  const found = artifactService.lookup(key);
  if (!found || !artifactSandboxSession) return false;
  const ok = await captureThumbnail(artifactSandboxSession, key, found.dir, found.manifest);
  if (ok) await artifactService.touched(key);
  return ok;
};
// Thumbnails come one at a time, and a burst of saves to one artifact makes one.
const thumbnailsDue = new Map<string, ReturnType<typeof setTimeout>>();
const artifactThumbnailSoon = (key: string): Promise<boolean> => {
  clearTimeout(thumbnailsDue.get(key));
  thumbnailsDue.set(key, setTimeout(() => {
    thumbnailsDue.delete(key);
    void artifactThumbnail(key).catch((err) => console.warn("[artifacts] thumbnail failed:", err));
  }, 800));
  return Promise.resolve(true);
};
const artifactTools = new ArtifactTools({
  service: artifactService,
  workdeskFolders: () => statePersistence.workdeskFolders(),
  capture: async (key, opts) => {
    const found = artifactService.lookup(key);
    if (!found || !artifactSandboxSession) throw Object.assign(new Error("Artifacts aren't ready yet"), { status: 503 });
    return captureArtifact(artifactSandboxSession, key, found.manifest, opts);
  },
  check: async (key, opts) => {
    const found = artifactService.lookup(key);
    if (!found || !artifactSandboxSession) throw Object.assign(new Error("Artifacts aren't ready yet"), { status: 503 });
    return checkArtifact(artifactSandboxSession, key, found.dir, found.manifest, opts);
  },
  thumbnail: artifactThumbnailSoon,
});
const snapshotHistory = new SnapshotHistory();
const gitWatcher = new GitFileWatcher();
const fileTreeWatcher = new FileTreeWatcher(
  HIDDEN_DIRS,
  (dirPath) => sendToWindow(mainWindow, "fs:dir-changed", dirPath),
  (failures) => sendToWindow(mainWindow, "fs:watch-failed", failures),
);
const sessionWatcher = new SessionWatcher();
// Worker state changes a manager can wait on (T3.5); see node-events.ts.
const nodeEvents = new NodeEventLog();
// Which agent each terminal runs, and which an agent started, for the record.
const recordNodes = new RecordNodes();
// Which terminals read web content, and when, for journal writes (SHR-63).
const webReads = new WebReadTracker();
// System notifications when an agent or a task needs the person, and the
// dock badge (T16); see attention-notifier.ts. Shown notifications are
// held here so a click still reaches its handler.
const approvalLedger = new DurableApprovalLedger({
  filePath: path.join(FEYNEST_DIR, "approval-ledger.json"),
  log: (line) => dbg(line),
});
const pipePointers = pipeChatPointerStore(
  path.join(FEYNEST_DIR, "pipe-chat-pointers.json"),
  (line) => dbg(line),
);
const disposableTray = new DisposableWindowTrayController({
  enabled: resolveDisposableWindowFlag({ env: process.env, config: featherweightStartupFlags }),
  createTray: createElectronTrayFactory({
    Tray,
    Menu,
    nativeImage,
  }),
  onShowWindow: (target) => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      createWindow();
      return;
    }
    if (target) {
      openAttentionTarget(target);
      return;
    }
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    if (process.platform === "darwin") app.focus({ steal: true });
    mainWindow.focus();
  },
  onWindowDisposed: () => {
    mobileSnapshotCache.refreshFromState(statePersistence.load());
    mainWindow = null;
    mainWindowOpenTracker.onWindowClosed();
  },
  onQuitKeepAgents: () => app.quit(),
  onQuitStopAllAgents: () => app.quit(),
  log: (line) => dbg(line),
});
function syncDisposableTrayStatus(): void {
  const mobileSt = mobileService?.status();
  disposableTray.updateStatus({
    pendingApprovals: chatEngine.openAsks().length,
    activeAgents: ptyManager.runningIds().length,
    windowOpen: isMainWindowOpen(),
    ...(mobileSt?.enabled
      ? {
          relayState: mobileSt.relay,
          phoneConnected: mobileSt.devices.some((d) => d.kind === "phone" && d.online === true),
        }
      : { relayState: "off", phoneConnected: false }),
  });
}
const shownNotifications = new Map<string, Notification>();
let isWatchedByActiveManager: ((terminalId: string) => boolean) | null = null;
const attention = new AttentionNotifier({
  isFocused: () => !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused(),
  isWindowOpen: isMainWindowOpen,
  onOpenWindow: (target) => disposableTray.openWindowForTarget(target),
  harnessOf: (terminalId) => recordNodes.harnessOf(`terminal:${terminalId}`),
  startedByAgent: (terminalId) => recordNodes.startedByAgent(terminalId),
  isWatchedByActiveManager: (terminalId) => isWatchedByActiveManager?.(terminalId) === true,
  requestText: (notice) => sendToWindow(mainWindow, "attention:notice", notice),
  show: ({ id, title, body, target, onClick }) => {
    if (!Notification.isSupported()) return;
    const notification = new Notification({ title, body });
    const release = () => shownNotifications.delete(id);
    notification.on("click", () => {
      release();
      if (onClick) onClick();
      else openAttentionTarget(target);
    });
    notification.on("close", release);
    shownNotifications.set(id, notification);
    // Keep only the latest few; older ones still sit in Notification Center.
    for (const key of shownNotifications.keys()) {
      if (shownNotifications.size <= 20) break;
      shownNotifications.delete(key);
    }
    notification.show();
  },
  setBadge: (count) => {
    if (process.platform === "darwin") app.dock?.setBadge(count > 0 ? String(count) : "");
    else app.setBadgeCount(count);
  },
});
/** Brings Feynest forward on what a notification was about. */
function openAttentionTarget(target: AttentionTarget): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  if (process.platform === "darwin") app.focus({ steal: true });
  mainWindow.focus();
  sendToWindow(mainWindow, "attention:open", target);
}
// Where text pasted into an agent terminal came from (SHR-62). Without a key
// nothing could be fingerprinted, so handoffs go unrecorded, and say so.
let handoffKey: Buffer | null = null;
try {
  handoffKey = loadHandoffKey(FEYNEST_DIR);
} catch (error) {
  console.warn("[Handoff] no fingerprint key; handoffs won't be recorded:", error);
}
const handoffs = handoffKey ? new HandoffTracker(handoffKey) : null;
/** The clipboard's text, read only at a checkpoint, a copy or a paste. */
function clipboardText(): string | null {
  try {
    return clipboard.readText() || null;
  } catch {
    return null;
  }
}
/** The handoffs a prompt contains, as the prompt entry's input_refs. */
function promptHandoffRefs(terminalId: string, text: string | null): CaptureReference[] {
  return (handoffs?.promptRefs(`terminal:${terminalId}`, text) ?? []).map((id) => ({
    ref: `event:${id}`,
    kind: "event" as const,
    label: "handoff",
  }));
}
/** Set once the API server exists: a terminal's turn state changed, so a
 * message waiting for it may go now (electron/wire-mailbox.ts). */
let pokeTasks: ((terminalId: string, snapshot: import("./task-runner").SnapshotView) => void) | null = null;
let pokeWireMailbox: ((terminalId: string, snapshot: { turn_state?: string; derived_status?: string }) => void) | null = null;
let pokeWatches: ((terminalId: string, changes: ReadonlyArray<{ kind: import("./node-events").NodeEventKind; detail?: string }>) => void) | null = null;
let pokeWakeSubscriber: ((terminalId: string) => void) | null = null;
let onChatUserTurn: ((terminalId: string) => void) | null = null;
let onChatInterrupt: ((terminalId: string) => void) | null = null;
/** Chat composers that currently have unsent user text (T-108 Phase 2). */
const chatDrafts = new Set<string>();
/** Unique id for this app launch; persisted watches from prior launches report "interrupted". */
const FEYNEST_LAUNCH_ID = randomUUID().slice(0, 12);
let pokeNotch: ((urgent?: boolean) => void) | null = null;

// A checkpoint of the folder at each agent turn's start and end, so the
// turn can be undone (T10).
const checkpointStore = new CheckpointStore();
const turnCheckpoints = new TurnCheckpoints(checkpointStore, {
  onChanged: (terminalId) => {
    sendToWindow(mainWindow, "turns:changed", { terminalId });
    recheckProof();
  },
});
/** What a folder holds, as git's hash of it: what a task's proof is held to. */
const folderTree = async (dir: string, commit?: string) => {
  const found = await checkpointStore.treeOf(dir, commit);
  return "tree" in found ? found : null;
};
let proofTimer: ReturnType<typeof setTimeout> | null = null;
/** Files may have moved on since a finished task was checked: what waits for the person says so. */
function recheckProof(): void {
  proofTimer ??= setTimeout(() => {
    proofTimer = null;
    void (async () => {
      for (const task of taskStore.all()) {
        if (!task.closed && task.requests.some((r) => r.kind === "check")) await taskRunner.checkProofFresh(task.workdesk, task.id);
      }
    })().catch((error) => console.warn("[tasks] couldn't recheck proof", error));
  }, 2_000);
}

const turnStore = new TurnStore(path.join(FEYNEST_DIR, "turns.json"), (line) => dbg(line));
const telemetryService = new TelemetryService({
  turnStore,
  // An agent's own web tools (WebFetch, web_search, a browser MCP server).
  onToolUse: (terminalId, tool, at) => {
    webReads.noteToolUse(terminalId, tool, at);
    turnCheckpoints.toolUsed(terminalId);
  },
  // Claude's title for its session can name the task its first prompt opened.
  onSessionTitle: (terminalId, title) => runTracker.agentTitle(`terminal:${terminalId}`, title),
  // Which agent session each terminal runs: the join to its transcript.
  onSessionLinked: (terminalId, link) => {
    launchLedger.attachSessionId(terminalId, link.sessionId);
    captureService.record(
      { kind: "session", node: `terminal:${terminalId}`, session_id: link.sessionId, provider: link.provider },
      captureCanvasId,
      new Date(),
      { method: "main", sessionId: link.sessionId },
    );
  },
  // OpenCode has no prompt hook; its prompts are read from its database.
  onUserPrompt: (terminalId, { text, sessionId }) => {
    const source = typedPromptSource(terminalId, text);
    notePromptForAttention(terminalId, source, text);
    if (!source) return;
    const inputRefs = promptHandoffRefs(terminalId, text);
    captureService.record(
      {
        kind: "prompt",
        actor: `terminal:${terminalId}`,
        session: sessionId,
        text,
        ...(source === "user" ? {} : { source }),
      },
      captureCanvasId,
      new Date(),
      { method: "session", sessionId, ...(inputRefs.length && source === "user" ? { inputRefs } : {}) },
    );
  },
  onSnapshotChanged: (terminalId, snapshot) => {
    pokeWireMailbox?.(terminalId, snapshot);
    pokeTasks?.(terminalId, snapshot);
    const changes = nodeEvents.observeSnapshot(terminalId, snapshot);
    activityPublisher.touch(terminalId);
    pokeWatches?.(terminalId, changes);
    pokeWakeSubscriber?.(terminalId);
    attention.observeTerminal(terminalId, snapshot, changes);
    const urgentChange = changes.some((c) => c.kind === "waiting_for_human" || c.kind === "errored" || c.kind === "turn_completed");
    pokeNotch?.(urgentChange);
    for (const change of changes) {
      if (change.kind === "turn_started") turnCheckpoints.turnStarted(terminalId, snapshot.worktree_path);
      else if (change.kind === "turn_completed" || change.kind === "errored") void turnCheckpoints.turnEnded(terminalId);
    }
    for (const entry of recordNodes.workerStateEntries(terminalId, changes)) {
      captureService.record(entry, captureCanvasId, new Date(), { method: "main" });
    }
    sendToWindow(mainWindow, "telemetry:snapshot-changed", {
      terminalId,
      snapshot,
    });
    // A managed session can change without a history-file write (OpenCode,
    // process exit, session attachment). Keep that list fresh independently.
    publishSessionList();
  },
});
const agentService = new AgentService();
const sessionScanner = new SessionScanner();
const sessionListPublisher = new SessionListPublisher((sessions) => {
  sendToWindow(mainWindow, "sessions:list-changed", sessions);
});
function publishSessionList(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  sessionListPublisher.publish(telemetryService.getManagedSessions(), sessionScanner.getSessions());
}
const renderDiagnostics = createRenderDiagnosticsLogger(
  app.getPath("userData"),
);
const workspaceSavePaths = new WorkspaceSavePathRegistry((filePath) =>
  path.resolve(filePath),
);
let throttlingCoordinator: RenderThrottlingCoordinator | null = null;
let hookSocketPath: string | null = null;
/**
 * Read-only output tiles (T-3): chat+job → its tile. The persisted scene
 * carries jobSource, so a restored tile never opens a shell.
 */
const jobTileOf = new Map<string, string>();
let jobTileSeq = 0;
// The open run (T4.1): its id goes on every entry as task_id.
/**
 * Main-process encrypted vault for Model Connections and Named Harness Profiles
 * (Phase 2 / T-98). Uses Electron safeStorage lazily so it is safe before ready.
 */
const harnessProfileStore = new HarnessProfileStore(
  path.join(FEYNEST_DIR, "harness-profiles.json"),
  {
    isAvailable: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plaintext) => safeStorage.encryptString(plaintext).toString("base64"),
    decrypt: (base64) => safeStorage.decryptString(Buffer.from(base64, "base64")),
  },
);
const agentApiKeyStore = new AgentApiKeyStore({
  filePath: path.join(FEYNEST_DIR, "agent-api-key.enc"),
  crypto: {
    isAvailable: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plaintext) => safeStorage.encryptString(plaintext),
    decrypt: (ciphertext) => safeStorage.decryptString(ciphertext),
  },
});
const browserLoginStore = new FeynestLoginStore({
  baseDir: FEYNEST_DIR,
  cipher: {
    isAvailable: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plaintext) => safeStorage.encryptString(plaintext).toString("base64"),
    decrypt: (base64) => safeStorage.decryptString(Buffer.from(base64, "base64")),
  },
});
const pendingSaveOffers = new PendingSaveOfferStore();
const modelDiscoveryService = new ModelDiscoveryService();

/**
 * Centralized QuotaHub & Multi-Account Sign-in Registry (T-105).
 * Owns `${FEYNEST_DIR}/accounts.json`, isolated account directories,
 * and centralized TTL/backoff quota polling shared by Renderer and Notch Island.
 */
const quotaHub = new QuotaHub();
/** Live PTY terminalId -> bound concrete accountId (T-105) for removal safety & wake consistency. */
const terminalBoundAccounts = new Map<string, string>();

const accountRegistry = new AccountRegistry({
  feynestDir: FEYNEST_DIR,
  quotaHub,
  getCliOptions: async () => ({
    baseEnv: await getLoginShellEnv(),
    homeDir: os.homedir(),
  }),
  getActiveSessionCounts: () => {
    const counts = chatEngine.activeAccountCounts();
    for (const [tid, acctId] of terminalBoundAccounts) {
      if (ptyManager.findByTerminal(tid) !== undefined && !chatEngine.accountOf(tid)) {
        counts.set(acctId, (counts.get(acctId) ?? 0) + 1);
      }
    }
    return counts;
  },
  provisionHooks: (harness, configDir) => {
    if (!isParallelAccountHarnessId(harness)) return;
    provisionIsolatedAccountHooks({
      harness,
      configDir,
      sourceDir: getSkillSourceDir(),
      appVersion: app.getVersion(),
    });
  },
  moveToTrash: async (dirPath) => {
    await shell.trashItem(dirPath);
  },
});

// One-time startup migration: convert legacy HarnessProfile.homeDir into first-class Sign-ins.
const legacyProfileNotices = harnessProfileStore.migrateLegacyHomeDirs((legacy) =>
  accountRegistry.registerLegacyProfileHome(legacy),
);
accountRegistry.addMigrationNotices(legacyProfileNotices);

// Wire AccountHomes + LaunchLedger into UsageCollector and SessionScanner so all account dirs
// are scanned and every session maps cleanly to its subscription account or API connection.
const launchLedger = new LaunchLedger({ feynestDir: FEYNEST_DIR });

// Step B: Per-folder settings, universal repo config reader, and trust hashes.
const folderConfigStore = new FolderConfigStore({
  filePath: path.join(FEYNEST_DIR, "folder-settings.json"),
});

setAccountUsageDirsResolver(() => ({
  claude: accountRegistry.dirsFor("claude").map((d) => d.dir),
  codex: accountRegistry.dirsFor("codex").map((d) => d.dir),
}));

setAccountAttributionResolver(({ harness, filePath, sessionId }) => {
  // 1. Launch Ledger join on sessionId (solves proxy/API-key attribution: Claude via OpenRouter -> API connection!)
  const ledgerEntry = launchLedger.lookupBySessionId(sessionId);
  if (ledgerEntry) {
    if (ledgerEntry.connectionId) {
      const conn = harnessProfileStore
        .snapshot()
        .connections.find((c) => c.id === ledgerEntry.connectionId);
      return {
        accountId: `connection:${ledgerEntry.connectionId}`,
        label: conn?.name ?? "API Connection",
        harness: ledgerEntry.harness || harness,
        kind: "api_connection",
      };
    }
    if (ledgerEntry.accountId) {
      const acct = accountRegistry.getAccount(ledgerEntry.accountId);
      if (acct) {
        return {
          accountId: acct.id,
          label: acct.label,
          harness: acct.harness,
          kind: "subscription",
          email: acct.email,
          orgName: acct.orgName,
          planTier: acct.planTier,
        };
      }
    }
  }

  // 2. Directory -> AccountHomes longest-prefix match (handles sessions created outside Feynest)
  if ((harness === "claude" || harness === "codex") && filePath) {
    const normFile = path.normalize(filePath);
    let bestDirLen = -1;
    let matchedAccountId: string | null = null;
    for (const entry of accountRegistry.dirsFor(harness)) {
      const normDir = path.normalize(entry.dir);
      const prefix = normDir.endsWith(path.sep) ? normDir : normDir + path.sep;
      if ((normFile === normDir || normFile.startsWith(prefix)) && normDir.length > bestDirLen) {
        bestDirLen = normDir.length;
        matchedAccountId = entry.accountId;
      }
    }
    if (matchedAccountId) {
      const acct = accountRegistry.getAccount(matchedAccountId);
      if (acct) {
        return {
          accountId: acct.id,
          label: acct.label,
          harness: acct.harness,
          kind: "subscription",
          email: acct.email,
          orgName: acct.orgName,
          planTier: acct.planTier,
        };
      }
    }
  }

  // 3. Read-only harnesses & unattributed fallback (never guess!)
  if (harness === "antigravity") {
    return { accountId: "system:antigravity", label: "Antigravity", harness: "antigravity", kind: "subscription" };
  }
  if (harness === "opencode") {
    return { accountId: "system:opencode", label: "OpenCode", harness: "opencode", kind: "subscription" };
  }
  return {
    accountId: "unattributed",
    label: "Unattributed",
    harness: harness || "other",
    kind: "unattributed",
  };
});

sessionScanner.setClaudeProjectsDirsResolver(() =>
  accountRegistry.dirsFor("claude").map((d) => path.join(d.dir, "projects")),
);

function getExtraSessionRoots(): string[] {
  const roots: string[] = [];
  for (const entry of accountRegistry.dirsFor("claude")) {
    if (!entry.isSystemDefault) roots.push(path.join(entry.dir, "projects"));
  }
  for (const entry of accountRegistry.dirsFor("codex")) {
    if (!entry.isSystemDefault) {
      roots.push(path.join(entry.dir, "sessions"));
      roots.push(path.join(entry.dir, "archived_sessions"));
    }
  }
  return roots;
}

/**
 * Official ACP Registry client & Custom CLI / Custom ACP agent store (Phase 3 / T-99).
 */
const acpRegistryClient = new AcpRegistryClient(
  path.join(FEYNEST_DIR, "acp-registry-cache.json"),
);
const customAgentStore = new CustomAgentStore(
  path.join(FEYNEST_DIR, "custom-agents.json"),
  path.join(FEYNEST_DIR, "acp-agents"),
);
const mobileSnapshotCache = new MobileSnapshotCache({
  loadPersistedState: () => statePersistence.load(),
  customAgentSupportsChat: (customAgentId) =>
    customAgentStore.get(customAgentId)?.protocol === "acp",
});
let cachedRunners: { npx: boolean; uvx: boolean } | null = null;
async function getRunnerAvailability(force = false): Promise<{ npx: boolean; uvx: boolean }> {
  if (!force && cachedRunners) return cachedRunners;
  const loginEnv = await getLoginShellEnv();
  cachedRunners = await detectRunnerAvailability(loginEnv);
  return cachedRunners;
}

/**
 * Fetches quota for the active Antigravity sign-in through the centralized
 * QuotaHub (5-min TTL + in-flight deduplication + backoff), preventing
 * per-chat `agy usage --json` storms from rewriting agy's shared MCP cache.
 */
async function fetchActiveAntigravityQuotaViaHub(): Promise<import("../src/types").AntigravityQuotaFetchResult> {
  const activeAgy = accountRegistry.getAccount(accountRegistry.getDefaultAccountId("antigravity"));
  const result = activeAgy
    ? await quotaHub.getQuota({
        accountId: activeAgy.id,
        harness: "antigravity",
        isSystemDefault: activeAgy.isSystemDefault,
        useLiveHome: true,
      })
    : { ok: false, rateLimited: false as const };
  if (result.ok && result.data?.groups && result.data.groups.length > 0) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      sendToWindow(mainWindow, "accounts:changed", accountRegistry.snapshot());
    }
    return {
      ok: true,
      groups: result.data.groups.map((g) => ({
        name: g.name,
        quota: {
          fiveHour: g.fiveHour,
          sevenDay: g.sevenDay,
          fetchedAt: result.data!.fetchedAt,
        },
      })),
    };
  }
  return { ok: false, rateLimited: result.rateLimited };
}

/** What every agent is doing, in its terminal or its chat (electron/agent-activity.ts). */
const agentActivity = new AgentActivityTracker({
  telemetry: telemetryService,
  chat: {
    running: (terminalId) => chatEngine.isRunning(terminalId),
    jobs: (terminalId) => chatEngine.jobs(terminalId),
  },
  log: (line) => dbg(line),
});

/** What every agent is doing, for every reader in the app (shared/agent-activity.ts). */
const activityPublisher: ActivityPublisher = new ActivityPublisher({
  agents: () => telemetryService.agentTerminalIds(),
  activityOf: (terminalId) => (telemetryService.isAgentTerminal(terminalId) ? agentActivity.activity(terminalId) : null),
  factsOf: (terminalId) => {
    const saved = statePersistence.savedAgent(terminalId);
    const snapshot = telemetryService.getTerminalSnapshot(terminalId);
    return {
      workdeskId: saved?.workdeskId ?? null,
      confidence: watchConfidenceFor(saved?.type ?? snapshot?.provider, chatEngine.isRunning(terminalId)),
      ...(snapshot?.foreground_tool ? { tool: snapshot.foreground_tool } : {}),
    };
  },
  send: (delta) => { sendToWindow(mainWindow, "activity:delta", delta); mobileService?.activityChanged(); },
  log: (line) => dbg(line),
});

/** Feynest on the phone (electron/mobile-bridge): made once the app is ready, off until turned on in Settings. */
let mobileService: MobileService | null = null;
let desktopAnalytics: DesktopAnalyticsService | null = null;
function getDesktopAnalytics(): DesktopAnalyticsService {
  if (!desktopAnalytics) {
    desktopAnalytics = new DesktopAnalyticsService({
      userDataDir: app.getPath("userData"),
      appVersion: app.getVersion(),
      isPackaged: app.isPackaged,
    });
  }
  return desktopAnalytics;
}
/** The optional Feynest account (electron/pro-client): made once the app is ready. */
let proService: ProService | null = null;
/** In-app GitHub bug reporter (electron/bug-reports): made once the app is ready. */
let bugReportService: BugReportService | null = null;

function readCachedRelayQuotas(): UsageRelayQuotaProviderV1[] {
  const out: UsageRelayQuotaProviderV1[] = [];
  for (const harness of ["claude", "codex", "antigravity"] as const) {
    const acct = accountRegistry.getAccount(accountRegistry.getDefaultAccountId(harness));
    if (!acct) continue;
    const cached = quotaHub.getCached(acct.id);
    const converted = toRelayQuotaProvider(harness, cached, acct.label);
    if (converted) out.push(converted);
  }
  return out;
}

/** Every signed-in account with its limits, plus what Feynest reads or calls without one. From memory only. */
function readRelayAccounts(): LocalUsageAccounts {
  const snapshot = accountRegistry.snapshot();
  return {
    accounts: snapshot.accounts.map(toRelayAccount),
    readOnlyHarnesses: snapshot.readOnlySummaries.map(toRelayReadOnlyHarness),
    apiConnections: harnessProfileStore.snapshot().connections.map(toRelayApiConnection),
  };
}

/** Late enough to stay out of the way of the window, terminals and chats coming back. */
const USAGE_PREWARM_DELAY_MS = 12_000;
const RELAY_ACCOUNTS_REFRESH_MS = 5 * 60_000;
let relayAccountsRefresh: { at: number; done: Promise<void> } | null = null;

/** What opening Usage on this Mac does, for a phone that opened it: at most every five minutes. */
function refreshRelayAccounts(): Promise<void> {
  if (relayAccountsRefresh && Date.now() - relayAccountsRefresh.at < RELAY_ACCOUNTS_REFRESH_MS) return relayAccountsRefresh.done;
  const done = accountRegistry.refreshAll().then((snapshot) => {
    sendToWindow(mainWindow, "accounts:changed", snapshot);
  });
  relayAccountsRefresh = { at: Date.now(), done };
  return done;
}

const multiDeviceUsageAggregator = new MultiDeviceUsageAggregator({
  dataDir: FEYNEST_DIR,
  secrets: {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (text) => safeStorage.encryptString(text),
    decrypt: (data) => safeStorage.decryptString(data),
  },
  local: {
    identity: {
      hostId: () => mobileService?.macId ?? "local-mac",
      hostName: () => mobileService?.status().macName || defaultMacName(),
      channel: () => (!app.isPackaged ? "dev" : undefined),
      kind: "laptop",
    },
    readQuotas: readCachedRelayQuotas,
    readAccounts: readRelayAccounts,
    readStreaks: async () => (await collectWorkdeskActivity({ tasks: taskStore.all(), feynestDir: FEYNEST_DIR })).streaks,
  },
});

const remoteHostsUsageAdapter = createRemoteHostsUsageAdapter({
  remoteHosts: () => mobileService?.remoteHosts() ?? [],
  remoteCommand: (hostId, cmd) =>
    mobileService ? mobileService.remoteCommand(hostId, cmd) : Promise.resolve({ ok: false, refusal: "unknown_host" }),
  onSnapshot: (_hostId, snapshot) => {
    multiDeviceUsageAggregator.ingestRemoteSnapshot(snapshot);
  },
});
multiDeviceUsageAggregator.registerAdapter(remoteHostsUsageAdapter);

/**
 * Managers in chat mode (T6.2): the agent runs in its structured protocol
 * under the manager terminal's id, with the same tools, hooks and
 * environment the terminal would give it.
 */
const cloudRegistry = new CloudRegistry(path.join(FEYNEST_DIR, "cloud-executions.json"));
cloudRegistry.onChange((terminalId, execution) => {
  if (execution) sendToWindow(mainWindow, "cloud:executionChanged", { terminalId, execution });
  mobileService?.onWorkdesksChanged();
  if (
    execution?.location.kind === "vendor_cloud" &&
    (execution.observation.remoteState === "finished" ||
      execution.observation.remoteState === "waiting_human" ||
      execution.observation.remoteState === "failed")
  ) {
    mobileService?.onAwaySummaryChanged();
  }
});
const agentCapabilitiesCache = new AgentCapabilitiesCache(path.join(FEYNEST_DIR, "agent-capabilities.json"));
agentCapabilitiesCache.onChange((snapshot) => {
  sendToWindow(mainWindow, "cloud:capabilitiesChanged", snapshot);
});
// Started from a terminal that has since closed, the app can't write its log
// there. That's no reason for an error dialog; any other error still is.
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") throw error;
  });
}

const chatEventBatcher = new ChatEventBatcher((items) => sendToWindow(mainWindow, "chat:events", items));

const cloudPtyBuffers = new Map<string, string>();
function observeCloudPtyOutput(terminalId: string, data: string): void {
  const execution = cloudRegistry.get(terminalId);
  if (execution?.location.kind !== "vendor_cloud") return;
  const provider = execution.location.provider;
  if (provider !== "claude" && provider !== "antigravity") return;
  const buffer = ((cloudPtyBuffers.get(terminalId) ?? "") + data).slice(-32_768);
  const lineEnd = buffer.lastIndexOf("\n");
  cloudPtyBuffers.set(terminalId, lineEnd < 0 ? buffer : buffer.slice(lineEnd + 1));

  if (provider === "antigravity") {
    // Interactive TUIs redraw without newlines, so inspect the incoming chunk and trailing buffer.
    const signal = parseAgyCloudOutput(data.length > 0 ? data : buffer);
    if (!signal.state) return;
    if (
      execution.observation.remoteState === signal.state &&
      execution.observation.reason === (signal.reason ?? execution.observation.reason)
    ) return;
    cloudRegistry.update(terminalId, {
      lifeV1: "live",
      observation: {
        remoteState: signal.state,
        attachment: "attached",
        certainty: "authoritative",
        lastConfirmedAt: Date.now(),
        ...(signal.reason ? { reason: signal.reason } : {}),
      },
    });
    return;
  }

  // Claude Cloud: parse URLs/session IDs/errors ONLY from completed lines so partial
  // chunks never capture a truncated session ID; check interactive consent prompts live.
  const lineParsed = lineEnd >= 0 ? parseClaudeCloudOutput(buffer.slice(0, lineEnd + 1)) : {};
  const liveParsed = parseClaudeCloudOutput(data);
  const parsed = {
    ...lineParsed,
    ...(liveParsed.needsConsent ? { needsConsent: true } : {}),
    ...(liveParsed.authExpired ? { authExpired: true } : {}),
  };
  const patch: CloudExecutionPatch = {};
  if (parsed.sessionId && parsed.sessionId !== execution.location.cloudSessionId) patch.cloudSessionId = parsed.sessionId;
  if (parsed.url && parsed.url !== execution.location.cloudUrl) patch.cloudUrl = parsed.url;
  if (parsed.authExpired && execution.observation.remoteState !== "waiting_human") {
    patch.observation = {
      remoteState: "waiting_human", certainty: "last_known", reason: "Claude authentication needs attention in the terminal.", lastConfirmedAt: Date.now(),
    };
  } else if (parsed.errorMessage && !execution.location.cloudSessionId && !patch.cloudSessionId) {
    if (execution.observation.remoteState !== "failed" || execution.observation.reason !== parsed.errorMessage) {
      patch.observation = {
        remoteState: "failed", certainty: "authoritative", reason: parsed.errorMessage, lastConfirmedAt: Date.now(),
      };
    }
  } else if ((patch.cloudSessionId || patch.cloudUrl) && !parsed.authExpired) {
    patch.observation = {
      remoteState: "unknown", certainty: "last_known", reason: "Session live on claude.ai. Queue follow-ups below or open on claude.ai.", lastConfirmedAt: Date.now(),
    };
  } else if (parsed.needsConsent && !execution.location.cloudSessionId && execution.observation.remoteState !== "waiting_human") {
    patch.observation = {
      remoteState: "waiting_human", certainty: "authoritative", reason: "Approve the prompt in the terminal to start Claude Cloud.", lastConfirmedAt: Date.now(),
    };
  }
  if (Object.keys(patch).length) cloudRegistry.update(terminalId, { ...patch, lifeV1: "live" });
}
function cloudPtyExited(terminalId: string): void {
  if (cloudPtyBuffers.has(terminalId)) observeCloudPtyOutput(terminalId, "\n");
  cloudPtyBuffers.delete(terminalId);
  const execution = cloudRegistry.get(terminalId);
  if (!execution || execution.location.kind !== "vendor_cloud") return;
  // Keep explicit failure reasons intact instead of replacing them with a generic exit message.
  if (execution.observation.remoteState === "failed") {
    cloudRegistry.update(terminalId, { observation: { attachment: "detached" } });
    return;
  }
  const reason =
    execution.location.provider === "claude" && execution.location.cloudSessionId
      ? "Session live on claude.ai. Queue follow-ups below or open on claude.ai."
      : "Local terminal exited. The remote session may still be running.";
  cloudRegistry.update(terminalId, { observation: {
    attachment: "detached", certainty: "last_known", remoteState: "unknown", reason,
  } });
}

const localChatChildren = new Map<string, Set<import("node:child_process").ChildProcessWithoutNullStreams>>();
const chatEngine = new ChatEngine({
  subagentTraceContext: (agent, sessionId, profileId, accountId): import("./manager-chat/subagent-traces").TraceContext => {
    if (agent === "antigravity") return { summariesDb: antigravitySummariesDbPath() };
    if (agent === "opencode") return { sessionFile: `${getOpenCodeDbPath()}#${sessionId}` };
    if (agent !== "claude" && agent !== "codex") return {};
    const profile = profileId ? harnessProfileStore.getProfile(profileId) : null;
    const boundId = accountId ?? profile?.accountId;
    const configDir = boundId ? accountRegistry.isolatedConfigDirForAccount(agent, boundId) : profile?.homeDir;
    return { sessionFile: findSessionFile(agent, sessionId, os.homedir(), configDir) ?? undefined };
  },
  cloudRegistry,
  capabilities: agentCapabilitiesCache,
  pipeChats: () => readFeatherweightFlagsFromDisk({ feynestDir: FEYNEST_DIR }).flags.pipeChats,
  workerDaemon: workerDaemonClient ?? undefined,
  pipePointers,
  approvalLedger,
  isWindowOpen: isMainWindowOpen,
  onPendingApproval: (info) => {
    if (!info.windowOpen) {
      attention.notifyPendingApproval({
        terminalId: info.terminalId,
        askId: info.askId,
        agent: info.agent,
        toolName: info.toolName,
      });
    }
    syncDisposableTrayStatus();
  },
  onAskSettled: (info) => {
    attention.clearPendingApproval(info.terminalId, info.remainingOpenCount);
    syncDisposableTrayStatus();
  },
  spawn: (command, args, options) => {
    const child = spawnChild(command, [...args], { ...options, stdio: "pipe" });
    const id = options.env?.FEYNEST_TERMINAL_ID;
    if (id) {
      const children = localChatChildren.get(id) ?? new Set(); children.add(child); localChatChildren.set(id, children);
      child.once("close", () => { children.delete(child); if (children.size === 0) localChatChildren.delete(id); });
    }
    return child;
  },
  jobState: chatJobStore(path.join(FEYNEST_DIR, "chat-jobs.json"), (line) => console.warn(line)),
  outbox: chatOutboxStore(path.join(FEYNEST_DIR, "chat-outbox.json"), (line) => console.warn(line)),
  reactions: chatReactionStore(path.join(FEYNEST_DIR, "chat-reactions.json"), (line) => console.warn(line)),
  fileExists: (file) => fs.existsSync(file),
  // A background job's output file, as its agent named it (T-3): only its end, only a plain file.
  readTail: async (path, bytes) => {
    try {
      const handle = await fs.promises.open(path, "r");
      try {
        const stat = await handle.stat();
        if (!stat.isFile()) return null;
        const length = Math.min(bytes, stat.size);
        const buffer = Buffer.alloc(length);
        await handle.read(buffer, 0, length, stat.size - length);
        return buffer.toString("utf8");
      } finally {
        await handle.close();
      }
    } catch {
      return null;
    }
  },
  prepare: async ({ terminalId, agent, cwd, profileId, customAgentId, accountId }) => {
    const loginEnv = await getLoginShellEnv();
    if (handoffService.sourceFrozen(terminalId)) throw new Error("Source is paused for handoff. Roll it back before restarting locally.");
    if (agent === "custom") {
      const resolvedCustom = customAgentStore.resolveChatLaunch(customAgentId);
      const serverPath = getFeynestBridgeCliPath();
      const acpMcpServers: AcpMcpServer[] = [];
      if (serverPath && fs.existsSync(serverPath)) {
        const connectorPath = findBridgeConnector(serverPath, loginEnv);
        const bridge = makeBridgeDescriptor({
          execPath: connectorPath ? process.execPath : resolveBridgeExecPath(process.execPath, loginEnv),
          serverPath,
          connectorPath,
          terminalId,
          portFile: PORT_FILE,
          terminalToken: terminalCredentials.tokenFor(terminalId),
        });
        acpMcpServers.push({
          name: FEYNEST_MCP_SERVER_NAME,
          command: bridge.command,
          args: bridge.args,
          env: Object.entries(bridge.env).map(([name, value]) => ({ name, value })),
        });
      }
      const spec = await buildLaunchSpec({
        cwd,
        shell: resolvedCustom.command,
        args: [],
        terminalId,
        terminalType: "custom",
        extraPathEntries: getTerminalExtraPathEntries(getCliDir(), "custom"),
        envOverrides: {
          ...resolvedCustom.env,
          ...(hookSocketPath ? { FEYNEST_SOCKET: hookSocketPath } : {}),
        },
      });
      return {
        command: spec.file,
        bridgeArgs: resolvedCustom.args,
        env: spec.env,
        extraRoots: statePersistence.workdeskFolders(),
        acpName: resolvedCustom.agent.name,
        acpMcpServers,
      };
    }
    const resolvedProfile = harnessProfileStore.resolveLaunch(profileId, {
      expectedHarnessId: agent,
      inheritedEnv: loginEnv,
      mode: "chat",
    });
    const profileEnv = resolvedProfile?.plan.env ?? {};
    // Resolve isolated sign-in env for Claude/Codex unless the profile overrides auth via an API Model Connection.
    // For system default, explicitly clear any inherited CLAUDE_CONFIG_DIR / CODEX_HOME so a Feynest-launched shell never leaks in.
    const accountEnvOverrides: Record<string, string | undefined> = {};
    if ((agent === "claude" || agent === "codex") && !resolvedProfile?.connection) {
      const resolvedAcct = accountRegistry.resolveLaunchAccount({
        harness: agent,
        explicitAccountId: accountId,
        profileAccountId: resolvedProfile?.profile.accountId,
      });
      if (resolvedAcct.isSystemDefault) {
        accountEnvOverrides[agent === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME"] = undefined;
      } else {
        Object.assign(accountEnvOverrides, resolvedAcct.env);
      }
    } else if (agent === "antigravity") {
      Object.assign(accountEnvOverrides, accountRegistry.antigravityLaunchEnv());
    }
    const mergedAgentEnv: Record<string, string | undefined> = { ...loginEnv, ...profileEnv };
    for (const [k, v] of Object.entries(accountEnvOverrides)) {
      if (v === undefined) delete mergedAgentEnv[k];
      else mergedAgentEnv[k] = v;
    }
    const execution = cloudRegistry.get(terminalId);
    if (execution?.location.kind === "vendor_cloud") {
      if (agent !== "codex" || execution.location.provider !== "codex") throw new Error("This cloud provider requires a PTY terminal");
      if (resolvedProfile?.connection) throw new Error("Cloud sessions require a vendor subscription sign-in");
      if (accountId) cloudRegistry.bindAccount(terminalId, accountId);
      const request = cloudRegistry.getLaunchRequest(terminalId)!;
      if (fs.realpathSync(cwd) !== fs.realpathSync(request.cwd)) throw new Error("Cloud folder does not match its registered target");
      const spec = await buildLaunchSpec({ cwd, shell: chatAgentCommand(agent), args: [], terminalType: agent,
        extraPathEntries: getTerminalExtraPathEntries(getCliDir(), agent), envOverrides: accountEnvOverrides });
      return { command: spec.file, bridgeArgs: [], env: spec.env };
    }
    const memoryBrief = await memoryBriefText(terminalId, agent, cwd);
    const plan = prepareBridgeLaunch({
      terminalType: agent,
      terminalId,
      serverPath: getFeynestBridgeCliPath(),
      portFile: PORT_FILE,
      terminalToken: terminalCredentials.tokenFor(terminalId),
      inheritedEnv: mergedAgentEnv,
      memoryBrief,
      // Antigravity Chat mode sends the memory brief via ACP `_meta.antigravity.systemPrompt.append`
      // on both session/new and session/load, so don't duplicate it in MCP server instructions.
      memoryDeliveredByProtocol: agent === "antigravity",
    });
    const spec = await buildLaunchSpec({
      cwd,
      shell: chatAgentCommand(agent),
      args: [],
      terminalId,
      terminalType: agent,
      extraPathEntries: getTerminalExtraPathEntries(getCliDir(), agent),
      envOverrides: {
        ...accountEnvOverrides,
        ...profileEnv,
        ...(plan?.env ?? {}),
        ...(hookSocketPath ? { FEYNEST_SOCKET: hookSocketPath } : {}),
      },
    });
    const bridgeArgs = resolvedProfile
      ? mergeProfileArgs(plan?.args ?? [], resolvedProfile.plan)
      : (plan?.args ?? []);
    return {
      command: spec.file,
      bridgeArgs,
      env: spec.env,
      extraRoots: statePersistence.workdeskFolders(),
      memoryBrief,
      ...(resolvedProfile?.plan.initialModel ? { initialModel: resolvedProfile.plan.initialModel } : {}),
    };
  },
  onEvent: (terminalId, event) => {
    // Bind session ID into LaunchLedger so usage attribution joins cleanly on sessionId (T-105 Phase 2).
    if (event.kind === "session" && event.sessionId) {
      launchLedger.attachSessionId(terminalId, event.sessionId);
    }
    // OpenCode has no prompt hook: what's typed to it is read from its
    // database, for the session it says it's on, as for its terminals.
    if (event.kind === "session" && chatEngine.agentOf(terminalId) === "opencode") {
      const sessionFile = resolveSessionFile(event.sessionId, "opencode", chatEngine.cwdOf(terminalId) ?? "");
      recordNodes.detected(terminalId, "opencode");
      telemetryService.attachSessionSource({ terminalId, provider: "opencode", sessionId: event.sessionId, confidence: "strong", sessionFile: sessionFile ?? undefined });
    }
    // Nor has agy (T-91): its status and title are read from its summaries database.
    if (event.kind === "session" && chatEngine.agentOf(terminalId) === "antigravity") {
      const sessionFile = resolveSessionFile(event.sessionId, "antigravity", chatEngine.cwdOf(terminalId) ?? "");
      recordNodes.detected(terminalId, "antigravity");
      telemetryService.attachSessionSource({ terminalId, provider: "antigravity", sessionId: event.sessionId, confidence: "strong", sessionFile: sessionFile ?? undefined });
    }
    // The others say it themselves: an answer asked over a wire is read from the session telemetry names.
    if (event.kind === "session" && event.sessionId && !cloudRegistry.get(terminalId)) {
      const provider = chatEngine.agentOf(terminalId);
      if ((provider === "claude" || provider === "codex") && telemetryService.getTerminalSnapshot(terminalId)?.session_id !== event.sessionId) {
        telemetryService.recordSessionAttached({ terminalId, provider, sessionId: event.sessionId, confidence: "strong" });
      }
    }
    if (event.kind === "rate_limit") {
      const chatAgent = chatEngine.agentOf(terminalId);
      const chatAccountId = chatEngine.accountOf(terminalId);
      if ((chatAgent === "claude" || chatAgent === "codex") && chatAccountId) {
        const prev = quotaHub.getCached(chatAccountId);
        let fiveHour = prev?.fiveHour ?? { utilization: 0, resetsAt: "" };
        let sevenDay = prev?.sevenDay ?? { utilization: 0, resetsAt: "" };
        const normPct = (pct?: number): number =>
          typeof pct === "number" && Number.isFinite(pct) ? Math.max(0, Math.min(1, pct / 100)) : 0;
        const applyWindow = (label: string | undefined, pct: number | undefined, resetsAt: string | undefined) => {
          if (typeof pct !== "number" || !Number.isFinite(pct)) return;
          const lower = (label ?? "").toLowerCase();
          if (lower.includes("7d") || lower.includes("seven") || lower.includes("week")) {
            sevenDay = { utilization: normPct(pct), resetsAt: resetsAt ?? sevenDay.resetsAt };
          } else {
            fiveHour = { utilization: normPct(pct), resetsAt: resetsAt ?? fiveHour.resetsAt };
          }
        };
        if (event.windows && event.windows.length > 0) {
          for (const w of event.windows) {
            applyWindow(w.label ?? w.window, w.usedPercent, w.resetsAt);
          }
        } else {
          applyWindow(event.window ?? "5h", event.usedPercent, event.resetsAt);
          if (event.secondary) {
            applyWindow(event.secondary.window ?? "7d", event.secondary.usedPercent, event.secondary.resetsAt);
          }
        }
        quotaHub.recordLiveQuota(chatAccountId, {
          fiveHour,
          sevenDay,
          fetchedAt: Date.now(),
          source: chatAgent === "codex" ? "app-server" : "stream",
          stale: false,
          rateLimited: event.status === "limited",
        });
        const maxUtil = Math.max(fiveHour.utilization, sevenDay.utilization);
        if (event.status === "limited" || maxUtil >= ACCOUNT_CRIT_THRESHOLD) {
          accountRegistry.recordQuotaThresholdEvent({
            type: "quota.rate_limited",
            accountId: chatAccountId,
            detail: `Hit usage limit (5h ${Math.round(fiveHour.utilization * 100)}% / 7d ${Math.round(sevenDay.utilization * 100)}%)`,
          });
        } else if (maxUtil >= ACCOUNT_WARN_THRESHOLD) {
          accountRegistry.recordQuotaThresholdEvent({
            type: "quota.warning",
            accountId: chatAccountId,
            detail: `Crossed ${Math.round(ACCOUNT_WARN_THRESHOLD * 100)}% quota threshold (5h ${Math.round(fiveHour.utilization * 100)}% / 7d ${Math.round(sevenDay.utilization * 100)}%)`,
          });
        }
      }
    }
    chatEventBatcher.push(terminalId, event);
    mobileService?.onChatEvent(terminalId, event);
    // A chat has no screen output: what comes through its stream is how a task sees it working (T-81).
    taskRunner.chatActivity(terminalId, event);
    // A permission or a question in a chat holds up the task it's on, as one in a terminal does.
    if (event.kind === "approval_request") taskRunner.chatAsks(terminalId, event.requestId, `Wants to use ${event.toolName}`);
    else if (event.kind === "question_request") taskRunner.chatAsks(terminalId, event.requestId, event.questions[0]?.question ?? "Has a question");
    else if (event.kind === "approval_settled" || event.kind === "question_settled") {
      taskRunner.chatSettled(terminalId, event.requestId);
      if (!chatEngine.isBusy(terminalId)) pokeWakeSubscriber?.(terminalId);
    } else if (event.kind === "exited" || (event.kind === "turn_ended" && !event.housekeeping && !chatEngine.hasOpenAsk(terminalId))) {
      taskRunner.chatSettled(terminalId, null);
      if (event.kind === "turn_ended" && workdeskReplyTracker?.hasPending(terminalId)) {
        void workdeskReplyTracker
          .onChatTurnEnded(
            terminalId,
            (cardId) => chatEngine.assistantReplyAfter(terminalId, `id ${cardId}`),
            { failed: event.outcome !== "success", error: event.error },
          )
          .catch((err) => console.warn("[workdesk-links] reply capture failed", err));
      }
    }
    if (event.kind === "exited") {
      taskRunner.chatExited(terminalId);
      workdeskReplyTracker?.onTargetExited(terminalId);
    }
    if (event.kind === "session") {
      workdeskRegistry.noteSessionId(terminalId, event.sessionId);
    }
    if (event.kind === "started") {
      const woken = workdeskRegistry.findByManagerId(terminalId) ?? readSnapshotCanvases().find((c) => c.managerId === terminalId);
      if (woken) {
        void workdeskBridgeService.deliverHeldForWorkdesk(woken.id).catch(() => {});
        for (const heldReply of workdeskReplyTracker?.drainHeldReplies(woken.id) ?? []) {
          chatEngine.send(terminalId, heldReply, [], { fromHost: true });
        }
        sendToWindow(mainWindow, "workdesk-links:changed", null);
        mobileService?.onWorkdeskLinksChanged();
      }
    }
    const urgentChatEvent =
      event.kind === "approval_request" ||
      event.kind === "approval_settled" ||
      event.kind === "question_request" ||
      event.kind === "question_settled" ||
      event.kind === "turn_ended" ||
      event.kind === "exited";
    pokeNotch?.(urgentChatEvent);
  },
  onTurn: (terminalId, turn) => {
    agentActivity.chatTurn(terminalId, turn);
    if (turn.state === "ended") pokeWakeSubscriber?.(terminalId);
  },
  onRuntime: (terminalId, live) => agentActivity.chatRuntime(terminalId, live),
  onUserTurn: (terminalId) => onChatUserTurn?.(terminalId),
  onPlanApproved: (terminalId, plan) => apiServer.planApproved(terminalId, estimatePlan(plan)?.workers ?? null),
  onInterrupt: (terminalId) => onChatInterrupt?.(terminalId),
  onPreHistoryInterrupted: (terminalId) => {
    const head = workdeskReplyTracker?.peek(terminalId);
    if (head) {
      workdeskBridgeService.recordFailure(head.cardId, "Interrupted by Stop while waking.");
      workdeskReplyTracker?.untrack(terminalId, head.cardId);
    }
  },
  getCompactionRehydration: (terminalId) =>
    delegationStore.formatRehydrationSummary(terminalId, {
      heldWakes: wakeOutbox.activeSummaryForSubscriber(terminalId),
    }),
  limits: chatLimitStore(path.join(FEYNEST_DIR, "chat-limits.json")),
  modes: chatModeStore(path.join(FEYNEST_DIR, "chat-modes.json")),
  antigravityAnswers: antigravityAnswerStore(path.join(FEYNEST_DIR, "agy-answers.json")),
  fetchAntigravityQuota: () => fetchActiveAntigravityQuotaViaHub(),
  // T-16: the workdesk manager's chat compacts from 150k; other chats from 300k.
  defaultContext: (terminalId) => managerRoleLog.getCurrent()?.terminalId === terminalId ? MANAGER_CONTEXT_POLICY : DEFAULT_CONTEXT_POLICY,
  // The agent's own record of the session, so the chat shows what was said
  // in the terminal and before a restart, as the terminal does.
  loadHistory: async (agent, sessionId, profileId, accountId) => {
    // agy and custom ACP agents replay their history on session/load; there's no file.
    if (agent === "antigravity" || agent === "custom") return null;
    if (agent === "opencode") {
      const replay = loadOpenCodeReplay(getOpenCodeDbPath(), sessionId);
      if (replay.events.length === 0) return null;
      return timelineToChatEvents(replay.events);
    }
    const profile = profileId ? harnessProfileStore.getProfile(profileId) : null;
    const boundId = accountId ?? profile?.accountId;
    const configDir = boundId
      ? accountRegistry.isolatedConfigDirForAccount(agent, boundId)
      : profile?.homeDir;
    const file = findSessionFile(agent, sessionId, os.homedir(), configDir);
    if (!file) return null;
    const replay = await sessionScanner.loadReplay(file);
    // Files the conversation sent are held again, so the chat can open them.
    return Promise.all(
      timelineToChatEvents(replay.events).map(async (event) =>
        event.kind === "user_message" && event.attachments?.length
          ? { ...event, attachments: await Promise.all(event.attachments.map((a) => chatAttachments.rehold(a))) }
          : event,
      ),
    );
  },
  log: (line) => dbg(line),
});

const handoffService = new HandoffService({
  journalFile: path.join(FEYNEST_DIR, "handoffs.sqlite"),
  worktreeRoot: path.join(FEYNEST_DIR, "handoff-worktrees"),
  getExecution: (id) => cloudRegistry.get(id),
  quiesce: async (request) => {
    if (cloudRegistry.get(request.terminalId)) throw new Error("Select a local source terminal");
    const knownCwd = chatEngine.cwdOf(request.terminalId) ?? telemetryService.getTerminalSnapshot(request.terminalId)?.worktree_path;
    if (knownCwd && fs.realpathSync(knownCwd) !== fs.realpathSync(request.cwd)) throw new Error("Source terminal belongs to another folder");
    if (telemetryService.agentsIn(request.cwd, request.terminalId).some((agent) => agent.running)) throw new Error("Another local agent is editing this folder. Pause it before handoff.");
    if (chatEngine.isRunning(request.terminalId)) {
      const children = [...(localChatChildren.get(request.terminalId) ?? [])];
      if (!children.length) throw new Error("Cannot prove the local chat process is quiescent");
      chatEngine.interrupt(request.terminalId);
      await chatEngine.stopAndWait(request.terminalId, 10_000);
      if (children.some((child) => child.exitCode === null && child.signalCode === null)) throw new Error("Local chat has not confirmed exit. Retry after it stops.");
    }
    const ptyId = ptyManager.findByTerminal(request.terminalId);
    if (ptyId !== undefined) {
      let exited = ptyManager.isAsleep(ptyId);
      ptyManager.onExit(ptyId, () => { exited = true; });
      if (!exited) ptyManager.write(ptyId, "\x03");
      await ptyManager.destroy(ptyId);
      if (!exited) throw new Error("Local terminal exit was not confirmed. Source ownership is retained.");
    }
  },
});
handoffService.onChange((record) => sendToWindow(mainWindow, "cloudHandoff:changed", record));
cloudRegistry.onChange((terminalId, execution) => { if (execution) handoffService.observeDestination(terminalId, execution); });

const pullOnWakeService = new PullOnWakeService({
  queueDir: path.join(FEYNEST_DIR, "pull-on-wake"),
  handoffs: handoffService,
  getExecution: (id) => cloudRegistry.get(id),
  getLaunchRequest: (id) => cloudRegistry.getLaunchRequest(id),
  isChatResumedOnMac: (terminalId, sinceMs) => {
    const transcript = chatEngine.transcriptOf(terminalId);
    if (transcript) {
      for (let i = transcript.messages.length - 1; i >= 0; i--) {
        const msg = transcript.messages[i];
        if (msg.role === "user") {
          const at = Date.parse(msg.at);
          if (Number.isFinite(at) && at > sinceMs) return true;
        }
      }
    }
    return false;
  },
  onChanged: () => {
    mobileService?.onPullIntentsChanged();
  },
  onWorktreeCreated: () => {
    mobileService?.onWorkdesksChanged();
  },
});

/**
 * The user's own always-on host (`feyn host`), on this Mac or another machine.
 * Its bearer tokens stay in this process.
 */
const alwaysOnHostClient = new AlwaysOnHostClient({
  dataDir: FEYNEST_DIR,
  secretBox: {
    isAvailable: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plaintext) => safeStorage.encryptString(plaintext).toString("base64"),
    decrypt: (base64) => safeStorage.decryptString(Buffer.from(base64, "base64")),
  },
  resolveCli: async () => {
    const script = path.join(getCliDir(), "feyn.js");
    if (!fs.existsSync(script)) throw new Error("the feyn command isn't in this copy of Feynest");
    const loginEnv = await getLoginShellEnv();
    const node = resolveBridgeExecPath(process.execPath, loginEnv);
    // The packaged app can't run as Node (electron-builder.yml, electronFuses):
    // running it here would open a second Feynest.
    if (app.isPackaged && node === process.execPath) throw new Error("it needs Node.js, which wasn't found on this Mac");
    const env: Record<string, string | undefined> = { ...loginEnv, FEYNEST_INSTANCE: process.env.VITE_DEV_SERVER_URL ? "dev" : "prod" };
    if (node === process.execPath) env.ELECTRON_RUN_AS_NODE = "1";
    return { file: node, args: [script], env };
  },
  spawn: (file, args, options) => spawnChild(file, args, options),
  ownershipEpoch: (terminalId) => cloudRegistry.get(terminalId)?.ownership.epoch ?? null,
});

/**
 * A picture of an attached file for the chat, at most 480px: Quick Look's
 * thumbnail where there is one (a PDF's first page, a slide, a video frame,
 * an image), small enough to keep with the message.
 */
async function attachmentPreview(filePath: string): Promise<string | undefined> {
  if ((fs.statSync(filePath, { throwIfNoEntry: false })?.size ?? Infinity) > 2 * 1024 * 1024 * 1024) return undefined;
  let image: Electron.NativeImage | null = null;
  if (process.platform === "darwin" || process.platform === "win32") {
    try {
      image = await nativeImage.createThumbnailFromPath(filePath, { width: 480, height: 480 });
    } catch {
      image = null; // No thumbnail for this kind of file.
    }
  }
  if (!image || image.isEmpty()) image = attachmentKind(filePath) === "image" ? nativeImage.createFromPath(filePath) : null;
  if (!image || image.isEmpty()) return undefined;
  const { width, height } = image.getSize();
  const scale = Math.min(1, 480 / Math.max(width, height));
  const small = scale < 1 ? image.resize({ width: Math.round(width * scale), height: Math.round(height * scale), quality: "good" }) : image;
  const png = small.toPNG();
  // A photo is far smaller as JPEG; a small PNG keeps its transparency.
  return png.byteLength <= 200_000 ? `data:image/png;base64,${png.toString("base64")}` : `data:image/jpeg;base64,${small.toJPEG(82).toString("base64")}`;
}

/** Files sent with chat messages; pasted images are saved beside Feynest's state. */
const CHAT_ATTACHMENTS_DIR = path.join(FEYNEST_DIR, "chat-attachments");
const chatAttachments = new ChatAttachments({
  dir: CHAT_ATTACHMENTS_DIR,
  preview: attachmentPreview,
  usePreviewUrl: true,
  log: (line) => dbg(line),
});

/** Pictures agents looked at, shown in their chats by id (T-80). */
const viewedImages = new ViewedImages();

/**
 * A picture as the paired phone gets it: at most MOBILE_LIMITS.imageMaxPx on
 * its long side, as a JPEG small enough for one relay frame. Null when it
 * can't be read or made small enough.
 */
function phoneImage(image: Electron.NativeImage): { mime: string; data: Buffer; width: number; height: number } | null {
  if (image.isEmpty()) return null;
  const { width, height } = image.getSize();
  const scale = Math.min(1, MOBILE_LIMITS.imageMaxPx / Math.max(width, height));
  const small = scale < 1 ? image.resize({ width: Math.round(width * scale), height: Math.round(height * scale), quality: "good" }) : image;
  const size = small.getSize();
  // Base64 grows a third, so the bytes must stay under three quarters of the frame's budget.
  const budget = Math.floor((MOBILE_LIMITS.imageChars * 3) / 4);
  for (const quality of [80, 65, 50, 35]) {
    const data = small.toJPEG(quality);
    if (data.byteLength <= budget) return { mime: "image/jpeg", data, width: size.width, height: size.height };
  }
  return null;
}

const runTracker = new RunTracker({
  statePath: path.join(FEYNEST_DIR, "current-run.json"),
  write: (event, now) => {
    const landed = captureService.record(event, captureCanvasId, now, { method: "main" });
    if (landed && event.kind === "run_ended" && captureCanvasId) {
      const workdesk = captureCanvasId;
      // RunTracker schedules the copy after write returns. Wait until that
      // scheduling has happened, then join only the durable masked evidence.
      setImmediate(() => {
        void transcriptKeeper.whenIdle().then(() => {
          episodeService.endedRun(workdesk, event.run_id, now.toISOString(), taskStore.list(workdesk));
          void curatorService.activity(workdesk).catch(error => console.warn("[curator] activity failed", error));
        }).catch((error) => console.warn("[episodes] run assembly failed", error));
      });
    }
    return landed;
  },
  isBusy: () => telemetryService.anyTerminalRunning(),
  onChange: (run, change) => sendToWindow(mainWindow, "run:changed", { run, change }),
  sessionOf: (node) => {
    const snapshot = node.startsWith("terminal:") ? telemetryService.getTerminalSnapshot(node.slice("terminal:".length)) : null;
    if (!snapshot?.session_id) return null;
    return { provider: snapshot.provider, session_id: snapshot.session_id, file: snapshot.session_file ?? null };
  },
  keepTranscripts: (sessions) => {
    if (historyPolicy.paused(captureCanvasId)) return;
    void transcriptKeeper.keep(
      sessions.map((s) => {
        // A session found before its file was: the terminal may know it now.
        const live = s.file ? null : telemetryService.getTerminalSnapshot(s.node.slice("terminal:".length));
        const file = s.file ?? (live?.session_id === s.session_id ? live.session_file ?? null : null);
        return { provider: s.provider, sessionId: s.session_id, sessionFile: file, workdesk: captureCanvasId ?? undefined };
      }),
    );
  },
});
// Earlier builds wrote the record readable by every account on the Mac.
{
  const { changed, failed } = makeRecordPrivate(getCaptureDir(FEYNEST_DIR));
  if (changed || failed) console.log(`[CaptureService] made the record private: ${changed} changed, ${failed} couldn't be`);
}
const historyPolicy = new HistoryPolicy(getCaptureDir(FEYNEST_DIR));
const transcriptKeeper = new TranscriptKeeper(getCaptureDir(FEYNEST_DIR), {
  currentRunFile: path.join(FEYNEST_DIR, "current-run.json"),
  protectedSessions: () => telemetryService.listTerminalSnapshots().flatMap(s => s.session_id ? [{ provider: s.provider, sessionId: s.session_id }] : []),
});
// Queue a budget pass at startup, before later run-end copies.
void transcriptKeeper.keep([]);
const episodeService = new EpisodeService(
  getCaptureDir(FEYNEST_DIR),
  new EpisodeStore(path.join(FEYNEST_DIR, "episodes"), e => historyPolicy.episodeAllowed(e)),
  (cwd) => memoryStore.placeOf(cwd),
);
const captureService = new CaptureService(getCaptureDir(FEYNEST_DIR), undefined, {
  harnessOf: (ref) => recordNodes.harnessOf(ref),
  taskIdFor: (event) => runTracker.taskIdFor(event),
  onRecorded: (entry) => noteWebReads(entry),
});

/** A prompt starts a terminal's turn; a Feynest browser tile it drove hands it page text. */
function noteWebReads(entry: CaptureEntry): void {
  const terminalOf = (ref: string) => (ref.startsWith("terminal:") ? ref.slice("terminal:".length) : null);
  if (entry.kind === "prompt") {
    const terminalId = terminalOf(entry.actor);
    if (terminalId) webReads.noteTurnStart(terminalId, entry.at);
  } else if (entry.kind === "browser_action" && entry.ok) {
    const terminalId = terminalOf(entry.by);
    if (terminalId) webReads.noteBrowserAction(terminalId, { browser: entry.node, action: entry.action, url: entry.url, at: entry.at });
  } else if (entry.kind === "close") {
    const terminalId = terminalOf(entry.node);
    if (terminalId) webReads.forget(terminalId);
    handoffs?.forget(entry.node);
  }
}
const managerRoleLog = new ManagerRoleLog(getManagerRoleLogPath(FEYNEST_DIR));
managerRoleLog.load();
/**
 * Text this app pushed into a terminal, so the prompt hook can tell it apart
 * from something the user actually typed. See InjectedTextTracker.
 */
const injectedText = new InjectedTextTracker();
/**
 * Text one agent sent another through the bridge. It is recorded when sent,
 * attributed to the sender, so the prompt hook drops its echo instead of
 * recording it a second time as if the user had typed it.
 */
// Ten minutes, not the 30 seconds app notices get: a worker that is mid-turn
// takes the message only when its turn ends (a 47-second count did, in the
// T3.1 hand test), and a late echo must still be recognised.
const agentSentText = new InjectedTextTracker(10 * 60 * 1000);
/**
 * Prompts a terminal was launched with through the CLI (a Axiom worker's task),
 * so the notifications don't take them for something the person typed there.
 */
const launchPromptText = new InjectedTextTracker(10 * 60 * 1000);
/**
 * Reader over the decision record and the workspace journal. The journal
 * directory is resolved lazily because it is keyed on the active canvas, which
 * the renderer owns and which changes as canvases are switched.
 */
const recallService = new RecallService(getCaptureDir(FEYNEST_DIR), () =>
  captureCanvasId ? getMemoryDirForWorkspace(captureCanvasId) : null,
);
const browserConnectionRegistry = new BrowserConnectionRegistry();
const connectedBrowserBroker = new ConnectedBrowserBroker(browserConnectionRegistry);
let desktopApiPort: number | null = null;
/**
 * Which canvas entries are attributed to. Main has no view of the canvas
 * registry, so the renderer reports it (see the capture:set-canvas handler) and
 * hook-driven entries — which arrive here, not there — can still be attributed.
 * Null until the renderer has booted, which is correct rather than a default:
 * an entry recorded before then genuinely has no known canvas.
 */
let captureCanvasId: string | null = null;

/**
 * Who wrote a prompt that reached a terminal, or null when an agent sent it
 * through the bridge and it was recorded then. Three possible authors, only
 * one of which is evidence of judgement. App injections are matched exactly
 * against what we just wrote; harness wrappers on their machine-only shape.
 */
function typedPromptSource(terminalId: string, text: string): CaptureTextSource | null {
  if (agentSentText.claim(terminalId, text)) return null;
  if (injectedText.claim(terminalId, text)) return "app";
  // A new manager gets the briefing as its launch prompt, not typed in, so
  // nothing noted it; it is still the app speaking.
  if (isWorkspaceManagerBriefing(text)) return "app";
  if (detectHarnessText(text)) return "harness";
  return "user";
}

/** A prompt reached a terminal: if the person typed it, that turn's end notifies them. */
function notePromptForAttention(terminalId: string, source: CaptureTextSource | null, text: string | null): void {
  if (source !== "user") return;
  if (text !== null && launchPromptText.claim(terminalId, text)) return;
  attention.promptTyped(terminalId);
  delegationLifecycle.userPrompted(terminalId);
}

const hookReceiver = new HookReceiver((event) => {
  telemetryService.recordHookEvent(event.terminal_id, event);
  taskEvidence.toolUsed(event.terminal_id, telemetryService.getTerminalSnapshot(event.terminal_id)?.worktree_path ?? null, event);

  // Claude reports its own subagents through these; other harnesses' are
  // invisible to Feynest for now (SHR-118).
  if (event.hook_event_name === "SubagentStart" || event.hook_event_name === "SubagentStop") {
    const agentType = (event as { agent_type?: unknown }).agent_type;
    nodeEvents.append(
      `terminal:${event.terminal_id}`,
      event.hook_event_name === "SubagentStart" ? "subagent_started" : "subagent_finished",
      typeof agentType === "string" ? { detail: agentType } : {},
    );
  }

  // The one hook that is a choice point: the words the user actually typed.
  // Everything else the hooks deliver (tool calls, turn boundaries) is
  // activity, and belongs in telemetry, not the record.
  if (event.hook_event_name === "UserPromptSubmit") {
    const prompt = (event as { prompt?: unknown }).prompt;
    const hasText = typeof prompt === "string";
    const source: CaptureTextSource | null = hasText ? typedPromptSource(event.terminal_id, prompt) : "user";
    notePromptForAttention(event.terminal_id, source, hasText ? prompt : null);
    if (!source) return;
    const inputRefs = promptHandoffRefs(event.terminal_id, hasText ? prompt : null);
    captureService.record(
      {
        kind: "prompt",
        actor: `terminal:${event.terminal_id}`,
        session: event.session_id ?? null,
        text: hasText ? prompt : null,
        ...(source === "user" ? {} : { source }),
        // If Claude Code ever renames this field, the record says so on the
        // first prompt instead of quietly filling with nulls.
        ...(hasText
          ? {}
          : {
              unexpected_keys: Object.keys(event).filter(
                (key) => key !== "terminal_id" && key !== "hook_event_name",
              ),
            }),
      },
      captureCanvasId,
      new Date(),
      {
        method: "hook",
        sessionId: event.session_id ?? null,
        ...(inputRefs.length && source === "user" ? { inputRefs } : {}),
      },
    );
  }

  if (event.hook_event_name === "SessionStart" && event.session_id) {
    launchLedger.attachSessionId(event.terminal_id, event.session_id);
    // Only acts when this terminal currently holds the manager role — that is
    // the join main is uniquely able to make, since the role lives in the
    // renderer and the session id arrives here on the hook socket.
    managerRoleLog.noteSessionStart(
      event.terminal_id,
      event.session_id,
      typeof event.transcript_path === "string" ? event.transcript_path : null,
    );
    sendToWindow(mainWindow, "hook:session-started", {
      terminalId: event.terminal_id,
      sessionId: event.session_id,
      transcriptPath: event.transcript_path ?? null,
      cwd: event.cwd ?? null,
    });
  } else if (event.hook_event_name === "Stop") {
    sendToWindow(mainWindow, "hook:turn-complete", {
      terminalId: event.terminal_id,
      sessionId: event.session_id ?? null,
    });
  } else if (event.hook_event_name === "StopFailure") {
    sendToWindow(mainWindow, "hook:stop-failure", {
      terminalId: event.terminal_id,
      sessionId: event.session_id ?? null,
      error: event.error ?? null,
      errorDetails: event.error_details ?? null,
    });
  }
});
/** Tasks (electron/task-store.ts), and what connects them to agents (electron/task-runner.ts). */
const taskStore = new TaskStore(path.join(FEYNEST_DIR, "tasks"));

function readSavedCanvasObjects(): Array<Record<string, unknown>> {
  const raw = statePersistence.load() as Record<string, unknown> | null;
  if (!raw || typeof raw !== "object") return [];
  const workspace =
    raw.workspace && typeof raw.workspace === "object"
      ? (raw.workspace as Record<string, unknown>)
      : raw;
  const canvases = Array.isArray(workspace.canvases) ? workspace.canvases : [];
  return canvases.filter((c): c is Record<string, unknown> => !!c && typeof c === "object");
}

function readCanvasProjects(canvas: Record<string, unknown>): Array<Record<string, unknown>> {
  const scene =
    canvas.scene && typeof canvas.scene === "object"
      ? (canvas.scene as Record<string, unknown>)
      : null;
  const list = Array.isArray(scene?.projects)
    ? scene.projects
    : Array.isArray(canvas.projects)
      ? canvas.projects
      : [];
  return list.filter((p): p is Record<string, unknown> => !!p && typeof p === "object");
}

function readSnapshotCanvases(): Array<{ id: string; name: string; managerId: string | null }> {
  const out: Array<{ id: string; name: string; managerId: string | null }> = [];
  for (const c of readSavedCanvasObjects()) {
    if (typeof c.id !== "string" || !c.id) continue;
    const scene = c.scene && typeof c.scene === "object" ? (c.scene as Record<string, unknown>) : null;
    const managerId =
      typeof c.workspaceManagerTerminalId === "string" && c.workspaceManagerTerminalId
        ? c.workspaceManagerTerminalId
        : typeof scene?.workspaceManagerTerminalId === "string" && scene.workspaceManagerTerminalId
          ? scene.workspaceManagerTerminalId
          : null;
    out.push({
      id: c.id,
      name: typeof c.name === "string" && c.name.trim() ? c.name.trim() : c.id,
      managerId,
    });
  }
  return out;
}

function stripControlChars(input: string, allowNewlines = false): string {
  return allowNewlines
    ? input.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
    : input.replace(/[\x00-\x1f\x7f]/g, " ");
}

let workdeskReplyTracker: WorkdeskReplyTracker | null = null;

async function resolveWorkdeskManagerId(workdeskId: string): Promise<string | null> {
  const fromSnapshot = readSnapshotCanvases().find((c) => c.id === workdeskId)?.managerId ?? null;
  if (fromSnapshot) return fromSnapshot;
  const win = mainWindow;
  if (!win || win.isDestroyed() || win.webContents.isCrashed()) return null;
  try {
    const live = (await win.webContents.executeJavaScript(
      `window.__tcApi?.workdeskManagerOf?.(${JSON.stringify(workdeskId)}) ?? null`,
    )) as string | null;
    return typeof live === "string" && live.trim() ? live.trim() : null;
  } catch {
    return null;
  }
}

async function deliverLinkToTerminal(terminalId: string, text: string): Promise<void> {
  const found = await apiServer.taskTerminal(terminalId);
  if (!found) throw new Error("The linked manager is unavailable");
  const result = await apiServer.deliverForTask({ ...found, running: found.ptyId != null || chatEngine.isRunning(terminalId), agent: true }, text, "");
  if (result.status === "failed") throw new Error(result.detail ?? "Link delivery failed");
}

function formatAttachmentLines(attachments?: readonly WorkdeskMessageArtifactRef[]): string {
  return (attachments ?? [])
    .slice(0, 10)
    .map((a) => {
      const safeTitle = stripControlChars(String(a.title ?? "")).trim().slice(0, 200);
      const safeKind = a.kind ? stripControlChars(String(a.kind)).trim().slice(0, 40) : "";
      return safeTitle ? `- ${safeTitle}${safeKind ? ` [${safeKind}]` : ""}` : "";
    })
    .filter(Boolean)
    .join("\n");
}

async function deliverReplyToSender(
  entry: PendingWorkdeskReply,
  replyText: string,
  replyArtifacts?: WorkdeskMessageArtifactRef[],
) {
  const safeReply = stripControlChars(replyText, true).trim();
  const updated = workdeskBridgeService.recordReply(entry.cardId, safeReply, replyArtifacts);
  const safeToLabel = stripControlChars(entry.toLabel).trim().slice(0, 120);
  const attachLines = formatAttachmentLines(replyArtifacts);
  const replyPrompt = [
    `[Reply from linked workdesk "${safeToLabel}" (${entry.toWorkdeskId}) to your message (id ${entry.cardId})]`,
    safeReply,
    attachLines ? `Attached references:\n${attachLines}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const senderManagerId = await resolveWorkdeskManagerId(entry.fromWorkdeskId);
  if (senderManagerId && chatEngine.isRunning(senderManagerId)) {
    const ok = chatEngine.send(senderManagerId, replyPrompt, [], { fromHost: true });
    if (!ok) workdeskReplyTracker?.queueHeldReply(entry.fromWorkdeskId, replyPrompt);
    return updated;
  }
  if (senderManagerId) {
    const ptyId = ptyManager.findByTerminal(senderManagerId);
    if (ptyId != null) {
      await deliverLinkToTerminal(senderManagerId, replyPrompt);
      return updated;
    }
  }
  workdeskReplyTracker?.queueHeldReply(entry.fromWorkdeskId, replyPrompt);
  return updated;
}

const workdeskLinkStore = new WorkdeskLinkStore(path.join(FEYNEST_DIR, "workdesk-links.json"));
const workdeskBridgeService = new WorkdeskBridgeService({
  linkStore: workdeskLinkStore,
  taskStore,
  messagesFile: path.join(FEYNEST_DIR, "workdesk-link-messages.json"),
  listLocalWorkdesks: () =>
    readSnapshotCanvases().map((c) => {
      const online =
        !!c.managerId &&
        (chatEngine.isRunning(c.managerId) || ptyManager.findByTerminal(c.managerId) != null);
      return { id: c.id, name: c.name, status: online ? "online" : "asleep" };
    }),
  deliverToManager: async (to, card) => {
    if (to.hostId !== "self") {
      return { status: "failed", error: "Remote Mac delivery is not connected yet." };
    }
    const targetManagerId = await resolveWorkdeskManagerId(to.workdeskId);
    if (!targetManagerId) {
      return {
        status: "asleep",
        error: "This workdesk does not have a Manager yet. Open that workdesk and start a Manager first.",
      };
    }
    const attachLines = formatAttachmentLines(card.attachments);
    const safeFromLabel = stripControlChars(card.fromLabel).trim().slice(0, 120);
    const safeBody = stripControlChars(card.body, true).trim();
    const promptText = [
      `[Linked workdesk message from "${safeFromLabel}" (${card.from.workdeskId}), id ${card.id}. Your final reply this turn will be sent back to "${safeFromLabel}" automatically. Reply normally; do not call message_workdesk_manager just to answer this message.]`,
      safeBody,
      attachLines ? `Attached references:\n${attachLines}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");
    if (chatEngine.isRunning(targetManagerId)) {
      workdeskReplyTracker?.track({
        cardId: card.id,
        fromWorkdeskId: card.from.workdeskId,
        fromLabel: card.fromLabel,
        toWorkdeskId: to.workdeskId,
        toLabel: card.toLabel,
        targetManagerId,
        cwd: chatEngine.cwdOf(targetManagerId) ?? undefined,
        sentAt: Date.now(),
      });
      const ok = chatEngine.send(targetManagerId, promptText, [], { fromHost: true });
      if (!ok) {
        workdeskReplyTracker?.untrack(targetManagerId, card.id);
        return { status: "failed", error: "Manager chat is not running." };
      }
      return { status: "working" };
    }
    const ptyId = ptyManager.findByTerminal(targetManagerId);
    if (ptyId != null) {
      const snap = telemetryService.getTerminalSnapshot(targetManagerId);
      const cwd =
        (typeof snap?.worktree_path === "string" && snap.worktree_path) ||
        taskTerminalFromSnapshot(statePersistence.load(), targetManagerId, ptyId)?.worktree ||
        "";
      const before = readFinalAssistantReply({
        sessionId: snap?.session_id ?? "",
        provider: snap?.provider ?? "unknown",
        cwd,
      });
      workdeskReplyTracker?.track({
        cardId: card.id,
        fromWorkdeskId: card.from.workdeskId,
        fromLabel: card.fromLabel,
        toWorkdeskId: to.workdeskId,
        toLabel: card.toLabel,
        targetManagerId,
        beforeText: before.status === "ready" ? before.text : undefined,
        cwd,
        sentAt: Date.now(),
      });
      await deliverLinkToTerminal(targetManagerId, promptText);
      return { status: "working" };
    }
    return { status: "asleep" };
  },
  wakeWorkdesk: async (to) => {
    if (to.hostId !== "self") return false;
    const targetManagerId = await resolveWorkdeskManagerId(to.workdeskId);
    if (!targetManagerId) return false;
    if (chatEngine.isRunning(targetManagerId) || ptyManager.findByTerminal(targetManagerId) != null) {
      return true;
    }
    const win = mainWindow;
    if (win && !win.isDestroyed() && !win.webContents.isCrashed()) {
      try {
        const res = (await win.webContents.executeJavaScript(
          `window.__tcApi?.mobileStartChat?.(${JSON.stringify(targetManagerId)}) ?? { ok: false }`,
        )) as { ok?: boolean } | null;
        if (res?.ok === true) {
          void workdeskBridgeService.deliverHeldForWorkdesk(to.workdeskId).catch(() => {});
          return true;
        }
      } catch {
        // Fall through to main-process unmounted workdesk wake.
      }
    }
    // Phase 3: Main-process unmounted workdesk wake (no mounted React canvas tab required).
    const spec = workdeskRegistry.getManagerSpec(to.workdeskId);
    if (!spec) return false;
    try {
      await chatEngine.start({
        terminalId: spec.terminalId,
        agent: spec.agent,
        cwd: spec.cwd,
        sessionId: spec.sessionId,
        ...(spec.fullAccess !== undefined ? { fullAccess: spec.fullAccess } : {}),
        ...(spec.profileId ? { profileId: spec.profileId } : {}),
        ...(spec.customAgentId ? { customAgentId: spec.customAgentId } : {}),
        ...(spec.accountId ? { accountId: spec.accountId } : {}),
      });
      workdeskRegistry.noteManagerLive(to.workdeskId, spec);
      void workdeskBridgeService.deliverHeldForWorkdesk(to.workdeskId).catch(() => {});
      return chatEngine.isRunning(spec.terminalId);
    } catch (error) {
      dbg(`wakeWorkdesk headless fallback failed for ${to.workdeskId}: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  },
  emitChanged: () => {
    sendToWindow(mainWindow, "workdesk-links:changed", null);
    mobileService?.onWorkdeskLinksChanged();
  },
  emitMessageChanged: (card) => {
    sendToWindow(mainWindow, "workdesk-links:message-changed", card);
    mobileService?.onWorkdeskLinksChanged(card.from.workdeskId);
    if (card.to.hostId === "self") mobileService?.onWorkdeskLinksChanged(card.to.workdeskId);
  },
});

workdeskReplyTracker = new WorkdeskReplyTracker({
  heldRepliesFile: path.join(FEYNEST_DIR, "workdesk-held-replies.json"),
  pendingRepliesFile: path.join(FEYNEST_DIR, "workdesk-pending-replies.json"),
  onReply: async (entry, reply, attachments) => {
    await deliverReplyToSender(entry, reply, attachments);
  },
  onFailure: (entry, error) => {
    workdeskBridgeService.recordFailure(entry.cardId, error);
  },
});

function readSnapshotProjectDirs(): string[] {
  const dirs = new Set<string>();
  for (const dir of statePersistence.workdeskFolders()) {
    if (path.isAbsolute(dir) && fs.existsSync(dir)) dirs.add(dir);
  }
  for (const c of readSavedCanvasObjects()) {
    for (const p of readCanvasProjects(c)) {
      if (typeof p.path === "string" && path.isAbsolute(p.path) && fs.existsSync(p.path)) {
        dirs.add(p.path);
      }
    }
  }
  return [...dirs];
}

function resolveWorkdeskManagerCli(workdeskId: string): string | null {
  for (const c of readSavedCanvasObjects()) {
    if (c.id !== workdeskId) continue;
    const scene = c.scene && typeof c.scene === "object" ? (c.scene as Record<string, unknown>) : null;
    const managerId =
      typeof c.workspaceManagerTerminalId === "string" && c.workspaceManagerTerminalId
        ? c.workspaceManagerTerminalId
        : typeof scene?.workspaceManagerTerminalId === "string" && scene.workspaceManagerTerminalId
          ? scene.workspaceManagerTerminalId
          : null;
    if (!managerId) return null;
    for (const p of readCanvasProjects(c)) {
      const worktrees = Array.isArray(p.worktrees) ? p.worktrees : [];
      for (const wt of worktrees) {
        const terminals =
          wt && typeof wt === "object" && Array.isArray((wt as Record<string, unknown>).terminals)
            ? ((wt as Record<string, unknown>).terminals as unknown[])
            : [];
        for (const term of terminals) {
          if (term && typeof term === "object" && (term as Record<string, unknown>).id === managerId) {
            const type = (term as Record<string, unknown>).type;
            if (typeof type === "string" && type.trim()) return type.trim();
          }
        }
      }
    }
  }
  return null;
}

const scheduleStore = new ScheduleStore(path.join(FEYNEST_DIR, "schedules"));
const scheduleRunner = new ScheduleRunner({
  store: scheduleStore,
  hostId: "self",
  taskStore,
  checkCli: (cli) => checkScheduleCli(cli, resolveWorkdeskManagerCli),
  executeFreshSession: (ctx) =>
    executeScheduleSession({ ...ctx, resolveManagerCli: resolveWorkdeskManagerCli }),
  onChanged: () => {
    sendToWindow(mainWindow, "schedules:changed", null);
    mobileService?.onSchedulesChanged();
  },
  onRunChanged: (run) => {
    sendToWindow(mainWindow, "schedules:run-changed", run);
    mobileService?.onSchedulesChanged(run.workdeskId, run.scheduleId);
  },
});
scheduleStore.subscribe(() => {
  sendToWindow(mainWindow, "schedules:changed", null);
  mobileService?.onSchedulesChanged();
});

const pendingEpisodeTasks = new Set<string>();
taskStore.on("changed", ({ task }) => {
  void thenOnDone({ get: (w, id) => taskStore.get(w, id), checkProofFresh: (w, id) => taskRunner.checkProofFresh(w, id), evaluate: (x) => workdeskBridgeService.evaluateTaskThenClauses(x) }, task);
  if (task.madeFrom?.kind === "task" && task.madeFrom.workdeskId && task.madeFrom.taskId) {
    try {
      workdeskBridgeService.syncDownstreamTaskStatus(task);
    } catch (error) {
      console.warn("[workdesk-links] syncDownstreamTaskStatus failed", error);
    }
  }
  if (!task.tries.length) return;
  const key = `${task.workdesk}/${task.id}`;
  if (pendingEpisodeTasks.has(key)) return;
  pendingEpisodeTasks.add(key);
  setTimeout(() => {
    pendingEpisodeTasks.delete(key);
    const current = taskStore.get(task.workdesk, task.id);
    if (!current) return;
    void transcriptKeeper.whenIdle().then(() => {
      episodeService.task(current, new Date(), taskStore.list(task.workdesk));
      return curatorService.activity(task.workdesk);
    })
      .catch((error) => console.warn("[episodes] task assembly failed", error));
  }, 250);
});
/** Files attached to tasks: held like a chat message's, then kept with the task. */
const taskFiles = new TaskFiles({ store: taskStore, pastedDir: CHAT_ATTACHMENTS_DIR, preview: attachmentPreview });
const taskEvidence = new TaskEvidence({
  environment: (dir) => observeProcedureEnvironment({ folder: dir }),
  mark: (terminal, dir, name) => turnCheckpoints.mark(terminal, dir, name),
  changedFrom: (terminal, dir, commit) => turnCheckpoints.changedFrom(terminal, dir, commit),
  changedSince: (terminal, dir, since) => turnCheckpoints.changedSince(terminal, dir, since),
  othersChangedSince: (terminal, dir, since, except) => turnCheckpoints.othersChangedSince(terminal, dir, since, except),
  treeOf: (dir, commit) => folderTree(dir, commit),
  now: () => Date.now(),
});
/** What agents have asked to change on the canvas (electron/canvas-requests.ts). */
const canvasRequests = new CanvasRequests(path.join(FEYNEST_DIR, "canvas-requests.json"), (list) => sendToWindow(mainWindow, "canvas-requests:changed", list), Date.now, (request) => {
  attention.observeCanvasRequest(request);
  captureService.record(drawingRequestEntry(request, "asked"), request.workdesk, new Date(), { method: "main" });
});
/** Looks for secrets before a commit or a push in a terminal of ours (electron/secret-shield). */
const GIT_HOOKS_DIR = path.join(FEYNEST_DIR, "git-hooks");
const secretShield = new SecretShield((asks) => {
  markAsking(GIT_HOOKS_DIR, asks.length > 0);
  sendToWindow(mainWindow, "secret-shield:changed", asks);
}, (ask) => attention.observeSecret(ask));
let secretShieldAvailable: () => Promise<boolean> = async () => false;
const taskRunner: TaskRunner = new TaskRunner({
  store: taskStore,
  curateFinish: (task, tryId, terminal, lessons) => curatorService.atFinish(task, tryId, terminal, lessons),
  verifyFinish: (task, authorCli, cwd, signal) => verifyTaskFinish({ task, authorCli, cwd, signal }),
  treeOf: (dir) => folderTree(dir),
  keepProof: async (task, dir, file, by) => {
    const held = proofFile(dir, file, [CHAT_ATTACHMENTS_DIR]);
    const { files } = await taskFiles.attach(task.workdesk, task.id, [held], by, { keep: true });
    return files[0].id;
  },
  terminal: async (id): Promise<TaskTerminal | null> => {
    const found = await apiServer.taskTerminal(id);
    if (!found) return null;
    const running = found.ptyId != null || chatEngine.isRunning(id) || telemetryService.getTerminalSnapshot(id)?.moving === true;
    return { ...found, running, agent: isAgentTerminalType(found.type) };
  },
  send: async (to, text, tag, images = []) => {
    // On its way to its terminal or back, it's told once it's there (apiServer.deliverForTask).
    if (chatEngine.isRunning(to.id) && !telemetryService.getTerminalSnapshot(to.id)?.moving) {
      // A chat takes pictures as pictures; a terminal gets their paths in the words.
      const pictures = images.filter((p) => fs.statSync(p, { throwIfNoEntry: false })?.isFile()).map((p) => ({ name: baseName(p), path: p, kind: "image" as const }));
      // While it compacts the chat holds the message and sends it after: queued, not refused.
      const held = chatEngine.compacting(to.id);
      const ok = chatEngine.send(to.id, text, pictures, { fromHost: true });
      return ok ? { status: held ? "queued" : "delivered" } : { status: "failed", detail: `${to.name} isn't running` };
    }
    return apiServer.deliverForTask(to, text, tag);
  },
  unsend: (terminal, tag) => apiServer.wireMailbox.removeTagged(terminal, tag),
  flush: async (terminal) => void (await apiServer.wireMailbox.flush(terminal)),
  hasMail: (terminal) => apiServer.wireMailbox.waiting(terminal).length > 0,
  busy: (terminal) => snapshotSaysBusy(telemetryService.getTerminalSnapshot(terminal)),
  interrupt: (to) => {
    if (chatEngine.isRunning(to.id)) {
      chatEngine.interrupt(to.id);
      return true;
    }
    if (to.ptyId == null) return false;
    // Escape is how each of these CLIs stops a turn from its keyboard.
    ptyManager.write(to.ptyId, "\x1b");
    return true;
  },
  snapshot: (terminal) => telemetryService.getTerminalSnapshot(terminal),
  tokens: (terminal) => telemetryService.tokensUsed(terminal),
  observe: (terminal, dir, since) => taskEvidence.of(terminal, dir, since),
  landed: landedState,
  inChat: (terminal) => chatEngine.isRunning(terminal),
  awaits: (terminal) => apiServer.awaitsAnswer(terminal),
  cantOpen: (type) => apiServer.cantOpenAgent(type),
  planFull: (terminal) => apiServer.planFull(terminal),
  reaches: (from, to) => apiServer.reachesAgent(from, to),
  reach: (from, what) => apiServer.reachForTask(from, what),
  now: () => Date.now(),
});
taskStore.on("changed", ({ task, before }) => {
  sendToWindow(mainWindow, "tasks:event", { type: "changed", task });
  attention.observeTask(task, before);
  pokeNotch?.(true);
  const beforeOpen = before ? before.requests.filter((r) => !r.answer).length : 0;
  const nowOpen = task.requests.filter((r) => !r.answer).length;
  mobileService?.onTaskChanged(task.workdesk, task.id, { notifyNewAsk: nowOpen > beforeOpen });
});
taskStore.on("removed", (gone) => {
  sendToWindow(mainWindow, "tasks:event", { type: "removed", ...gone });
  pokeNotch?.(true);
});

/**
 * Unified host-owned wake outbox (T-108 Phase 2): shared by task notices
 * (`ManagerNotices`) and non-blocking watches (`NodeWatches`), enforcing
 * `ask > task > watch` episode dedupe, 4s coalescing, Bug F busy/draft/Stop
 * holding, and hourly caps.
 */
const wakeOutbox: WakeOutbox = new WakeOutbox({
  recipient: async (id) => {
    const found = await apiServer.taskTerminal(id);
    if (!found) return null;
    const inChat = chatEngine.isRunning(id);
    return {
      id: found.id,
      name: found.name,
      running: found.ptyId != null || inChat,
      inChat,
    };
  },
  manager: (workdesk) => apiServer.managerOf(workdesk),
  isBusy: (terminalId) => {
    if (chatEngine.isRunning(terminalId)) return chatEngine.isBusy(terminalId);
    const snap = telemetryService.getTerminalSnapshot(terminalId);
    if (snap?.moving) return true;
    return snapshotSaysBusy(snap);
  },
  hasDraft: (terminalId) => {
    if (chatDrafts.has(terminalId)) return true;
    return telemetryService.hasDraftPending(terminalId);
  },
  stillValid: (item) =>
    item.source === "task" ? isTaskWakeStillValid(item, (wd, id) => taskStore.get(wd, id)) : true,
  renderItem: (item, recipient) =>
    item.source === "task" ? renderTaskWakeLine(item, recipient, (wd, id) => taskStore.get(wd, id)) : item.text,
  deliver: async (to, text) => {
    const found = await apiServer.taskTerminal(to.id);
    if (!found) return { status: "failed", detail: `${to.name} isn't available` };
    return apiServer.deliverForTask(
      { ...found, running: found.ptyId != null || chatEngine.isRunning(to.id), agent: isAgentTerminalType(found.type) },
      text,
      "",
    );
  },
  onChange: (snapshot) => sendToWindow(mainWindow, "wakes:changed", snapshot),
  onWakeDelivered: (subscriberId, targetIds, items) => {
    nodeWatches.markWakeCaused(subscriberId, targetIds);
    delegationLifecycle.delivered(items);
  },
  onCapHit: (_subscriberId, detail) => sendToWindow(mainWindow, "wire:notice", { message: detail }),
  file: path.join(FEYNEST_DIR, "wake-outbox.json"),
  now: () => Date.now(),
  log: (line) => console.log(line),
});

const nodeWatches: NodeWatches = new NodeWatches({
  afterRestart: (w) => {
    const who = `${w.subscriberId}|${w.targetId}`;
    return survivedRestart.has(who) ? "survived" : restartReported.has(who) ? "reported" : "interrupted";
  },
  launchId: FEYNEST_LAUNCH_ID,
  outbox: wakeOutbox,
  activityOf: (terminalId) => agentActivity.activity(terminalId),
  // Without one of its own, the name the watch was registered with is better than its kind's.
  titleOf: (terminalId) => statePersistence.savedAgent(terminalId)?.name ?? "",
  readReplySummary: (terminalId) => apiServer.readReplySummary(terminalId),
  changed: () => apiServer.saveWireStateNow(),
  onCapHit: (_subscriberId, detail) => sendToWindow(mainWindow, "wire:notice", { message: detail }),
  log: (line) => console.log(line),
});

/**
 * Whoever handed a task out is told when it comes back: finished, waiting for
 * the user, or stuck (docs/architecture/manager-notifications.md). Routed
 * through `wakeOutbox` so tasks and watches share one outbox and dedupe table.
 */
const managerNotices = new ManagerNotices({
  get: (workdesk, id) => taskStore.get(workdesk, id),
  terminal: async (id) => {
    const found = await apiServer.taskTerminal(id);
    if (!found) return null;
    return { ...found, running: found.ptyId != null || chatEngine.isRunning(id), agent: isAgentTerminalType(found.type) };
  },
  manager: (workdesk) => apiServer.managerOf(workdesk),
  // Untagged: about no task of its own, into its chat or its terminal's mailbox.
  send: (to, text) => apiServer.deliverForTask(to, text, ""),
  outbox: wakeOutbox,
  episodeKeyOf: (workerId) => nodeWatches.episodeKeyOf(workerId),
  file: path.join(FEYNEST_DIR, "manager-notices.json"),
  now: () => Date.now(),
  log: (line) => console.log(line),
});
taskStore.on("changed", (change) => managerNotices.observe(change));

// Axiom's built-in roles ship with the CLI (vite.config.ts copies them to
// dist-cli/roles/builtin); the loader bundled into this process looks for
// them next to itself, where they aren't, unless told.
process.env.AXIOM_BUILTIN_ROLES_DIR = path.join(getCliDir(), "roles", "builtin");

/**
 * Feynest's memory, shared by every agent whichever CLI it runs (shared/memory.ts).
 * Kept with the rest of this instance's data, so the dev app never writes
 * into the installed app's memory.
 */
const memoryStore = new MemoryStore(path.join(FEYNEST_DIR, "memory"));
// Unconfigured until the person chooses a runner (curatorSetup below).
let curatorController: MemoryCuratorController | undefined;
/**
 * The controller's trusted actor: "you" only while the main window's own
 * Save, Reject or Undo on a proposal runs (curator:review below, which is
 * synchronous). Runners and agents never reach it, and nothing here can
 * turn on automatic saving (setAutomatic has no IPC): confirm-only v1.
 */
let curatorUserAct = false;
const curator = () => curatorController ??= new MemoryCuratorController(memoryStore, { actor: () => (curatorUserAct ? "you" : null), episodeAvailable: e => historyPolicy.episodeAllowed(e), resolveEvidence: ref => !historyPolicy.denied(ref) });
const asYou = <T>(fn: () => T): T => {
  curatorUserAct = true;
  try { return fn(); } finally { curatorUserAct = false; }
};
const curatorService = new MemoryCuratorService({
  get controller() { return curator(); },
  episodes: episodeService.store, assembler: episodeService,
  idle: () => !telemetryService.anyTerminalRunning(),
  whenEvidenceIdle: () => transcriptKeeper.whenIdle(),
  tasks: workdesk => taskStore.list(workdesk),
  paused: w => historyPolicy.paused(w),
  allowed: e => historyPolicy.episodeAllowed(e),
  reviewed: episodes => historyPolicy.markReviewed(episodes),
});
const historyService = new HistoryService({
  recordDir: getCaptureDir(FEYNEST_DIR), episodes: episodeService.store,
  tasks: w => taskStore.list(w), curator, memory: memoryStore,
  cancel: w => { curatorService.cancel(w); }, whenIdle: () => transcriptKeeper.whenIdle(),
  currentRun: w => w === captureCanvasId ? runTracker.current()?.run_id ?? null : null,
  workdesks: () => taskStore.workdesks(),
});

/**
 * V1: none until the person assigns an agent. Local inference is retained
 * behind FEYNEST_EXPERIMENTAL_LOCAL_CURATOR=1 for a later round; no runtime
 * ships in the standard package.
 * Confirm-only (v1): the controller's actor is "you" only inside the
 * person's own review actions (curator:review), so nothing is admitted or
 * graduated without the person's review.
 */
const CURATOR_DIR = path.join(app.getPath("userData"), "curator");
const curatorModel = new CuratorModelStore({
  dir: path.join(CURATOR_DIR, "models"),
  external: app.isPackaged ? null : developmentModelPath(),
  onChange: () => sendToWindow(mainWindow, "curator:changed", null),
});
const curatorRuntime = () => resolveLlamaRuntime({ packaged: app.isPackaged, resourcesPath: process.resourcesPath });
const curatorTerminal = async (id: string): Promise<{ workdesk: string; type: string } | null> => {
  const t = await apiServer.taskTerminal(id);
  return t ? { workdesk: t.workdesk, type: t.type } : null;
};
const curatorSetup: CuratorSetup = new CuratorSetup({
  file: path.join(CURATOR_DIR, "choice.json"),
  localEnabled: process.env.FEYNEST_EXPERIMENTAL_LOCAL_CURATOR === "1",
  service: curatorService,
  model: curatorModel,
  runtime: curatorRuntime,
  local: () => new LocalCuratorRunner({
    sources: (workdesk, episodes) => episodeService.sources(workdesk, episodes),
    notes: (scope, place) => memoryStore.list(scope, place),
    context: (place) => storeContext(memoryStore, place),
    judge: async () => {
      const runtime = curatorRuntime();
      const model = await curatorModel.ready();
      return runtime && model ? llamaJudge({ binary: runtime.binary, model, cwd: path.join(CURATOR_DIR, "run") }) : null;
    },
    picker: async () => {
      const runtime = curatorRuntime();
      const model = await curatorModel.ready();
      return runtime && model ? llamaPicker({ binary: runtime.binary, model, cwd: path.join(CURATOR_DIR, "run") }) : null;
    },
  }),
  agent: (terminal, cli): AgentCuratorRunner => new AgentCuratorRunner(terminal, cli, {
    input: (episodes) => {
      const first = episodes[0];
      const place = { workdeskId: first.scope.workdesk, folder: first.scope.folder, worktree: first.scope.worktree };
      return { episodes, sources: episodeService.sources(first.scope.workdesk, episodes),
        notes: (["you", "workdesk", "folder", "worktree"] as const).flatMap(scope => memoryStore.list(scope, place).map(n => ({
          scope, name: n.name, kind: n.kind, status: n.status, body: n.body, version: n.version,
          place: scope === "you" ? null : { workdesk: first.scope.workdesk, folder: scope === "workdesk" ? null : first.scope.folder, worktree: scope === "worktree" ? first.scope.worktree : null },
        }))), context: () => storeContext(memoryStore, place) };
    },
    terminal: curatorTerminal,
    deliver: async (id, text, tag) => {
      if (chatEngine.isRunning(id)) return chatEngine.send(id, text, [], { fromHost: true }) ? { status: "delivered" } : { status: "failed", detail: "the chat isn't running" };
      const found = await apiServer.taskTerminal(id);
      if (!found) return { status: "failed", detail: "the terminal isn't open" };
      return apiServer.deliverForTask({ ...found, running: found.ptyId != null, agent: isAgentTerminalType(found.type) }, text, tag);
    },
    unsend: (id, tag) => apiServer.wireMailbox.removeTagged(id, tag),
  }),
  terminal: curatorTerminal,
  onChange: () => sendToWindow(mainWindow, "curator:changed", null),
});

function readSnapshotMemoryPlaces(): Array<{ workdeskId: string | null; folder: string | null; worktree: string | null }> {
  const seen = new Set<string>();
  const out: Array<{ workdeskId: string | null; folder: string | null; worktree: string | null }> = [];
  const push = (place: { workdeskId: string | null; folder: string | null; worktree: string | null }) => {
    const key = `${place.workdeskId ?? ""}|${place.folder ?? ""}|${place.worktree ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(place);
  };
  for (const c of readSavedCanvasObjects()) {
    const workdeskId = typeof c.id === "string" && c.id ? c.id : null;
    if (!workdeskId) continue;
    push({ workdeskId, folder: null, worktree: null });
    for (const p of readCanvasProjects(c)) {
      const folderPath = typeof p.path === "string" ? p.path : null;
      if (!folderPath) continue;
      const resolvedFolder = memoryStore.placeOf(folderPath).folder;
      push({ workdeskId, folder: resolvedFolder, worktree: null });
      const worktrees = Array.isArray(p.worktrees) ? p.worktrees : [];
      for (const wt of worktrees) {
        if (!wt || typeof wt !== "object") continue;
        const wtPath = typeof (wt as Record<string, unknown>).path === "string" ? ((wt as Record<string, unknown>).path as string) : null;
        if (!wtPath) continue;
        const placed = memoryStore.placeOf(wtPath);
        if (placed.worktree) push({ workdeskId, folder: placed.folder, worktree: placed.worktree });
      }
    }
  }
  return out;
}

const memoryNightlyTidy = new MemoryNightlyTidyService({
  file: path.join(CURATOR_DIR, "nightly-tidy.json"),
  store: memoryStore,
  places: readSnapshotMemoryPlaces,
  idle: () => !telemetryService.anyTerminalRunning(),
  onChange: () => {
    sendToWindow(mainWindow, "curator:changed", null);
    sendToWindow(mainWindow, "memory:store-changed", null);
  },
});

const architectureMaps = new ArchitectureMaps({
  choice: () => curatorSetup.status().choice,
  tidy: memoryNightlyTidy,
  local: async () => {
    const runtime = curatorRuntime();
    const model = await curatorModel.ready();
    if (!runtime || !model) return null;
    const judge = llamaJudge({ binary: runtime.binary, model, cwd: path.join(CURATOR_DIR, "run") });
    return (request) => judge(request, new AbortController().signal);
  },
});
const repeatOffers = new RepeatOffers({ file: path.join(app.getPath("userData"), "repeat-offers.json"), asyncSave: true });
let stopWalkthroughs: (() => void) | null = null;
let lastNativeMenuFingerprint = "";

// Reconcile only durable task evidence. The ledger makes restart/retry idempotent.
for (const task of taskStore.all()) {
  try { reconcileProcedureOutcomes(memoryStore, task); }
  catch (error) { console.warn("[procedure-feedback] restart reconciliation failed", error); }
}
taskStore.on("changed", ({ task }) => {
  try { reconcileProcedureOutcomes(memoryStore, task); }
  catch (error) { console.warn("[procedure-feedback] reconciliation failed", error); }
});

/**
 * The engine behind recall and query_memory (electron/memory-engine.ts). A
 * main-process setting, with no UI: `memory-engine.json` in this instance's
 * data folder, or the file FEYNEST_MEMORY_ENGINE_CONFIG names. Absent means
 * the built-in hybrid in a utility process. The notes stay the source of truth; an engine's index lives
 * in its own folder and can be rebuilt.
 */
const memoryEngine = (() => {
  const file = process.env.FEYNEST_MEMORY_ENGINE_CONFIG || path.join(FEYNEST_DIR, "memory-engine.json");
  const { config, problem } = loadMemoryEngineConfig(file);
  if (problem) console.warn(`[memory-engine] ${file}: ${problem}; using the built-in engine`);
  const engine = config.engine === "runner" && !problem
    ? createMemoryEngine(config, { allNotes: () => memoryStore.all(), log: (line) => dbg(line) })
    : new BuiltinMemoryEngine(() => utilityProcess.fork(
        path.join(app.getAppPath(), "dist-electron", "memory-worker.cjs"),
        [JSON.stringify({
          resources: app.isPackaged ? path.join(process.resourcesPath, "memory-engine") : path.join(app.getAppPath(), "resources", "memory-engine"),
          index: path.join(FEYNEST_DIR, "memory-index", "index.sqlite"),
          record: getCaptureDir(FEYNEST_DIR),
        })],
        { serviceName: "Feynest memory engine", stdio: "ignore" },
      ), (line) => dbg(`[memory-engine] ${line}`));
  if (!engine.isDefault) dbg(`[memory-engine] using ${engine.name} from ${file}`);
  memoryStore.onChanged(() => engine.onNotesChanged());
  return engine;
})();

/**
 * The memory brief an agent starts with, or null. Never holds up a launch
 * for long, and never stops one: an agent without its brief still works.
 */
async function memoryBriefText(terminalId: string, harness: string | undefined, cwd: string | undefined): Promise<string | null> {
  try {
    const brief = await apiServer.memoryBriefFor(terminalId, harness ?? null, cwd ?? null);
    if (brief) {
      sendToWindow(mainWindow, "memory:launch-brief-changed", terminalId);
      dbg(`memory-brief terminalId=${terminalId} harness=${harness} included=${brief.included.length} listed=${brief.listed.length} omitted=${brief.omitted} chars=${brief.text.length}`);
    }
    return brief?.text ?? null;
  } catch (error) {
    dbg(`memory-brief failed terminalId=${terminalId}: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

const apiServer: ApiServer = new ApiServer({
  copyFilesFor: async (repo) => (await folderConfigStore.getEffectiveConfigAsync(repo)).copyFiles,
  // Check live parent chat permission mode so a plan/read-only/custom-restricted
  // parent cannot widen its own execution scope by launching a write-capable worker.
  // User approval for spawning (approved=true) does not widen execution policy.
  authorizeWorkerLaunch: async (parent, type) => {
    const mode = chatEngine.modeOf(parent);
    if (!mode) return;
    const normalized = mode.trim().toLowerCase();
    const WRITE_CAPABLE_MODES = new Set([
      "default",
      "auto",
      "build",
      "acceptedits",
      "auto-accept-edits",
      "full-access",
      "bypasspermissions",
      "yolo",
    ]);
    if (!WRITE_CAPABLE_MODES.has(normalized)) {
      throw Object.assign(
        new Error(
          `Cannot launch a ${type} worker while the parent chat is in "${mode}" mode (child safe mode would exceed parent restrictions).`,
        ),
        { status: 403, code: "permission_attenuation_failed" },
      );
    }
  },
  // Chats have no PTY: what's sent to one over a wire goes into the chat.
  chat: {
    running: (id) => chatEngine.isRunning(id),
    isBusy: (id) => chatEngine.isBusy(id),
    send: (id, text, opts) => chatEngine.send(id, text, [], opts),
    steers: (id) => chatEngine.agentOf(id) === "codex",
    waitingToRetry: (id) => chatEngine.waitingToRetry(id),
    lastReply: (id) => chatEngine.lastAssistantReply(id),
    react: (id, emoji) => chatEngine.reactAsAgent(id, emoji),
  },
  activity: agentActivity,
  watches: nodeWatches,
  wakeOutbox,
  curatorAgent: (): AgentCuratorRunner | null => curatorSetup.agent(),
  memoryStore,
  artifactTools,
  workdeskBridge: workdeskBridgeService,
  resolveManagerWorkdeskId: (terminalId) =>
    readSnapshotCanvases().find((c) => c.managerId === terminalId)?.id ?? null,
  tryCompleteLinkedReply: async (fromWorkdeskId, toWorkdeskId, reply, attachments, inReplyTo) => {
    const pending = workdeskReplyTracker?.consumeExplicitReply(fromWorkdeskId, toWorkdeskId, inReplyTo, true);
    if (!pending) return null;
    const result = await deliverReplyToSender(pending, reply, attachments);
    workdeskReplyTracker?.untrack(pending.targetManagerId, pending.cardId);
    return result;
  },
  memoryEngine,
  delegations: delegationStore,
  delegationPrompted: (subscriberId, targetId, seqBefore, wasBusy) => delegationLifecycle.prompted(subscriberId, targetId, seqBefore, wasBusy),
  delegationDelivered: (items) => delegationLifecycle.delivered(items),
  cancelDelegation: (delegationId, reason) => delegationLifecycle.cancel(delegationId, reason),
  delegationClosing: (targetId, by, manager) => delegationLifecycle.beginClose(targetId, by, manager),
  registerToolPack: (tid, pack) => {
    if (pack) terminalToolPacks.set(tid, pack);
    else terminalToolPacks.delete(tid);
  },
  resolveToolPack: (tid) => (tid ? terminalToolPacks.get(tid) ?? "full" : "full"),
  wireStatePath: path.join(FEYNEST_DIR, "wire-state.json"),
  bugReports: () => bugReportService,
  getWindow: () => mainWindow,
  savedTaskTerminal: (id) => taskTerminalFromSnapshot(statePersistence.load(), id, ptyManager.findByTerminal(id) ?? null),
  pageById: (id) => (webContents.fromId(id) as unknown as GuestPage | undefined) ?? null,
  markWindowActive: () => throttlingCoordinator?.markActivity("browser-agent"),
  holdWindowActive: () => throttlingCoordinator?.holdBrowserActivity() ?? (() => {}),
  // The window's focused element is the tile's <webview>, which keeps it while the window
  // is covered. Asked of the window because the page's own focus says "no" whenever the
  // window isn't in front, and its webContents' focus says "yes" whenever it is.
  // A tile's screenshot comes at the screen's density, and see-through where the page has
  // no background: agents get it on white, as the person sees it, at the page's own size.
  onBrowserScreenshot: (terminalId, shot) => mobileService?.onScreenshot(terminalId, shot),
  loginStore: browserLoginStore,
  promptTouchId: async (reason) => {
    const auth = await promptMacTouchId(reason, systemPreferences);
    if (auth.available) return auth;
    // Fail closed on Macs without Touch ID hardware: require explicit native OS confirmation.
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, available: false };
    const choice = await dialog.showMessageBox(mainWindow, {
      type: "question",
      buttons: ["Allow", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      message: "Confirm protected sign-in",
      detail: `Touch ID is unavailable on this Mac. Confirm to ${reason}.`,
    });
    return { ok: choice.response === 0, available: true };
  },
  onSignedIn: (identityId, site) => {
    const key = siteKeyForHost(site);
    if (key) browserLocalSignIns.mark(identityId, key, "saved_login");
  },
  trySyncBeforeSignIn: async (identityId, site) => {
    const siteKey = siteKeyForHost(site);
    if (siteKey && browserLocalSignIns.has(identityId, siteKey)) return;
    const sourceProfileId = chromeSourceByIdentity.get(identityId);
    if (!sourceProfileId) return;
    await syncChromeProfiles([{ identityId, sourceProfileId }], {
      fromPartition: (partitionName) => {
        const target = session.fromPartition(partitionName);
        return {
          cookies: target.cookies,
          flushStorageData: async () => target.flushStorageData(),
        };
      },
      getProtectedSites: (id) => browserLocalSignIns.protectedSitesFor(id),
      onSyncStart: (id) => localSignInTracker.beginSync(id),
      onSyncEnd: (id) => localSignInTracker.endSync(id),
    });
  },
  jpegOf: (pngBase64, width, quality) => {
    let image = nativeImage.createFromBuffer(Buffer.from(pngBase64, "base64"));
    if (image.isEmpty()) throw new Error("The page's picture couldn't be read.");
    if (image.getSize().width > width) image = image.resize({ width: Math.round(width), quality: "good" });
    const size = image.getSize();
    // Premultiplied BGRA: on white, each channel gains what the pixel lets through.
    const px = image.toBitmap();
    for (let i = 0; i < px.length; i += 4) {
      const through = 255 - px[i + 3];
      if (through === 0) continue;
      px[i] = Math.min(255, px[i] + through);
      px[i + 1] = Math.min(255, px[i + 1] + through);
      px[i + 2] = Math.min(255, px[i + 2] + through);
      px[i + 3] = 255;
    }
    const flat = nativeImage.createFromBitmap(px, size);
    return { data: flat.toJPEG(Math.max(1, Math.min(100, Math.round(quality)))).toString("base64"), width: size.width, height: size.height };
  },
  pageHasKeyboard: async (pageId) => {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    const id = Number(pageId);
    if (!Number.isInteger(id)) return false;
    const has = await mainWindow.webContents.executeJavaScript(
      `(() => { const a = document.activeElement; return !!a && a.tagName === "WEBVIEW" && typeof a.getWebContentsId === "function" && a.getWebContentsId() === ${id}; })()`,
    );
    return has === true;
  },
  // An agent's paste goes through the clipboard as a person's does; what was
  // there (text, rich text, a picture) is put back right after.
  clipboardFor: (text) => {
    const was = { text: clipboard.readText(), html: clipboard.readHTML(), rtf: clipboard.readRTF(), image: clipboard.readImage() };
    clipboard.writeText(text);
    return () => {
      if (!was.image.isEmpty()) clipboard.write({ image: was.image, ...(was.text ? { text: was.text } : {}) });
      else clipboard.write({ text: was.text, ...(was.html ? { html: was.html } : {}), ...(was.rtf ? { rtf: was.rtf } : {}) });
    };
  },
  ptyManager,
  projectScanner,
  telemetryService,
  tasks: taskRunner,
  taskStore,
  dataUrlToPngBuffer,
  pictureDataUrl: (filePath) => {
    const info = fileTiles.inspect(filePath);
    if (!info.ok || info.kind !== "image" || info.size > 20 * 1024 * 1024) return null;
    const image = nativeImage.createFromPath(filePath);
    if (image.isEmpty()) return null;
    const small = image.getSize().width > 700 ? image.resize({ width: 700 }) : image;
    return `data:image/jpeg;base64,${small.toJPEG(80).toString("base64")}`;
  },
  canvasRequests,
  secretShield,
  fileOnWorkdesk: (filePath) => fileTiles.inspect(filePath).ok,
  canvasPicturesDir: path.join(FEYNEST_DIR, "canvas-pictures"),
  recallService,
  connectedBrowserBroker,
  recordDecision: (event) =>
    captureService.record(event, captureCanvasId, new Date(), { method: "main" }),
  workerCaps: workerCapsFor(os.totalmem()),
  nodeEvents,
  runs: runTracker,
  webReads,
  harnessOf: (ref) => recordNodes.harnessOf(ref),
  noteLaunchPrompt: (terminalId, text) => launchPromptText.note(terminalId, text),
  recordAgentPrompt: ({ targetTerminalId, by, text }) => {
    agentSentText.note(targetTerminalId, text);
    captureService.record(
      {
        kind: "prompt",
        actor: `terminal:${targetTerminalId}`,
        session: null,
        text,
        source: "agent",
        by,
      },
      captureCanvasId,
      new Date(),
      { method: "main" },
    );
  },
  onBrowserDriverChange: () => pokeNotch?.(true),
});
pokeWireMailbox = (terminalId, snapshot) => {
  apiServer.onTerminalSnapshot(terminalId, snapshot);
  if (
    snapshot.turn_state === "turn_complete" &&
    !chatEngine.isRunning(terminalId) &&
    workdeskReplyTracker?.hasPending(terminalId)
  ) {
    void workdeskReplyTracker
      .onPtyTurnEnded(terminalId, (entry) => {
        const snap = telemetryService.getTerminalSnapshot(terminalId);
        return readFinalAssistantReply({
          sessionId: snap?.session_id ?? "",
          provider: snap?.provider ?? "unknown",
          cwd: entry.cwd ?? "",
        });
      })
      .catch((err) => console.warn("[workdesk-links] PTY reply capture failed", err));
  }
};
pokeTasks = (terminalId, snapshot) => taskRunner.onSnapshot(terminalId, snapshot);
pokeWatches = (terminalId, changes) => {
  const act = agentActivity.activity(terminalId);
  if (!act) return;
  nodeWatches.observeActivity(terminalId, act, changes);
  delegationLifecycle.observe(terminalId, act, changes);
};
pokeWakeSubscriber = (terminalId) => wakeOutbox.pokeSubscriber(terminalId);
isWatchedByActiveManager = (terminalId) => {
  const managerId = managerRoleLog.getCurrent()?.terminalId;
  return !!managerId && nodeWatches.isWatchedBy(terminalId, (sub) => sub === managerId);
};
onChatUserTurn = (terminalId) => {
  wakeOutbox.onSubscriberUserTurn(terminalId);
  nodeWatches.noteUserTurn(terminalId);
  delegationLifecycle.userPrompted(terminalId);
  apiServer.planMayBeOver(terminalId);
};
onChatInterrupt = (terminalId) => {
  wakeOutbox.onSubscriberInterrupted(terminalId);
};

/** Reads active workdesk metadata and saved terminal titles for the Notch Island companion. */
function readNotchWorkspaceMeta(): {
  terminals: SavedTerminalMeta[];
  activeWorkdesk: { id: string | null; name: string | null };
  managerTerminalId: string | null;
} {
  const terminals: SavedTerminalMeta[] = [];
  let activeWorkdesk: { id: string | null; name: string | null } = { id: captureCanvasId, name: null };
  let managerTerminalId: string | null = managerRoleLog.getCurrent()?.terminalId ?? null;
  const raw = statePersistence.load() as Record<string, unknown> | null;
  if (!raw || typeof raw !== "object") {
    return { terminals, activeWorkdesk, managerTerminalId };
  }
  const workspace =
    raw.workspace && typeof raw.workspace === "object"
      ? (raw.workspace as Record<string, unknown>)
      : raw;
  const activeCanvasId =
    typeof workspace.activeCanvasId === "string" ? workspace.activeCanvasId : captureCanvasId;
  const canvases = Array.isArray(workspace.canvases) ? workspace.canvases : [];
  for (const canvas of canvases) {
    if (!canvas || typeof canvas !== "object") continue;
    const c = canvas as Record<string, unknown>;
    const cid = typeof c.id === "string" ? c.id : null;
    if (cid && cid === activeCanvasId) {
      activeWorkdesk = {
        id: cid,
        name: typeof c.name === "string" ? c.name : null,
      };
      if (typeof c.workspaceManagerTerminalId === "string" && c.workspaceManagerTerminalId) {
        managerTerminalId = c.workspaceManagerTerminalId;
      }
    }
    const scene = c.scene && typeof c.scene === "object" ? (c.scene as Record<string, unknown>) : null;
    const projects = scene && Array.isArray(scene.projects) ? scene.projects : [];
    for (const proj of projects) {
      if (!proj || typeof proj !== "object") continue;
      const worktrees = Array.isArray((proj as Record<string, unknown>).worktrees)
        ? ((proj as Record<string, unknown>).worktrees as unknown[])
        : [];
      for (const wt of worktrees) {
        if (!wt || typeof wt !== "object") continue;
        const wtObj = wt as Record<string, unknown>;
        const wtPath = typeof wtObj.path === "string" ? wtObj.path : undefined;
        const terms = Array.isArray(wtObj.terminals) ? (wtObj.terminals as unknown[]) : [];
        for (const t of terms) {
          if (!t || typeof t !== "object") continue;
          const tObj = t as Record<string, unknown>;
          if (typeof tObj.id !== "string") continue;
          terminals.push({
            id: tObj.id,
            ...(typeof tObj.title === "string" ? { title: tObj.title } : {}),
            ...(typeof tObj.customTitle === "string" ? { customTitle: tObj.customTitle } : {}),
            ...(typeof tObj.type === "string" ? { type: tObj.type } : {}),
            ...(typeof tObj.profileId === "string" ? { profileId: tObj.profileId } : {}),
            ...(typeof tObj.customAgentId === "string" ? { customAgentId: tObj.customAgentId } : {}),
            ...(wtPath ? { cwd: wtPath } : {}),
          });
        }
      }
    }
  }
  return { terminals, activeWorkdesk, managerTerminalId };
}

function jumpFromNotch(target: NotchJumpTarget): void {
  if (target.kind === "terminal") {
    openAttentionTarget({ kind: "terminal", terminalId: target.terminalId });
    return;
  }
  if (target.kind === "task") {
    openAttentionTarget({ kind: "task", workdesk: target.workdesk, taskId: target.taskId });
    return;
  }
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  if (process.platform === "darwin") app.focus({ steal: true });
  mainWindow.focus();
  if (target.kind === "browser") {
    sendToWindow(mainWindow, "notch:jump", target);
  }
}

async function fetchNotchExternalQuotas(): Promise<NotchUsageRow[]> {
  const rows: NotchUsageRow[] = [];
  const snapshot = accountRegistry.snapshot();
  const claudeAccounts = snapshot.accounts.filter((a) => a.harness === "claude");
  const codexAccounts = snapshot.accounts.filter((a) => a.harness === "codex");
  const agyAccounts = snapshot.accounts.filter((a) => a.harness === "antigravity");
  const claudeMulti = claudeAccounts.length > 1;
  const codexMulti = codexAccounts.length > 1;
  const agyMulti = agyAccounts.length > 1;

  // Poll registered accounts via centralized QuotaHub (serialized per harness, TTL & 429 backoff enforced).
  for (const acct of [...claudeAccounts, ...codexAccounts, ...agyAccounts]) {
    if (acct.status === "signed_out" || acct.status === "api_key_mode") continue;
    const raw = accountRegistry.getAccount(acct.id);
    if (!raw) continue;
    const isLiveAgy = raw.harness === "antigravity" && acct.isDefault;
    const res = await quotaHub
      .getQuota({
        accountId: raw.id,
        harness: raw.harness,
        isSystemDefault: raw.isSystemDefault,
        useLiveHome: isLiveAgy,
        configDir: raw.harness === "antigravity" ? (isLiveAgy ? undefined : raw.configDir) : raw.configDir,
      })
      .catch(() => ({ ok: false as const, data: undefined, rateLimited: false as const, stale: true as const }));
    const usingFallbackCache = !res.data && !!acct.quota;
    const d = res.data ?? acct.quota;
    if (!d) continue;
    const isStale = usingFallbackCache || !res.ok || Boolean((res as { stale?: boolean }).stale);

    // Single Antigravity account: keep detailed per-model-group rows (Gemini Models / Claude & GPT models).
    if (raw.harness === "antigravity" && !agyMulti && d.groups && d.groups.length > 0) {
      for (const group of d.groups) {
        const fivePct = Math.round(group.fiveHour.utilization * 100);
        const sevenPct = Math.round(group.sevenDay.utilization * 100);
        const maxPct = Math.max(fivePct, sevenPct);
        rows.push({
          id: `account:${raw.id}:${group.name}`,
          label: `Antigravity · ${group.name}`,
          harness: "antigravity",
          status: maxPct >= 100 ? "limited" : maxPct >= 80 ? "warning" : "ok",
          windows: [
            { kind: "session", label: "5h", window: "five_hour", usedPercent: fivePct, resetsAt: group.fiveHour.resetsAt },
            { kind: "weekly", label: "7d", window: "seven_day", usedPercent: sevenPct, resetsAt: group.sevenDay.resetsAt },
          ],
          accountId: raw.id,
          isDefault: acct.isDefault,
          canSwitchDefault: false,
          ...(isStale ? { stale: true } : {}),
        });
      }
      continue;
    }

    const fivePct = Math.round(d.fiveHour.utilization * 100);
    const sevenPct = Math.round(d.sevenDay.utilization * 100);
    const maxPct = Math.max(fivePct, sevenPct);
    const isMulti =
      raw.harness === "claude" ? claudeMulti : raw.harness === "codex" ? codexMulti : agyMulti;
    const harnessName =
      raw.harness === "claude" ? "Claude" : raw.harness === "codex" ? "Codex" : "Antigravity";
    rows.push({
      id: `account:${raw.id}`,
      label: isMulti ? `${harnessName} · ${raw.label}` : harnessName,
      harness: raw.harness,
      status: d.rateLimited || maxPct >= 95 ? "limited" : maxPct >= 80 ? "warning" : "ok",
      windows: [
        { kind: "session", label: "5h", window: "five_hour", usedPercent: fivePct, resetsAt: d.fiveHour.resetsAt },
        { kind: "weekly", label: "7d", window: "seven_day", usedPercent: sevenPct, resetsAt: d.sevenDay.resetsAt },
      ],
      accountId: raw.id,
      isDefault: acct.isDefault,
      canSwitchDefault: isMulti,
      ...(isStale ? { stale: true } : {}),
    });
  }

  return rows;
}

const notchAggregator = new NotchAggregator({
  activityOf: (id) => activityPublisher.snapshot().items.find(item => item.terminalId === id) ?? null,
  chatEngine,
  telemetryService,
  ptyManager,
  taskStore,
  taskRunner,
  customAgentStore,
  harnessProfileStore,
  getBrowserAsks: () => apiServer.browser.pendingAsks(),
  answerBrowserAsk: (askId, answer) => apiServer.browser.answer(askId, answer),
  listSavedTerminals: () => readNotchWorkspaceMeta().terminals,
  getActiveWorkdesk: () => readNotchWorkspaceMeta().activeWorkdesk,
  getManagerTerminalId: () => readNotchWorkspaceMeta().managerTerminalId,
  jumpToTarget: jumpFromNotch,
  fetchExternalQuotas: fetchNotchExternalQuotas,
  describeAccount: (accountId) => {
    const acct = accountRegistry.getAccount(accountId);
    if (!acct) return null;
    const harnessCount = accountRegistry.dirsFor(acct.harness).length;
    return {
      label: acct.label,
      isDefault: accountRegistry.getDefaultAccountId(acct.harness) === acct.id,
      canSwitchDefault: harnessCount > 1,
    };
  },
});

const notchIsland = new NotchIslandController({
  aggregator: notchAggregator,
  getMainWindow: () => mainWindow,
  preloadPath: path.join(__dirname, "preload.cjs"),
  devServerUrl: process.env.VITE_DEV_SERVER_URL,
  prodHtmlPath: getNotchProdHtmlPath(__dirname),
  switchDefaultAccount: async (accountId) => {
    const target = accountRegistry.getAccount(accountId);
    if (!target) return { ok: false, error: "Account not found." };
    const previousDefaultId = accountRegistry.getDefaultAccountId(target.harness);
    const previousLabel = accountRegistry.getAccount(previousDefaultId)?.label ?? previousDefaultId;
    const result = await accountRegistry.setDefault(accountId, "Notch");
    if (!result.ok) return { ok: false, error: result.error };
    sendToWindow(mainWindow, "accounts:changed", accountRegistry.snapshot());
    return {
      ok: true,
      previousDefaultId,
      previousLabel,
      newLabel: target.label,
      harness: target.harness,
    };
  },
  log: (line) => dbg(line),
});
pokeNotch = (urgent = false) => notchIsland.notifyDataChanged(urgent);


/**
 * Browser observation (tier 2 of the record). Main owns the whole path: it
 * chooses the guest preload, decides which session belongs to which profile,
 * and is the only place observations are written. The renderer is not involved
 * and never sees page contents.
 */
let observationStore: BrowserObservationStore | null = null;

/**
 * Guest session → profile id. A WeakMap so a session that goes away takes its
 * entry with it, and keyed on the session object because Electron has no API
 * to ask a session what partition named it.
 */
const guestSessionProfiles = new WeakMap<Electron.Session, string>();

/**
 * Imported profile → the Chrome profile it came from (`Profile 4`), as the
 * renderer last reported. A sign-in a node can't do opens in that Chrome
 * profile, and that Chrome profile is watched for new logins (SHR-132).
 */
const chromeSourceByIdentity = new Map<string, string>();
let chromeLoginWatch: ChromeLoginWatch | null = null;

/** Sends a sign-in page out: to the node's own Chrome profile when it has one. */
function openSignInOutside(contents: Electron.WebContents, url: string): void {
  const identityId = guestSessionProfiles.get(contents.session);
  const chromeProfile = identityId ? chromeSourceByIdentity.get(identityId) : undefined;
  if (chromeProfile) {
    openInChromeProfile(chromeProfile, url).catch((error) => {
      console.warn("[chrome-sign-in] couldn't open Chrome's profile; using the default browser", error);
      void shell.openExternal(url);
    });
  } else {
    void shell.openExternal(url);
  }
  sendToWindow(mainWindow, "browser:external-auth-redirect", {
    url,
    ...(chromeProfile && identityId ? { identityId } : {}),
  });
}

/**
 * What browser profile storage exists on disk, as opposed to what the workspace
 * remembers. Main owns it because main is the only side that may name a path:
 * the renderer sees counts, names and ids, never a directory.
 *
 * `isPartitionInUse` is answered from the guest map above rather than by asking
 * Electron for a session — asking would materialise the partition, recreating
 * the very directory a reap is trying to remove.
 */
const browserPartitionStore = new BrowserPartitionStore({
  userDataDir: app.getPath("userData"),
  isPartitionInUse: (identityId) =>
    webContents
      .getAllWebContents()
      .some(
        (contents) =>
          !contents.isDestroyed() &&
          guestSessionProfiles.get(contents.session) === identityId,
      ),
  log: (event) => console.warn("[browser-partitions]", event),
});

/**
 * Erases everything the session itself holds. `clearStorageData` alone was the
 * old behaviour, and it is what made the delete copy untrue: caches keep
 * fetched pages, auth caches keep HTTP credentials, and the directory outlives
 * both. This clears all of it; the directory is the partition store's job.
 */
async function eraseIdentitySessionData(identityId: string): Promise<void> {
  const identitySession = session.fromPartition(
    partitionForBrowserIdentity(identityId),
  );
  await identitySession.clearStorageData();
  await identitySession.clearCache();
  await identitySession.clearAuthCache();
  // An empty url list means every entry in the code cache directory.
  await identitySession.clearCodeCaches({ urls: [] });
  await identitySession.clearHostResolverCache();
}

function guestObserverPreloadPath(): string {
  return path.join(__dirname, "browser-observer-preload.cjs");
}

/**
 * Records which profile a partition belongs to, at attach time, while the
 * partition name is still in hand. `fromPartition` returns the cached instance
 * for a given name, so the session resolved here is object-identical to the one
 * the guest ends up running on.
 */
const browserLocalSignIns = new BrowserLocalSignInStore(
  path.join(FEYNEST_DIR, "browser-local-signins.json"),
);
const localSignInTracker = new LocalSignInTracker(browserLocalSignIns);
const watchedLocalSignInSessions = new WeakSet<Electron.Session>();

function installLocalSignInCookieWatch(guestSession: Electron.Session, identityId: string): void {
  if (watchedLocalSignInSessions.has(guestSession)) return;
  watchedLocalSignInSessions.add(guestSession);
  guestSession.cookies.on("changed", (_event, cookie, cause, removed) => {
    if (localSignInTracker.isSyncing(identityId)) return;
    if (!removed) {
      localSignInTracker.handleCookieChange(identityId, cookie, cause, false);
      return;
    }
    const site = cookie.domain ? siteKeyForHost(cookie.domain) : null;
    if (!site || !browserLocalSignIns.has(identityId, site) || !isLoginCookieName(cookie.name)) {
      return;
    }
    // Check whether any login cookies remain for this site; if none, the user
    // signed out and Chrome sync can resume for it.
    void guestSession.cookies.get({})
      .then((all) => {
        const remaining = all.filter(
          (c) => c.domain && siteKeyForHost(c.domain) === site && isLoginCookieName(c.name),
        ).length;
        localSignInTracker.handleCookieChange(identityId, cookie, cause, true, {
          remainingLoginCookiesForSite: remaining,
        });
      })
      .catch(() => {});
  });
}

function rememberGuestPartition(partition: unknown): void {
  const identityId = identityIdFromPartition(partition);
  if (!identityId || typeof partition !== "string") return;
  // Registered before the session is resolved: `fromPartition` is what creates
  // the directory, so anything that recorded it afterwards would miss a crash
  // in between and leave a partition nothing knows about.
  browserPartitionStore.register(identityId, { origin: "session" });
  const guestSession = session.fromPartition(partition);
  guestSessionProfiles.set(guestSession, identityId);
  installGuestDownloads(guestSession);
  presentSessionAsChrome(guestSession);
  installLocalSignInCookieWatch(guestSession, identityId);
}

/**
 * Browser nodes present as the Chrome they're built from (SHR-130), worked
 * out once per launch: the versions are Electron's and the OS's own.
 */
let guestChromeIdentity: ChromeIdentity | null = null;
function browserChromeIdentity(): ChromeIdentity {
  guestChromeIdentity ??= chromeIdentity({
    chromeVersion: process.versions.chrome,
    platform: process.platform,
    platformVersion: process.getSystemVersion(),
    arch: process.arch,
    locale: app.getLocale() || "en-US",
  });
  return guestChromeIdentity;
}

/**
 * Sign-in pages go to the system browser. Presenting as Chrome wasn't enough:
 * Google still refused sign-in in a browser node on 21 Oct ("This browser or
 * app may not be secure"), so a node would strand it. They stay in the node
 * only when asked, FEYNEST_BROWSER_SIGNIN_IN_APP=1, until browser nodes run on
 * a real Chrome (SHR-130).
 */
const SIGN_IN_IN_SYSTEM_BROWSER = process.env.FEYNEST_BROWSER_SIGNIN_IN_APP !== "1";
const isSignInSentOut = (url: string): boolean => SIGN_IN_IN_SYSTEM_BROWSER && isEmbeddedAuthBlockedUrl(url);

/**
 * The client hints each origin asked for with `Accept-CH`, as Chrome
 * remembers them: sent on that origin's later requests. Seeded with the
 * sign-in origins, so a sign-in isn't the one request without them.
 */
const requestedClientHints = new Map<string, Set<string>>(
  Object.entries(SIGN_IN_ORIGINS_HINTS).map(([origin, hints]) => [origin, new Set(hints)]),
);
const NO_HINTS: ReadonlySet<string> = new Set();
function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** Sessions already presenting as Chrome; a second listener would replace the first. */
const chromeIdentitySessions = new WeakSet<Electron.Session>();

/**
 * A browser profile's requests as Chrome sends them: its user agent and
 * language, and the `Sec-CH-UA` hints Electron doesn't send at all.
 */
function presentSessionAsChrome(guestSession: Electron.Session): void {
  if (chromeIdentitySessions.has(guestSession)) return;
  chromeIdentitySessions.add(guestSession);
  const identity = browserChromeIdentity();
  guestSession.setUserAgent(identity.userAgent, identity.acceptLanguage);
  guestSession.webRequest.onBeforeSendHeaders((details, callback) => {
    const origin = originOf(details.url);
    const requested = (origin && requestedClientHints.get(origin)) || NO_HINTS;
    callback({ requestHeaders: withChromeHeaders(details.requestHeaders, details.url, identity, requested) });
  });
  guestSession.webRequest.onHeadersReceived((details, callback) => {
    const headers = details.responseHeaders ?? {};
    const acceptCh = Object.entries(headers).find(([name]) => name.toLowerCase() === "accept-ch")?.[1];
    const origin = acceptCh ? originOf(details.url) : null;
    if (origin) requestedClientHints.set(origin, new Set(parseAcceptCh(acceptCh)));
    callback({});
  });
}

/**
 * The page's side of the same identity: `navigator.userAgent`,
 * `navigator.userAgentData` and `navigator.platform`, set over CDP as Chrome's
 * own tools do, since Electron has no other way to set the brand list.
 */
function presentPageAsChrome(contents: Electron.WebContents): void {
  const identity = browserChromeIdentity();
  try {
    if (!contents.debugger.isAttached()) contents.debugger.attach("1.3");
  } catch (error) {
    dbg(`browser identity: attach failed id=${contents.id} ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  contents.debugger
    .sendCommand("Emulation.setUserAgentOverride", {
      userAgent: identity.userAgent,
      acceptLanguage: identity.acceptLanguage,
      platform: identity.navigatorPlatform,
      userAgentMetadata: identity.metadata,
    })
    .catch((error: unknown) => {
      dbg(`browser identity: override failed id=${contents.id} ${error instanceof Error ? error.message : String(error)}`);
    });
}

/** Sessions already carrying a download handler; attaching twice fires twice. */
const downloadHandledSessions = new WeakSet<Electron.Session>();

/**
 * Downloads inside a browser node.
 *
 * Without this a download does nothing visible at all, which reads as "this
 * browser can't", and the repair is Chrome — taking the rest of the session out
 * of the record with it. The rules that make it safe to just *work* live in
 * browser-downloads.ts: the OS Downloads folder always, a name sanitised down
 * to one path segment, no overwrite, and nothing opened afterwards.
 */
function installGuestDownloads(guestSession: Electron.Session): void {
  if (downloadHandledSessions.has(guestSession)) return;
  downloadHandledSessions.add(guestSession);

  guestSession.on("will-download", (_event, item, webContents) => {
    const { filePath, filename } = resolveDownloadSavePath({
      directory: app.getPath("downloads"),
      suggested: item.getFilename(),
      exists: (candidate) => fs.existsSync(candidate),
    });
    // Setting a path also suppresses Electron's save dialog. That is the
    // intent: a dialog per download is friction, and the destination was never
    // the page's to propose.
    item.setSavePath(filePath);

    const url = item.getURL();
    const sourceWebContentsId = webContents?.id ?? null;
    sendToWindow(mainWindow, "browser:download-event", {
      phase: "started",
      filename,
      url,
      sourceWebContentsId,
    });
    // For an agent driving the tile: what came down, where it went, and when it's done.
    const agentDownload = sourceWebContentsId === null ? null : pageEvents.downloadStarted(sourceWebContentsId, { file: filename, path: filePath, url, total: item.getTotalBytes() });
    if (sourceWebContentsId !== null && agentDownload !== null) {
      item.on("updated", () => pageEvents.downloadUpdated(sourceWebContentsId, agentDownload, { bytes: item.getReceivedBytes(), total: item.getTotalBytes() }));
      item.once("done", (_e, state) => pageEvents.downloadUpdated(sourceWebContentsId, agentDownload, { state, bytes: item.getReceivedBytes(), total: item.getTotalBytes() }));
    }
    item.once("done", (_doneEvent, state) => {
      // The renderer is told a token, never the path — so "Show in Finder"
      // can work without an absolute path ever reaching renderer state, logs
      // or a workspace snapshot. Main holds the mapping and reveals on
      // request; the token is meaningless anywhere else.
      const revealToken = state === "completed" ? randomUUID() : null;
      if (revealToken) rememberRevealableDownload(revealToken, filePath);
      sendToWindow(mainWindow, "browser:download-event", {
        phase: "done",
        filename,
        url,
        sourceWebContentsId,
        outcome: state,
        revealToken,
      });
    });
  });
}

/**
 * Completed downloads the user may still ask to reveal, keyed by an opaque
 * token. Bounded because this is a convenience, not a history: the oldest
 * entries fall off, and a stale token simply does nothing.
 */
const revealableDownloads = new Map<string, string>();
const MAX_REVEALABLE_DOWNLOADS = 50;

function rememberRevealableDownload(token: string, filePath: string): void {
  revealableDownloads.set(token, filePath);
  while (revealableDownloads.size > MAX_REVEALABLE_DOWNLOADS) {
    const oldest = revealableDownloads.keys().next().value;
    if (oldest === undefined) break;
    revealableDownloads.delete(oldest);
  }
}

function browserObservationsDir(): string {
  return path.join(app.getPath("userData"), "browser-observations");
}

/**
 * The store, for describing and erasing what was recorded.
 *
 * Separate from `installBrowserObservation` because those two operations must
 * work when the browser feature is switched off: a user who turns it off is
 * exactly the user who wants to delete what it wrote, and refusing them until
 * they switch it back on would be absurd.
 */
function observationStoreForManagement(): BrowserObservationStore {
  if (!observationStore) {
    observationStore = new BrowserObservationStore({ rootDir: browserObservationsDir() });
  }
  return observationStore;
}

function installBrowserObservation(): void {
  if (observationStore) return;
  observationStore = new BrowserObservationStore({
    rootDir: browserObservationsDir(),
  });
  ipcMain.handle("browser:reveal-download", (_event, token: unknown) => {
    // Only tokens main itself minted resolve to anything, so a renderer cannot
    // ask for an arbitrary path to be opened.
    const filePath = typeof token === "string" ? revealableDownloads.get(token) : undefined;
    if (!filePath || !fs.existsSync(filePath)) return false;
    shell.showItemInFolder(filePath);
    return true;
  });
  ipcMain.on(BROWSER_OBSERVATION_CHANNEL, (event, observation) => {
    // Any renderer can post on this channel; only guests running on a known
    // profile partition are recorded. The main window's own session is not one,
    // so a compromised renderer cannot write into a profile's stream.
    const profileId = guestSessionProfiles.get(event.sender.session);
    if (!profileId) return;
    observationStore?.record(profileId, observation);
  });
}

/** What pages this computer serves logged as errors, for a comment pinned on one. */
const pageErrors = new PageErrors();

function createWindow() {
  installBrowserObservation();
  const isMac = process.platform === "darwin";
  const isWin = process.platform === "win32";

/** Keep in step with src/toolbar/titleStripHeight.ts. */
const TITLE_STRIP_HEIGHT = 28;

  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    show: false,
    // Opaque everywhere, matching Design System v1.0 --bg for Dark/Light
    // so launch never flashes dark in Light mode.
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#1a1918" : "#eae8e4",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
      // Chromium's PDF viewer, for a PDF file tile. It only renders PDFs.
      plugins: true,
    },
    ...(isMac && {
      titleBarStyle: "hiddenInset" as const,
      trafficLightPosition: { x: 14, y: 14 },
    }),
    ...(isWin && {
      titleBarStyle: "hidden" as const,
      titleBarOverlay: {
        color: "#00000000",
        symbolColor: "#888888",
        // Matches TITLE_STRIP_HEIGHT in the renderer. If these two disagree the
        // native caption buttons are drawn over the rails.
        height: TITLE_STRIP_HEIGHT,
      },
    }),
    ...(!isMac &&
      !isWin && {
        titleBarStyle: "hidden" as const,
      }),
  });
  const windowId = mainWindow.id;
  const createdWin = mainWindow;
  mainWindowOpenTracker.attachWindow(() =>
    Boolean(mainWindow === createdWin && !createdWin.isDestroyed() && !createdWin.webContents.isCrashed()),
  );
  renderDiagnostics.recordMainEvent("browser_window_created", {
    isDev,
    window_id: windowId,
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });
  // A plain link clicked anywhere in Feynest's own UI would otherwise load that
  // page in place of the app, with no address bar and no way back. Links the
  // UI means to open as a browser tile do that themselves; any other goes to
  // the default browser.
  mainWindow.webContents.on("will-navigate", (event, url) => {
    const current = mainWindow?.webContents.getURL() ?? "";
    if (isAppNavigation(current, url)) return;
    event.preventDefault();
    if (isSafeExternalUrl(url)) void shell.openExternal(url);
  });

  mainWindow.webContents.on("will-attach-webview", (event, webPreferences, params) => {
    // An artifact's page: its own per-workdesk sandbox, no preload, none of a browser
    // tile's handling (electron/artifact-sandbox.ts).
    if (isArtifactPartition(webPreferences.partition)) {
      if (!prepareArtifactWebview(webPreferences, params)) event.preventDefault();
      return;
    }
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    // The guest preload is chosen here, in main, and never taken from the
    // renderer's attributes — a renderer-supplied path would be an arbitrary
    // script running inside the user's authenticated pages. It observes only;
    // see electron/browser-observer-preload.ts for what it may and may not do.
    // contextIsolation above is what keeps it unreachable from page scripts.
    webPreferences.preload = guestObserverPreloadPath();
    // A video's full screen fills the screen through the app's own page, which
    // still makes the window full screen and puts it back. Left to a tile,
    // leaving it takes the app out of macOS full screen: Electron tells every
    // tile to leave, and one that never entered doesn't know the window was
    // full screen already, so it un-full-screens it (T-79).
    webPreferences.disableHtmlFullscreenWindowResize = true;
    // Match standard Chrome autoplay behavior instead of Electron's permissive
    // default ("no-user-gesture-required"): freshly mounted/restored browser
    // tiles (on workdesk switch, app launch, or wake-from-discard) must not
    // autoplay YouTube, music players, or direct video/audio media files until
    // the user interacts with that page.
    webPreferences.autoplayPolicy = "document-user-activation-required";
    rememberGuestPartition(webPreferences.partition);
  });
  // From the moment a tile's page exists, the person's own clicks and keys on it are
  // seen, so an agent arriving later waits for them too (electron/browser-service.ts).
  mainWindow.webContents.on("did-attach-webview", (_event, guest) => {
    if (isArtifactSession(guest.session)) return;
    apiServer.browser.watch(guest as unknown as GuestPage, guest.id);
    pageErrors.watch(guest);
  });

  mainWindow.webContents.on("before-input-event", (event, input) => {
    if (!isDev && isReloadShortcutInput(input)) {
      event.preventDefault();
      return;
    }

    if (!isSelectAllShortcutInput(input)) {
      return;
    }

    event.preventDefault();
    if (mainWindow && !mainWindow.isDestroyed()) {
      routeSelectAll(mainWindow.webContents, webContents.getFocusedWebContents());
    }
  });

  mainWindow.once("ready-to-show", () => {
    mainWindow?.show();
  });
  if (isDev) {
    mainWindow.webContents.on("console-message", (_e, level, message) => {
      if (level >= 2) console.log("[renderer]", message);
    });
  }
  mainWindow.on("closed", () => {
    renderDiagnostics.recordMainEvent("browser_window_closed", {
      window_id: windowId,
    });
    mobileSnapshotCache.refreshFromState(statePersistence.load());
    mainWindow = null;
    rendererReady = false;
    mainWindowOpenTracker.onWindowClosed();
    // Nobody can reattach without a window; the next one sweeps for itself.
    if (orphanSweepTimer) clearTimeout(orphanSweepTimer);
    orphanSweepTimer = null;
    dbg(`window:closed windowId=${windowId} terminalsKeptRunning=${ptyManager.runningIds().length}`);
  });
  mainWindow.on("focus", () => {
    handoffs?.windowFocusChanged(true, clipboardText());
    renderDiagnostics.recordMainEvent("browser_window_focus", {
      window_id: windowId,
      visible: mainWindow?.isVisible() ?? null,
    });
    // macOS re-activation can leave compositor-backed sidebar layers stale
    // until the next input-driven repaint. Force a full redraw on focus so
    // fixed/overflow-hidden panels repaint immediately.
    mainWindow?.webContents.invalidate();
    for (const dirPath of fileTreeWatcher.getWatchedDirs()) {
      sendToWindow(mainWindow, "fs:dir-changed", dirPath);
    }
    // macOS Space switching does not reliably fire `visibilitychange` on the
    // renderer side, so the renderer's existing recovery path can miss the
    // return-from-Space transition entirely. Push a lifecycle ping from the
    // main process (which is never throttled) so the renderer can repaint
    // its terminals regardless of whether visibilitychange fired.
    sendToWindow(mainWindow, "tc:lifecycle:visible", {
      reason: "browser_window_focus",
      timestamp: Date.now(),
    });
  });
  mainWindow.on("blur", () => {
    handoffs?.windowFocusChanged(false, clipboardText());
    renderDiagnostics.recordMainEvent("browser_window_blur", {
      window_id: windowId,
      visible: mainWindow?.isVisible() ?? null,
    });
  });
  mainWindow.on("show", () => {
    renderDiagnostics.recordMainEvent("browser_window_show", {
      window_id: windowId,
    });
    sendToWindow(mainWindow, "tc:lifecycle:visible", {
      reason: "browser_window_show",
      timestamp: Date.now(),
    });
  });
  mainWindow.on("hide", () => {
    renderDiagnostics.recordMainEvent("browser_window_hide", {
      window_id: windowId,
    });
  });
  mainWindow.on("minimize", () => {
    renderDiagnostics.recordMainEvent("browser_window_minimize", {
      window_id: windowId,
    });
  });
  notchIsland.attachMainWindow(mainWindow);
  mainWindow.on("restore", () => {
    renderDiagnostics.recordMainEvent("browser_window_restore", {
      window_id: windowId,
    });
  });
  // In full screen the OS hides the traffic lights and shows its own title
  // bar on hover, so the renderer drops its title strip (titleStripHeight.ts).
  const fullScreenWindow = mainWindow;
  const reportFullScreen = () => {
    if (!fullScreenWindow.isDestroyed()) {
      fullScreenWindow.webContents.send("window:full-screen", fullScreenWindow.isFullScreen());
    }
  };
  mainWindow.on("enter-full-screen", reportFullScreen);
  mainWindow.on("leave-full-screen", reportFullScreen);

  lastNativeMenuFingerprint = "";
  createMenu(mainWindow, { reloadWindow: () => reloadWindow("menu") });
  agentService.setWindow(mainWindow);

  // Browser actions may briefly need the window drawing while covered.
  // PTYs and agents run in main/native processes and do not need this lease.
  // Terminal framebuffers recover through the focus/show/visibility path.
  if (!throttlingCoordinator) {
    throttlingCoordinator = new RenderThrottlingCoordinator({
      target: {
        setBackgroundThrottling: (allowed) => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.setBackgroundThrottling(allowed);
          }
        },
      },
      recordDiagnostic: (event) => {
        renderDiagnostics.recordMainEvent(event.kind, event.data ?? {});
      },
    });
    throttlingCoordinator.start();
  }

  let rendererReady = false;
  // A new main-frame cross-document page load is a new generation before any
  // of its scripts run, so its reattaches count for it (see rendererGeneration).
  // Subframe & same-document navigations NEVER mark the main window closed.
  mainWindow.webContents.on("did-start-navigation", (details) => {
    if (!details.isMainFrame || details.isSameDocument) return;
    mainWindowOpenTracker.onDidStartNavigation(details);
    rendererGeneration += 1;
    if (orphanSweepTimer) clearTimeout(orphanSweepTimer);
    orphanSweepTimer = null;
  });
  mainWindow.webContents.on("did-finish-load", async () => {
    renderDiagnostics.recordMainEvent("renderer_did_finish_load", {
      renderer_ready_before_load: rendererReady,
      window_id: windowId,
      generation: rendererGeneration,
      running_terminals: ptyManager.runningIds().length,
    });
    // A reload or a reopened window keeps every terminal running; the page
    // reattaches to them (T-22). Before, a reload stopped them all and the
    // agents were started again, which showed every task as interrupted.
    rendererReady = true;
    mainWindowOpenTracker.onDidFinishLoad();
    syncDisposableTrayStatus();
    const pendingTarget = disposableTray.consumePendingTarget();
    if (pendingTarget) openAttentionTarget(pendingTarget);
    // A new renderer has no copy of a previously published, unchanged list.
    sessionListPublisher.reset();
    publishSessionList();
    if (!agentsStartedOnce) {
      agentsStartedOnce = true;
      // Workers that outlived the last run are not interrupted: find them first.
      await survivorsFound;
      // The app has just started, so every agent starts again: what wires
      // were waiting on is held until each has had a turn
      // (electron/wire-mailbox.ts).
      apiServer.onAgentsRestarted();
      taskRunner.agentsRestarted();
    }
    taskRunner.start();
    managerNotices.start();
    agentSleeper.start(Number(process.env.FEYNEST_AGENT_SLEEP_CHECK_MS) || undefined);
    scheduleOrphanSweep(rendererGeneration);
    try {
      apiServerStarted ??= apiServer.start().then((port) => {
        desktopApiPort = port;
        writePortFile(port, apiServer.getAuthToken());
        if (isDev) console.log(`[Feynest API] http://127.0.0.1:${port}`);
        return port;
      });
      await apiServerStarted;
    } catch (err) {
      // Tried again by the next load.
      apiServerStarted = null;
      console.error("[Feynest API] Failed to start:", err);
    }
  });
  installRendererRecovery(mainWindow);
  mainWindow.on("close", (event) => {
    renderDiagnostics.recordMainEvent("browser_window_close_requested", {
      renderer_ready: rendererReady,
      window_id: windowId,
    });
    if (mainWindow && disposableTray.handleWindowClose(event, mainWindow)) {
      return;
    }
  });
  // Register navigation/recovery before starting the first load. loadURL
  // emits its initial navigation immediately, including on a reopened window.
  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(path.join(__dirname, "../dist/index.html"));
  }
}

/**
 * Reloads the window's page in place, keeping every agent running; the new
 * page reattaches to them. Window → Reload, and a crashed or hung page.
 */
function reloadWindow(why: "menu" | "crashed" | "hung"): void {
  const win = mainWindow;
  if (!win || win.isDestroyed()) {
    if (why === "menu") createWindow();
    return;
  }
  renderDiagnostics.recordMainEvent("renderer_reload", { why, window_id: win.id });
  dbg(`window:reload why=${why} terminalsKeptRunning=${ptyManager.runningIds().length}`);
  win.webContents.reload();
}

/**
 * A crashed, killed or hung page leaves a blank window. It is recorded in
 * render-diagnostics and loaded again in place, a few times at most
 * (electron/window-recovery.ts); the agents are never stopped for it.
 */
function installRendererRecovery(win: BrowserWindow): void {
  const windowId = win.id;
  let hangTimer: ReturnType<typeof setTimeout> | null = null;
  const clearHang = () => {
    if (hangTimer) clearTimeout(hangTimer);
    hangTimer = null;
  };
  // Set when main ends a hung page itself; that reload was already counted.
  let endedForHang = false;
  win.webContents.on("render-process-gone", (_event, details) => {
    clearHang();
    if (mainWindow === win) {
      mainWindowOpenTracker.onRenderProcessGone();
    }
    const reload = (endedForHang || shouldReloadAfterGone(details.reason)) && !win.isDestroyed();
    const allowed = reload && (endedForHang || rendererReloads.take());
    endedForHang = false;
    renderDiagnostics.recordMainEvent("renderer_process_gone", {
      window_id: windowId,
      reason: details.reason,
      exit_code: details.exitCode,
      reload: allowed,
      ...(reload && !allowed ? { reload_suppressed: "too_many_recent_reloads" } : {}),
    });
    dbg(`window:renderer-gone reason=${details.reason} exitCode=${details.exitCode} reload=${allowed}`);
    // Not from inside this event: reloading while Electron is still tearing
    // the dead renderer down crashed the whole app (main process) in a live
    // check. Once the event has returned, the reload is an ordinary one.
    if (allowed) setTimeout(() => {
      if (mainWindow === win && !win.isDestroyed()) reloadWindow("crashed");
    }, RELOAD_AFTER_GONE_MS);
  });
  win.on("unresponsive", () => {
    renderDiagnostics.recordMainEvent("browser_window_unresponsive", { window_id: windowId });
    dbg(`window:unresponsive windowId=${windowId}`);
    clearHang();
    hangTimer = setTimeout(() => {
      hangTimer = null;
      if (win.isDestroyed()) return;
      const allowed = rendererReloads.take();
      renderDiagnostics.recordMainEvent("renderer_hang_timeout", {
        window_id: windowId,
        after_ms: HANG_RELOAD_AFTER_MS,
        reload: allowed,
      });
      if (!allowed) return;
      // A hung page can't run its own unload; it's ended and loaded again.
      // render-process-gone then reports "killed" and does the reload.
      endedForHang = true;
      win.webContents.forcefullyCrashRenderer();
    }, HANG_RELOAD_AFTER_MS);
  });
  win.on("responsive", () => {
    if (!hangTimer) return;
    clearHang();
    renderDiagnostics.recordMainEvent("browser_window_responsive", { window_id: windowId });
  });
  win.on("closed", clearHang);
}

/**
 * Terminals whose tiles no page of this generation reattached to are
 * stopped, so none runs unseen. Not when the page reattached nothing at all
 * while terminals were running: a page that failed to load its workdesk
 * shouldn't take every agent with it.
 */
function scheduleOrphanSweep(generation: number): void {
  if (orphanSweepTimer) clearTimeout(orphanSweepTimer);
  orphanSweepTimer = setTimeout(() => {
    orphanSweepTimer = null;
    if (generation !== rendererGeneration || !mainWindow) return;
    const running = ptyManager.runningIds();
    const knownTerminals = statePersistence.knownTerminalIds();
    // PTYs belonging to tiles on other (background) workdesks stay alive across
    // workdesk switches (T-116) and reloads; only sweep terminals gone from all workdesks.
    const orphans = ptyManager.unclaimedSince(generation).filter((id) => {
      const owner = ptyManager.ownerOf(id);
      return !owner || !knownTerminals.has(owner);
    });
    if (orphans.length === 0) return;
    if (orphans.length === running.length) {
      dbg(`terminal:orphan-sweep skipped: the page reattached none of ${running.length} running terminals`);
      renderDiagnostics.recordMainEvent("terminal_orphan_sweep_skipped", { running: running.length, generation });
      return;
    }
    for (const id of orphans) {
      dbg(`terminal:orphan-stopped ptyId=${id} pid=${ptyManager.getPid(id) ?? "null"} terminalId=${ptyManager.ownerOf(id) ?? "(none)"}`);
      void ptyManager.destroy(id);
    }
    renderDiagnostics.recordMainEvent("terminal_orphans_stopped", { count: orphans.length, generation });
  }, ORPHAN_SWEEP_AFTER_MS);
  orphanSweepTimer.unref?.();
}

const DEBUG_LOG = path.join(FEYNEST_DIR, "session-debug.log");
function dbg(msg: string) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  try {
    fs.appendFileSync(DEBUG_LOG, line);
  } catch {
    /* ignore */
  }
}

/**
 * Something is waiting on this agent, so it runs rather than sleeps: mail
 * held for it, a question it owes an answer to, or a task try under way.
 */
function keepsAwake(terminalId: string): boolean {
  return apiServer.wireMailbox.waiting(terminalId).length > 0 || apiServer.awaitsAnswer(terminalId) || taskRunner.hasActiveTry(terminalId);
}

/** Puts idle agents to sleep, as the person set in Settings → Agent (electron/agent-sleep.ts). */
const agentSleeper = new AgentSleeper({
  candidates: () => ptyManager.awakeIds().flatMap((ptyId) => {
    const terminalId = ptyManager.ownerOf(ptyId);
    if (!terminalId) return [];
    return [{
      ptyId,
      terminalId,
      lastActivityAt: ptyManager.lastActivityAt(ptyId),
      startedAt: ptyManager.processStartedAt(ptyId) ?? Date.now(),
      snapshot: telemetryService.getTerminalSnapshot(terminalId) ?? null,
      runningJobs: agentActivity.runningJobs(terminalId).length,
      mailWaiting: apiServer.wireMailbox.waiting(terminalId).length,
      awaitsAnswer: apiServer.awaitsAnswer(terminalId),
      activeTask: taskRunner.hasActiveTry(terminalId),
    }];
  }),
  afterMs: async () => {
    const win = mainWindow;
    if (!win || win.isDestroyed()) return null;
    const minutes = await win.webContents.executeJavaScript("window.__tcApi?.agentSleepMinutes?.() ?? null");
    if (!(typeof minutes === "number" && minutes > 0)) return null;
    // End-to-end tests (eval/perf/sleep-e2e.mjs) shorten the wait.
    const override = Number(process.env.FEYNEST_AGENT_SLEEP_AFTER_MS);
    return override > 0 ? override : minutes * 60_000;
  },
  launchFor: async (terminalId) => {
    const win = mainWindow;
    if (!win || win.isDestroyed()) return null;
    const liveSessionId = telemetryService.getTerminalSnapshot(terminalId)?.session_id ?? null;
    return (await win.webContents.executeJavaScript(
      `window.__tcApi?.sleepLaunchFor?.(${JSON.stringify(terminalId)}, ${JSON.stringify(liveSessionId)}) ?? null`,
    )) as Record<string, unknown> | null;
  },
  sleep: (ptyId, launch, quietSince) =>
    ptyManager.sleep(ptyId, () => prepareTerminalLaunch({ ...(launch as unknown as TerminalCreateRequest) }), quietSince),
  log: dbg,
});

/**
 * What one start of a terminal's process needs: the agent's tools
 * (bridge), its compaction limit and Feynest's own environment, added to
 * what the window asked for. Run again each time a sleeping agent wakes.
 * The launch's own temp files go when its process does.
 */
async function prepareTerminalLaunch(options: TerminalCreateRequest): Promise<PtyCreateOptions> {
    const cliDir = getCliDir();
    const loginEnv = await getLoginShellEnv();

    // Custom CLI / ACP terminal launch (T-99): main owns command & env lookup.
    let customEnv: Record<string, string> = {};
    if (options.terminalType === "custom") {
      const resolvedCustom = customAgentStore.resolveTerminalLaunch(options.customAgentId);
      options.shell = resolvedCustom.command;
      if (!options.args || options.args.length === 0) {
        options.args = resolvedCustom.args;
      }
      customEnv = resolvedCustom.env;
    }
    delete options.customAgentId;

    // Named Harness Profile overrides (T-98): resolved in main so secrets stay
    // strictly inside main-process env and never appear in renderer or argv.
    let profileEnv: Record<string, string | undefined> = {};
    let resolvedProfile: ReturnType<typeof harnessProfileStore.resolveLaunch> = null;
    if (options.profileId) {
      resolvedProfile = harnessProfileStore.resolveLaunch(options.profileId, {
        expectedHarnessId: options.terminalType,
        inheritedEnv: loginEnv,
        mode: "terminal",
      });
      if (resolvedProfile) {
        options.args = mergeProfileArgs(options.args ?? [], resolvedProfile.plan);
        profileEnv = resolvedProfile.plan.env;
      }
    }
    delete options.profileId;

    // Subscription Sign-in isolation env (T-105): applies to Claude/Codex terminals
    // (unless routed via an API Model Connection) and plain shells so CLI shims follow defaults.
    const accountEnv: Record<string, string | undefined> = {};
    if (
      (options.terminalType === "claude" || options.terminalType === "codex") &&
      !resolvedProfile?.connection
    ) {
      if (options.accountId && !accountRegistry.hasAccountForHarness(options.terminalType, options.accountId)) {
        throw new Error(
          `The sign-in (${options.accountId}) bound to this terminal was removed. Start a new terminal to use another sign-in.`,
        );
      }
      const resolvedAcct = accountRegistry.resolveLaunchAccount({
        harness: options.terminalType,
        explicitAccountId: options.accountId,
        profileAccountId: resolvedProfile?.profile.accountId,
        cwd: options.cwd,
      });
      if (resolvedAcct.isSystemDefault) {
        accountEnv[options.terminalType === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME"] = undefined;
      } else {
        Object.assign(accountEnv, resolvedAcct.env);
      }
    } else if (options.terminalType === "antigravity") {
      Object.assign(accountEnv, accountRegistry.antigravityLaunchEnv());
    } else if (options.terminalType === "shell") {
      const claudeDefault = accountRegistry.resolveLaunchAccount({
        harness: "claude",
        cwd: options.cwd,
        touchLastUsed: false,
      });
      const codexDefault = accountRegistry.resolveLaunchAccount({
        harness: "codex",
        cwd: options.cwd,
        touchLastUsed: false,
      });
      if (claudeDefault.isSystemDefault) accountEnv.CLAUDE_CONFIG_DIR = undefined;
      else Object.assign(accountEnv, claudeDefault.env);
      if (codexDefault.isSystemDefault) accountEnv.CODEX_HOME = undefined;
      else Object.assign(accountEnv, codexDefault.env);
      Object.assign(accountEnv, accountRegistry.antigravityLaunchEnv());
    }
    if (options.terminalId && options.accountId && cloudRegistry.get(options.terminalId)) cloudRegistry.bindAccount(options.terminalId, options.accountId);
    delete options.accountId;

    const mergedInheritedEnv: Record<string, string | undefined> = { ...loginEnv, ...profileEnv };
    for (const [k, v] of Object.entries(accountEnv)) {
      if (v === undefined) delete mergedInheritedEnv[k];
      else mergedInheritedEnv[k] = v;
    }

    const execution = options.terminalId ? cloudRegistry.get(options.terminalId) : null;
    if (execution?.location.kind === "vendor_cloud") {
      const provider = execution.location.provider;
      if (provider === "codex") throw new Error("Codex Cloud requires native Chat mode");
      if (options.terminalType !== provider || resolvedProfile?.connection) throw new Error("Cloud launch requires its matching vendor subscription");
      const request = cloudRegistry.getLaunchRequest(options.terminalId!)!;
      if (fs.realpathSync(options.cwd) !== fs.realpathSync(request.cwd)) throw new Error("Cloud folder does not match its registered target");
      if (execution.location.cloudSessionId || execution.observation.attachment === "detached" || execution.observation.reason === "Cloud launch requested. Do not retry automatically.") {
        throw new Error("This cloud launch was already attempted. Check the vendor before explicitly creating a new terminal.");
      }
      const launch = provider === "claude"
        ? buildClaudeCloudPtyLaunch({
            prompt: request.prompt,
            useLocalBundle: request.useLocalBundle,
            selfHostedPool: request.environmentId?.startsWith("ccpool_") ? request.environmentId : undefined,
            model: request.model,
            effort: request.effort,
          })
        : buildAgyCloudPtyLaunch({
            prompt: request.prompt,
            projectRef: request.projectRef,
            model: request.model,
            effort: request.effort,
            mode: request.mode,
          });
      const launchCwd = provider === "claude" && request.useLocalBundle ? handoffService.bundleCheckout(options.terminalId!, options.cwd) : options.cwd;
      // Persist the attempt before spawning, including the ambiguous failure case.
      cloudRegistry.claimCreate(options.terminalId!);
      cloudRegistry.update(options.terminalId!, { observation: { reason: "Cloud launch requested. Do not retry automatically.", lastConfirmedAt: Date.now() } });
      const cleanEnv: Record<string, string | undefined> = { ...accountEnv, ...launch.env };
      for (const key of Object.keys(mergedInheritedEnv)) if (/^(FEYNEST_|TACIT_|CONDUCTOR_)/.test(key)) cleanEnv[key] = undefined;
      for (const key of ["FEYNEST_TERMINAL_ID", "FEYNEST_TERMINAL_TOKEN", "FEYNEST_TERMINAL_TYPE", "FEYNEST_SOCKET", "FEYNEST_PORT_FILE", "FEYNEST_INSTANCE"]) cleanEnv[key] = undefined;
      return { ...options, cwd: launchCwd, shell: chatAgentCommand(provider), args: launch.args,
        extraPathEntries: getTerminalExtraPathEntries(cliDir, provider), envOverrides: cleanEnv };
    }

    if (options.terminalId && handoffService.sourceFrozen(options.terminalId)) throw new Error("Source is paused for handoff. Roll it back before restarting locally.");

    // Every agent terminal — manager, canvas worker, spawned worker — gets
    // the workspace tools through its adapter (shared/agent-adapters.ts).
    let bridgeEnv: Record<string, string> = {};
    let bridgeFiles: string[] = [];
    if (options.terminalId) {
      try {
        const plan = prepareBridgeLaunch({
          terminalType: options.terminalType,
          terminalId: options.terminalId,
          terminalToken: terminalCredentials.tokenFor(options.terminalId),
          serverPath: getFeynestBridgeCliPath(),
          portFile: PORT_FILE,
          inheritedEnv: mergedInheritedEnv,
          command: options.shell,
          memoryBrief: findAgentAdapter(options.terminalType)
            ? await memoryBriefText(options.terminalId, options.terminalType, options.cwd)
            : null,
        });
        if (plan) {
          const launch = applyLaunchPlan(options.args ?? [], plan);
          options.args = launch.args;
          bridgeEnv = launch.env;
          // Shared configs an agent owns (`keep`) outlive the terminal.
          bridgeFiles = plan.files.filter((file) => !file.keep).map((file) => file.path);
        }
      } catch (error) {
        // The terminal still opens — an agent without workspace tools is
        // still a usable agent — but never silently: the person is told
        // why, and the debug log keeps it.
        const reason = error instanceof Error ? error.message : String(error);
        dbg(
          `terminal:create tools-unavailable terminalId=${options.terminalId} type=${options.terminalType} reason=${reason}`,
        );
        sendToWindow(mainWindow, "terminal:tools-unavailable", {
          terminalId: options.terminalId,
          terminalType: options.terminalType,
          reason,
        });
      }
    }

    // The agent compacts itself earlier (shared/auto-compact.ts), unless
    // the person set their own limit or turned it off.
    let compactEnv: Record<string, string> = {};
    const compactAt = autoCompactSetting(options.autoCompactAt);
    if (options.terminalId && compactAt !== undefined) {
      try {
        const compact = await autoCompactLaunch(options.terminalType, compactAt, options.cwd, mergedInheritedEnv, options.args);
        if (compact.applied) {
          options.args = [...compact.args, ...(options.args ?? [])];
          compactEnv = compact.env;
        }
        if (!compact.applied && compact.why === "config-unavailable") {
          dbg(`terminal:create auto-compact-skipped terminalId=${options.terminalId} reason=${compact.reason}`);
          sendToWindow(mainWindow, "terminal:compaction-unavailable", {
            terminalId: options.terminalId, reason: compact.reason,
          });
        }
        if (compact.applied || compact.why !== "unsupported") dbg(`terminal:create auto-compact terminalId=${options.terminalId} ${compact.applied ? `at=${compactAt}` : `skipped=${compact.why}`}`);
      } catch (error) {
        dbg(`terminal:create auto-compact-failed terminalId=${options.terminalId} reason=${error instanceof Error ? error.message : String(error)}`);
        throw error;
      }
    }
    delete options.autoCompactAt;

    // Step B: Scoped interactive script execution for shell terminals.
    // Main resolves the script command by id from FolderConfigStore, verifies that
    // `options.cwd` is the repo or one of its registered worktrees, and enforces
    // trust gating — the renderer never passes raw shell commands.
    const folderScriptEnv: Record<string, string> = {};
    if (options.terminalType === "shell" && options.folderScript) {
      const { repoPath: scriptRepoPath, scriptId, branch, isPrimary } = options.folderScript;
      const membership = await resolveRegisteredWorktree(scriptRepoPath, options.cwd);
      if (!membership.ok) {
        throw new Error(membership.error);
      }
      const resolution = await folderConfigStore.resolveScriptForExecutionAsync(
        scriptRepoPath,
        scriptId,
      );
      if (!resolution) {
        throw new Error(`Script "${scriptId}" was not found for this folder.`);
      }
      if (resolution.requiresTrust) {
        throw new Error(
          `Script "${resolution.script.name}" is defined in ${resolution.repoConfigFormat ?? "detected repo"} config and must be trusted before running.`,
        );
      }
      const resolvedBranch =
        membership.branch || (typeof branch === "string" && branch.trim() ? branch.trim() : "HEAD");
      const wtEnv = buildWorktreeEnvVars({
        repoPath: membership.repoPath,
        worktreePath: membership.worktreePath,
        branch: resolvedBranch,
        isPrimary: membership.isPrimary || isPrimary === true,
      });
      Object.assign(folderScriptEnv, wtEnv, {
        CONDUCTOR_PORT: wtEnv.FEYNEST_PORT,
        CONDUCTOR_ROOT_PATH: wtEnv.FEYNEST_ROOT_PATH,
        CONDUCTOR_WORKSPACE_PATH: wtEnv.FEYNEST_WORKTREE_PATH,
        CONDUCTOR_WORKSPACE_NAME: wtEnv.FEYNEST_WORKSPACE_NAME,
        ROOT_WORKTREE_PATH: wtEnv.FEYNEST_ROOT_PATH,
        FEYNEST_RUN_CMD: resolution.script.command,
        FEYNEST_RUN_NAME: resolution.script.name,
      });
      if (process.platform === "win32") {
        options.shell = process.env.ComSpec || "cmd.exe";
        options.args = ["/k", "%FEYNEST_RUN_CMD%"];
      } else {
        const userShell = process.env.SHELL || "/bin/zsh";
        const isNonPosixShell = /(?:^|\/)(?:fish|nu|nushell|pwsh|csh|tcsh)$/i.test(userShell);
        // `trap : INT;` ensures Ctrl-C stops the running command (e.g. a dev server)
        // without terminating the zsh wrapper before it drops into an interactive prompt.
        const posixWrapper =
          'trap : INT; printf "\\033[1;33m▸ %s\\033[0m  \\033[2m(port %s)\\033[0m\\n" "$FEYNEST_RUN_NAME" "$FEYNEST_PORT"; eval "$FEYNEST_RUN_CMD"; _ec=$?; if [ $_ec -eq 0 ]; then printf "\\n\\033[32m✓ %s finished (exit 0)\\033[0m\\n" "$FEYNEST_RUN_NAME"; else printf "\\n\\033[31m✕ %s failed (exit %d)\\033[0m\\n" "$FEYNEST_RUN_NAME" "$_ec"; fi; unset FEYNEST_RUN_CMD FEYNEST_RUN_NAME; exec "${SHELL:-/bin/zsh}" -i';
        if (isNonPosixShell) {
          options.shell = "/bin/sh";
          options.args = ["-c", posixWrapper];
        } else {
          options.shell = userShell;
          options.args = ["-ic", posixWrapper];
        }
      }
    }
    delete options.folderScript;

    return {
      ...options,
      extraPathEntries: getTerminalExtraPathEntries(
        cliDir,
        options.terminalType,
      ),
      shellIntegrationDir: SHELL_INTEGRATION_DIR,
      envOverrides: {
        ...customEnv,
        ...accountEnv,
        ...profileEnv,
        ...bridgeEnv,
        ...compactEnv,
        ...folderScriptEnv,
        ...(options.terminalId && terminalToolPacks.has(options.terminalId)
          ? { [TOOL_PACK_ENV]: terminalToolPacks.get(options.terminalId) }
          : {}),
        ...(hookSocketPath ? { FEYNEST_SOCKET: hookSocketPath } : {}),
      },
      ...(workerDaemonActive && workerDaemonClient && options.origin === "agent" && findAgentAdapter(options.terminalType)
        ? {
            daemonize: true,
            daemonMeta: {
              ...(options.terminalType ? { provider: options.terminalType } : {}),
              ...(options.terminalId && terminalToolPacks.has(options.terminalId) ? { toolPack: terminalToolPacks.get(options.terminalId) } : {}),
            },
            onExistingWorker: (meta: DaemonSessionMeta) => restoreToolPack(options.terminalId, meta),
          }
        : {}),
      // The agent has read its per-launch config by now; don't let one
      // file per launch accumulate in the temp folder.
      onProcessExit: () => {
        for (const file of bridgeFiles) fs.rmSync(file, { force: true });
      },
    };
}

/** A worker that outlived the app keeps the tools it was given, never more. */
function restoreToolPack(terminalId: string | undefined, meta: DaemonSessionMeta): void {
  if (terminalId && meta.toolPack) terminalToolPacks.set(terminalId, normalizeToolPack(meta.toolPack));
}

/** The agents whose sessions telemetry can read. */
function telemetryProvider(terminalType: string | undefined): "claude" | "codex" | "wuu" | "unknown" {
  return terminalType === "claude" || terminalType === "codex" || terminalType === "wuu" ? terminalType : "unknown";
}

/** What the window asks for when it starts a terminal (preload terminal.create). */
interface TerminalCreateRequest {
        cwd: string;
        shell?: string;
        args?: string[];
        terminalId?: string;
        terminalType?: string;
        /** "agent" when an agent spawned it; see RecordNodes. */
        origin?: string;
        theme?: "dark" | "light";
        /** The tile's measured size; checked by PtyManager, 80×24 without it. */
        cols?: number;
        rows?: number;
        workflowId?: string;
        assignmentId?: string;
        repoPath?: string;
        /** The agent's own auto-compact limit (Settings); validated here. */
        autoCompactAt?: unknown;
        /** Restore it asleep: an agent resuming a session starts when it's needed. */
        asleep?: boolean;
        /** Optional Named Harness Profile id (T-98) resolved in main process. */
        profileId?: string;
        /** Optional Custom CLI / ACP Registry agent id (T-99) resolved in main process. */
        customAgentId?: string;
        /** Optional bound Subscription Sign-in account id (T-105) resolved in main process. */
        accountId?: string;
        /** Optional Step B folder script reference resolved & trust-checked in main. */
        folderScript?: {
          repoPath: string;
          scriptId: string;
          branch?: string;
          isPrimary?: boolean;
        };
}

/** Reattaches workers the detached service kept running, then settles every delegation the last launch left open. */
async function findSurvivingWorkers(): Promise<void> {
  const { aliveTerminalIds, exitedTargets, forgetExits } = await ptyManager.reattachFromDaemon((ptyId, info) => {
    const { terminalId } = info;
    restoreToolPack(terminalId, info);
    telemetryService.registerTerminal({
      terminalId,
      worktreePath: info.cwd,
      provider: telemetryProvider(info.provider),
      agentTerminal: !!info.provider && info.provider !== "shell" && info.provider !== "lazygit",
      ptyId,
      shellPid: info.pid,
    });
    telemetryService.recordPtyCreated({ terminalId, ptyId, shellPid: info.pid });
    agentActivity.ptyCreated(terminalId);
    ptyManager.onData(ptyId, (data: string) => {
      ptyManager.captureOutput(ptyId, data);
      observeCloudPtyOutput(terminalId, data);
      telemetryService.recordPtyOutputByPtyId(ptyId, data);
      if (data.length > 0) nodeWatches.noteProcessOutput(terminalId);
      outputBatcher.push(ptyId, data);
    });
    ptyManager.onExit(ptyId, (exitCode: number) => {
      const current = ptyManager.findByTerminal(terminalId);
      if (current === ptyId || current === undefined) terminalToolPacks.delete(terminalId);
      cloudPtyExited(terminalId);
      delegationLifecycle.exited(terminalId, exitCode);
      telemetryService.recordPtyExitByPtyId(ptyId, exitCode);
      sendToWindow(mainWindow, "terminal:exit", ptyId, exitCode);
    });
  });
  const reconciled = delegationStore.reconcileOnRestart(aliveTerminalIds, exitedTargets, (id) => agentActivity.activity(id)?.turn.state === "ended");
  dbg(`delegations after restart: alive=${reconciled.resumedRunning.length} completedWhileClosed=${reconciled.completedWhileClosed.length} interrupted=${reconciled.interrupted.length}`);
  for (const rec of reconciled.resumedRunning) survivedRestart.add(`${rec.subscriberId}|${rec.targetId}`);
  for (const wake of restartWakes(reconciled)) {
    wakeOutbox.enqueue(wake);
    if (wake.targetId) restartReported.add(`${wake.subscriberId}|${wake.targetId}`);
  }
  // One that finished its turn while the app was closed gives no news of it now.
  delegationLifecycle.reconcile();
  // Only now are those exits recorded here.
  await forgetExits();
}

function setupIpc() {
  const cloudSender = (event: Electron.IpcMainInvokeEvent) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error("Cloud actions require the app window");
  };
  const cloudFolder = async (cwd: unknown): Promise<string> => {
    if (typeof cwd !== "string" || cwd.length > 4096 || !path.isAbsolute(cwd) || !fs.statSync(cwd).isDirectory()) throw new Error("Invalid cloud folder");
    const canonical = fs.realpathSync(cwd);
    for (const root of statePersistence.workdeskFolders()) {
      if (!fs.existsSync(root)) continue;
      if (fs.realpathSync(root) === canonical || (await resolveRegisteredWorktree(root, canonical)).ok) return canonical;
    }
    throw new Error("Select a folder already registered with a workdesk");
  };
  const claudeOperation = async (terminalId: unknown) => {
    validateCloudTerminalId(terminalId);
    const execution = cloudRegistry.get(terminalId);
    if (execution?.location.kind !== "vendor_cloud" || execution.location.provider !== "claude" || !execution.location.cloudSessionId) throw new Error("No Claude cloud session is registered");
    const request = cloudRegistry.getLaunchRequest(terminalId)!;
    const cwd = await cloudFolder(request.cwd);
    const account = accountRegistry.resolveLaunchAccount({ harness: "claude", explicitAccountId: execution.location.providerAccountRef ?? terminalBoundAccounts.get(terminalId), cwd });
    const spec = await buildLaunchSpec({ cwd, shell: "claude", args: [], terminalType: "claude",
      extraPathEntries: getTerminalExtraPathEntries(getCliDir(), "claude"),
      envOverrides: account.isSystemDefault ? { CLAUDE_CONFIG_DIR: undefined } : account.env });
    for (const key of Object.keys(spec.env)) if (/^(FEYNEST_|TACIT_|CONDUCTOR_)/.test(key)) delete spec.env[key];
    return { sessionId: execution.location.cloudSessionId, cwd, command: spec.file, env: spec.env };
  };
  ipcMain.handle("cloud:getProfiles", (event) => { cloudSender(event); return getAllVendorCloudProfiles(); });
  ipcMain.handle("cloud:getCapabilities", (event) => { cloudSender(event); return agentCapabilitiesCache.list(); });
  ipcMain.handle("cloud:getExecution", (event, id: unknown) => { cloudSender(event); validateCloudTerminalId(id); return cloudRegistry.get(id); });
  ipcMain.handle("cloud:listExecutions", (event) => { cloudSender(event); return cloudRegistry.list(); });
  ipcMain.handle("cloud:registerExecution", async (event, id: unknown, value: unknown) => {
    cloudSender(event); validateCloudTerminalId(id); validateCloudLaunchRequest(value);
    const cwd = await cloudFolder(value.cwd);
    if (value.provider === "claude" && !value.environmentId?.startsWith("ccpool_")) {
      const ready = await checkClaudeCloudRepoReady(cwd);
      if (!ready.ok) throw new Error(ready.error);
    }
    const live = ptyManager.findByTerminal(id) !== undefined || chatEngine.isRunning(id);
    if (live && !cloudRegistry.get(id)) throw new Error("Use a new terminal for cloud execution");
    const alreadyRegistered = cloudRegistry.get(id);
    const binding = value.prompt ? handoffService.bindDestination(id, { ...value, cwd }, !!alreadyRegistered) : null;
    try { return cloudRegistry.register(id, { ...value, cwd }); }
    catch (error) { if (binding && !alreadyRegistered) handoffService.destinationRegistrationFailed(binding); throw error; }
  });
  ipcMain.handle("cloud:updateExecution", (event, id: unknown, patch: unknown) => {
    cloudSender(event); validateCloudTerminalId(id); validateCloudPatch(patch); return cloudRegistry.update(id, patch);
  });
  ipcMain.handle("cloud:sendClaudeFollowUp", async (event, id: unknown, text: unknown) => {
    cloudSender(event);
    if (typeof text !== "string" || !text.trim() || text.length > 100_000 || text.includes("\0")) throw new Error("Invalid follow-up text");
    const result = await sendClaudeCloudFollowUp({ ...await claudeOperation(id), text });
    if (result.ok && typeof id === "string") cloudRegistry.update(id, { ...(result.url ? { cloudUrl: result.url } : {}), observation: {
      remoteState: "unknown", certainty: "last_known", reason: "Follow-up queued. Completion must be checked at the vendor.", lastConfirmedAt: Date.now(),
    } });
    return result;
  });
  ipcMain.handle("cloud:teleportClaude", async (event, id: unknown, cwd: unknown) => {
    cloudSender(event);
    const operation = await claudeOperation(id);
    if (await cloudFolder(cwd) !== operation.cwd) throw new Error("Bring to Mac must use the registered session folder");
    return teleportClaudeCloudSession(operation);
  });
  ipcMain.handle("cloud:openVendorUrl", async (event, url: unknown) => {
    cloudSender(event);
    try { await cloudRegistry.openVendorUrl(url as string, (target) => shell.openExternal(target)); return { ok: true }; }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) }; }
  });
  ipcMain.handle(
    "terminal:create",
    async (
      _event,
      options: TerminalCreateRequest,
    ) => {
      if (!mainWindow || mainWindow.isDestroyed() || _event.sender !== mainWindow.webContents || _event.senderFrame !== mainWindow.webContents.mainFrame) {
        throw new Error("Terminal creation requires the app window");
      }
      if (options.terminalId && handoffService.sourceFrozen(options.terminalId)) throw new Error("Source is paused for handoff. Roll back the handoff before restarting locally.");
      if (options.autoCompactAt !== undefined && autoCompactSetting(options.autoCompactAt) === undefined) {
        throw new Error("Invalid terminal compaction setting");
      }
      if (options.profileId !== undefined && (typeof options.profileId !== "string" || !PROFILE_ID_RE.test(options.profileId))) {
        throw new Error("Invalid terminal profile id");
      }
      if (options.customAgentId !== undefined && (typeof options.customAgentId !== "string" || !CUSTOM_AGENT_ID_RE.test(options.customAgentId))) {
        throw new Error("Invalid custom agent id");
      }
      if (options.accountId !== undefined && !isValidAccountId(options.accountId)) {
        throw new Error("Invalid account id");
      }
      if (options.folderScript !== undefined) {
        const fsOpt = options.folderScript as unknown;
        const rec = fsOpt && typeof fsOpt === "object" ? (fsOpt as Record<string, unknown>) : null;
        if (
          !rec ||
          typeof rec.repoPath !== "string" ||
          typeof rec.scriptId !== "string" ||
          !rec.repoPath.trim() ||
          !rec.scriptId.trim() ||
          (rec.branch !== undefined && typeof rec.branch !== "string") ||
          (rec.isPrimary !== undefined && typeof rec.isPrimary !== "boolean")
        ) {
          throw new Error("Invalid folder script launch payload");
        }
      }
      await survivorsFound;
      dbg(
        `terminal:create shell=${options.shell ?? "(default)"} args=${JSON.stringify(options.args)} cwd=${options.cwd}${options.asleep ? " asleep" : ""}`,
      );

      // One process per terminal: if this tile's last one is still running
      // (it couldn't be reattached), it's stopped before the new one starts.
      const previous = options.terminalId ? ptyManager.findByTerminal(options.terminalId) : undefined;
      if (previous !== undefined) {
        dbg(`terminal:create replacing ptyId=${previous} pid=${ptyManager.getPid(previous) ?? "null"} terminalId=${options.terminalId}`);
        // PtyManager serializes replacement, including concurrent creates.
      }

      // Bind concrete accountId before create/createAsleep so terminals survive default switches
      // across sleep/wake and app restarts (T-105).
      let boundAccountId: string | undefined;
      if (options.terminalType === "claude" || options.terminalType === "codex") {
        const profileObj = options.profileId ? harnessProfileStore.getProfile(options.profileId) : null;
        if (!profileObj?.connectionId) {
          if (options.accountId && !accountRegistry.hasAccountForHarness(options.terminalType, options.accountId)) {
            throw new Error(
              `The sign-in (${options.accountId}) bound to this terminal was removed. Start a new terminal to use another sign-in.`,
            );
          }
          const resolvedAcct = accountRegistry.resolveLaunchAccount({
            harness: options.terminalType,
            explicitAccountId: options.accountId,
            profileAccountId: profileObj?.accountId,
            cwd: options.cwd,
            touchLastUsed: !options.asleep,
          });
          boundAccountId = resolvedAcct.accountId;
        }
      }

      // An agent restored asleep starts when something is sent to it, or
      // it's woken (electron/pty-manager.ts sleepers): its launch is
      // prepared then, with the tools, memory brief and size of that moment.
      const asleep = options.asleep === true && !!options.terminalId && !!findAgentAdapter(options.terminalType) && !keepsAwake(options.terminalId);
      const { asleep: _asleep, ...rawLaunchOptions } = options;
      const launchOptions: TerminalCreateRequest = {
        ...rawLaunchOptions,
        ...(boundAccountId ? { accountId: boundAccountId } : {}),
      };
      const ptyId = asleep
        ? await ptyManager.createAsleep(
            { terminalId: options.terminalId!, cols: options.cols, rows: options.rows },
            () => prepareTerminalLaunch({ ...launchOptions }),
          )
        : await ptyManager.create(await prepareTerminalLaunch({ ...launchOptions }));
      const pid = ptyManager.getPid(ptyId);
      ptyManager.claim(ptyId, rendererGeneration);
      dbg(`terminal:create => ptyId=${ptyId} pid=${pid ?? "null"}${asleep ? " (asleep)" : ""}`);
      const terminalId = options.terminalId ?? `pty-${ptyId}`;
      if (boundAccountId) {
        terminalBoundAccounts.set(terminalId, boundAccountId);
      } else {
        terminalBoundAccounts.delete(terminalId);
      }
      if (options.terminalType && options.terminalType !== "shell") {
        const prof = options.profileId ? harnessProfileStore.getProfile(options.profileId) : null;
        launchLedger.recordLaunch({
          terminalId,
          harness: options.terminalType,
          ...(boundAccountId ? { accountId: boundAccountId } : {}),
          ...(prof?.connectionId ? { connectionId: prof.connectionId } : {}),
          ...(options.profileId ? { profileId: options.profileId } : {}),
          ...(options.cwd ? { cwd: options.cwd } : {}),
        });
      }
      recordNodes.created(terminalId, options.terminalType, options.origin);
      // Back from its chat, it's the same agent.
      if (!telemetryService.getTerminalSnapshot(terminalId)?.moving) {
        nodeEvents.append(`terminal:${terminalId}`, "spawned", {
          ...(options.terminalType ? { harness: options.terminalType } : {}),
        });
      }
      telemetryService.registerTerminal({
        terminalId,
        worktreePath: options.cwd,
        provider: telemetryProvider(options.terminalType),
        // Any agent, custom CLIs included; plain shells and lazygit are never read for failures (T-107).
        agentTerminal: !!options.terminalType && options.terminalType !== "shell" && options.terminalType !== "lazygit",
        workflowId: options.workflowId,
        assignmentId: options.assignmentId,
        repoPath: options.repoPath,
        ptyId,
        shellPid: pid ?? null,
      });
      telemetryService.recordPtyCreated({
        terminalId,
        ptyId,
        shellPid: pid ?? null,
      });
      agentActivity.ptyCreated(terminalId);
      ptyManager.onData(ptyId, (data: string) => {
        ptyManager.captureOutput(ptyId, data);
        observeCloudPtyOutput(terminalId, data);
        telemetryService.recordPtyOutputByPtyId(ptyId, data);
        if (data.length > 0) nodeWatches.noteProcessOutput(terminalId);
        outputBatcher.push(ptyId, data);
      });
      ptyManager.onExit(ptyId, (exitCode: number) => {
        dbg(
          `terminal:exit ptyId=${ptyId} pid=${ptyManager.getPid(ptyId) ?? pid ?? "null"} exitCode=${exitCode}`,
        );
        if (ptyManager.findByTerminal(terminalId) === ptyId || ptyManager.findByTerminal(terminalId) === undefined) {
          terminalBoundAccounts.delete(terminalId);
          terminalToolPacks.delete(terminalId);
        }
        cloudPtyExited(terminalId);
        delegationLifecycle.exited(terminalId, exitCode);
        telemetryService.recordPtyExitByPtyId(ptyId, exitCode);
        sendToWindow(mainWindow, "terminal:exit", ptyId, exitCode);
      });
      return { ptyId, ...(boundAccountId ? { accountId: boundAccountId } : {}) };
    },
  );


  const scopedHandoff = async (id: unknown) => {
    validateHandoffId(id); const record = handoffService.getHandoff(id);
    if (record) await cloudFolder(record.cwd);
    return record;
  };
  ipcMain.handle("cloudHandoff:preflightMoveToCloud", async (event, request: unknown) => {
    cloudSender(event); validateMoveRequest(request); const cwd = await cloudFolder(request.cwd);
    return handoffService.preflightMoveToCloud({ ...request, cwd });
  });
  ipcMain.handle("cloudHandoff:startMoveToCloud", async (event, request: unknown) => {
    cloudSender(event); validateMoveRequest(request, true); const cwd = await cloudFolder(request.cwd);
    return handoffService.startMoveToCloud({ ...request, cwd });
  });
  ipcMain.handle("cloudHandoff:rollbackHandoff", async (event, id: unknown) => {
    cloudSender(event); const record = await scopedHandoff(id);
    return record ? handoffService.rollbackHandoff(record.handoffId) : { ok: false, error: "Unknown handoff" };
  });
  ipcMain.handle("cloudHandoff:preflightBringToMac", async (event, request: unknown) => {
    cloudSender(event); validateBringRequest(request); const cwd = await cloudFolder(request.cwd);
    return handoffService.preflightBringToMac({ ...request, cwd });
  });
  ipcMain.handle("cloudHandoff:listRemoteBranches", async (event, request: unknown) => {
    cloudSender(event); validateListRemoteBranchesRequest(request); const cwd = await cloudFolder(request.cwd);
    return handoffService.listRemoteBranches({ ...request, cwd });
  });
  ipcMain.handle("cloudHandoff:executeBringToMac", async (event, request: unknown) => {
    cloudSender(event); validateBringRequest(request, true); const cwd = await cloudFolder(request.cwd);
    return handoffService.executeBringToMac({ ...request, cwd });
  });
  ipcMain.handle("cloudHandoff:listHandoffs", async (event) => {
    cloudSender(event);
    const visible = [];
    for (const record of handoffService.listHandoffs()) {
      try {
        await cloudFolder(record.cwd);
        visible.push(record);
      } catch {
        // Records from other workdesks or removed folders stay hidden instead of failing hydration.
      }
    }
    return visible;
  });
  ipcMain.handle("cloudHandoff:getHandoff", async (event, id: unknown) => { cloudSender(event); return scopedHandoff(id); });

  // Cloud handoff IPC registration ends here.

  ipcMain.handle("alwaysOnHost:getConfig", async (event) => { cloudSender(event); return alwaysOnHostClient.getConfig(); });
  ipcMain.handle("alwaysOnHost:getStatus", async (event) => { cloudSender(event); return alwaysOnHostClient.getStatus(); });
  ipcMain.handle("alwaysOnHost:startLocal", async (event) => { cloudSender(event); return alwaysOnHostClient.startLocal(); });
  ipcMain.handle("alwaysOnHost:stopLocal", async (event) => { cloudSender(event); return alwaysOnHostClient.stopLocal(); });
  ipcMain.handle("alwaysOnHost:configureRemote", async (event, request: unknown) => { cloudSender(event); return alwaysOnHostClient.configureRemote(request); });
  ipcMain.handle("alwaysOnHost:resetToLocal", async (event) => { cloudSender(event); return alwaysOnHostClient.resetToLocal(); });
  ipcMain.handle("alwaysOnHost:listPullIntents", async (event) => { cloudSender(event); return alwaysOnHostClient.listPullIntents(); });
  ipcMain.handle("alwaysOnHost:enqueuePullIntent", async (event, request: { cwd?: unknown } | null | undefined) => {
    cloudSender(event);
    const cwd = await cloudFolder(request?.cwd);
    return alwaysOnHostClient.enqueuePullIntent({ ...request, cwd });
  });
  ipcMain.handle("alwaysOnHost:cancelPullIntent", async (event, id: unknown) => { cloudSender(event); return alwaysOnHostClient.cancelPullIntent(id); });
  ipcMain.handle("alwaysOnHost:getServiceTemplate", async (event, platform: unknown) => { cloudSender(event); return alwaysOnHostClient.getServiceTemplate(platform); });
  ipcMain.handle("alwaysOnHost:listAgents", async (event) => { cloudSender(event); return alwaysOnHostClient.listAgents(); });
  ipcMain.handle("alwaysOnHost:startAgent", async (event, request: { cwd?: unknown } | null | undefined) => {
    cloudSender(event);
    const config = await alwaysOnHostClient.getConfig();
    if (config?.isLocal !== false) {
      const cwd = await cloudFolder(request?.cwd);
      return alwaysOnHostClient.startAgent({ ...request, cwd });
    }
    if (!request || typeof request.cwd !== "string" || !path.isAbsolute(request.cwd) || request.cwd.length > 4096 || /[\x00-\x1f\x7f]/.test(request.cwd)) {
      throw new Error("Invalid cloud folder");
    }
    return alwaysOnHostClient.startAgent(request);
  });
  ipcMain.handle("alwaysOnHost:getAgentDetail", async (event, sessionKey: unknown) => { cloudSender(event); return alwaysOnHostClient.getAgentDetail(sessionKey); });
  ipcMain.handle("alwaysOnHost:sendAgentMessage", async (event, sessionKey: unknown, text: unknown) => { cloudSender(event); return alwaysOnHostClient.sendAgentMessage(sessionKey, text); });
  ipcMain.handle("alwaysOnHost:stopAgent", async (event, sessionKey: unknown) => { cloudSender(event); return alwaysOnHostClient.stopAgent(sessionKey); });
  ipcMain.handle("alwaysOnHost:answerAgent", async (event, sessionKey: unknown, request: unknown) => { cloudSender(event); return alwaysOnHostClient.answerAgent(sessionKey, request); });
  ipcMain.handle("alwaysOnHost:getMobileStatus", async (event) => { cloudSender(event); return alwaysOnHostClient.getMobileStatus(); });
  ipcMain.handle("alwaysOnHost:setMobileEnabled", async (event, enabled: unknown) => { cloudSender(event); return alwaysOnHostClient.setMobileEnabled(enabled); });
  ipcMain.handle("alwaysOnHost:startMobilePairing", async (event) => { cloudSender(event); return alwaysOnHostClient.startMobilePairing(); });
  ipcMain.handle("alwaysOnHost:cancelMobilePairing", async (event) => { cloudSender(event); return alwaysOnHostClient.cancelMobilePairing(); });
  // Always-on host IPC registration ends here.

  // Stagger redraw nudges across concurrent terminal attaches (e.g. returning
  // to a heavy workdesk) so multiple TUI agents don't repaint on the same frame.
  let attachRedrawSlot = 0;
  let attachRedrawResetTimer: ReturnType<typeof setTimeout> | null = null;
  function nextAttachRedrawDelay(): number {
    const delay = 50 + attachRedrawSlot * 40;
    attachRedrawSlot += 1;
    if (attachRedrawResetTimer) clearTimeout(attachRedrawResetTimer);
    attachRedrawResetTimer = setTimeout(() => {
      attachRedrawSlot = 0;
      attachRedrawResetTimer = null;
    }, 1000);
    attachRedrawResetTimer.unref?.();
    return delay;
  }

  // A tile in a new page (reopened window, reload, crash) finds the process
  // it already has instead of starting another (T-22). Only by its own tile
  // id, only from the app's window; nothing is started here.
  ipcMain.handle("terminal:attach", async (event, terminalId: unknown) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) {
      throw new Error("Terminal attach requires the app window");
    }
    if (typeof terminalId !== "string" || terminalId.length === 0 || terminalId.length > 200) {
      throw new Error("Invalid terminal id");
    }
    await survivorsFound;
    const ptyId = ptyManager.findByTerminal(terminalId);
    if (ptyId === undefined) return null;
    // Anything already read into the replay but not yet sent would reach
    // the page twice: send it now, while no tile is listening for it.
    outputBatcher.flush();
    const replay = ptyManager.getReplay(ptyId);
    const pid = ptyManager.getPid(ptyId) ?? null;
    ptyManager.claim(ptyId, rendererGeneration);
    const sessionId = telemetryService.getTerminalSnapshot(terminalId)?.session_id ?? null;
    const asleep = ptyManager.isAsleep(ptyId);
    dbg(`terminal:attach terminalId=${terminalId} => ptyId=${ptyId} pid=${pid ?? "null"} replayChars=${replay.length}${asleep ? " (asleep)" : ""}`);
    // Only nudge a redraw for awake terminals whose replay was truncated or
    // that are running an alternate-screen TUI, and stagger concurrent attaches
    // so returning to a heavy workdesk doesn't trigger a redraw storm.
    if (!asleep && ptyManager.needsRedraw(ptyId)) {
      const delayMs = nextAttachRedrawDelay();
      setTimeout(() => ptyManager.redraw(ptyId), delayMs);
    }
    return { ptyId, pid, replay, size: ptyManager.getSize(ptyId) ?? null, sessionId, asleep };
  });

  // Destroys a background workdesk terminal's live PTY by terminalId (e.g., when
  // deleting an inactive workdesk so no PTY leaks after T-116).
  ipcMain.handle("terminal:destroy-by-terminal", async (event, terminalId: unknown) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) {
      throw new Error("Terminal destroy requires the app window");
    }
    if (typeof terminalId !== "string" || terminalId.length === 0 || terminalId.length > 200) {
      throw new Error("Invalid terminal id");
    }
    const ptyId = ptyManager.findByTerminal(terminalId);
    telemetryService.detachSessionSource(terminalId);
    if (ptyId === undefined) return;
    dbg(`terminal:destroy-by-terminal terminalId=${terminalId} => ptyId=${ptyId}`);
    await ptyManager.destroy(ptyId);
  });

  // Wakes a sleeping agent before anything is typed: when its tile is
  // focused, so it's up by the time the person writes.
  ipcMain.handle("terminal:wake", (event, ptyId: unknown) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return false;
    if (typeof ptyId !== "number" || !ptyManager.isAsleep(ptyId)) return false;
    void ptyManager.wake(ptyId);
    return true;
  });

  ptyManager.onWake((ptyId, pid) => {
    const terminalId = ptyManager.ownerOf(ptyId);
    dbg(`terminal:woke ptyId=${ptyId} pid=${pid} terminalId=${terminalId ?? "(none)"}`);
    if (terminalId) {
      telemetryService.recordPtyCreated({ terminalId, ptyId, shellPid: pid });
    }
    sendToWindow(mainWindow, "terminal:woke", ptyId, pid);
  });
  ptyManager.onSleep((ptyId) => {
    const terminalId = ptyManager.ownerOf(ptyId);
    dbg(`terminal:slept ptyId=${ptyId} terminalId=${terminalId ?? "(none)"}`);
    if (terminalId) {
      telemetryService.recordPtySlept(ptyId);
    }
    sendToWindow(mainWindow, "terminal:slept", ptyId);
  });
  ptyManager.onWakeFailed((ptyId, error) => {
    dbg(`terminal:wake-failed ptyId=${ptyId} error=${error}`);
    sendToWindow(mainWindow, "terminal:wake-failed", ptyId, error);
  });

  ipcMain.on("terminal:input", (_event, ptyId: number, data: string) => {
    ptyManager.write(ptyId, data);
    const tid = telemetryService.terminalForPty(ptyId);
    const hadDraft = tid ? telemetryService.hasDraftPending(tid) : false;
    telemetryService.recordPtyInputByPtyId(ptyId, data);
    if (tid && hadDraft && !telemetryService.hasDraftPending(tid)) {
      wakeOutbox.pokeSubscriber(tid);
    }
  });

  ipcMain.on(
    "terminal:resize",
    (_event, ptyId: number, cols: number, rows: number) => {
      ptyManager.resize(ptyId, cols, rows);
    },
  );

  ipcMain.on("terminal:theme-changed", (_event, ptyId: number) => {
    ptyManager.notifyThemeChanged(ptyId);
  });

  ipcMain.handle("terminal:destroy", async (_event, ptyId: number) => {
    // A sleeping one has no process whose exit would say it's gone.
    const asleep = ptyManager.isAsleep(ptyId);
    await ptyManager.destroy(ptyId);
    if (asleep) telemetryService.recordPtyExitByPtyId(ptyId, 0);
  });

  ipcMain.handle("terminal:get-pid", (_event, ptyId: number) => {
    const pid = ptyManager.getPid(ptyId) ?? null;
    dbg(`terminal:get-pid ptyId=${ptyId} => pid=${pid}`);
    return pid;
  });

  ipcMain.handle("terminal:detect-cli", async (_event, ptyId: number) => {
    const shellPid = ptyManager.getPid(ptyId);
    if (!shellPid) return null;
    return detectCli(shellPid);
  });

  ipcMain.handle("terminal:wait-cli-detection", async (event) => {
    if (!isMainWindowSender(event)) throw new Error("CLI detection is only available to the app window");
    await waitForCliDetection();
  });

  ipcMain.handle("session:get-codex-latest", () => {
    try {
      return readLatestCodexSessionId();
    } catch (err) {
      console.warn(
        "[session:get-codex-latest] failed to read session index:",
        err,
      );
      return null;
    }
  });

  ipcMain.handle("session:wait-discovery-poll", async (event, provider: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("Session discovery is only available to the app window");
    await waitForSessionDiscoveryPoll(provider);
  });

  ipcMain.handle(
    "session:find-codex",
    (_event, cwd: string, startedAt?: string, createdSince?: unknown) => {
      return findBestCodexSession(
        cwd,
        startedAt,
        undefined,
        typeof createdSince === "string" ? createdSince : undefined,
      );
    },
  );

  ipcMain.handle("session:get-claude-by-pid", (_event, pid: number) => {
    try {
      const sessionFile = path.join(
        os.homedir(),
        ".claude",
        "sessions",
        `${pid}.json`,
      );
      const exists = fs.existsSync(sessionFile);
      dbg(
        `session:get-claude-by-pid pid=${pid} file=${sessionFile} exists=${exists}`,
      );
      if (!exists) {
        const sessDir = path.join(os.homedir(), ".claude", "sessions");
        try {
          const files = fs
            .readdirSync(sessDir)
            .filter((f) => f.endsWith(".json"));
          dbg(`  session files in dir: ${files.join(", ")}`);
        } catch {
          /* ignore */
        }
        return null;
      }
      const data = JSON.parse(fs.readFileSync(sessionFile, "utf-8"));
      dbg(`  found sessionId=${data.sessionId}`);
      return data.sessionId as string;
    } catch (err) {
      dbg(`  ERROR: ${err}`);
      return null;
    }
  });

  ipcMain.handle(
    "session:find-claude",
    (event, cwd: unknown, startedAt?: unknown, pid?: unknown, terminalId?: unknown) => {
      if (!isMainWindowSender(event) || typeof cwd !== "string" || !path.isAbsolute(cwd)) return null;
      if (startedAt !== undefined && (typeof startedAt !== "string" || !Number.isFinite(Date.parse(startedAt)))) return null;
      if (pid !== undefined && pid !== null && (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0)) return null;
      if (terminalId !== undefined && (typeof terminalId !== "string" || !terminalId)) return null;
      const held = new Set([
        ...telemetryService.sessionsHeldByOthers("claude", terminalId ?? null),
        ...chatEngine.sessionsHeldByOthers("claude", terminalId ?? null),
      ]);
      return findBestClaudeSession(cwd, startedAt, pid, undefined, held);
    },
  );

  ipcMain.handle(
    "session:find-wuu",
    (_event, cwd: string, startedAt?: string) => {
      return findBestWuuSession(cwd, startedAt);
    },
  );

  ipcMain.handle(
    "session:find-kimi",
    (_event, cwd: string, startedAt?: string) => {
      return findBestKimiSession(cwd, startedAt);
    },
  );

  ipcMain.handle("session:find-antigravity", (_event, terminalId: string) => {
    if (typeof terminalId !== "string" || !terminalId) return null;
    return findAntigravityConversation(terminalId);
  });

  ipcMain.handle(
    "session:find-opencode",
    (_event, cwd: string, startedAt?: string, terminalId?: unknown) => {
      const self = typeof terminalId === "string" && terminalId ? terminalId : null;
      return findBestOpenCodeSession(cwd, startedAt, undefined, telemetryService.sessionsHeldByOthers("opencode", self));
    },
  );

  // A terminal still looking for its OpenCode session waits for OpenCode's
  // next database write; see electron/opencode-activity.ts.
  const openCodeActivity = new OpenCodeActivity(getOpenCodeDbPath());
  ipcMain.handle("session:wait-opencode-write", async (event) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return;
    await openCodeActivity.next();
  });

  ipcMain.handle(
    "session:get-permission-mode",
    (_event, sessionId: string, cwd: string) => {
      return readClaudeSessionPermissionMode(sessionId, cwd);
    },
  );

  ipcMain.handle(
    "session:get-bypass-state",
    (_event, type: string, sessionId: string, cwd: string) => {
      // null: the session doesn't record its mode yet. A new session's file
      // has no prompt line at SessionStart, and reading that as "approvals
      // on" cleared a worker's launch setting (T15.1).
      if (type === "claude") {
        const mode = readClaudeSessionPermissionMode(sessionId, cwd);
        return mode === null ? null : mode === "bypassPermissions";
      }
      if (type === "codex") {
        return readCodexSessionBypassState(sessionId, cwd);
      }
      return false;
    },
  );

  /**
   * Pick several folders in one sheet.
   *
   * Kept separate from `project:select-directory` rather than widening it:
   * the ordinary "add a project" command wants exactly one folder and would
   * have to discard the extras, so the two callers ask different questions
   * and get different answers.
   */
  ipcMain.handle("project:select-directories", async () => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      properties: ["openDirectory", "multiSelections", "createDirectory"],
    });
    if (result.canceled) return [];
    return result.filePaths;
  });

  // Which of a workdesk's folders are gone (deleted, moved, or on a drive
  // that isn't mounted). Says only whether each is a folder; never lists or
  // reads anything inside it.
  ipcMain.handle("project:missing-folders", async (event, paths: unknown) => {
    if (!isMainWindowSender(event) || !Array.isArray(paths) || paths.length > 500) return [];
    const missing: string[] = [];
    for (const p of paths) {
      if (typeof p !== "string" || !path.isAbsolute(p)) continue;
      try {
        if (!fs.statSync(p).isDirectory()) missing.push(p);
      } catch (err) {
        // Gone, or a file now stands where the folder was. Anything else
        // (no permission, say) isn't "gone"; starting the agent will say why.
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") missing.push(p);
      }
    }
    return missing;
  });

  ipcMain.handle("project:select-directory", async () => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      // `createDirectory` puts macOS's own New Folder button in the sheet, so
      // someone who meant to start something new is not forced to leave and
      // make the folder in Finder first.
      properties: ["openDirectory", "createDirectory"],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  /**
   * Make a new folder to work in, named and placed by the user.
   *
   * A save sheet rather than an open sheet: it is the one native dialog that
   * asks for a name and a location together, which is exactly the question
   * "where should this live and what is it called". The directory is created
   * here rather than left to the caller so a cancelled sheet and a failed
   * mkdir are distinguishable — null means the user backed out.
   */
  ipcMain.handle("project:create-directory", async () => {
    const result = await dialog.showSaveDialog(mainWindow!, {
      title: "Create a space",
      buttonLabel: "Create",
      nameFieldLabel: "Name:",
      properties: ["createDirectory"],
    });
    if (result.canceled || !result.filePath) return null;
    // Refuse rather than adopt: picking an existing folder is what the other
    // path is for, and silently reusing one would make "create" a lie the
    // second time someone runs it.
    if (fs.existsSync(result.filePath)) {
      throw new Error("That name is already taken. Choose another, or open the existing folder instead.");
    }
    fs.mkdirSync(result.filePath, { recursive: false });
    return result.filePath;
  });

  ipcMain.handle("project:scan", async (_event, dirPath: string) => {
    return await projectScanner.scanAsync(dirPath);
  });

  ipcMain.handle(
    "project:list-child-git-repos",
    async (_event, dirPath: string) => {
      return await projectScanner.listChildGitReposAsync(dirPath);
    },
  );

  const walkthroughs = new ChangeWalkthroughs({ diff: getProjectDiff, treeOf: (dir) => folderTree(dir) });
  stopWalkthroughs = () => walkthroughs.stop();
  ipcMain.handle("project:read-through", async (event, folder: unknown) => {
    if (!isMainWindowSender(event) || typeof folder !== "string" || !path.isAbsolute(folder) || folder.includes("\0")) throw new Error("Invalid folder path");
    return await walkthroughs.read(folder);
  });
  ipcMain.handle("project:read-through-current", async (event, folder: unknown, key: unknown) => {
    if (!isMainWindowSender(event) || typeof folder !== "string" || !path.isAbsolute(folder) || folder.includes("\0") || typeof key !== "string") throw new Error("Invalid folder path");
    return await walkthroughs.isCurrent(folder, key);
  });
  ipcMain.handle("project:diff", async (event, worktreePath: string) => {
    if (!isMainWindowSender(event) || event.senderFrame !== mainWindow?.webContents.mainFrame) throw new Error("Forbidden");
    if (typeof worktreePath !== "string" || !path.isAbsolute(worktreePath) || worktreePath.includes("\0")) {
      throw new Error("Invalid worktree path");
    }
    const startedAt = Date.now();
    try {
      const result = await getProjectDiff(worktreePath);
      perfLog("project:diff", {
        worktreePath,
        ms: Date.now() - startedAt,
        files: result.files.length,
        diffLength: result.diff.length,
      });
      return result;
    } catch (error) {
      perfLog("project:diff:error", {
        worktreePath,
        ms: Date.now() - startedAt,
      });
      throw error instanceof Error ? error : new Error(String(error));
    }
  });

  ipcMain.handle(
    "project:verify-worktree-merge",
    async (
      event,
      input: { repoPath?: unknown; worktreePath?: unknown; targetBranch?: unknown; verifyCommand?: unknown; timeoutMs?: unknown } | null,
    ) => {
      if (!isMainWindowSender(event) || event.senderFrame !== mainWindow?.webContents.mainFrame) throw new Error("Forbidden");
      if (!input || typeof input.repoPath !== "string" || typeof input.worktreePath !== "string") {
        throw new Error("Invalid merge rehearsal input");
      }
      return await verifyWorktreeMerge({
        repoPath: input.repoPath,
        worktreePath: input.worktreePath,
        ...(typeof input.targetBranch === "string" && input.targetBranch.trim() ? { targetBranch: input.targetBranch.trim() } : {}),
        ...(typeof input.verifyCommand === "string" && input.verifyCommand.trim() ? { verifyCommand: input.verifyCommand.trim() } : {}),
        ...(typeof input.timeoutMs === "number" && Number.isFinite(input.timeoutMs) ? { timeoutMs: Math.min(300_000, Math.max(5_000, input.timeoutMs)) } : {}),
      });
    },
  );

  ipcMain.handle(
    "project:rescan-worktrees",
    async (_event, dirPath: string) => {
      return await projectScanner.listWorktreesAsync(dirPath);
    },
  );

  ipcMain.handle(
    "project:create-worktree",
    async (
      _event,
      repoPath: string,
      branch: string,
      options?: { baseBranch?: string | null; copyFiles?: boolean },
    ) => {
      if (!isMainWindowSender(_event)) {
        return { ok: false as const, error: "Worktree creation requires the app window" };
      }
      if (typeof repoPath !== "string" || !repoPath.trim()) {
        return { ok: false as const, error: "Repository path is required" };
      }
      if (typeof branch !== "string") {
        return { ok: false as const, error: "Branch name is required" };
      }
      const trimmedBranch = branch.trim();
      if (!trimmedBranch) {
        return { ok: false as const, error: "Branch name is required" };
      }
      if (!sanitizeBaseBranch(trimmedBranch)) {
        return { ok: false as const, error: "Invalid branch name" };
      }
      const rawBase =
        typeof options?.baseBranch === "string" ? options.baseBranch.trim() : "";
      const trimmedBase = rawBase ? sanitizeBaseBranch(rawBase) : "";
      if (rawBase && !trimmedBase) {
        return { ok: false as const, error: "Invalid base branch name" };
      }

      const resolvedRepo = await (async () => {
        const abs = path.resolve(repoPath);
        try {
          return await fs.promises.realpath(abs);
        } catch {
          return abs;
        }
      })();
      let sanitizedDirName = trimmedBranch.replace(/[\\/]/g, "-");
      let worktreePath = path.join(
        resolvedRepo,
        ".worktrees",
        sanitizedDirName,
      );
      // Avoid directory collision (e.g. `feat/a/b` vs `feat-a-b`) before `git worktree add -b`
      // runs, which would otherwise fail after creating an orphan branch.
      if (fs.existsSync(worktreePath)) {
        const suffix = createHash("sha256")
          .update(trimmedBranch)
          .digest("hex")
          .slice(0, 6);
        sanitizedDirName = `${sanitizedDirName}-${suffix}`;
        worktreePath = path.join(resolvedRepo, ".worktrees", sanitizedDirName);
        if (fs.existsSync(worktreePath)) {
          return {
            ok: false as const,
            error: `Worktree directory already exists: ${worktreePath}`,
          };
        }
      }

      try {
        const { execFile } = await import("child_process");
        const { promisify } = await import("util");
        const execFileAsync = promisify(execFile);
        const gitArgs = ["worktree", "add", "-b", trimmedBranch, worktreePath];
        if (trimmedBase) gitArgs.push(trimmedBase);
        await execFileAsync("git", gitArgs, {
          cwd: resolvedRepo,
          maxBuffer: 10 * 1024 * 1024,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        // git errors often include stderr on a trailing line
        return { ok: false as const, error: message };
      }

      // From here on, the git worktree already exists — never fail the IPC as ok:false
      // and leave an orphan; collect non-fatal warnings cleanly instead.
      const copyWarnings: string[] = [];
      let copiedFiles: string[] = [];
      let setupScripts: import("../shared/folder-config").FolderScript[] = [];
      let setupRequiresTrust = false;
      let repoScriptsHash: string | null = null;
      let repoConfigFormat: import("../shared/folder-config").RepoConfigFormat | null = null;

      try {
        await ensureWorktreesGitExcluded(resolvedRepo);
        const effective = await folderConfigStore.getEffectiveConfigAsync(resolvedRepo);
        if (options?.copyFiles !== false && effective.copyFiles.length > 0) {
          const copyResult = await copyWorktreeFiles(resolvedRepo, worktreePath, effective.copyFiles);
          copiedFiles = copyResult.copied;
          copyWarnings.push(...copyResult.warnings);
        }
        setupScripts = effective.autoSetupWorktrees
          ? effective.scripts.filter((s) => s.runOnWorktreeCreate)
          : [];
        setupRequiresTrust =
          setupScripts.some((s) => scriptRequiresTrust(s)) && !effective.repoScriptsTrusted;
        repoScriptsHash = effective.repoScriptsHash;
        repoConfigFormat = effective.repoConfigFormat;
      } catch (err) {
        copyWarnings.push(
          `Post-create setup warning: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      const wtEnv = buildWorktreeEnvVars({
        repoPath: resolvedRepo,
        worktreePath,
        branch: trimmedBranch,
        isPrimary: false,
      });
      const worktrees = await projectScanner.listWorktreesAsync(resolvedRepo);
      return {
        ok: true as const,
        path: worktreePath,
        branch: trimmedBranch,
        port: Number(wtEnv.FEYNEST_PORT),
        worktrees,
        copiedFiles,
        copyWarnings,
        setupScripts,
        setupRequiresTrust,
        repoScriptsHash,
        repoConfigFormat,
      };
    },
  );

  ipcMain.handle(
    "project:remove-worktree",
    async (
      _event,
      repoPath: string,
      worktreePath: string,
      force?: boolean,
      options?: { runArchive?: boolean; deleteBranch?: boolean; forceDeleteBranch?: boolean },
    ) => {
      if (!isMainWindowSender(_event)) {
        return { ok: false as const, error: "Worktree removal requires the app window" };
      }
      if (typeof repoPath !== "string" || !repoPath.trim() || typeof worktreePath !== "string" || !worktreePath.trim()) {
        return { ok: false as const, error: "Repository path and worktree path are required" };
      }
      const forceRemove = force === true;
      const resolvedRepo = path.resolve(repoPath);
      const resolvedWorktree = path.resolve(worktreePath);

      try {
        // Verify target is a registered, non-primary worktree of this repo BEFORE running any hook.
        const membership = await resolveRegisteredWorktree(resolvedRepo, resolvedWorktree);
        if (!membership.ok) {
          return { ok: false as const, error: membership.error };
        }
        if (membership.isPrimary) {
          return { ok: false as const, error: "Cannot remove the primary repository checkout." };
        }
        const verifiedWorktree = membership.worktreePath;

        // Check dirty state BEFORE running archive scripts so teardown never runs if removal will fail.
        if (!forceRemove && fs.existsSync(verifiedWorktree)) {
          const dirtyStatus = await getWorktreeDirtyStatus(verifiedWorktree);
          if (!dirtyStatus.ok) {
            return {
              ok: false as const,
              error: `Cannot verify whether worktree is clean (${dirtyStatus.error}). Confirm --force removal if you still want to delete it.`,
            };
          }
          if (dirtyStatus.dirtyCount > 0) {
            return {
              ok: false as const,
              error: `Worktree contains modified or untracked files (${dirtyStatus.dirtyCount} change${dirtyStatus.dirtyCount === 1 ? "" : "s"}). Commit, stash, or confirm --force removal.`,
            };
          }
        }

        const { execFile } = await import("child_process");
        const { promisify } = await import("util");
        const execFileAsync = promisify(execFile);

        // Capture branch name before removal so archive hook & optional branch delete can use it.
        let branchName = membership.branch ?? "";
        if (!branchName) {
          try {
            const { stdout } = await execFileAsync(
              "git",
              ["rev-parse", "--abbrev-ref", "HEAD"],
              { cwd: verifiedWorktree, encoding: "utf-8" },
            );
            branchName = stdout.trim();
          } catch {
            // worktree directory may already be missing
          }
        }

        // Step B: Run trusted archive/teardown scripts before deleting the worktree.
        const archiveWarnings: string[] = [];
        let archiveRan = false;
        if (options?.runArchive !== false && fs.existsSync(verifiedWorktree)) {
          const effective = await folderConfigStore.getEffectiveConfigAsync(resolvedRepo);
          const archiveScripts = effective.scripts.filter((s) => s.runOnWorktreeArchive);
          if (archiveScripts.length > 0) {
            const loginEnv = await getLoginShellEnv();
            for (const script of archiveScripts) {
              if (scriptRequiresTrust(script) && !effective.repoScriptsTrusted) {
                archiveWarnings.push(
                  `Skipped untrusted archive script "${script.name}".`,
                );
                continue;
              }
              const res = await runWorktreeScriptCommand({
                repoPath: resolvedRepo,
                worktreePath: verifiedWorktree,
                branch: branchName || "HEAD",
                isPrimary: false,
                command: script.command,
                inheritedEnv: loginEnv,
                timeoutMs: 30_000,
              });
              archiveRan = true;
              if (!res.ok) {
                archiveWarnings.push(
                  `Archive script "${script.name}" ${res.timedOut ? "timed out" : `exited with code ${res.exitCode ?? "?"}`}.`,
                );
              }
            }
          }
        }

        // Reuse the shared --force builder so the renderer/IPC path matches
        // the CLI, axiom, and headless paths exactly. Without --force, git
        // refuses to remove worktrees containing modified or untracked files
        // — which is exactly what worker worktrees produce by design.
        const args = forceRemove
          ? buildGitWorktreeRemoveArgs(verifiedWorktree)
          : ["worktree", "remove", verifiedWorktree];
        await execFileAsync("git", args, {
          cwd: resolvedRepo,
          maxBuffer: 10 * 1024 * 1024,
        });

        let branchDeleted = false;
        let branchDeleteWarning: string | undefined;
        if (options?.deleteBranch) {
          if (!branchName || branchName === "HEAD" || !sanitizeBaseBranch(branchName)) {
            branchDeleteWarning = `Skipped deleting branch${branchName ? ` "${branchName}"` : ""}: detached or invalid branch name.`;
          } else {
            try {
              // Never auto-escalate to `-D` just because worktree removal used `force`;
              // require explicit `forceDeleteBranch` to discard unmerged commits.
              const flag = options.forceDeleteBranch === true ? "-D" : "-d";
              await execFileAsync(
                "git",
                ["branch", flag, "--", branchName],
                { cwd: resolvedRepo, encoding: "utf-8" },
              );
              branchDeleted = true;
            } catch (err) {
              branchDeleteWarning =
                err instanceof Error ? err.message : String(err);
            }
          }
        }

        const worktrees = await projectScanner.listWorktreesAsync(resolvedRepo);
        return {
          ok: true as const,
          worktrees,
          archiveRan,
          archiveWarnings,
          branchDeleted,
          ...(branchDeleteWarning ? { branchDeleteWarning } : {}),
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { ok: false as const, error: message };
      }
    },
  );

  ipcMain.handle(
    "project:worktree-summary",
    async (_event, repoPath: unknown, worktreePath: unknown) => {
      if (
        !isMainWindowSender(_event) ||
        typeof repoPath !== "string" ||
        typeof worktreePath !== "string" ||
        !repoPath.trim() ||
        !worktreePath.trim()
      ) {
        throw new Error("Invalid worktree summary request");
      }
      const membership = await resolveRegisteredWorktree(repoPath, worktreePath);
      if (!membership.ok) {
        throw new Error(membership.error);
      }
      const effective = await folderConfigStore.getEffectiveConfigAsync(repoPath);
      return await getWorktreeSummary(repoPath, membership.worktreePath, effective.baseBranch);
    },
  );

  ipcMain.handle(
    "project:merge-worktree",
    async (
      _event,
      repoPath: unknown,
      worktreePath: unknown,
      expectedTargetBranch?: unknown,
    ) => {
      if (
        !isMainWindowSender(_event) ||
        typeof repoPath !== "string" ||
        typeof worktreePath !== "string" ||
        !repoPath.trim() ||
        !worktreePath.trim() ||
        (expectedTargetBranch !== undefined &&
          expectedTargetBranch !== null &&
          typeof expectedTargetBranch !== "string")
      ) {
        return {
          ok: false as const,
          branch: "",
          targetBranch: "",
          error: "Invalid merge worktree request.",
        };
      }
      return await mergeWorktreeIntoPrimary(
        repoPath,
        worktreePath,
        typeof expectedTargetBranch === "string" ? expectedTargetBranch : undefined,
      );
    },
  );

  ipcMain.handle(
    "project:delete-folder",
    async (_event, projectPath: string) => {
      try {
        const resolved = path.resolve(projectPath);
        const home = os.homedir();
        const root = path.parse(resolved).root;
        // Safety: refuse to delete obviously dangerous paths.
        if (
          !path.isAbsolute(resolved) ||
          resolved === root ||
          resolved === home ||
          home.startsWith(resolved + path.sep) ||
          resolved.split(path.sep).filter(Boolean).length < 2
        ) {
          return {
            ok: false as const,
            error: `Refusing to delete unsafe path: ${resolved}`,
          };
        }
        const { rm } = await import("fs/promises");
        await rm(resolved, { recursive: true, force: true });
        return { ok: true as const };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { ok: false as const, error: message };
      }
    },
  );

  // A project's agent instructions (AGENTS.md, and CLAUDE.md importing it).
  // Only the app's own window may ask, only about an existing folder, and
  // never the home folder; checking only reads.
  ipcMain.handle("project:instructions-status", (event, dirPath: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("project:instructions-status is only for the app's window");
    return checkProjectInstructions(dirPath);
  });

  ipcMain.handle("project:set-up-instructions", (event, dirPath: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("project:set-up-instructions is only for the app's window");
    return setUpProjectInstructions(dirPath);
  });

  ipcMain.handle("git:watch", (_event, worktreePath: string) => {
    gitWatcher.watch(worktreePath, {
      onChanged: () => {
        sendToWindow(mainWindow, "git:changed", worktreePath);
        recheckProof();
      },
      onLogChanged: () => {
        sendToWindow(mainWindow, "git:log-changed", worktreePath);
      },
      onPresenceChanged: (repoState) => {
        sendToWindow(mainWindow, "git:presence-changed", worktreePath, {
          isGitRepo: repoState,
        });
      },
    });
  });

  ipcMain.handle("git:unwatch", (_event, worktreePath: string) => {
    gitWatcher.unwatch(worktreePath);
  });

  ipcMain.handle("git:is-repo", async (_event, dirPath: string) => {
    return isGitRepo(dirPath);
  });

  ipcMain.handle("git:branches", async (_event, worktreePath: string) => {
    try {
      return await getGitBranches(worktreePath);
    } catch {
      return [];
    }
  });

  ipcMain.handle(
    "git:log",
    async (_event, worktreePath: string, count?: number) => {
      try {
        return await getGitLog(worktreePath, count);
      } catch {
        return [];
      }
    },
  );

  ipcMain.handle(
    "git:commit-detail",
    async (_event, worktreePath: string, hash: string) => {
      return getGitCommitDetail(worktreePath, hash);
    },
  );

  ipcMain.handle(
    "git:checkout",
    async (_event, worktreePath: string, ref: string) => {
      return checkoutGitRef(worktreePath, ref);
    },
  );

  ipcMain.handle("git:init", async (_event, worktreePath: string) => {
    return initGitRepo(worktreePath);
  });

  ipcMain.handle("git:status", async (_event, worktreePath: string) => {
    try {
      return await getGitStatus(worktreePath);
    } catch {
      return [];
    }
  });

  ipcMain.handle(
    "git:stage",
    async (_event, worktreePath: string, paths: string[]) => {
      return stageFiles(worktreePath, paths);
    },
  );

  ipcMain.handle(
    "git:unstage",
    async (_event, worktreePath: string, paths: string[]) => {
      return unstageFiles(worktreePath, paths);
    },
  );

  ipcMain.handle(
    "git:discard",
    async (
      _event,
      worktreePath: string,
      tracked: string[],
      untracked: string[],
    ) => {
      return discardFiles(worktreePath, tracked, untracked);
    },
  );

  ipcMain.handle(
    "git:commit",
    async (_event, worktreePath: string, message: string) => {
      return createCommit(worktreePath, message);
    },
  );

  ipcMain.handle("git:push", async (_event, worktreePath: string) => {
    return gitPush(worktreePath);
  });

  ipcMain.handle("git:pull", async (_event, worktreePath: string) => {
    return gitPull(worktreePath);
  });

  // ── New git handlers ──

  ipcMain.handle(
    "git:amend",
    async (_event, worktreePath: string, message: string) => {
      return amendCommit(worktreePath, message);
    },
  );

  ipcMain.handle("git:stash-list", async (_event, worktreePath: string) => {
    try {
      return await listStashes(worktreePath);
    } catch {
      return [];
    }
  });

  ipcMain.handle(
    "git:stash-create",
    async (
      _event,
      worktreePath: string,
      message: string,
      includeUntracked: boolean,
    ) => {
      return createStash(worktreePath, message, includeUntracked);
    },
  );

  ipcMain.handle(
    "git:stash-apply",
    async (_event, worktreePath: string, index: number) => {
      return applyStash(worktreePath, index);
    },
  );

  ipcMain.handle(
    "git:stash-pop",
    async (_event, worktreePath: string, index: number) => {
      return popStash(worktreePath, index);
    },
  );

  ipcMain.handle(
    "git:stash-drop",
    async (_event, worktreePath: string, index: number) => {
      return dropStash(worktreePath, index);
    },
  );

  ipcMain.handle(
    "git:branch-create",
    async (_event, worktreePath: string, name: string, startPoint?: string) => {
      return createBranch(worktreePath, name, startPoint);
    },
  );

  ipcMain.handle(
    "git:branch-delete",
    async (_event, worktreePath: string, name: string, force: boolean) => {
      return deleteBranch(worktreePath, name, force);
    },
  );

  ipcMain.handle(
    "git:branch-rename",
    async (_event, worktreePath: string, oldName: string, newName: string) => {
      return renameBranch(worktreePath, oldName, newName);
    },
  );

  ipcMain.handle("git:tag-list", async (_event, worktreePath: string) => {
    try {
      return await listTags(worktreePath);
    } catch {
      return [];
    }
  });

  ipcMain.handle(
    "git:tag-create",
    async (
      _event,
      worktreePath: string,
      name: string,
      ref: string,
      message?: string,
    ) => {
      return createTag(worktreePath, name, ref, message);
    },
  );

  ipcMain.handle(
    "git:tag-delete",
    async (_event, worktreePath: string, name: string) => {
      return deleteTag(worktreePath, name);
    },
  );

  ipcMain.handle("git:remote-list", async (_event, worktreePath: string) => {
    try {
      return await listRemotes(worktreePath);
    } catch {
      return [];
    }
  });

  ipcMain.handle(
    "git:remote-add",
    async (_event, worktreePath: string, name: string, url: string) => {
      return addRemote(worktreePath, name, url);
    },
  );

  ipcMain.handle(
    "git:remote-remove",
    async (_event, worktreePath: string, name: string) => {
      return removeRemote(worktreePath, name);
    },
  );

  ipcMain.handle(
    "git:remote-rename",
    async (_event, worktreePath: string, oldName: string, newName: string) => {
      return renameRemote(worktreePath, oldName, newName);
    },
  );

  ipcMain.handle(
    "git:fetch",
    async (_event, worktreePath: string, remote?: string) => {
      return gitFetch(worktreePath, remote);
    },
  );

  ipcMain.handle(
    "git:merge",
    async (_event, worktreePath: string, ref: string) => {
      return gitMerge(worktreePath, ref);
    },
  );

  ipcMain.handle("git:merge-abort", async (_event, worktreePath: string) => {
    return gitMergeAbort(worktreePath);
  });

  ipcMain.handle(
    "git:rebase",
    async (_event, worktreePath: string, ref: string) => {
      return gitRebase(worktreePath, ref);
    },
  );

  ipcMain.handle("git:rebase-abort", async (_event, worktreePath: string) => {
    return gitRebaseAbort(worktreePath);
  });

  ipcMain.handle(
    "git:rebase-continue",
    async (_event, worktreePath: string) => {
      return gitRebaseContinue(worktreePath);
    },
  );

  ipcMain.handle(
    "git:cherry-pick",
    async (_event, worktreePath: string, hash: string) => {
      return gitCherryPick(worktreePath, hash);
    },
  );

  ipcMain.handle(
    "git:cherry-pick-abort",
    async (_event, worktreePath: string) => {
      return gitCherryPickAbort(worktreePath);
    },
  );

  ipcMain.handle("git:merge-state", async (_event, worktreePath: string) => {
    return getMergeState(worktreePath);
  });

  ipcMain.handle(
    "git:file-diff",
    async (_event, worktreePath: string, filePath: string, staged: boolean) => {
      return getFileDiff(worktreePath, filePath, staged);
    },
  );

  ipcMain.handle(
    "git:stage-hunk",
    async (
      _event,
      worktreePath: string,
      filePath: string,
      hunkHeader: string,
    ) => {
      return stageHunk(worktreePath, filePath, hunkHeader);
    },
  );

  ipcMain.handle(
    "git:unstage-hunk",
    async (
      _event,
      worktreePath: string,
      filePath: string,
      hunkHeader: string,
    ) => {
      return unstageHunk(worktreePath, filePath, hunkHeader);
    },
  );

  ipcMain.handle(
    "git:blame",
    async (_event, worktreePath: string, filePath: string) => {
      return getBlame(worktreePath, filePath);
    },
  );

  // ── Search handlers ──

  ipcMain.handle(
    "search:file-contents",
    async (event, query: unknown, worktreePath?: unknown) => {
      // Only the app's window, with some text and a folder that exists.
      if (!isMainWindowSender(event)) return [];
      if (typeof query !== "string" || !query.trim() || query.length > 200) return [];
      if (typeof worktreePath !== "string" || !path.isAbsolute(worktreePath)) return [];
      try {
        if (!fs.statSync(worktreePath).isDirectory()) return [];
        return await searchFileContents(worktreePath, query);
      } catch {
        return [];
      }
    },
  );

  ipcMain.handle("search:session-contents", async (_event, query: string) => {
    try {
      return await searchSessionContents(query);
    } catch {
      return [];
    }
  });

  ipcMain.handle(
    "search:sessions:list",
    async (_event, projectDirs: string[]): Promise<SessionSearchEntry[]> => {
      try {
        return await listSessionsForProjects(projectDirs ?? []);
      } catch (err) {
        // Surface to main-process logs rather than silently returning
        // an empty list — a bug in listSessionsForProjects used to
        // look exactly like "no history exists", which made the
        // `findKimiSessionFiles` missing-import regression in v0.31.0
        // almost impossible to track down.
        console.error("[search:sessions:list] failed", err);
        return [];
      }
    },
  );

  ipcMain.handle(
    "search:sessions:list-page",
    async (
      _event,
      projectDirs: string[],
      options: { limit: number; offset?: number; excludeSessionIds?: string[] },
    ): Promise<{ entries: SessionSearchEntry[]; total: number }> => {
      try {
        return await listSessionsForProjectsPaged(projectDirs ?? [], options);
      } catch (err) {
        console.error("[search:sessions:list-page] failed", err);
        throw new Error("Could not load session history. Please retry.");
      }
    },
  );

  ipcMain.handle(
    "session:watch",
    (_event, type: SessionType, sessionId: string, cwd: string) => {
      return sessionWatcher.watch(sessionId, type, cwd, () => {
        sendToWindow(mainWindow, "session:turn-complete", sessionId);
      });
    },
  );

  ipcMain.handle("session:unwatch", (_event, sessionId: string) => {
    sessionWatcher.unwatch(sessionId);
  });

  // What the agent finished by saying, for a `sends-replies-to` wire to hand
  // on. Deliberately narrow: the renderer names a session and gets back one
  // message or a reason there isn't one, never a transcript path and never
  // more of the history than the part that was addressed to a person.
  ipcMain.handle(
    "session:final-reply",
    (
      _event,
      input: { sessionId: string; provider: string; cwd: string },
    ): FinalReplyResult => {
      try {
        return readFinalAssistantReply(input);
      } catch (err) {
        // A throw here would reach the renderer as a rejected invoke and be
        // reported to the user as a delivery failure, which is the wrong
        // story: nothing was attempted.
        console.error("[session:final-reply] failed", err);
        return { status: "unavailable", reason: "read-failed" };
      }
    },
  );

  ipcMain.handle(
    "telemetry:attach-session",
    (
      _event,
      input: {
        terminalId: string;
        provider: "claude" | "codex" | "kimi" | "wuu" | "opencode" | "antigravity";
        sessionId: string;
        cwd: string;
        confidence: "strong" | "medium" | "weak";
      },
    ) => {
      const sessionFile = resolveSessionFile(
        input.sessionId,
        input.provider,
        input.cwd,
      );
      recordNodes.detected(input.terminalId, input.provider);
      telemetryService.attachSessionSource({
        terminalId: input.terminalId,
        provider: input.provider,
        sessionId: input.sessionId,
        confidence: input.confidence,
        sessionFile: sessionFile ?? undefined,
      });
      if (sessionFile) {
        invalidateSessionIndexForFile(sessionFile);
        emitSessionHistoryChanged({
          reason: "session_attached",
          projectDirs: [input.cwd],
        });
      }
      return {
        ok: sessionFile !== null,
        sessionFile,
      };
    },
  );

  ipcMain.handle("telemetry:detach-session", (_event, terminalId: string) => {
    const snapshot = telemetryService.getTerminalSnapshot(terminalId);
    telemetryService.detachSessionSource(terminalId);
    if (snapshot?.session_file) {
      invalidateSessionIndexForFile(snapshot.session_file);
    }
    emitSessionHistoryChanged({
      reason: "session_detached",
      projectDirs: snapshot?.worktree_path ? [snapshot.worktree_path] : [],
    });
  });

  ipcMain.handle(
    "telemetry:update-terminal",
    (
      _event,
      input: {
        terminalId: string;
        worktreePath?: string;
        provider?: "claude" | "codex" | "wuu" | "unknown";
        ptyId?: number | null;
        shellPid?: number | null;
      },
    ) => {
      recordNodes.detected(input.terminalId, input.provider);
      return telemetryService.updateTerminal(input);
    },
  );

  // Notifications (T16): the window's settings and Needs-you count, and its
  // words for a notice main raised. Main checks both; only its window asks.
  ipcMain.handle("attention:configure", (event, state: unknown) => {
    if (!isMainWindowSender(event)) return;
    attention.configure(state);
  });
  ipcMain.handle("attention:answer", (event, id: unknown, text: unknown) =>
    isMainWindowSender(event) ? attention.answer(id, text) : false,
  );

  // Undoing an agent's turn (T10). The renderer names a terminal and a
  // turn; the folder comes from telemetry, and only the app's window may ask.
  const turnSnapshot = (terminalId: string) => telemetryService.getTerminalSnapshot(terminalId);
  ipcMain.handle("turns:list", async (event, terminalId: unknown) => {
    if (!isMainWindowSender(event)) return null;
    const request = resolveTurnRequest({ terminalId }, { needsSeq: false, changesFiles: false }, turnSnapshot);
    if (!request.ok) return { ok: false, reason: request.reason };
    const scope = await checkpointStore.scopeOf(request.dir);
    const isGit = !("reason" in scope && scope.reason === "not-git");
    const skipped = "reason" in scope && scope.reason !== "not-git" ? scope.reason : turnCheckpoints.skippedFor(request.terminalId);
    const turns = isGit ? await turnCheckpoints.list(request.terminalId, request.dir) : [];
    return {
      ok: true,
      git: isGit,
      skipped,
      turns,
      lastUndoable: lastUndoableTurn(turns)?.seq ?? null,
      reposInside: isGit ? [] : reposInside(request.dir),
    };
  });
  ipcMain.handle("turns:preview", async (event, terminalId: unknown, seq: unknown) => {
    if (!isMainWindowSender(event)) return null;
    const request = resolveTurnRequest({ terminalId, seq }, { needsSeq: true, changesFiles: false }, turnSnapshot);
    if (!request.ok) return { ok: false, reason: request.reason };
    const preview = await turnCheckpoints.preview(request.terminalId, request.dir, request.seq as number);
    if (!preview) return { ok: false, reason: "unknown-turn" };
    return {
      ok: true,
      preview,
      otherAgents: telemetryService.agentsIn(request.dir, request.terminalId),
      folder: path.basename(request.dir),
    };
  });
  ipcMain.handle("turns:undo", async (event, terminalId: unknown, seq: unknown) => {
    if (!isMainWindowSender(event)) return null;
    const request = resolveTurnRequest({ terminalId, seq }, { needsSeq: true, changesFiles: true }, turnSnapshot);
    if (!request.ok) return { ok: false, reason: request.reason };
    try {
      const files = await turnCheckpoints.undo(request.terminalId, request.dir, request.seq as number);
      return files ? { ok: true, files } : { ok: false, reason: "unknown-turn" };
    } catch (error) {
      return { ok: false, reason: "failed", message: error instanceof Error ? error.message : String(error) };
    }
  });
  ipcMain.handle("turns:redo", async (event, terminalId: unknown) => {
    if (!isMainWindowSender(event)) return null;
    const request = resolveTurnRequest({ terminalId }, { needsSeq: false, changesFiles: true }, turnSnapshot);
    if (!request.ok) return { ok: false, reason: request.reason };
    try {
      const files = await turnCheckpoints.redo(request.terminalId, request.dir);
      return files ? { ok: true, files } : { ok: false, reason: "nothing-to-redo" };
    } catch (error) {
      return { ok: false, reason: "failed", message: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle("telemetry:get-terminal", (_event, terminalId: string) => {
    return telemetryService.getTerminalSnapshot(terminalId);
  });

  ipcMain.handle(
    "telemetry:get-workflow",
    (_event, workflowId: string, repoPath: string) => {
      return telemetryService.getWorkflowSnapshot(repoPath, workflowId);
    },
  );

  ipcMain.handle(
    "telemetry:list-events",
    (
      _event,
      input: {
        terminalId: string;
        limit?: number;
        cursor?: string;
      },
    ) => {
      return telemetryService.listTerminalEvents(input);
    },
  );

  ipcMain.handle(
    "diagnostics:record-render-event",
    (_event, input: RenderDiagnosticEventInput) => {
      renderDiagnostics.recordRendererEvent(input);
    },
  );

  ipcMain.handle("diagnostics:get-render-log-info", () => {
    return renderDiagnostics.getLogInfo();
  });

  // Fire-and-forget (`on`, not `handle`): the renderer records decisions from
  // inside user interactions, and must never wait on a disk append — nor be
  // able to reject one. See CaptureService for why loss is preferred to noise.
  ipcMain.on("capture:record", (_event, entry: CaptureEvent) => {
    // Runs are written by the RunTracker alone, so a run's entries can't be
    // forged from the page; the canvas changes runs through run:start/end.
    if (entry?.kind === "run_started" || entry?.kind === "run_named" || entry?.kind === "run_ended") return;
    // A spawn arrives before the terminal's process starts; it names the
    // type, so this entry and the prompt right after it carry the harness.
    if (entry?.kind === "spawn" && typeof entry.node_type === "string" && entry.node.startsWith("terminal:")) {
      recordNodes.created(
        entry.node.slice("terminal:".length),
        entry.node_type,
        entry.by === "user" || entry.by === "system" ? "user" : "agent",
      );
    }
    captureService.record(entry, captureCanvasId, new Date(), { method: "renderer" });
  });

  ipcMain.on("capture:set-canvas", (_event, canvasId: string | null) => {
    captureCanvasId = canvasId;
  });

  ipcMain.handle("capture:get-health", () => captureService.getHealth());

  // Only the app's own window may change the run, not a browser tile.
  const isMainWindowSender = (event: Electron.IpcMainInvokeEvent) =>
    !!mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents;

  ipcMain.handle("menu:sync-workdesks", (event, value: unknown) => {
    if (!isMainWindowSender(event) || event.senderFrame !== mainWindow?.webContents.mainFrame) return false;
    const state = readNativeMenuState(value);
    if (!state || !mainWindow) return false;
    const fingerprint = JSON.stringify(state);
    if (fingerprint === lastNativeMenuFingerprint) return true;
    lastNativeMenuFingerprint = fingerprint;
    createMenu(mainWindow, { reloadWindow: () => reloadWindow("menu") }, state);
    return true;
  });

  const wakeSender = (event: Electron.IpcMainInvokeEvent) => isMainWindowSender(event) && event.senderFrame === mainWindow?.webContents.mainFrame;
  const wakeId = (id: unknown): id is string => typeof id === "string" && id.length > 0 && id.length <= 500;
  ipcMain.handle("wakes:snapshot", (event, subscriberId: unknown) => {
    if (!wakeSender(event) || (subscriberId !== undefined && !wakeId(subscriberId))) throw new Error("Invalid wake request");
    return wakeOutbox.snapshot(subscriberId as string | undefined);
  });
  ipcMain.handle("wakes:stats", (event) => {
    if (!wakeSender(event)) throw new Error("Invalid wake sender");
    return wakeOutbox.stats();
  });
  ipcMain.handle("wakes:deliver-now", (event, subscriberId: unknown, key: unknown) => {
    if (!wakeSender(event) || !wakeId(subscriberId) || (key !== undefined && !wakeId(key))) throw new Error("Invalid wake request");
    return wakeOutbox.deliverNow(subscriberId, key as string | undefined);
  });
  ipcMain.handle("wakes:dismiss", (event, subscriberId: unknown, key: unknown) => {
    if (!wakeSender(event) || !wakeId(subscriberId) || !wakeId(key)) throw new Error("Invalid wake request");
    return wakeOutbox.dismiss(subscriberId, key);
  });
  ipcMain.handle("wakes:promote-to-task", (event, subscriberId: unknown, key: unknown) => {
    if (!wakeSender(event) || !wakeId(subscriberId) || !wakeId(key)) throw new Error("Invalid wake request");
    return promoteWake(
      {
        outbox: wakeOutbox,
        tasks: taskStore,
        delegation: (id) => delegationStore.get(id),
        folderOf: (id) => telemetryService.getTerminalSnapshot(id)?.worktree_path || undefined,
      },
      subscriberId,
      key,
    );
  });

  // What agents are doing. No arguments, and only states and names go back.
  ipcMain.handle("activity:snapshot", (event) => {
    if (!wakeSender(event)) throw new Error("Invalid activity sender");
    return activityPublisher.snapshot();
  });

  // Phase 2/3: Durable delegation ledger & local Worker Daemon controls (app window only).
  ipcMain.handle("delegations:list", (event, filter?: { subscriberId?: string; workdeskId?: string; activeOnly?: boolean }) => {
    if (!wakeSender(event)) throw new Error("Invalid delegations sender");
    const safeFilter = filter && typeof filter === "object" ? {
      ...(typeof filter.subscriberId === "string" ? { subscriberId: filter.subscriberId } : {}),
      ...(typeof filter.workdeskId === "string" ? { workdeskId: filter.workdeskId } : {}),
      ...(typeof filter.activeOnly === "boolean" ? { activeOnly: filter.activeOnly } : {}),
    } : undefined;
    return delegationStore.list(safeFilter);
  });
  ipcMain.handle("delegations:cancel", (event, delegationId: unknown, reason?: unknown) => {
    if (!wakeSender(event) || !wakeId(delegationId) || !delegationId.trim()) {
      throw new Error("Invalid delegation cancel request");
    }
    const cleanReason = typeof reason === "string" && reason.trim() ? reason.trim().slice(0, 200) : "Cancelled by user";
    return { ok: delegationLifecycle.cancel(delegationId.trim(), cleanReason) };
  });
  ipcMain.handle("daemon:status", async (event) => {
    if (!wakeSender(event)) throw new Error("Invalid daemon sender");
    return readWorkerDaemonStatus(workerDaemonClient, {
      enabled: workerDaemonActive,
      available: workerDaemonAvailable,
      envOverride: workerDaemonEnv,
    });
  });
  ipcMain.handle("daemon:set-enabled", async (event, enabled: unknown) => {
    if (!wakeSender(event)) throw new Error("Invalid daemon sender");
    if (typeof enabled !== "boolean") throw new Error("Invalid daemon enabled value");
    if (workerDaemonAvailable && workerDaemonEnv === null) {
      writeWorkerDaemonPreference(workerDaemonPrefPath, enabled);
      workerDaemonActive = enabled;
      ptyManager.setDaemonUserTerminalsEnabled(
        workerDaemonActive && readFeatherweightFlagsFromDisk({ feynestDir: FEYNEST_DIR }).flags.daemonUserTerminals,
      );
    }
    return readWorkerDaemonStatus(workerDaemonClient, {
      enabled: workerDaemonActive,
      available: workerDaemonAvailable,
      envOverride: workerDaemonEnv,
    });
  });
  ipcMain.handle("daemon:stop-session", async (event, terminalId: unknown, instanceId?: unknown) => {
    if (!wakeSender(event)) throw new Error("Invalid daemon sender");
    if (typeof terminalId !== "string" || terminalId.length === 0 || terminalId.length > 200) {
      throw new Error("Invalid daemon terminal id");
    }
    if (instanceId !== undefined && (typeof instanceId !== "string" || instanceId.length === 0 || instanceId.length > 100)) {
      throw new Error("Invalid daemon instance id");
    }
    if (!workerDaemonClient) return { ok: false };
    const ptyId = ptyManager.findByTerminal(terminalId);
    if (ptyId !== undefined && ptyManager.isDaemonized(ptyId)) {
      await ptyManager.destroy(ptyId);
    } else {
      await workerDaemonClient.killSession(terminalId, instanceId);
    }
    return { ok: true };
  });
  ipcMain.handle("daemon:shutdown", async (event) => {
    if (!wakeSender(event)) throw new Error("Invalid daemon sender");
    if (!workerDaemonClient) return { ok: false };
    await workerDaemonClient.shutdown();
    return { ok: true };
  });

  // Featherweight Wave 0 read-only feature flags snapshot (env > config > false defaults).
  ipcMain.handle("featherweight:get-flags", (event) => {
    if (!isMainWindowSender(event)) throw new Error("Invalid featherweight flags sender");
    return readFeatherweightFlagsFromDisk({ feynestDir: FEYNEST_DIR });
  });

  if (surfaceLifecycle) {
    registerSurfaceLifecycleIpc({
      ipcMain,
      controller: surfaceLifecycle,
      isAppSender: isMainWindowSender,
      ensureArtifactPartition: (workdeskId) => {
        artifactSandboxes?.getSession(workdeskId);
        return { partition: artifactPartitionForWorkdesk(workdeskId) };
      },
    });
  }

  // Feynest on the phone: only the app's own window turns it on, pairs or removes a phone.
  ipcMain.handle("mobile:status", (event) => (isMainWindowSender(event) ? mobileService?.status() ?? null : null));
  ipcMain.handle("mobile:set-enabled", async (event, on: unknown) => {
    if (!isMainWindowSender(event) || typeof on !== "boolean") return null;
    return (await mobileService?.setEnabled(on)) ?? null;
  });
  ipcMain.handle("mobile:set-mac-name", (event, name: unknown) => {
    if (!isMainWindowSender(event) || typeof name !== "string") return null;
    return mobileService?.setMacName(name) ?? null;
  });
  ipcMain.handle("mobile:start-pairing", (event) => (isMainWindowSender(event) ? mobileService?.startPairing() ?? null : null));
  ipcMain.handle("mobile:cancel-pairing", (event) => (isMainWindowSender(event) ? mobileService?.cancelPairing() ?? null : null));
  ipcMain.handle("mobile:remove-device", (event, deviceId: unknown) => {
    if (!isMainWindowSender(event) || typeof deviceId !== "string") return null;
    return mobileService?.removeDevice(deviceId) ?? null;
  });
  ipcMain.handle("mobile:set-grants", (event, deviceId: unknown, grants: unknown) => {
    if (!isMainWindowSender(event) || typeof deviceId !== "string" || !Array.isArray(grants)) return null;
    return mobileService?.setGrants(deviceId, cleanGrants(grants)) ?? null;
  });
  // Other Feynest hosts a phone introduced (docs/architecture/multi-machine.md).
  // Every call names its host; which commands may go is checked in FeynestHostClient.
  ipcMain.handle("hosts:list", (event) => (isMainWindowSender(event) ? mobileService?.remoteHosts() ?? [] : []));
  ipcMain.handle("hosts:command", async (event, hostId: unknown, cmd: unknown): Promise<RemoteResult> => {
    if (!isMainWindowSender(event) || typeof hostId !== "string" || !cmd || typeof cmd !== "object") return { ok: false, refusal: "malformed" };
    return (await mobileService?.remoteCommand(hostId, cmd as RemoteCommand)) ?? { ok: false, refusal: "unknown_host" };
  });
  ipcMain.handle("hosts:remove", (event, hostId: unknown) => {
    if (!isMainWindowSender(event) || typeof hostId !== "string") return null;
    return mobileService?.removePeer(hostId) ?? null;
  });
  ipcMain.on("mobile:workdesks-changed", (event) => {
    if (mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents) {
      mobileService?.onWorkdesksChanged();
    }
  });

  // A picture, video, sound or PDF pasted or dropped from outside: saved in
  // one of this workdesk's folders (workdesk-media.ts), then shown as a file tile.
  ipcMain.handle("file-tile:save-media", (event, folder: unknown, bytes: unknown, name: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("file-tile:save-media is only for the app's window");
    return saveWorkdeskMedia(statePersistence.workdeskFolders(), folder, bytes, name);
  });

  // Whether the window is full screen, for the renderer's first layout; later
  // changes arrive as "window:full-screen".
  ipcMain.handle("app:memory-info", (event) => {
    if (!isMainWindowSender(event)) throw new Error("Memory info is only for the app window");
    const memory = process.getSystemMemoryInfo();
    return { totalBytes: memory.total * 1024, availableBytes: (memory.free + (memory.purgeable ?? 0)) * 1024 };
  });
  ipcMain.handle("window:is-full-screen", (event) =>
    isMainWindowSender(event) && mainWindow ? mainWindow.isFullScreen() : false,
  );

  // Anonymous opt-out desktop launch & active-day ping (zero PII).
  ipcMain.handle("analytics:get-status", (event) => {
    if (!isMainWindowSender(event)) throw new Error("Analytics status is only for the app window");
    return getDesktopAnalytics().getStatus();
  });
  ipcMain.handle("analytics:set-enabled", (event, enabled: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("Analytics preference is only for the app window");
    if (typeof enabled !== "boolean") throw new Error("Analytics enabled must be a boolean");
    return getDesktopAnalytics().setEnabled(enabled);
  });

  // The canvas's run control. The goal is free text from the person, kept
  // in the record; anything else is refused.
  ipcMain.handle("run:current", (event) => (isMainWindowSender(event) ? runTracker.current() : null));
  ipcMain.handle("run:start", (event, goal: unknown) => {
    if (!isMainWindowSender(event)) return null;
    if (goal !== null && typeof goal !== "string") return null;
    return runTracker.start(goal, "user");
  });
  ipcMain.handle("run:end", (event) => {
    if (!isMainWindowSender(event)) return false;
    return runTracker.end("user");
  });
  ipcMain.handle("run:rename", (event, goal: unknown) => {
    if (!isMainWindowSender(event) || typeof goal !== "string") return null;
    return runTracker.rename(goal, "user");
  });

  // The manager's chat (T6.2). Only the app's window; ids, folders and
  // decisions are checked, and text is bounded.
  const CHAT_ID = /^[A-Za-z0-9._-]{1,128}$/;
  const chatId = (value: unknown): value is string => typeof value === "string" && CHAT_ID.test(value);
  const CHAT_DECISIONS: readonly ApprovalDecision[] = ["allow_once", "allow_always", "deny"];
  ipcMain.handle("chat:start", async (event, request: unknown) => {
    if (!isMainWindowSender(event) || typeof request !== "object" || request === null) return { ok: false, error: "invalid request" };
    const { terminalId, agent, cwd, sessionId, fullAccess, profileId, customAgentId, accountId } = request as Record<string, unknown>;
    if (fullAccess !== undefined && typeof fullAccess !== "boolean") return { ok: false, error: "invalid permission mode" };
    if (profileId !== undefined && profileId !== null && (typeof profileId !== "string" || !PROFILE_ID_RE.test(profileId))) {
      return { ok: false, error: "invalid profile" };
    }
    if (customAgentId !== undefined && customAgentId !== null && (typeof customAgentId !== "string" || !CUSTOM_AGENT_ID_RE.test(customAgentId))) {
      return { ok: false, error: "invalid custom agent" };
    }
    if (accountId !== undefined && accountId !== null && !isValidAccountId(accountId)) {
      return { ok: false, error: "invalid account" };
    }
    if (!chatId(terminalId)) return { ok: false, error: "invalid terminal" };
    if (handoffService.sourceFrozen(terminalId)) return { ok: false, error: "Source is paused for handoff. Roll it back before restarting locally." };
    if (agent !== "claude" && agent !== "codex" && agent !== "opencode" && agent !== "antigravity" && agent !== "custom") {
      return { ok: false, error: "this agent has no chat mode yet" };
    }
    if (agent === "custom" && typeof customAgentId !== "string") {
      return { ok: false, error: "missing custom agent id" };
    }
    if (typeof cwd !== "string" || !path.isAbsolute(cwd) || !fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
      return { ok: false, error: "the terminal's folder doesn't exist" };
    }
    if (sessionId !== null && sessionId !== undefined && !chatId(sessionId)) return { ok: false, error: "invalid session" };
    if (!telemetryService.getTerminalSnapshot(terminalId)) {
      telemetryService.registerTerminal({
        terminalId,
        worktreePath: cwd,
        provider: agent === "custom" ? "unknown" : agent,
        moving: true,
      });
    }
    const startChat = async () => {
      // A session the terminal started but never wrote (nothing was said in it
      // yet) can't be resumed: the agent answers "No conversation found". The
      // chat starts a fresh one instead.
      let resume = (sessionId as string | null | undefined) ?? null;
      // Backup recovery for OpenCode: if the renderer switched to chat before
      // copying telemetry's linked sessionId into projectStore, pick it up here
      // rather than creating a blank session that would overwrite the old one.
      if (!resume && agent === "opencode") {
        const linked = telemetryService.getTerminalSnapshot(terminalId)?.session_id;
        if (typeof linked === "string" && chatId(linked)) {
          resume = linked;
        }
      }
      const profileObj = typeof profileId === "string" ? harnessProfileStore.getProfile(profileId) : null;
      let boundAccountId: string | undefined;
      let effectiveConfigDir: string | undefined = profileObj?.homeDir;
      if ((agent === "claude" || agent === "codex") && !profileObj?.connectionId) {
        if (typeof accountId === "string" && !accountRegistry.hasAccountForHarness(agent, accountId)) {
          return {
            ok: false,
            error: `The sign-in (${accountId}) bound to this chat was removed. Start a new chat to continue on another sign-in.`,
          };
        }
        const resolvedAcct = accountRegistry.resolveLaunchAccount({
          harness: agent,
          explicitAccountId: typeof accountId === "string" ? accountId : undefined,
          profileAccountId: profileObj?.accountId,
          cwd,
        });
        boundAccountId = resolvedAcct.accountId;
        effectiveConfigDir = resolvedAcct.configDir;
        // If resuming a session bound to an isolated account whose folder no longer exists,
        // surface a clear error instead of silently creating a blank session (AGENTS.md).
        if (resume && !resolvedAcct.isSystemDefault && resolvedAcct.configDir && !fs.existsSync(resolvedAcct.configDir)) {
          return {
            ok: false,
            error: `The isolated sign-in folder for this chat (${resolvedAcct.accountId}) is missing on disk. Restore it or start a new chat.`,
          };
        }
      }
      if (!cloudRegistry.get(terminalId) && resume && (agent === "claude" || agent === "codex") && !findSessionFile(agent, resume, os.homedir(), effectiveConfigDir)) resume = null;
      await chatEngine.start({
        terminalId,
        agent: agent as ChatAgent,
        cwd,
        sessionId: resume,
        ...(typeof fullAccess === "boolean" ? { fullAccess } : {}),
        ...(typeof profileId === "string" ? { profileId } : {}),
        ...(typeof customAgentId === "string" ? { customAgentId } : {}),
        ...(boundAccountId ? { accountId: boundAccountId } : {}),
      });
      launchLedger.recordLaunch({
        terminalId,
        ...(resume ? { sessionId: resume } : {}),
        harness: agent,
        ...(boundAccountId ? { accountId: boundAccountId } : {}),
        ...(profileObj?.connectionId ? { connectionId: profileObj.connectionId } : {}),
        ...(typeof profileId === "string" ? { profileId } : {}),
        cwd,
      });
      return { ok: true, ...(boundAccountId ? { accountId: boundAccountId } : {}) };
    };
    agentActivity.chatStarting(terminalId);
    try {
      return await startChat();
    } finally {
      agentActivity.chatStartSettled(terminalId);
    }
  });
  // A message names its files by the ids they got when attached; an unknown
  // one fails the send rather than going without it.
  ipcMain.handle("chat:send", (event, terminalId: unknown, text: unknown, attachmentIds: unknown) => {
    if (!isMainWindowSender(event) || !chatId(terminalId) || typeof text !== "string" || text.length > 200_000) return false;
    const attachments = chatAttachments.resolve(attachmentIds);
    if (!text.trim() && attachments.length === 0) return false;
    chatDrafts.delete(terminalId);
    return chatEngine.send(terminalId, text, attachments);
  });
  ipcMain.handle("chat:send-now", (event, terminalId: unknown, text: unknown, attachmentIds: unknown) => {
    if (!isMainWindowSender(event) || !chatId(terminalId) || typeof text !== "string" || text.length > 200_000) return false;
    const attachments = chatAttachments.resolve(attachmentIds);
    if (!text.trim() && attachments.length === 0) return false;
    chatDrafts.delete(terminalId);
    return chatEngine.sendNow(terminalId, text, attachments);
  });
  // "After this" and what waits in the chat's outbox (T-147).
  ipcMain.handle("chat:queue", (event, terminalId: unknown, text: unknown, attachmentIds: unknown) => {
    if (!isMainWindowSender(event) || !chatId(terminalId) || typeof text !== "string" || text.length > 200_000) return false;
    const attachments = chatAttachments.resolve(attachmentIds);
    if (!text.trim() && attachments.length === 0) return false;
    chatDrafts.delete(terminalId);
    return chatEngine.queue(terminalId, text, attachments);
  });
  const messageId = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 200;
  ipcMain.handle("chat:queue-send", (event, terminalId: unknown, id: unknown) =>
    isMainWindowSender(event) && chatId(terminalId) && messageId(id) && chatEngine.sendQueued(terminalId, id));
  ipcMain.handle("chat:queue-edit", (event, terminalId: unknown, id: unknown, text: unknown) =>
    isMainWindowSender(event) && chatId(terminalId) && messageId(id) && typeof text === "string" && text.length <= 200_000 && chatEngine.editQueued(terminalId, id, text));
  ipcMain.handle("chat:queue-remove", (event, terminalId: unknown, id: unknown) =>
    isMainWindowSender(event) && chatId(terminalId) && messageId(id) && chatEngine.removeQueued(terminalId, id));
  ipcMain.handle("chat:queue-wait", (event, terminalId: unknown, until: unknown) =>
    isMainWindowSender(event) && chatId(terminalId) && (until === null || (typeof until === "string" && until.length <= 40 && Number.isFinite(Date.parse(until)))) && chatEngine.waitForLimit(terminalId, until));
  ipcMain.handle("chat:react", (event, terminalId: unknown, id: unknown, emoji: unknown) =>
    isMainWindowSender(event) && chatId(terminalId) && messageId(id) && (emoji === null || isReaction(emoji)) && chatEngine.react(terminalId, id, emoji));
  ipcMain.handle("chat:fork", async (event, terminalId: unknown, options?: unknown) => {
    if (!isMainWindowSender(event) || !chatId(terminalId)) {
      return { ok: false, error: "chat:fork requires the app window and a valid chat id" };
    }
    const opts = options && typeof options === "object" ? (options as Record<string, unknown>) : {};
    const turnIndex = opts.turnIndex !== undefined ? (typeof opts.turnIndex === "number" && Number.isInteger(opts.turnIndex) && opts.turnIndex >= 0 ? opts.turnIndex : -1) : undefined;
    if (turnIndex === -1) return { ok: false, error: "Invalid turnIndex" };
    const targetProvider = opts.targetProvider !== undefined
      ? (opts.targetProvider === "claude" || opts.targetProvider === "codex" ? opts.targetProvider : null)
      : undefined;
    if (targetProvider === null) return { ok: false, error: "Invalid targetProvider" };
    return chatEngine.fork(terminalId, {
      ...(turnIndex !== undefined ? { turnIndex } : {}),
      ...(targetProvider !== undefined ? { targetProvider } : {}),
    });
  });
  ipcMain.handle("chat:set-draft", (event, terminalId: unknown, hasDraft: unknown) => {
    if (!isMainWindowSender(event) || !chatId(terminalId) || typeof hasDraft !== "boolean") return;
    const had = chatDrafts.has(terminalId);
    if (hasDraft) {
      chatDrafts.add(terminalId);
    } else if (had) {
      chatDrafts.delete(terminalId);
      wakeOutbox.pokeSubscriber(terminalId);
    }
  });
  // Attaching files: picked in the open dialog (starting in the chat's
  // folder), dropped on the message box, or a pasted image.
  chatAttachments.prune();
  const attachEach = async (items: unknown[], add: (item: unknown) => Promise<AttachmentInfo>) => {
    const attachments: AttachmentInfo[] = [];
    const errors: string[] = [];
    for (const item of items) {
      try {
        attachments.push(await add(item));
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
    return { attachments, errors };
  };
  ipcMain.handle("chat:attach-pick", async (event, terminalId: unknown) => {
    if (!isMainWindowSender(event) || !mainWindow) return { attachments: [], errors: [] };
    const cwd = chatId(terminalId) ? chatEngine.cwdOf(terminalId) : null;
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ["openFile", "multiSelections"],
      ...(cwd ? { defaultPath: cwd } : {}),
    });
    if (result.canceled) return { attachments: [], errors: [] };
    return attachEach(result.filePaths.slice(0, 20), (p) => chatAttachments.addPath(p));
  });
  ipcMain.handle("chat:attach-paths", (event, paths: unknown) => {
    if (!isMainWindowSender(event) || !Array.isArray(paths)) return { attachments: [], errors: [] };
    return attachEach(paths.slice(0, 20), (p) => chatAttachments.addPath(p));
  });
  ipcMain.handle("chat:attach-image", (event, name: unknown, bytes: unknown) => {
    if (!isMainWindowSender(event)) return { attachments: [], errors: [] };
    return attachEach([bytes], (b) => chatAttachments.addImage(name, b));
  });
  // A screenshot for the message: part of Feynest's own window (a tile, or an
  // area dragged out), never another app's. The rect is in the window's CSS
  // pixels and is clamped to its content. Refuses if any blind sign-in lock is
  // active before, during, or after capture.
  ipcMain.handle("chat:attach-screenshot", async (event, rect: unknown) => {
    if (!isMainWindowSender(event) || !mainWindow) return { attachments: [], errors: [] };
    if (apiServer?.browser?.hasAnySecretLock()) {
      return { attachments: [], errors: ["Screenshot refused while a protected browser sign-in is in progress."] };
    }
    const lockEpochBefore = apiServer?.browser?.getGlobalSecretLockEpoch() ?? 0;
    const r = rect as { x?: unknown; y?: unknown; width?: unknown; height?: unknown } | null;
    const nums = r ? [r.x, r.y, r.width, r.height] : [];
    if (nums.length !== 4 || !nums.every((n) => typeof n === "number" && Number.isFinite(n))) return { attachments: [], errors: ["invalid area"] };
    const [cw, ch] = mainWindow.getContentSize();
    const x = Math.max(0, Math.min(Math.round(r!.x as number), cw));
    const y = Math.max(0, Math.min(Math.round(r!.y as number), ch));
    const width = Math.min(Math.round(r!.width as number), cw - x);
    const height = Math.min(Math.round(r!.height as number), ch - y);
    if (width < 4 || height < 4) return { attachments: [], errors: ["that area is too small to capture"] };
    const image = await mainWindow.webContents.capturePage({ x, y, width, height });
    const lockEpochAfter = apiServer?.browser?.getGlobalSecretLockEpoch() ?? 0;
    if (apiServer?.browser?.hasAnySecretLock() || lockEpochAfter !== lockEpochBefore) {
      return { attachments: [], errors: ["Screenshot discarded because a protected browser sign-in started during capture."] };
    }
    const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, ".");
    return attachEach([new Uint8Array(image.toPNG())], (b) => chatAttachments.addImage(`Screenshot ${stamp}.png`, b));
  });
  // Opens an attached file in the Mac's Quick Look (PDFs, slides,
  // documents); elsewhere, in the app the system picks for it.
  ipcMain.handle("chat:quick-look", async (event, id: unknown) => {
    if (!isMainWindowSender(event) || !mainWindow) return;
    const held = chatAttachments.get(id);
    if (!held) throw new Error("that file is no longer available");
    if (process.platform === "darwin") mainWindow.previewFile(held.path, held.name);
    else {
      const failed = await shell.openPath(held.path);
      if (failed) throw new Error(failed);
    }
  });
  // A picture an agent looked at (T-80), by the tool call that viewed it: the
  // path comes from that chat's own events, never from the page.
  ipcMain.handle("chat:viewed-image", (event, terminalId: unknown, toolCallId: unknown) => {
    if (!isMainWindowSender(event) || !chatId(terminalId) || typeof toolCallId !== "string" || !toolCallId || toolCallId.length > 256) return null;
    const file = chatEngine.viewedImage(terminalId, toolCallId);
    return file ? viewedImages.hold(file) : null;
  });
  ipcMain.handle("chat:viewed-image-quick-look", async (event, id: unknown) => {
    if (!isMainWindowSender(event) || !mainWindow) return;
    const held = viewedImages.pathFor(id);
    if (!held) throw new Error("that picture is no longer there");
    if (process.platform === "darwin") mainWindow.previewFile(held, baseName(held));
    else {
      const failed = await shell.openPath(held);
      if (failed) throw new Error(failed);
    }
  });
  ipcMain.handle("chat:interrupt", (event, terminalId: unknown) => {
    if (isMainWindowSender(event) && chatId(terminalId)) chatEngine.interrupt(terminalId);
  });
  // A deny can carry what the person said (keeping on planning: what to change).
  ipcMain.handle("chat:answer", (event, terminalId: unknown, requestId: unknown, decision: unknown, note: unknown): SettleAskResult => {
    if (!isMainWindowSender(event) || !chatId(terminalId) || typeof requestId !== "string" || requestId.length > CHAT_ANSWER_LIMITS.maxRequestIdChars) {
      return { ok: false, reason: "invalid", problem: "malformed" };
    }
    if (!CHAT_DECISIONS.includes(decision as ApprovalDecision)) {
      return { ok: false, reason: "invalid", problem: "malformed" };
    }
    if (note !== undefined && (typeof note !== "string" || note.length > CHAT_ANSWER_LIMITS.maxNoteChars)) {
      return { ok: false, reason: "invalid", problem: typeof note === "string" ? "too_long" : "malformed" };
    }
    return chatEngine.answer(terminalId, requestId, decision as ApprovalDecision, note);
  });
  // The person's answers to the agent's questions: ids and texts, bounded.
  ipcMain.handle("chat:answer-question", (event, terminalId: unknown, requestId: unknown, answers: unknown): SettleAskResult => {
    if (!isMainWindowSender(event) || !chatId(terminalId) || typeof requestId !== "string" || requestId.length > CHAT_ANSWER_LIMITS.maxRequestIdChars) {
      return { ok: false, reason: "invalid", problem: "malformed" };
    }
    if (answers === null) return chatEngine.answerQuestion(terminalId, requestId, null);
    if (typeof answers !== "object" || answers === undefined || Array.isArray(answers)) {
      return { ok: false, reason: "invalid", problem: "malformed" };
    }
    const entries = Object.entries(answers as Record<string, unknown>);
    if (entries.length > CHAT_ANSWER_LIMITS.maxQuestions) {
      return { ok: false, reason: "invalid", problem: "too_many" };
    }
    const clean: Record<string, string[]> = {};
    for (const [id, picked] of entries) {
      if (id.length > CHAT_ANSWER_LIMITS.maxIdChars || !Array.isArray(picked)) {
        return { ok: false, reason: "invalid", problem: "malformed" };
      }
      if (picked.length > CHAT_ANSWER_LIMITS.maxPicks) {
        return { ok: false, reason: "invalid", problem: "too_many" };
      }
      if (!picked.every((a) => typeof a === "string")) {
        return { ok: false, reason: "invalid", problem: "malformed" };
      }
      if (!picked.every((a) => a.length <= CHAT_ANSWER_LIMITS.maxAnswerChars)) {
        return { ok: false, reason: "invalid", problem: "too_long" };
      }
      clean[id] = picked as string[];
    }
    return chatEngine.answerQuestion(terminalId, requestId, clean);
  });
  ipcMain.handle("chat:open-asks", (event) => {
    if (!isMainWindowSender(event)) return [];
    return chatEngine.openAsks();
  });
  // The model, effort or mode picked in the chat: short names only.
  registerContextIpc(ipcMain, chatEngine, isMainWindowSender);
  ipcMain.handle("chat:configure", (event, terminalId: unknown, settings: unknown) => {
    if (!isMainWindowSender(event) || !chatId(terminalId)) return;
    const change = chatSettingsChange(settings);
    if (!change) {
      dbg(`[chat] settings change for ${terminalId} refused: ${JSON.stringify(settings).slice(0, 200)}`);
      return;
    }
    chatEngine.configure(terminalId, change);
  });
  // Fallback preference when a model fails (T-107): null = Auto, FALLBACK_DISABLED = never, or an offered model name.
  ipcMain.handle("chat:fallback-model", (event, terminalId: unknown, model: unknown) => {
    if (!isMainWindowSender(event) || !chatId(terminalId)) return { ok: false, reason: "Refused." };
    if (model !== null && model !== FALLBACK_DISABLED && (typeof model !== "string" || !chatSettingsChange({ model }))) return { ok: false, reason: "Not a model name." };
    return chatEngine.setFallbackModel(terminalId, model);
  });
  ipcMain.handle("chat:stop", async (event, terminalId: unknown) => {
    if (isMainWindowSender(event) && chatId(terminalId)) {
      // Stopped for its terminal to take over, or to be started again.
      agentActivity.expectMove(terminalId);
      await chatEngine.stopAndWait(terminalId);
    }
  });
  // Its terminal is about to be stopped for its chat to take over, so that
  // isn't its agent closing. It only marks a terminal telemetry knows, and
  // runs out by itself (MOVE_WINDOW_MS).
  ipcMain.handle("chat:expect-move", (event, terminalId: unknown) => {
    if (isMainWindowSender(event) && chatId(terminalId)) agentActivity.expectMove(terminalId);
  });
  // The manager's terminal was closed: its chat agent goes with it.
  ipcMain.handle("chat:forget", (event, terminalId: unknown) => {
    if (!isMainWindowSender(event) || !chatId(terminalId)) return;
    chatDrafts.delete(terminalId);
    wakeOutbox.forgetSubscriber(terminalId);
    agentActivity.closing(terminalId);
    chatEventBatcher.forget(terminalId, () => chatEngine.forget(terminalId));
    apiServer.forgetTerminal(terminalId);
    telemetryService.unregisterTerminal(terminalId);
  });
  // One background job of the chat's agent (T-3): only a job id the chat holds, for that chat.
  registerSubagentIpc(ipcMain, chatEngine, isMainWindowSender);
  ipcMain.handle("chat:stop-job", (event, terminalId: unknown, jobId: unknown) => {
    if (!isMainWindowSender(event) || !chatId(terminalId) || typeof jobId !== "string") return false;
    return chatEngine.stopJob(terminalId, jobId);
  });
  ipcMain.handle("chat:job-output", (event, terminalId: unknown, jobId: unknown) => {
    if (!isMainWindowSender(event) || !chatId(terminalId) || typeof jobId !== "string") return null;
    return chatEngine.jobOutput(terminalId, jobId);
  });
  // A job's output followed in a terminal tile on the canvas (T-3). The
  // renderer names only the chat and the job; the file comes from the job
  // the engine holds and the command is built here, so no path or command
  // ever comes from the window.
  ipcMain.handle("chat:open-job-tile", async (event, terminalId: unknown, jobId: unknown) => {
    if (!isMainWindowSender(event) || !chatId(terminalId) || typeof jobId !== "string" || !JOB_ID.test(jobId)) return { ok: false };
    const job = chatEngine.jobs(terminalId).find((j) => j.id === jobId);
    if (!job || !mainWindow || mainWindow.isDestroyed()) return { ok: false };
    const key = `${terminalId}\n${jobId}`;
    const title = job.name.slice(0, 120);
    const open = async (id: string, onlyExisting: boolean) =>
      (await mainWindow!.webContents.executeJavaScript(
        `window.__tcApi.openJobTile(${JSON.stringify({ chatTerminalId: terminalId, jobId, id, title, onlyExisting })})`,
      )) as { ok?: boolean; id?: string } | null;
    // Its tile is still open: go there.
    const had = jobTileOf.get(key);
    if (had) {
      if ((await open(had, true))?.ok) return { ok: true, id: had };
      jobTileOf.delete(key);
    }
    const id = `${Date.now()}-${7000 + (jobTileSeq++ % 1000)}`;
    // The persisted tile names only its source job; it never launches a process.
    const opened = await open(id, false);
    if (!opened?.ok) return { ok: false };
    const tileId = opened.id ?? id;
    jobTileOf.set(key, tileId);
    return { ok: true, id: tileId };
  });
  ipcMain.handle("chat:snapshot", (event, terminalId: unknown) => {
    if (!isMainWindowSender(event) || !chatId(terminalId)) return { running: false, sessionId: null, events: [] };
    // What's still held is in the record too; `seq` tells the window so.
    chatEventBatcher.flush();
    const events = chatEngine.snapshot(terminalId);
    for (const e of events) if (e.kind === "queue") for (const item of e.queue.items) for (const a of item.attachments ?? []) chatAttachments.restore(a);
    return { running: chatEngine.isRunning(terminalId), sessionId: chatEngine.sessionIdOf(terminalId), events, seq: chatEventBatcher.sent };
  });

  // Handoffs (SHR-62): the canvas says where focus is and when a node
  // copied or a terminal was pasted into; main reads the clipboard itself,
  // so the renderer never hands over text, and only a fingerprint is kept.
  const NODE_REF = /^(terminal|browser|note):[A-Za-z0-9._-]{1,128}$/;
  const TERMINAL_ID = /^[A-Za-z0-9._-]{1,128}$/;
  const agentTerminal = (terminalId: unknown): terminalId is string =>
    typeof terminalId === "string" && TERMINAL_ID.test(terminalId) && isAgentHarness(recordNodes.harnessOf(`terminal:${terminalId}`));
  const recordHandoff = (event: CaptureEvent, eventId: string, inputRefs: CaptureReference[]) => {
    if (event.kind !== "handoff") return;
    captureService.record(event, captureCanvasId, new Date(), {
      method: "renderer",
      eventId,
      inputRefs,
      outputRefs: [{ ref: event.to, kind: "node" }],
    });
  };
  const sourceRefs = (from: string): CaptureReference[] =>
    NODE_REF.test(from) ? [{ ref: from, kind: "node" }] : [];
  ipcMain.handle("handoff:focus", (event, node: unknown) => {
    if (!handoffs || !isMainWindowSender(event)) return;
    if (node !== null && (typeof node !== "string" || !NODE_REF.test(node))) return;
    handoffs.nodeFocusChanged(node, clipboardText());
  });
  ipcMain.handle("handoff:copied", (event, node: unknown) => {
    if (!handoffs || !isMainWindowSender(event)) return;
    if (typeof node !== "string" || !NODE_REF.test(node)) return;
    handoffs.copied(node, clipboardText());
  });
  ipcMain.handle("handoff:pasted", (event, terminalId: unknown) => {
    if (!handoffs || !isMainWindowSender(event) || !agentTerminal(terminalId)) return;
    const handoff = handoffs.pasted(`terminal:${terminalId}`, clipboardText());
    if (handoff?.event.kind === "handoff") recordHandoff(handoff.event, handoff.eventId, sourceRefs(handoff.event.from));
  });
  ipcMain.handle("handoff:dropped-files", async (event, terminalId: unknown, paths: unknown, fromFilesPanel: unknown) => {
    if (!handoffKey || !isMainWindowSender(event) || !agentTerminal(terminalId)) return;
    if (!Array.isArray(paths) || paths.length === 0) return;
    const files = paths
      .filter((entry): entry is string => typeof entry === "string" && entry.length < 4096 && path.isAbsolute(entry))
      .slice(0, MAX_DROPPED_FILES);
    if (files.length === 0) return;
    const projectRoot = telemetryService.getTerminalSnapshot(terminalId)?.worktree_path ?? null;
    const described = await Promise.all(
      files.map((file) => describeDroppedFile(file, { key: handoffKey!, projectRoot, home: os.homedir() })),
    );
    const handoffEvent = fileDropEvent(described, `terminal:${terminalId}`, fromFilesPanel === true);
    recordHandoff(handoffEvent, randomUUID(), described.map((file) => ({ ref: file.path, kind: "file" as const })));
  });

  ipcMain.on(
    "manager-role:set",
    (
      _event,
      input: {
        terminalId: string;
        cli: string | null;
        canvasId: string | null;
        sessionId?: string | null;
        sessionFile?: string | null;
      } | null,
    ) => {
      const before = managerRoleLog.getCurrent()?.terminalId ?? null;
      managerRoleLog.setRole(input);
      const after = managerRoleLog.getCurrent()?.terminalId ?? null;
      if (before !== after) for (const id of [before, after]) if (id) chatEngine.refreshContextPolicy(id);
    },
  );

  ipcMain.handle("manager-role:list-sessions", () =>
    managerRoleLog.listSessions(),
  );

  ipcMain.handle("manager-role:get-current", () => managerRoleLog.getCurrent());

  /**
   * A message the user typed in the Project Chat panel.
   *
   * Deliberately not the `browser:notify-wired` channel, even though the
   * plumbing is identical: that one is paste-only on purpose, because it
   * carries notices the app decided to send. This carries something the user
   * wrote and pressed Enter on, so it submits. Two channels rather than a flag
   * keeps a future edit from silently making notices auto-send again.
   */
  ipcMain.handle(
    "manager-chat:send",
    async (
      _event,
      target: {
        terminalId: string;
        ptyId: number;
        terminalType: ComposerSupportedTerminalType;
        worktreePath: string;
      },
      message: string,
    ) => {
      if (!ptyManager.isAlive(target.ptyId)) {
        return {
          ok: false,
          code: "target-not-running" as const,
          stage: "target" as const,
          error: "The workdesk manager's terminal is not running.",
          detail: "The workdesk manager's terminal is not running.",
        };
      }

      try {
        return await submitComposerRequest(
          {
            terminalId: target.terminalId,
            ptyId: target.ptyId,
            terminalType: target.terminalType,
            worktreePath: target.worktreePath,
            text: message,
            images: [],
            submit: true,
          },
          createDefaultComposerSubmitDeps(
            process.platform as "darwin" | "win32" | "linux",
            dataUrlToPngBuffer,
            (ptyId: number, data: string) => {
              ptyManager.write(ptyId, data);
            },
          ),
        );
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        console.error("[ProjectChat] send crashed:", {
          terminalId: target.terminalId,
          detail,
        });
        return {
          ok: false,
          code: "internal-error" as const,
          stage: "submit" as const,
          error: detail,
          detail,
        };
      }
    },
  );

  ipcMain.handle("hook:get-socket-path", () => hookSocketPath);
  ipcMain.handle("hook:get-health", () => hookReceiver.getHealth());

  // Only the app's own window, and only an agent's session record: the path
  // comes from the renderer, so it can't name any other file.
  ipcMain.on("sessions:subscribe", (event) => {
    if (!isMainWindowSender(event) || event.senderFrame !== mainWindow?.webContents.mainFrame) return;
    sessionListPublisher.reset();
    publishSessionList();
  });

  ipcMain.handle("sessions:load-replay", async (event, filePath: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("sessions:load-replay is only for the app's window");
    if (!isSessionFile(filePath, os.homedir(), getExtraSessionRoots())) throw new Error("Not an agent session file");
    return sessionScanner.loadReplay(filePath);
  });

  ipcMain.handle(
    "sessions:fork",
    async (
      event,
      sourceFilePath: unknown,
      turnIndex: unknown,
      targetProvider?: unknown,
    ) => {
      if (!isMainWindowSender(event)) throw new Error("sessions:fork is only for the app's window");
      if (!isSessionFile(sourceFilePath, os.homedir(), getExtraSessionRoots())) throw new Error("Not an agent session file");
      if (!sourceFilePath.endsWith(".jsonl")) throw new Error("Forking is only supported for Claude and Codex sessions");
      if (typeof turnIndex !== "number" || !Number.isInteger(turnIndex) || turnIndex < 0) throw new Error("Invalid turn");
      if (targetProvider !== undefined && targetProvider !== "claude" && targetProvider !== "codex") throw new Error("Invalid provider");
      const { forkSession } = await import("./session-fork.js");
      return forkSession(sourceFilePath, turnIndex, targetProvider);
    },
  );

  ipcMain.handle("state:load", () => {
    const opened = statePersistence.open();
    if (opened) mobileSnapshotCache.refreshFromState(opened);
    return opened;
  });

  registerCanvasIpc({
    handle: (channel, fn) => ipcMain.handle(channel, fn),
    allowed: isMainWindowSender,
    requests: canvasRequests,
    apply: (request, always) => apiServer.applyCanvasRequest(request, always),
    ended: (request, state, note) => captureService.record(drawingRequestEntry(request, state, note), request.workdesk, new Date(), { method: "main" }),
    tell: async (terminalId, text) => {
      if (chatEngine.isRunning(terminalId)) {
        chatEngine.send(terminalId, text, [], { fromHost: true });
        return;
      }
      const to = await apiServer.taskTerminal(terminalId);
      if (to) await apiServer.deliverForTask({ ...to, running: to.ptyId != null, agent: true }, text, `canvas|${terminalId}`);
    },
  });

  registerSecretShieldIpc({
    handle: (channel, fn) => ipcMain.handle(channel, fn),
    allowed: isMainWindowSender,
    shield: secretShield,
    dir: GIT_HOOKS_DIR,
    available: () => secretShieldAvailable(),
    tell: async (terminalId, text) => {
      if (chatEngine.isRunning(terminalId)) {
        chatEngine.send(terminalId, text, [], { fromHost: true });
        return;
      }
      const to = await apiServer.taskTerminal(terminalId);
      // A plain shell has nobody to tell: the words would be run.
      if (to && findAgentAdapter(to.type)) await apiServer.deliverForTask({ ...to, running: to.ptyId != null, agent: true }, text, `secret|${terminalId}`);
    },
  });

  ipcMain.handle("state:opened", (event) => {
    if (isMainWindowSender(event)) statePersistence.opened();
  });

  ipcMain.handle("state:replace", (event) => {
    if (isMainWindowSender(event)) statePersistence.replace();
  });

  ipcMain.handle("state:save", (_event, state: unknown) => {
    const saved = statePersistence.saveAsync(state);
    mobileSnapshotCache.refreshFromState(state);
    // An agent can have moved to another workdesk, or be on one for the first time.
    activityPublisher.touchAll();
    return saved;
  });

  ipcMain.handle("snapshots:list", () => {
    return snapshotHistory.list();
  });

  ipcMain.handle("snapshots:read", (_event, id: string) => {
    return snapshotHistory.read(id);
  });

  ipcMain.handle(
    "snapshots:append",
    (
      _event,
      args: {
        savedAt: number;
        terminalCount: number;
        projectCount: number;
        label?: string;
        body: unknown;
      },
    ) => {
      return snapshotHistory.appendAsync(args);
    },
  );

  registerHistoryIpc({ ipcMain, service: historyService, isAppSender: isMainWindowSender,
    notifyChanged: () => { sendToWindow(mainWindow, "history:changed", null); sendToWindow(mainWindow, "curator:changed", null); } });

  registerProIpc({ ipcMain, service: () => proService, isAppSender: wakeSender });
  registerBugReportIpc({ ipcMain, service: () => bugReportService, isAppSender: wakeSender });

  registerArtifactsIpc({
    ipcMain,
    service: artifactService,
    isAppSender: isMainWindowSender,
    reveal: (dir) => shell.showItemInFolder(dir),
    trash: (dir) => shell.trashItem(dir),
    captureThumbnail: artifactThumbnail,
    checkArtifact: async (key, opts) => {
      const found = artifactService.lookup(key);
      if (!found || !artifactSandboxSession) throw new Error("Artifacts aren't ready yet");
      const { report } = await checkArtifact(artifactSandboxSession, key, found.dir, found.manifest, opts);
      return report;
    },
    exportArtifact: async (key, format) => {
      const found = artifactService.lookup(key);
      if (!found || !artifactSandboxSession) throw new Error("Artifacts aren't ready yet");
      return exportArtifact({
        ses: artifactSandboxSession,
        key,
        dir: found.dir,
        manifest: found.manifest,
        format,
        parentWindow: mainWindow,
        kitDir: path.join(artifactKitDir, "v1"),
      });
    },
  });

  registerMemoryIpc({
    ipcMain,
    store: memoryStore,
    isAppSender: isMainWindowSender,
    notifyChanged: () => sendToWindow(mainWindow, "memory:store-changed", null),
    curatorFor: (item) => {
      try { return curatorWhy(curator().snapshot(), item); } catch { return null; }
    },
  });

  // The curator's proposals, for the Memory view's "Waiting to join" shelves,
  // and the person's Save, Reject and Undo on them (the controller's confirm path).
  ipcMain.handle("curator:reviews", (event, workdeskId: unknown) => {
    if (!isMainWindowSender(event)) return null;
    const id = typeof workdeskId === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(workdeskId) ? workdeskId : null;
    try { return reviewItems(curator().snapshot(), id); }
    catch (error) { console.warn("[curator] reading reviews failed", error); return null; }
  });
  ipcMain.handle("curator:review", (event, raw: unknown) => {
    if (!isMainWindowSender(event)) return { ok: false, reason: "not allowed" };
    const a = raw as CuratorReviewAct | null;
    if (!a || typeof a.batch !== "string" || typeof a.item !== "string" || !["approve", "reject", "undo"].includes(a.act)) return { ok: false, reason: "invalid" };
    try {
      const c = curator();
      let ok = false;
      let reason: string | undefined;
      if (a.act === "approve") {
        const result = asYou(() => c.approve(a.batch, a.item, { taintedReviewed: a.taintedReviewed === true }));
        ok = result.action === "add" || result.action === "update";
        if (!ok) reason = "reason" in result && typeof result.reason === "string" ? result.reason : result.action;
      } else if (a.act === "reject") {
        ok = asYou(() => c.reject(a.batch, a.item));
        if (!ok) reason = "It isn't waiting any more";
      } else {
        ok = asYou(() => c.undo(a.batch, a.item));
        if (!ok) reason = "The note changed since it was saved";
      }
      sendToWindow(mainWindow, "memory:store-changed", null);
      return { ok, reason };
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : "Couldn't do that" };
    }
  });

  // The curator's runner, model and status (electron/curator-setup.ts). No
  // automatic admission or graduation is reachable from here (confirm-only v1).
  ipcMain.handle("curator:status", (event) => isMainWindowSender(event) ? curatorSetup.status() : null);
  ipcMain.handle("curator:choose", async (event, choice: unknown) => {
    if (!isMainWindowSender(event)) return null;
    try { return { ok: true, status: await curatorSetup.choose(choice) }; }
    catch (error) { return { ok: false, reason: error instanceof Error ? error.message : "Couldn't choose that curator", status: curatorSetup.status() }; }
  });
  ipcMain.handle("curator:download-model", (event) => isMainWindowSender(event) ? curatorSetup.download() : null);
  ipcMain.handle("curator:cancel-download", (event) => isMainWindowSender(event) ? curatorSetup.cancelDownload() : null);
  ipcMain.handle("curator:remove-model", (event) => isMainWindowSender(event) ? curatorSetup.removeModel() : null);
  ipcMain.handle("curator:cancel-run", (event) => isMainWindowSender(event) ? (curatorService.cancel(), curatorSetup.status()) : null);
  ipcMain.handle("curator:nightly-status", (event, workdeskId: unknown) => {
    if (!isMainWindowSender(event)) return null;
    const id = typeof workdeskId === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(workdeskId) ? workdeskId : undefined;
    try { return memoryNightlyTidy.status(id); }
    catch (error) { console.warn("[curator] reading nightly tidy status failed", error); return null; }
  });
  ipcMain.handle("curator:nightly-config", (event, raw: unknown) => {
    if (!isMainWindowSender(event)) return { ok: false, reason: "Not allowed" };
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "Invalid configuration." };
    const r = raw as Record<string, unknown>;
    const patch: { enabled?: boolean; hour?: number } = {};
    if (r.enabled !== undefined) {
      if (typeof r.enabled !== "boolean") return { ok: false, reason: "Invalid enabled flag." };
      patch.enabled = r.enabled;
    }
    if (r.hour !== undefined) {
      if (typeof r.hour !== "number") return { ok: false, reason: "Invalid hour." };
      patch.hour = r.hour;
    }
    try { return { ok: true, config: memoryNightlyTidy.setConfig(patch) }; }
    catch (error) { return { ok: false, reason: error instanceof Error ? error.message : "Could not update nightly tidy." }; }
  });
  ipcMain.handle("curator:nightly-run", (event, workdeskId: unknown) => {
    if (!isMainWindowSender(event)) return { ok: false, created: 0, summary: "", diffs: [], reason: "Not allowed" };
    const id = typeof workdeskId === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(workdeskId) ? workdeskId : undefined;
    try { return { ok: true, ...memoryNightlyTidy.runNow(id) }; }
    catch (error) { return { ok: false, created: 0, summary: "", diffs: [], reason: error instanceof Error ? error.message : "Nightly tidy failed." }; }
  });
  ipcMain.handle("curator:nightly-resolve", (event, raw: unknown) => {
    if (!isMainWindowSender(event)) return { ok: false, reason: "Not allowed" };
    const r = raw as { id?: unknown; act?: unknown } | null;
    if (!r || typeof r.id !== "string" || !r.id || (r.act !== "keep" && r.act !== "undo")) {
      return { ok: false, reason: "Invalid action." };
    }
    try { return memoryNightlyTidy.resolve(r.id, r.act); }
    catch (error) { return { ok: false, reason: error instanceof Error ? error.message : "Could not resolve cleanup." }; }
  });
  // Only for a folder that's on that workdesk.
  ipcMain.handle("curator:map-folder", async (event, workdeskId: unknown, folder: unknown) => {
    if (!isMainWindowSender(event) || typeof folder !== "string" || !path.isAbsolute(folder) || folder.includes("\0")) return { ok: false, reason: "failed", error: "Invalid folder." };
    const at = memoryStore.placeOf(folder).folder;
    const place = readSnapshotMemoryPlaces().find((p) => p.workdeskId === workdeskId && p.folder === at && !p.worktree);
    if (!place?.workdeskId || !place.folder) return { ok: false, reason: "failed", error: "That folder isn't on this workdesk." };
    return await architectureMaps.make({ workdeskId: place.workdeskId, folder: place.folder });
  });
  // What the person typed into a chat's message box. Only its hash is kept.
  const repeatDesk = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(value);
  ipcMain.handle("schedules:typed", (event, workdeskId: unknown, text: unknown) => {
    if (!isMainWindowSender(event) || !repeatDesk(workdeskId) || typeof text !== "string" || text.length > 200_000) return null;
    return repeatOffers.typed(workdeskId, text);
  });
  ipcMain.handle("schedules:settle-repeat", (event, workdeskId: unknown, key: unknown) =>
    isMainWindowSender(event) && repeatDesk(workdeskId) && typeof key === "string" && /^[0-9a-f]{32}$/.test(key) && repeatOffers.settle(workdeskId, key));
  try {
    memoryNightlyTidy.load();
    memoryNightlyTidy.start();
  } catch (error) {
    console.warn("[curator] loading nightly tidy state failed", error);
  }
  void curatorSetup.load().catch((error) => console.warn("[curator] restoring the chosen runner failed", error));

  // What an agent was told at launch: its "Started with memory" chip.
  ipcMain.handle("memory:launch-brief", (event, terminalId: unknown) => {
    if (!isMainWindowSender(event) || typeof terminalId !== "string" || terminalId.length > 128) return null;
    return apiServer.launchBrief(terminalId);
  });

  /**
   * The decision record, for the Activity tab.
   *
   * Until now the record was written by the renderer and read only by agents,
   * over the HTTP API that backs the `recall` tool — so the app could answer
   * "what happened here" for a model and not for the person sitting in front
   * of it. This is the missing direction.
   */
  // Which agent CLIs are installed, for the dock and the manager roster.
  // Overrides are the commands set in Settings, which is what a launch uses.
  ipcMain.handle(
    "agents:detect",
    async (
      _event,
      options: { commandOverrides?: Record<string, string>; refresh?: boolean } = {},
    ) => {
      const results = await detectAgents(
        options.commandOverrides ?? {},
        options.refresh === true,
        // What an agent launch adds to PATH; see getTerminalExtraPathEntries.
        [getCliDir()],
      );
      dbg(
        `agents:detect ${results
          .map((r) => `${r.id}=${r.installed ? r.version ?? "unknown-version" : "missing"}`)
          .join(" ")}`,
      );
      return results;
    },
  );

  // Scoped first-run onboarding IPCs (auth readiness, guided sign-in, starter
  // folder creation, folder classification, explicit opt-in folder trust).
  ipcMain.handle(
    "onboarding:check-auth",
    async (
      event,
      options: {
        agents?: string[];
        commandOverrides?: Record<string, string>;
      } = {},
    ) => {
      if (!isMainWindowSender(event)) return {};
      const requested = Array.isArray(options.agents)
        ? options.agents.filter((id): id is string => typeof id === "string")
        : ["claude", "codex", "antigravity", "opencode"];
      const baseEnv = await getLoginShellEnv().catch(() => ({}));
      const overrides = options.commandOverrides ?? {};
      const cliOptions = {
        baseEnv,
        claudeBinary: overrides.claude,
        codexBinary: overrides.codex,
        antigravityBinary: overrides.antigravity,
      };
      const out: Record<
        string,
        {
          status: "ready" | "needs_signin" | "unknown";
          email?: string;
          detail?: string;
        }
      > = {};

      await Promise.all(
        requested.map(async (agentId) => {
          if (agentId === "claude" || agentId === "codex" || agentId === "antigravity") {
            try {
              const info = await inspectAccountIdentity(agentId, undefined, cliOptions);
              if (info.loggedIn || info.status === "connected") {
                out[agentId] = {
                  status: "ready",
                  ...(info.email ? { email: info.email } : {}),
                  ...(info.planTier ? { detail: info.planTier } : {}),
                };
              } else if (info.status === "signed_out" || info.status === "expired") {
                out[agentId] = {
                  status: "needs_signin",
                  detail: info.status === "expired" ? "Session expired" : "Not signed in",
                };
              } else {
                out[agentId] = { status: "unknown" };
              }
            } catch {
              out[agentId] = { status: "unknown" };
            }
          } else if (agentId === "opencode") {
            try {
              const summaries = await inspectReadOnlyHarnessSummaries();
              const oc = summaries.find((s) => s.harness === "opencode");
              out[agentId] = oc?.connected
                ? { status: "ready", detail: oc.detail }
                : { status: "needs_signin", detail: oc?.detail ?? "Not configured yet" };
            } catch {
              out[agentId] = { status: "unknown" };
            }
          }
        }),
      );
      return out;
    },
  );

  ipcMain.handle(
    "onboarding:sign-in",
    async (
      event,
      input: {
        harness?: unknown;
        commandOverrides?: Record<string, string>;
      } = {},
    ) => {
      if (!isMainWindowSender(event)) {
        return { ok: false, error: "onboarding:sign-in requires the app window" };
      }
      const harness = input.harness;
      if (harness !== "claude" && harness !== "codex" && harness !== "antigravity") {
        return { ok: false, error: "Unsupported agent harness for guided sign-in." };
      }
      const baseEnv = await getLoginShellEnv().catch(() => ({}));
      const overrides = input.commandOverrides ?? {};
      const result = await runGuidedAccountLogin({
        harness,
        isSystemDefault: true,
        cliOptions: {
          baseEnv,
          claudeBinary: overrides.claude,
          codexBinary: overrides.codex,
          antigravityBinary: overrides.antigravity,
        },
      });
      return {
        ok: result.ok,
        ...(result.identity?.email ? { email: result.identity.email } : {}),
        ...(result.error ? { error: result.error } : {}),
      };
    },
  );

  ipcMain.handle("onboarding:create-starter", async (event) => {
    if (!isMainWindowSender(event)) {
      throw new Error("onboarding:create-starter requires the app window");
    }
    return ensureStarterFolder();
  });

  ipcMain.handle("onboarding:inspect-folder", async (event, dirPath: unknown) => {
    if (!isMainWindowSender(event) || typeof dirPath !== "string" || !dirPath.trim()) {
      return { kind: "general" as const, hasGit: false, hasPackageJson: false, fileCount: 0 };
    }
    if (!fs.existsSync(dirPath)) {
      return { kind: "general" as const, hasGit: false, hasPackageJson: false, fileCount: 0 };
    }
    return inspectOnboardingFolder(dirPath);
  });

  ipcMain.handle(
    "onboarding:trust-folder",
    async (
      event,
      input: { folder?: unknown; agents?: unknown } = {},
    ) => {
      if (
        !isMainWindowSender(event) ||
        typeof input.folder !== "string" ||
        !input.folder.trim() ||
        input.folder.includes("\0") ||
        !path.isAbsolute(input.folder)
      ) {
        return [];
      }
      try {
        if (!fs.statSync(input.folder).isDirectory()) return [];
      } catch {
        return [];
      }
      const agents = Array.isArray(input.agents)
        ? [...new Set(input.agents.filter(isTrustAgent))]
        : [];
      if (agents.length === 0) return [];
      return trustOnboardingFolder({ folder: input.folder, agents });
    },
  );

  ipcMain.handle(
    "record:list",
    async (
      _event,
      options: { limit?: number; canvasId?: string | null } = {},
    ) => recallService.listRecord(options),
  );

  ipcMain.handle("workspace:save", async (_event, data: string) => {
    const result = await dialog.showSaveDialog(mainWindow!, {
      title: "Save Workdesk",
      defaultPath: "workdesk.feynest",
      filters: [{ name: "Feynest Workdesk", extensions: ["feynest", "tacit"] }],
    });
    if (result.canceled || !result.filePath) return null;
    const filePath = workspaceSavePaths.register(result.filePath);
    fs.writeFileSync(filePath, data, "utf-8");
    return filePath;
  });

  ipcMain.handle(
    "workspace:save-to-path",
    (_event, filePath: string, data: string) => {
      fs.writeFileSync(workspaceSavePaths.assertAllowed(filePath), data, "utf-8");
    },
  );

  ipcMain.handle("workspace:set-title", (_event, title: string) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setTitle(title);
    }
  });

  ipcMain.handle("workspace:open", async () => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      title: "Open Workdesk",
      filters: [{ name: "Feynest Workdesk", extensions: ["feynest", "tacit"] }],
      properties: ["openFile"],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return fs.readFileSync(result.filePaths[0], "utf-8");
  });

  // Lets the user pick a local image as the canvas background (Settings >
  // Appearance). The file is copied into a managed directory rather than
  // referenced by its original path — so it survives the source file being
  // moved/deleted, and (like tasks' attachments) is servable through the
  // already-proven tc-attachment:// protocol rather than a raw file:// URL,
  // which this app's CSP blocks for other local resources (see the font
  // load warnings this same restriction produces elsewhere).
  ipcMain.handle("canvas:pick-background-image", async () => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      title: "Choose Canvas Background",
      filters: [
        {
          name: "Images",
          extensions: ["png", "jpg", "jpeg", "gif", "webp", "bmp"],
        },
      ],
      properties: ["openFile"],
    });
    if (result.canceled || result.filePaths.length === 0) return null;

    const sourcePath = result.filePaths[0];
    const ext = path.extname(sourcePath).toLowerCase();
    const backgroundsDir = path.join(FEYNEST_DIR, "canvas-backgrounds");
    fs.mkdirSync(backgroundsDir, { recursive: true });
    const destPath = path.join(backgroundsDir, `${randomUUID()}${ext}`);
    fs.copyFileSync(sourcePath, destPath);

    // Match task-store.ts's attachmentsUrl exactly: pathToFileURL's
    // pathname is already correctly percent-encoded per-segment (spaces,
    // unicode, etc.) without touching the "/" separators the way a blind
    // encodeURIComponent(destPath) would — that would double-encode the
    // path's own slashes and corrupt it once the protocol handler runs
    // decodeURIComponent on the other end.
    const fileUrl = pathToFileURL(destPath);
    return `tc-attachment://local${fileUrl.pathname}`;
  });

  ipcMain.handle(
    "browser-identity:clear-data",
    async (_event, identityId: unknown) => {
      const partitionName = resolveIdentityClearPartition(identityId);
      // Non-null: resolveIdentityClearPartition has already refused anything
      // that is not a valid identity partition.
      const validIdentityId = identityIdFromPartition(partitionName)!;
      await eraseIdentitySessionData(validIdentityId);
      browserLocalSignIns.clearIdentity(validIdentityId);
      browserLoginStore.clearIdentity(validIdentityId);
      // Only after the clear succeeds. A directory removed while its data is
      // still live would be the one failure worse than the orphan: the profile
      // gone from the list with its cookies still on disk.
      const directory = browserPartitionStore.erase(validIdentityId);
      return { identityId: validIdentityId, directory };
    },
  );

  ipcMain.handle(
    "browser-partition:list-orphans",
    (_event, input: unknown) =>
      browserPartitionStore.listOrphans(
        validateOrphanPartitionDiffRequest(input).identityIds,
      ),
  );

  ipcMain.handle("browser-partition:erase", (_event, input: unknown) => {
    // No session is touched here. An orphan has no profile, so nothing has
    // opened it this run, and resolving its session would recreate the very
    // directory this is removing.
    const { identityId } = validateOrphanPartitionEraseRequest(input);
    browserLocalSignIns.clearIdentity(identityId);
    browserLoginStore.clearIdentity(identityId);
    return { identityId, directory: browserPartitionStore.erase(identityId) };
  });

  ipcMain.handle("browser-profile-import:list", () =>
    discoverChromeProfiles(),
  );

  // What the browser sensor has written, and the way to erase it. Counts and
  // bytes only cross this boundary — describing the stream never means handing
  // its contents back to a renderer.
  ipcMain.handle("browser-observations:summary", () =>
    observationStoreForManagement().summary(),
  );

  ipcMain.handle("browser-observations:clear", (_event, input: unknown) => {
    const identityId =
      input && typeof input === "object"
        ? (input as Record<string, unknown>).identityId
        : undefined;
    if (identityId === undefined || identityId === null) {
      return observationStoreForManagement().clear();
    }
    // Validated against the same rule the rest of the app uses before it can
    // name a file to delete, even though the store re-checks it too.
    if (!isValidBrowserIdentityId(identityId)) {
      throw new Error("Refused to erase activity for an invalid profile id");
    }
    return observationStoreForManagement().clear(identityId);
  });

  ipcMain.handle(
    "browser-profile-import:chrome",
    async (
      _event,
      input: unknown,
    ) => {
      const request = validateChromeProfileImportRequest(input);
      return importChromeProfilesAsIdentities(request.profileIds, request.existingIdentityNames, {
        fromPartition: (partitionName) => session.fromPartition(partitionName),
        registerPartition: (identityId, label) =>
          browserPartitionStore.register(identityId, { origin: "import", label }),
        // The partition directory is named here rather than inside the import,
        // so the one path builder that is allowed to turn an identity id into a
        // directory stays the one in the partition store.
        stageSiteStorage: ({ profileId, identityId }) =>
          stageChromeLocalStorage(
            path.join(defaultChromeRoot(), profileId),
            resolvePartitionDirectory(browserPartitionStore.partitionsRoot, identityId),
          ),
        reapPartition: (identityId) =>
          browserPartitionStore.erase(identityId) !== "pending",
        diagnostic: (event) => console.warn("[browser-profile-import]", event),
      });
    },
  );

  // Sync from Chrome (SHR-132): the button, and the automatic syncs the
  // renderer starts. The renderer names its imported profiles and where each
  // came from; one sync runs at a time, and a second waits for the first.
  let chromeSyncQueue: Promise<unknown> = Promise.resolve();
  ipcMain.handle("browser-profile-sync:chrome", (event, input: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("Only Feynest's window can sync profiles");
    const requests = readChromeSyncRequests(input);
    const run = chromeSyncQueue.then(() =>
      syncChromeProfiles(requests, {
        fromPartition: (partitionName) => {
          const target = session.fromPartition(partitionName);
          return {
            cookies: target.cookies,
            flushStorageData: async () => target.flushStorageData(),
          };
        },
        getProtectedSites: (identityId) => browserLocalSignIns.protectedSitesFor(identityId),
        onSyncStart: (identityId) => localSignInTracker.beginSync(identityId),
        onSyncEnd: (identityId) => localSignInTracker.endSync(identityId),
      }),
    );
    chromeSyncQueue = run.catch(() => undefined);
    return run;
  });

  ipcMain.handle("browser-profile-sync:local-signins", (event) => {
    if (!isMainWindowSender(event)) throw new Error("Only Feynest's window can list local sign-ins");
    return browserLocalSignIns.listAll();
  });

  ipcMain.handle("browser-profile-sync:use-chrome-login", (event, input: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("Only Feynest's window can change login sync");
    const rec = (input ?? {}) as Record<string, unknown>;
    if (!isValidBrowserIdentityId(rec.identityId) || typeof rec.site !== "string" || !rec.site.trim()) {
      throw new Error("Invalid profile or site");
    }
    const identityId = rec.identityId;
    const site = rec.site.trim();
    const run = chromeSyncQueue.then(async () => {
      const sourceProfileId = chromeSourceByIdentity.get(identityId);
      if (!sourceProfileId) {
        const cleared = browserLocalSignIns.clear(identityId, site);
        return { cleared, synced: false };
      }
      const siteNormalized = siteKeyForHost(site) ?? site.toLowerCase();
      const batch = await syncChromeProfiles([{ identityId, sourceProfileId }], {
        fromPartition: (partitionName) => {
          const target = session.fromPartition(partitionName);
          return {
            cookies: target.cookies,
            flushStorageData: async () => target.flushStorageData(),
          };
        },
        getProtectedSites: (id) => {
          const protectedSet = browserLocalSignIns.protectedSitesFor(id);
          if (id === identityId) protectedSet.delete(siteNormalized);
          return protectedSet;
        },
        onSyncStart: (id) => localSignInTracker.beginSync(id),
        onSyncEnd: (id) => localSignInTracker.endSync(id),
      });
      const result = batch.results[0];
      if (result?.status === "synced") {
        const cleared = browserLocalSignIns.clear(identityId, siteNormalized);
        return { cleared, synced: true };
      }
      return { cleared: false, synced: false };
    });
    chromeSyncQueue = run.catch(() => undefined);
    return run;
  });

  // When to sync without being asked: when the Mac wakes (after a pause, so
  // Chrome has refreshed its own sign-ins first) and every few hours while
  // Feynest stays open. Feynest's start is the renderer's, once its profiles load.
  const chromeSyncDue = (due: ChromeSyncDue) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("browser-profile-sync:due", due);
  };

  // The renderer reports its imported profiles whenever they change.
  ipcMain.handle("browser-profile-sync:sources", (event, input: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("Only Feynest's window can name profile sources");
    const sources = readChromeSyncSources(input);
    chromeSourceByIdentity.clear();
    for (const { identityId, sourceProfileId } of sources) chromeSourceByIdentity.set(identityId, sourceProfileId);
    chromeLoginWatch ??= new ChromeLoginWatch({
      onNewLogin: (sourceProfileId, identityIds) => {
        console.info(`[chrome-login-watch] new login in Chrome ${sourceProfileId}; syncing ${identityIds.length} profile(s)`);
        chromeSyncDue({ reason: "chrome-login", identityIds });
      },
      log: (message) => console.warn(message),
    });
    chromeLoginWatch.setSources(sources);
    console.info(`[chrome-login-watch] watching ${new Set(sources.map((s) => s.sourceProfileId)).size} Chrome profile(s) for ${sources.length} imported profile(s)`);
  });
  let wakeSync: ReturnType<typeof setTimeout> | null = null;
  powerMonitor.on("resume", () => {
    activityPublisher.touchAll();
    sendToWindow(mainWindow, "activity:resumed");
    void pullOnWakeService.drain().catch((err) => console.warn("[pull-on-wake] wake drain failed:", err));
    if (wakeSync) clearTimeout(wakeSync);
    wakeSync = setTimeout(() => { wakeSync = null; chromeSyncDue({ reason: "wake" }); }, 90_000);
  });
  setInterval(() => chromeSyncDue({ reason: "timer" }), CHROME_AUTO_SYNC_EVERY_MS).unref();

  ipcMain.handle("browser-connect:begin-pairing", () => {
    if (!desktopApiPort) {
      throw new Error("Feynest browser connector is not ready yet");
    }
    return {
      endpoint: `http://127.0.0.1:${desktopApiPort}`,
      ...browserConnectionRegistry.beginPairing(),
    };
  });

  ipcMain.handle("browser-connect:list-tabs", () =>
    browserConnectionRegistry.listAuthorizedTabsForApp(),
  );

  ipcMain.handle("browser-connect:open-extension-folder", async () => {
    const extensionDir = app.isPackaged
      ? path.join(process.resourcesPath, "browser-extension")
      : path.join(app.getAppPath(), "browser-extension");
    if (!fs.existsSync(path.join(extensionDir, "manifest.json"))) {
      throw new Error("Feynest browser extension is missing from this build");
    }
    const error = await shell.openPath(extensionDir);
    if (error) throw new Error(error);
    return extensionDir;
  });

  ipcMain.handle(
    "browser-connect:execute",
    async (
      event,
      input: {
        bindingId: string;
        action: import("../shared/browser-controller").BrowserActionName;
        params: Record<string, unknown>;
      },
    ) => {
      if (!isMainWindowSender(event)) throw new Error("browser-connect:execute is only for the app's window");
      if (!input || typeof input.bindingId !== "string") throw new Error("A connected tab's binding is required");
      return connectedBrowserBroker.execute(input.bindingId, input.action, input.params);
    },
  );

  // Stop / Resume on a tile an agent is driving.
  ipcMain.handle("browser:stop-driver", (event, cardId: unknown) => {
    if (!isMainWindowSender(event) || typeof cardId !== "string") return;
    apiServer.browser.hold(cardId, "stopped", STOP_HOLD_MS);
  });
  ipcMain.handle("browser:resume-driver", (event, cardId: unknown) => {
    if (!isMainWindowSender(event) || typeof cardId !== "string") return;
    apiServer.browser.release(cardId);
  });
  // The person's answer to an agent asking before a risky step (shared/browser-permission.ts).
  ipcMain.handle("browser:answer-ask", (event, askId: unknown, answer: unknown) => {
    if (!isMainWindowSender(event) || typeof askId !== "string" || !/^ask-[a-z0-9-]{1,40}$/.test(askId)) return false;
    // Which answers the ask offers (paying: only once) is checked in the service.
    if (!isBrowserAnswer(answer)) return false;
    return apiServer.browser.answer(askId, answer);
  });

  // Each tile's record of what agents did on it (electron/browser-action-log.ts): read
  // a tile's entries, one entry's picture, or forget the tile's record.
  const CARD_ID = /^[A-Za-z0-9._-]{1,128}$/;
  ipcMain.handle("browser:actions", (event, cardId: unknown) => {
    if (!isMainWindowSender(event) || typeof cardId !== "string" || !CARD_ID.test(cardId)) return [];
    return apiServer.browser.actions.log.list(cardId);
  });
  ipcMain.handle("browser:action-picture", (event, cardId: unknown, entryId: unknown, which: unknown) => {
    if (!isMainWindowSender(event) || typeof cardId !== "string" || !CARD_ID.test(cardId)) return null;
    if (typeof entryId !== "string" || !/^act-[a-z0-9-]{1,40}$/.test(entryId) || (which !== "before" && which !== "after")) return null;
    const pic = apiServer.browser.actions.log.pictureOf(cardId, entryId, which);
    return pic ? { url: `data:image/jpeg;base64,${pic.data}`, width: pic.width, height: pic.height } : null;
  });
  ipcMain.handle("browser:clear-actions", (event, cardId: unknown) => {
    if (!isMainWindowSender(event) || typeof cardId !== "string" || !CARD_ID.test(cardId)) return;
    apiServer.browser.actions.log.clear(cardId);
  });

  // A comment the person is pinning on a page this computer serves: what's at the spot.
  ipcMain.handle("browser:pin-context", async (event, cardId: unknown, at: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("browser:pin-context is only for the app's window");
    const point = readPinPoint(at);
    if (typeof cardId !== "string" || !CARD_ID.test(cardId) || !point) throw new Error("A browser tile and a spot on it are required");
    return pinContext((await apiServer.browser.pageOfCard(cardId)) as unknown as PinPage | null, point, {
      errors: pageErrors,
      signingIn: () => apiServer.browser.isSecretLocked(cardId),
      signInCount: () => apiServer.browser.getSecretLockEpoch(cardId),
      toPng: (pixels, size) => nativeImage.createFromBitmap(pixels, size).toPNG(),
    });
  });

  // The person's own browser actions from the window (Send on a wire): run in
  // main like an agent's, through the same profile check and into the record.
  ipcMain.handle("browser:drive", async (event, cardId: unknown, action: unknown, params: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("browser:drive is only for the app's window");
    if (typeof cardId !== "string" || !/^[A-Za-z0-9._-]{1,128}$/.test(cardId) || typeof action !== "string") throw new Error("A browser tile and an action are required");
    const p = params && typeof params === "object" && !Array.isArray(params) ? (params as Record<string, unknown>) : {};
    return apiServer.browser.drive(cardId, action, p, "user");
  });

  const IMAGE_EXTS_FS = new Set([
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".svg",
    ".webp",
    ".bmp",
    ".ico",
    ".avif",
    ".apng",
  ]);
  const MIME_MAP_FS: Record<string, string> = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
    ".webp": "image/webp",
    ".bmp": "image/bmp",
    ".ico": "image/x-icon",
    ".avif": "image/avif",
    ".apng": "image/apng",
  };
  // 512 KB is fine for text files but tiny for images — a typical
  // screenshot is 1-2 MB and GIFs easily hit 5-10 MB. Use a separate
  // larger cap for images so clicking an image in the file tree
  // isn't silently blocked most of the time.
  const MAX_FILE_SIZE = 512 * 1024;
  const MAX_IMAGE_SIZE = 10 * 1024 * 1024;

  // Thumbnail paths are restricted to saved workdesk roots; guest frames cannot call this.
  registerThumbnailIpc<Electron.IpcMainInvokeEvent>(ipcMain,
    event => isMainWindowSender(event) && event.senderFrame === mainWindow?.webContents.mainFrame,
    fsThumbnails);

  // One level only; unreadable folders report their reason instead of appearing empty.
  ipcMain.handle("fs:list-dir", async (event, dirPath: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("fs:list-dir: not the app window");
    if (typeof dirPath !== "string" || !path.isAbsolute(dirPath)) {
      throw new Error("fs:list-dir: expected an absolute folder path");
    }
    try {
      return { entries: await listDirectory(dirPath) };
    } catch (err) {
      return { error: describeFsError(err) };
    }
  });

  ipcMain.handle("fs:read-file", (_event, filePath: string) => {
    try {
      const stat = fs.statSync(filePath);
      const ext = path.extname(filePath).toLowerCase();
      const isImage = IMAGE_EXTS_FS.has(ext);
      // Image files get a 10-MB ceiling since a 5-MB GIF or
      // 2-MB screenshot is perfectly normal and rejecting those
      // just makes the editor look broken. Text keeps the tight
      // 512-KB cap.
      const ceiling = isImage ? MAX_IMAGE_SIZE : MAX_FILE_SIZE;
      if (stat.size > ceiling) {
        const sizeMB = (stat.size / (1024 * 1024)).toFixed(1);
        return { error: "too-large", size: `${sizeMB} MB` };
      }

      if (isImage) {
        const buf = fs.readFileSync(filePath);
        const mime = MIME_MAP_FS[ext] ?? "image/png";
        return {
          type: "image",
          content: `data:${mime};base64,${buf.toString("base64")}`,
        };
      }

      const fd = fs.openSync(filePath, "r");
      const probe = Buffer.alloc(8192);
      const bytesRead = fs.readSync(fd, probe, 0, 8192, 0);
      fs.closeSync(fd);
      if (probe.subarray(0, bytesRead).includes(0)) {
        return { type: "binary" };
      }

      const content = fs.readFileSync(filePath, "utf-8");
      const type = ext === ".md" ? "markdown" : "text";
      return { type, content };
    } catch {
      return { error: "read-error" };
    }
  });

  ipcMain.handle(
    "fs:write-file",
    (_event, filePath: string, content: string) => {
      try {
        const existing = fs.readFileSync(filePath, "utf-8");
        if (existing === content) return { changed: false };
      } catch {}
      fs.writeFileSync(filePath, content, "utf-8");
      return { changed: true };
    },
  );

  ipcMain.handle(
    "fs:copy",
    async (_event, sources: string[], destDir: string) => {
      const { copyFiles } = await import("./fs-copy.js");
      return copyFiles(sources, destDir);
    },
  );

  ipcMain.handle("fs:rename", (_event, oldPath: string, newName: string) => {
    const basename = path.basename(newName);
    if (basename !== newName || !newName) throw new Error("Invalid name");
    const newPath = path.join(path.dirname(oldPath), newName);
    // rename(2) replaces an existing file silently; only a case-only rename
    // of the same file (case-insensitive volumes) may land on an existing name.
    const existing = fs.lstatSync(newPath, { throwIfNoEntry: false });
    if (existing) {
      const source = fs.lstatSync(oldPath);
      if (existing.ino !== source.ino || existing.dev !== source.dev) throw new Error(`${newName} already exists`);
    }
    fs.renameSync(oldPath, newPath);
  });

  ipcMain.handle("fs:move", (_event, oldPath: string, newPath: string) => {
    if (!oldPath || !newPath) throw new Error("Invalid path");
    if (fs.existsSync(newPath)) throw new Error("Destination already exists");
    fs.renameSync(oldPath, newPath);
  });

  ipcMain.handle("fs:delete", (_event, targetPath: string) => {
    fs.rmSync(targetPath, { recursive: true, force: true });
  });

  ipcMain.handle("fs:mkdir", (_event, dirPath: string, name: string) => {
    const basename = path.basename(name);
    if (basename !== name || !name) throw new Error("Invalid name");
    fs.mkdirSync(path.join(dirPath, name), { recursive: true });
  });

  ipcMain.handle("fs:create-file", (_event, dirPath: string, name: string) => {
    const basename = path.basename(name);
    if (basename !== name || !name) throw new Error("Invalid name");
    const filePath = path.join(dirPath, name);
    if (fs.existsSync(filePath)) throw new Error("File already exists");
    fs.writeFileSync(filePath, "", "utf-8");
  });

  // A browser node's page in the system's own browser: http(s) only.
  ipcMain.handle("browser:open-in-default-browser", async (event, url: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("browser:open-in-default-browser is only for the app's window");
    if (typeof url !== "string" || !/^https?:\/\//i.test(url) || !isSafeExternalUrl(url)) return false;
    await shell.openExternal(url);
    return true;
  });
  // File tiles: a file inside a workdesk's folders, checked here.
  ipcMain.handle("file-tile:inspect", (event, filePath: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("file-tile:inspect is only for the app's window");
    return fileTiles.inspect(filePath);
  });
  ipcMain.handle("file-tile:open-in-app", async (event, filePath: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("file-tile:open-in-app is only for the app's window");
    const checked = fileTiles.checked(filePath);
    if (!checked) throw new Error("not a file in this workdesk's folders");
    const failed = await shell.openPath(checked);
    if (failed) throw new Error(failed);
  });
  ipcMain.handle("file-tile:quick-look", async (event, filePath: unknown) => {
    if (!isMainWindowSender(event) || !mainWindow) return;
    const checked = fileTiles.checked(filePath);
    if (!checked) throw new Error("not a file in this workdesk's folders");
    if (process.platform === "darwin") mainWindow.previewFile(checked, path.basename(checked));
    else {
      const failed = await shell.openPath(checked);
      if (failed) throw new Error(failed);
    }
  });

  ipcMain.handle("fs:reveal", (_event, targetPath: string) => {
    shell.showItemInFolder(targetPath);
  });

  // Open in your editor (T20). The open projects are known only to the window,
  // so their folders come from it, as they do for the API server; git supplies
  // their worktrees. That keeps a stray path out, though not a window that lies
  // about its projects.
  const openProjectFolders = async (): Promise<string[]> => {
    if (!mainWindow || mainWindow.isDestroyed()) return [];
    const projects: Array<{ path: string }> = await mainWindow.webContents.executeJavaScript(
      "window.__tcApi.getProjects()",
    );
    const worktrees = await Promise.all(
      projects.map((project) =>
        projectScanner.listWorktreesAsync(project.path).catch(() => [] as Array<{ path: string }>),
      ),
    );
    return [...projects.map((project) => project.path), ...worktrees.flat().map((worktree) => worktree.path)];
  };
  ipcMain.handle("editor:list", async (event): Promise<EditorInfo[]> => {
    if (!isMainWindowSender(event)) return [];
    const { PATH } = await getLoginShellEnv();
    return detectInstalledEditors(os.homedir(), PATH).map(({ id, name }) => ({ id, name }));
  });
  ipcMain.handle("editor:open", async (event, editorId: unknown, target: unknown): Promise<EditorOpenResult> => {
    if (!isMainWindowSender(event)) return { ok: false, reason: "invalid" };
    const env = await getLoginShellEnv();
    return openInEditor(editorId, target, {
      detect: () => detectInstalledEditors(os.homedir(), env.PATH),
      openFolders: openProjectFolders,
      realpath: (file) => fs.realpathSync(file),
      run: (command) => runDetached(command, env),
    });
  });

  // A git project's tree is watched whole; a project loaded a folder at a
  // time watches only the folders it has loaded, one level each. Main
  // decides whether a watch starts (see MAX_FOLDER_WATCHES) and says so.
  ipcMain.handle("fs:watch-dir", (event, dirPath: unknown, recursive: unknown) => {
    if (!isMainWindowSender(event)) return;
    if (typeof dirPath !== "string" || !path.isAbsolute(dirPath) || typeof recursive !== "boolean") {
      throw new Error("fs:watch-dir takes an absolute folder path and whether to watch it whole");
    }
    return fileTreeWatcher.watch(dirPath, recursive);
  });
  ipcMain.handle("fs:unwatch-dir", (event, dirPath: unknown, recursive: unknown) => {
    if (!isMainWindowSender(event)) return;
    if (typeof dirPath !== "string" || typeof recursive !== "boolean") {
      throw new Error("fs:unwatch-dir takes a folder path and whether it was watched whole");
    }
    fileTreeWatcher.unwatch(dirPath, recursive);
  });
  ipcMain.handle("fs:unwatch-all-dirs", (event) => {
    if (!isMainWindowSender(event)) return;
    fileTreeWatcher.unwatchAll();
  });

  ipcMain.handle("fs:list-all-files", async (event, dirPath: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("fs:list-all-files: not the app window");
    if (typeof dirPath !== "string" || !path.isAbsolute(dirPath)) {
      throw new Error("fs:list-all-files: expected an absolute folder path");
    }
    return await listWorktreeFiles(dirPath);
  });

  ipcMain.handle("fs:list-ignored-files", async (event, dirPath: unknown, collapsed: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("fs:list-ignored-files: not the app window");
    if (typeof dirPath !== "string" || !path.isAbsolute(dirPath)) throw new Error("fs:list-ignored-files: expected an absolute folder path");
    const { execFile } = await import("child_process");
    const runGit = (args: string[]) =>
      new Promise<string>((resolve, reject) => {
        execFile(
          "git",
          args,
          { cwd: dirPath, timeout: 10000, maxBuffer: 64 * 1024 * 1024 },
          (err, out) => (err ? reject(err) : resolve(out)),
        );
      });
    try {
      const [filesOutput, dirsOutput] = await Promise.all([
        collapsed === true ? Promise.resolve("") : runGit(["ls-files", "-z", "--others", "--ignored", "--exclude-standard"]),
        runGit([
          "ls-files",
          "-z",
          "--others",
          "--ignored",
          "--exclude-standard",
          "--directory",
        ]),
      ]);
      return [
        ...new Set([
          ...parseNulSeparatedGitPaths(dirsOutput),
          ...parseNulSeparatedGitPaths(filesOutput),
        ]),
      ];
    } catch (err) {
      console.warn(`[fs:list-ignored-files] failed:`, err);
      return [] as string[];
    }
  });

  ipcMain.handle("cli:is-registered", () => isCliRegistered(getCliDir()));
  ipcMain.handle("cli:register", () => {
    const cliOk = registerCli(getCliDir());
    if (!cliOk) {
      return { ok: false, skillInstalled: false };
    }
    writeCliIntegrationState({ autoRegister: true });
    const skillInstalled = installSkill();
    return { ok: true, skillInstalled };
  });
  ipcMain.handle("cli:unregister", () => {
    const ok = unregisterCli(getCliDir());
    if (ok) {
      writeCliIntegrationState({ autoRegister: false });
    }
    return ok;
  });

  ipcMain.handle(
    "cli:validate-command",
    async (_event, command: string, _args?: string[]) => {
      // The same lookup the dock's agent detection and a real launch use
      // (electron/agent-detect.ts), so Settings can't disagree with either.
      try {
        const located = await locateCommand(command, [getCliDir()]);
        if (!located) {
          return {
            ok: false as const,
            error: `Executable not found: ${command}`,
          };
        }
        const version = await runVersion(
          located.path,
          [...located.prefixArgs, "--version"],
          located.env,
        )
          .then((output) => output.trim().split("\n")[0] || null)
          .catch(() => null);
        return { ok: true as const, resolvedPath: located.path, version };
      } catch (err) {
        return {
          ok: false as const,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  );

  // T-16: type the agent's own /compact into its terminal tile. Only the
  // app's window; the PTY must be that terminal's; only Claude and Codex;
  // only between turns and with nothing unsent typed there. The command is
  // fixed, never text from the caller.
  ipcMain.handle("terminal:compact-agent", async (event, terminalId: unknown, ptyId: unknown) => {
    if (!isMainWindowSender(event)) return { ok: false, reason: "invalid" };
    if (typeof terminalId !== "string" || !/^[A-Za-z0-9._-]{1,128}$/.test(terminalId) || typeof ptyId !== "number" || !Number.isInteger(ptyId)) return { ok: false, reason: "invalid" };
    const snapshot = telemetryService.getTerminalSnapshot(terminalId);
    const pid = ptyManager.getPid(ptyId);
    if (!snapshot || telemetryService.terminalForPty(ptyId) !== terminalId || !pid) return { ok: false, reason: "not_attached" };
    const running = await isCliRunningUnder(pid, snapshot.provider);
    const blocker = telemetryService.terminalCompactBlocker(terminalId, running);
    if (blocker) return { ok: false, reason: blocker };
    telemetryService.noteCompactRequested(terminalId);
    const result = await submitComposerRequest(
      { terminalId, ptyId, terminalType: snapshot.provider as ComposerSubmitRequest["terminalType"], worktreePath: snapshot.worktree_path, text: "/compact", images: [] },
      createDefaultComposerSubmitDeps(process.platform as "darwin" | "win32" | "linux", dataUrlToPngBuffer, (id: number, data: string) => ptyManager.write(id, data)),
    );
    return result.ok ? { ok: true } : { ok: false, reason: "failed", detail: result.error };
  });

  ipcMain.handle(
    "composer:submit",
    async (_event, request: ComposerSubmitRequest) => {
      if (!ptyManager.isAlive(request.ptyId)) {
        return {
          ok: false,
          code: "target-not-running",
          stage: "target",
          error: "Target terminal is not running.",
        };
      }

      try {
        const result = await submitComposerRequest(
          request,
          createDefaultComposerSubmitDeps(
            process.platform as "darwin" | "win32" | "linux",
            dataUrlToPngBuffer,
            (ptyId: number, data: string) => {
              ptyManager.write(ptyId, data);
            },
          ),
        );

        if (!result.ok) {
          console.error("[Composer] Submit failed:", {
            terminalId: request.terminalId,
            ptyId: request.ptyId,
            terminalType: request.terminalType,
            stage: result.stage,
            code: result.code,
            detail: result.detail ?? result.error,
            requestId: result.requestId,
          });
        }

        return result;
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        console.error("[Composer] Submit crashed:", {
          terminalId: request.terminalId,
          ptyId: request.ptyId,
          terminalType: request.terminalType,
          detail,
        });
        return {
          ok: false,
          code: "internal-error",
          stage: "submit",
          error: detail,
          detail,
        };
      }
    },
  );

  ipcMain.handle("usage:query", async (_event, dateStr: string) => {
    const startedAt = Date.now();
    const result = await collectUsage(dateStr);
    perfLog("usage:query", {
      dateStr,
      ms: Date.now() - startedAt,
      sessions: result.sessions,
      totalCost: result.totalCost,
    });
    return result;
  });

  ipcMain.handle(
    "usage:query-range",
    async (_event, startDate: string, endDate: string) => {
      const startedAt = Date.now();
      const result = await collectUsageRange(startDate, endDate);
      perfLog("usage:query-range", {
        startDate,
        endDate,
        ms: Date.now() - startedAt,
        sessions: result.sessions,
        totalCost: result.totalCost,
      });
      return result;
    },
  );

  ipcMain.handle("usage:heatmap", async () => {
    const startedAt = Date.now();
    const result = await collectHeatmapData();
    perfLog("usage:heatmap", {
      ms: Date.now() - startedAt,
      days: Object.keys(result).length,
    });
    return result;
  });

  ipcMain.handle("usage:workdesk-activity", async (event) => {
    if (!isMainWindowSender(event)) {
      throw new Error("usage:workdesk-activity requires the app window");
    }
    const startedAt = Date.now();
    const result = await collectWorkdeskActivity({
      tasks: taskStore.all(),
      feynestDir: FEYNEST_DIR,
    });
    perfLog("usage:workdesk-activity", {
      ms: Date.now() - startedAt,
      activeDays: result.streaks.activeDays,
      currentStreak: result.streaks.current,
    });
    return result;
  });

  ipcMain.handle("usage:week-share-card", async (event, days?: unknown) => {
    if (!isMainWindowSender(event)) {
      throw new Error("usage:week-share-card requires the app window");
    }
    const safeDays =
      typeof days === "number" && Number.isFinite(days)
        ? Math.max(1, Math.min(30, Math.round(days)))
        : 7;
    return await collectWeekShareCard({
      tasks: taskStore.all(),
      feynestDir: FEYNEST_DIR,
      days: safeDays,
    });
  });

  ipcMain.handle("usage:query-cloud", async (_event, dateStr: string) => {
    return await queryCloudUsage(dateStr);
  });

  ipcMain.handle(
    "usage:query-range-cloud",
    async (_event, startDate: string, endDate: string) => {
      return await queryCloudUsageRange(startDate, endDate);
    },
  );

  ipcMain.handle("usage:heatmap-cloud", async () => {
    return await queryCloudHeatmap();
  });

  ipcMain.handle("usage:multi-device-list", async (event) => {
    if (!isMainWindowSender(event)) {
      throw new Error("usage:multi-device-list requires the app window");
    }
    return await multiDeviceUsageAggregator.listDevices();
  });

  ipcMain.handle("usage:multi-device-query", async (event, rawInput?: unknown) => {
    if (!isMainWindowSender(event)) {
      throw new Error("usage:multi-device-query requires the app window");
    }
    const input: MultiDeviceUsageQueryInput =
      rawInput && typeof rawInput === "object" && !Array.isArray(rawInput)
        ? {
            range: (rawInput as MultiDeviceUsageQueryInput).range,
            selectedHostIds: Array.isArray((rawInput as MultiDeviceUsageQueryInput).selectedHostIds)
              ? (rawInput as MultiDeviceUsageQueryInput).selectedHostIds!.filter((id): id is string => typeof id === "string")
              : undefined,
            forceRefresh: (rawInput as MultiDeviceUsageQueryInput).forceRefresh === true,
          }
        : {};
    return await multiDeviceUsageAggregator.queryUnified(input);
  });

  ipcMain.handle("quota:fetch", async (event) => {
    if (!isMainWindowSender(event)) return { ok: false, rateLimited: false };
    const startedAt = Date.now();
    const activeClaude = accountRegistry.getAccount(accountRegistry.getDefaultAccountId("claude"));
    const result = activeClaude
      ? await quotaHub.getQuota({
          accountId: activeClaude.id,
          harness: "claude",
          isSystemDefault: activeClaude.isSystemDefault,
          configDir: activeClaude.configDir,
        })
      : { ok: false, rateLimited: false as const };
    perfLog("quota:fetch", {
      ms: Date.now() - startedAt,
      ok: result.ok,
      rateLimited: result.rateLimited,
    });
    if (result.ok && result.data) {
      sendToWindow(mainWindow, "accounts:changed", accountRegistry.snapshot());
      return { ok: true, data: { fiveHour: result.data.fiveHour, sevenDay: result.data.sevenDay, fetchedAt: result.data.fetchedAt } };
    }
    return { ok: false, rateLimited: result.rateLimited };
  });

  ipcMain.handle("codex-quota:fetch", async (event) => {
    if (!isMainWindowSender(event)) return { ok: false, rateLimited: false };
    const startedAt = Date.now();
    const activeCodex = accountRegistry.getAccount(accountRegistry.getDefaultAccountId("codex"));
    const result = activeCodex
      ? await quotaHub.getQuota({
          accountId: activeCodex.id,
          harness: "codex",
          isSystemDefault: activeCodex.isSystemDefault,
          configDir: activeCodex.configDir,
        })
      : { ok: false, rateLimited: false as const };
    perfLog("codex-quota:fetch", {
      ms: Date.now() - startedAt,
      ok: result.ok,
      rateLimited: result.rateLimited,
    });
    if (result.ok && result.data) {
      sendToWindow(mainWindow, "accounts:changed", accountRegistry.snapshot());
      return { ok: true, data: { fiveHour: result.data.fiveHour, sevenDay: result.data.sevenDay, fetchedAt: result.data.fetchedAt } };
    }
    return { ok: false, rateLimited: result.rateLimited };
  });

  // Takes no arguments and runs only `agy usage --json` via QuotaHub for the active Antigravity sign-in.
  ipcMain.handle("antigravity-quota:fetch", async (event) => {
    if (!isMainWindowSender(event)) return { ok: false, rateLimited: false };
    const startedAt = Date.now();
    const res = await fetchActiveAntigravityQuotaViaHub();
    perfLog("antigravity-quota:fetch", { ms: Date.now() - startedAt, ok: res.ok });
    return res;
  });

  ipcMain.handle(
    "summary:generate",
    async (
      _event,
      input: {
        terminalId: string;
        sessionId: string;
        sessionType: "claude" | "codex";
        cwd: string;
        summaryCli: "claude" | "codex";
        locale: "en" | "zh";
      },
    ) => {
      const { generateSummary } = await import("./summary-service.js");
      return generateSummary(input);
    },
  );

  let activeInsightsJobId: string | null = null;
  ipcMain.handle(
    "insights:generate",
    async (_event, cliTool: "claude" | "codex", jobId: string) => {
      if (activeInsightsJobId && activeInsightsJobId !== jobId) {
        return {
          ok: false as const,
          jobId,
          error: {
            code: "job_in_progress",
            message: "Another insights job is already running",
          },
        };
      }

      activeInsightsJobId = jobId;
      try {
        const { generateInsights } = await import("./insights-engine");
        return await generateInsights(cliTool, jobId, (progress) => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send("insights:progress", progress);
          }
        });
      } finally {
        if (activeInsightsJobId === jobId) {
          activeInsightsJobId = null;
        }
      }
    },
  );

  ipcMain.handle("insights:open-report", async (_event, filePath: string) => {
    await shell.openExternal(toFileUrl(filePath));
  });

  ipcMain.handle("insights:get-last-report", async () => {
    const reportsDir = path.join(FEYNEST_DIR, "insights-reports");
    try {
      if (!fs.existsSync(reportsDir)) return null;
      const files = fs
        .readdirSync(reportsDir)
        .filter((f) => f.startsWith("insights-") && f.endsWith(".html"));
      if (files.length === 0) return null;
      files.sort().reverse();
      const filePath = path.join(reportsDir, files[0]);
      if (!fs.existsSync(filePath)) return null;
      return filePath;
    } catch {
      return null;
    }
  });

  const fontsDir = path.join(app.getPath("userData"), "fonts");

  // Fonts are named by file, and only the registry's downloadable ones: the
  // renderer can't pick a path or a download URL. A font reaches the
  // renderer as bytes, since a file:// URL is a local resource its page
  // isn't allowed to load (SHR-93).
  ipcMain.handle("font:list-downloaded", (event) => {
    if (!isMainWindowSender(event)) throw new Error("font:list-downloaded is only for the app's window");
    try {
      if (!fs.existsSync(fontsDir)) return [];
      return fs.readdirSync(fontsDir).filter((name) => downloadableFont(name));
    } catch {
      return [];
    }
  });

  ipcMain.handle("font:read", async (event, fileName: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("font:read is only for the app's window");
    const font = downloadableFont(fileName);
    if (!font) throw new Error("Not a Feynest font");
    const data = await fs.promises.readFile(path.join(fontsDir, font.fileName));
    return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  });

  ipcMain.handle(
    "font:download",
    async (event, fileName: unknown) => {
      if (!isMainWindowSender(event)) throw new Error("font:download is only for the app's window");
      const font = downloadableFont(fileName);
      if (!font) return { ok: false, error: "Not a Feynest font" };
      const url = font.url;
      if (!fs.existsSync(fontsDir)) {
        fs.mkdirSync(fontsDir, { recursive: true });
      }
      const destPath = path.join(fontsDir, font.fileName);
      if (fs.existsSync(destPath)) {
        return { ok: true };
      }

      try {
        const tmpZip = path.join(fontsDir, `_download_${Date.now()}.zip`);

        const buf = await new Promise<Buffer>((resolve, reject) => {
          const follow = (u: string, redirects = 0) => {
            if (redirects > 5) {
              reject(new Error("Too many redirects"));
              return;
            }
            https
              .get(u, (res) => {
                if (
                  (res.statusCode === 301 || res.statusCode === 302) &&
                  res.headers.location
                ) {
                  follow(res.headers.location, redirects + 1);
                  return;
                }
                if (res.statusCode !== 200) {
                  reject(new Error(`HTTP ${res.statusCode}`));
                  return;
                }
                const chunks: Buffer[] = [];
                res.on("data", (chunk) => chunks.push(chunk));
                res.on("end", () => resolve(Buffer.concat(chunks)));
                res.on("error", reject);
              })
              .on("error", reject);
          };
          follow(url);
        });
        if (buf.length < 100) {
          return {
            ok: false,
            error: "Downloaded file is too small, likely not a valid archive",
          };
        }
        fs.writeFileSync(tmpZip, buf);

        const zip = new AdmZip(tmpZip);
        const zipEntries = zip.getEntries();
        const matchEntry = zipEntries.find((e) =>
          e.entryName.endsWith(font.fileName),
        );
        if (!matchEntry) {
          fs.unlinkSync(tmpZip);
          return {
            ok: false,
            error: `Font file "${font.fileName}" not found in archive`,
          };
        }
        fs.writeFileSync(destPath, matchEntry.getData());
        fs.unlinkSync(tmpZip);

        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  );

  ipcMain.handle("auth:login", async () => {
    return login();
  });

  ipcMain.handle("auth:logout", async () => {
    await logout();
  });

  ipcMain.handle("auth:get-user", () => {
    return getAuthUser();
  });

  ipcMain.handle("auth:get-device-id", () => {
    return getDeviceId();
  });

  ipcMain.on("app:request-close", () => {
    if (mainWindow) {
      mainWindow.close();
    }
  });

  ipcMain.on("app:flush-before-quit-done", () => {
    resolvePendingFlush?.();
  });

  ipcMain.handle(
    "agent:send",
    async (
      event,
      sessionId: string,
      text: string,
      config: {
        type: "anthropic" | "openai" | "claude-code";
        baseURL: string;
        apiKey: string;
        model: string;
        cwd?: string;
        resumeSessionId?: string;
      },
    ) => {
      if (!isMainWindowSender(event)) throw new Error("agent:send requires the app window");
      const resolvedKey =
        config.apiKey?.trim() || agentApiKeyStore.getPlaintextForMain() || "";
      agentService.send(sessionId, text, { ...config, apiKey: resolvedKey });
    },
  );

  ipcMain.handle("agent:abort", (event, sessionId: string) => {
    if (!isMainWindowSender(event)) throw new Error("agent:abort requires the app window");
    agentService.abort(sessionId);
  });

  ipcMain.handle("agent:clear", (event, sessionId: string) => {
    if (!isMainWindowSender(event)) throw new Error("agent:clear requires the app window");
    agentService.clearSession(sessionId);
  });

  ipcMain.handle("agent:delete", (event, sessionId: string) => {
    if (!isMainWindowSender(event)) throw new Error("agent:delete requires the app window");
    agentService.deleteSession(sessionId);
  });

  ipcMain.handle(
    "agent:start",
    (event, sessionId: string, config: AgentConfig) => {
      if (!isMainWindowSender(event)) throw new Error("agent:start requires the app window");
      const resolvedKey =
        config.apiKey?.trim() || agentApiKeyStore.getPlaintextForMain() || "";
      agentService.startClaudeCode(sessionId, { ...config, apiKey: resolvedKey });
      const { getSlashCommandNames } =
        require("./slash-commands") as typeof import("./slash-commands");
      return { slashCommands: getSlashCommandNames(config.cwd) };
    },
  );

  ipcMain.handle(
    "agent:approve",
    (event, sessionId: string, requestId: string) => {
      if (!isMainWindowSender(event)) throw new Error("agent:approve requires the app window");
      agentService.approve(sessionId, requestId);
    },
  );

  ipcMain.handle(
    "agent:deny",
    (event, sessionId: string, requestId: string, reason?: string) => {
      if (!isMainWindowSender(event)) throw new Error("agent:deny requires the app window");
      agentService.deny(sessionId, requestId, reason);
    },
  );

  // Scoped main-process storage for the legacy Agent Bubble API key.
  // Replaces broad `secure:encrypt` / `secure:decrypt` IPC: plaintext never
  // travels back to the renderer.
  ipcMain.handle("agent-key:status", (event) => {
    if (!isMainWindowSender(event)) throw new Error("agent-key:status requires the app window");
    return agentApiKeyStore.status();
  });

  ipcMain.handle("agent-key:set", (event, apiKey: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("agent-key:set requires the app window");
    if (typeof apiKey !== "string") throw new Error("agent-key:set requires a string");
    return agentApiKeyStore.set(apiKey);
  });

  ipcMain.handle("agent-key:migrate-legacy", (event, rawValue: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("agent-key:migrate-legacy requires the app window");
    if (typeof rawValue !== "string") throw new Error("agent-key:migrate-legacy requires a string");
    return agentApiKeyStore.migrateLegacy(rawValue);
  });

  // Encrypted Browser Logins Store (Step 1: docs/architecture/logins-and-keys.md).
  // Narrow sender-validated handlers; passwords stay in main except behind Touch ID reveal.
  ipcMain.handle("browser-logins:status", (event) => {
    if (!isMainWindowSender(event)) throw new Error("browser-logins:status requires the app window");
    const touchIdAvailable =
      process.platform === "darwin" &&
      typeof systemPreferences.canPromptTouchID === "function" &&
      systemPreferences.canPromptTouchID();
    return { available: browserLoginStore.isAvailable(), touchIdAvailable };
  });

  ipcMain.handle("browser-logins:list", (event, filter: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("browser-logins:list requires the app window");
    const f = filter && typeof filter === "object" ? (filter as { identityId?: unknown; site?: unknown }) : {};
    return browserLoginStore.list({
      ...(typeof f.identityId === "string" && f.identityId.trim() ? { identityId: f.identityId.trim() } : {}),
      ...(typeof f.site === "string" && f.site.trim() ? { site: f.site.trim() } : {}),
    });
  });

  ipcMain.handle("browser-logins:save", (event, input: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("browser-logins:save requires the app window");
    if (!input || typeof input !== "object") throw new Error("Invalid login input");
    return browserLoginStore.save(input as SaveBrowserLoginInput);
  });

  ipcMain.handle("browser-logins:delete", (event, id: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("browser-logins:delete requires the app window");
    if (typeof id !== "string" || !id.trim()) throw new Error("Login id is required");
    return browserLoginStore.delete(id.trim());
  });

  // Concealed clipboard auto-clear timer for copied passwords (never leaves secrets
  // on the pasteboard indefinitely and never returns plaintext to the renderer).
  let copiedPasswordClearTimer: ReturnType<typeof setTimeout> | null = null;
  let lastCopiedPassword: string | null = null;
  ipcMain.handle("browser-logins:copy-password", async (event, id: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("browser-logins:copy-password requires the app window");
    if (typeof id !== "string" || !id.trim()) throw new Error("Login id is required");
    const password = await browserLoginStore.revealSecret(id.trim(), async (reason) => {
      const auth = await promptMacTouchId(reason, systemPreferences);
      if (auth.available) return auth.ok;
      // On Macs without Touch ID hardware, require explicit native OS confirmation dialog.
      if (!mainWindow || mainWindow.isDestroyed()) return false;
      const choice = await dialog.showMessageBox(mainWindow, {
        type: "question",
        buttons: ["Copy password", "Cancel"],
        defaultId: 1,
        cancelId: 1,
        message: "Copy saved password?",
        detail: `Touch ID is unavailable on this Mac. Confirm to ${reason}.`,
      });
      return choice.response === 0;
    });
    if (process.platform === "darwin") {
      // Mark pasteboard concealed + transient so clipboard managers ignore it.
      clipboard.clear();
      clipboard.writeBuffer("public.utf8-plain-text", Buffer.from(password, "utf8"));
      clipboard.writeBuffer("org.nspasteboard.ConcealedType", Buffer.alloc(0));
      clipboard.writeBuffer("org.nspasteboard.TransientType", Buffer.alloc(0));
    } else {
      clipboard.writeText(password);
    }
    lastCopiedPassword = password;
    if (copiedPasswordClearTimer) clearTimeout(copiedPasswordClearTimer);
    copiedPasswordClearTimer = setTimeout(() => {
      copiedPasswordClearTimer = null;
      if (lastCopiedPassword !== null && clipboard.readText() === lastCopiedPassword) {
        clipboard.clear();
      }
      lastCopiedPassword = null;
    }, 45_000);
    return { copied: true, clearAfterSec: 45 };
  });

  ipcMain.handle("browser-logins:list-never-save", (event, identityId: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("browser-logins:list-never-save requires the app window");
    if (typeof identityId !== "string" || !identityId.trim()) return [];
    return browserLoginStore.listNeverSave(identityId.trim());
  });

  ipcMain.handle("browser-logins:remove-never-save", (event, identityId: unknown, site: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("browser-logins:remove-never-save requires the app window");
    if (typeof identityId !== "string" || typeof site !== "string") return false;
    browserLoginStore.removeNeverSave(identityId.trim(), site.trim());
    return true;
  });

  ipcMain.handle("browser-logins:preview-chrome", async (event, chromeProfileId: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("browser-logins:preview-chrome requires the app window");
    if (typeof chromeProfileId !== "string" || !chromeProfileId.trim()) {
      throw new Error("Chrome profile id is required");
    }
    return previewChromeLogins(chromeProfileId.trim());
  });

  ipcMain.handle("browser-logins:import-chrome", async (event, input: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("browser-logins:import-chrome requires the app window");
    if (!input || typeof input !== "object") throw new Error("Invalid import request");
    const req = input as { chromeProfileId?: unknown; targetIdentityId?: unknown; selectedKeys?: unknown };
    if (typeof req.chromeProfileId !== "string" || typeof req.targetIdentityId !== "string" || !Array.isArray(req.selectedKeys)) {
      throw new Error("chromeProfileId, targetIdentityId, and selectedKeys are required");
    }
    return importSelectedChromeLogins({
      chromeProfileId: req.chromeProfileId.trim(),
      targetIdentityId: req.targetIdentityId.trim(),
      selectedKeys: req.selectedKeys.filter((k): k is string => typeof k === "string"),
      store: browserLoginStore,
    });
  });

  ipcMain.handle("browser-logins:matches-for-page", async (event, cardId: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("browser-logins:matches-for-page requires the app window");
    if (typeof cardId !== "string" || !cardId.trim()) return null;
    return apiServer.browser.matchesForPage(cardId.trim());
  });

  ipcMain.handle("browser-logins:fill-for-person", async (event, cardId: unknown, loginId: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("browser-logins:fill-for-person requires the app window");
    if (typeof cardId !== "string" || typeof loginId !== "string") {
      return { ok: false, error: "Invalid autofill request." };
    }
    return apiServer.browser.fillLoginForPerson(cardId.trim(), loginId.trim());
  });

  ipcMain.handle("browser-logins:accept-save-offer", (event, offerId: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("browser-logins:accept-save-offer requires the app window");
    if (typeof offerId !== "string" || !offerId.trim()) return null;
    const entry = pendingSaveOffers.take(offerId.trim());
    if (!entry) return null;
    return browserLoginStore.save({
      identityId: entry.identityId,
      site: entry.site,
      username: entry.username,
      password: entry.password,
      source: "feynest",
    });
  });

  ipcMain.handle("browser-logins:dismiss-save-offer", (event, offerId: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("browser-logins:dismiss-save-offer requires the app window");
    if (typeof offerId !== "string" || !offerId.trim()) return false;
    return pendingSaveOffers.dismiss(offerId.trim());
  });

  ipcMain.handle("browser-logins:never-save-offer", (event, offerId: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("browser-logins:never-save-offer requires the app window");
    if (typeof offerId !== "string" || !offerId.trim()) return false;
    const entry = pendingSaveOffers.take(offerId.trim());
    if (!entry) return false;
    browserLoginStore.addNeverSave(entry.identityId, entry.site);
    return true;
  });

  // Multi-Account Sign-ins & centralized QuotaHub (T-105).
  // Narrow sender-validated handlers; renderer never passes paths or receives secrets.
  const broadcastAccounts = () => {
    sendToWindow(mainWindow, "accounts:changed", accountRegistry.snapshot());
    pokeNotch?.(false);
  };
  ipcMain.handle("accounts:list", (event) => {
    if (!isMainWindowSender(event)) throw new Error("accounts:list requires the app window");
    return accountRegistry.snapshot();
  });
  ipcMain.handle("accounts:refresh", async (event, options: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("accounts:refresh requires the app window");
    const forceQuota = Boolean(
      options && typeof options === "object" && (options as { forceQuota?: unknown }).forceQuota === true,
    );
    const snap = await accountRegistry.refreshAll({ forceQuota });
    sendToWindow(mainWindow, "accounts:changed", snap);
    pokeNotch?.(false);
    return snap;
  });
  ipcMain.handle("accounts:start-login", async (event, input: unknown) => {
    if (!isMainWindowSender(event)) {
      return { ok: false, errorCode: "invalid_input", error: "accounts:start-login requires the app window" };
    }
    const result = await accountRegistry.addAccountGuided(input as StartAccountLoginInput);
    if (result.ok) {
      invalidateUsageSummaryCache();
      broadcastAccounts();
    }
    return result;
  });
  ipcMain.handle("accounts:cancel-login", (event) => {
    if (!isMainWindowSender(event)) return { ok: false };
    accountRegistry.cancelPendingLogins();
    return { ok: true };
  });
  ipcMain.handle("accounts:reauth", async (event, accountId: unknown) => {
    if (!isMainWindowSender(event) || !isValidAccountId(accountId)) {
      return { ok: false, errorCode: "invalid_input", error: "Invalid account id." };
    }
    const result = await accountRegistry.reauthAccount(accountId);
    if (result.ok) broadcastAccounts();
    return result;
  });
  ipcMain.handle("accounts:set-default", async (event, accountId: unknown, source?: unknown) => {
    if (!isMainWindowSender(event) || !isValidAccountId(accountId)) {
      return { ok: false, error: "Invalid account id." };
    }
    const sourceLabel = typeof source === "string" && source.trim() ? source.trim().slice(0, 40) : "Settings";
    const result = await accountRegistry.setDefault(accountId, sourceLabel);
    if (result.ok) broadcastAccounts();
    return result;
  });
  ipcMain.handle("accounts:rename", (event, accountId: unknown, label: unknown) => {
    if (!isMainWindowSender(event) || !isValidAccountId(accountId) || typeof label !== "string") {
      return { ok: false, error: "Invalid rename payload." };
    }
    const result = accountRegistry.renameAccount(accountId, label);
    if (result.ok) broadcastAccounts();
    return result;
  });
  ipcMain.handle("accounts:remove", async (event, accountId: unknown) => {
    if (!isMainWindowSender(event) || !isValidAccountId(accountId)) {
      return { ok: false, error: "Invalid account id." };
    }
    const result = await accountRegistry.removeAccount(accountId, (deletedId) => {
      harnessProfileStore.clearDeletedAccountId(deletedId);
      sendToWindow(mainWindow, "profiles:changed", harnessProfileStore.snapshot());
    });
    if (result.ok) {
      invalidateUsageSummaryCache();
      broadcastAccounts();
    }
    return result;
  });
  ipcMain.handle(
    "accounts:set-folder-default",
    (event, folderPath: unknown, harness: unknown, accountId: unknown) => {
      if (
        !isMainWindowSender(event) ||
        typeof folderPath !== "string" ||
        !isParallelAccountHarnessId(harness) ||
        (accountId !== null && accountId !== "" && !isValidAccountId(accountId))
      ) {
        return { ok: false, error: "Invalid folder default payload." };
      }
      const result = accountRegistry.setFolderDefault(
        folderPath,
        harness,
        typeof accountId === "string" && accountId ? accountId : null,
      );
      if (result.ok) broadcastAccounts();
      return result;
    },
  );

  // Step B: Per-folder settings, universal repo config reading, trust, and setup runner.
  const activeSetupRuns = new Map<string, AbortController>();
  ipcMain.handle("folder-config:get", async (event, folderPath: unknown) => {
    if (!isMainWindowSender(event) || typeof folderPath !== "string" || !folderPath.trim()) {
      throw new Error("Invalid folder path");
    }
    return await folderConfigStore.getEffectiveConfigAsync(folderPath);
  });
  ipcMain.handle("folder-config:check", async (event, folderPath: unknown) => {
    if (!isMainWindowSender(event) || typeof folderPath !== "string" || !path.isAbsolute(folderPath)) {
      throw new Error("Invalid folder path");
    }
    return await checkFolder(folderConfigStore, folderPath);
  });
  ipcMain.handle("folder-config:fix", async (event, folderPath: unknown, id: unknown, token: unknown) => {
    if (!isMainWindowSender(event) || typeof folderPath !== "string" || !path.isAbsolute(folderPath) || typeof id !== "string" || typeof token !== "string") {
      return { ok: false as const, error: "Invalid folder fix." };
    }
    return await applyFolderFix(folderConfigStore, folderPath, id, token);
  });
  ipcMain.handle(
    "folder-config:save",
    async (event, folderPath: unknown, settings: unknown) => {
      if (!isMainWindowSender(event) || typeof folderPath !== "string" || !folderPath.trim()) {
        throw new Error("Invalid folder settings payload");
      }
      const cleaned: LocalFolderSettings = sanitizeLocalFolderSettings(settings);
      return await folderConfigStore.saveLocalSettingsAsync(folderPath, cleaned);
    },
  );
  ipcMain.handle("folder-config:reset", async (event, folderPath: unknown) => {
    if (!isMainWindowSender(event) || typeof folderPath !== "string" || !folderPath.trim()) {
      throw new Error("Invalid folder path");
    }
    return await folderConfigStore.resetLocalSettingsAsync(folderPath);
  });
  ipcMain.handle(
    "folder-config:trust",
    async (event, folderPath: unknown, expectedHash: unknown) => {
      if (
        !isMainWindowSender(event) ||
        typeof folderPath !== "string" ||
        !folderPath.trim() ||
        typeof expectedHash !== "string" ||
        !expectedHash.trim()
      ) {
        return { ok: false as const, error: "Invalid trust request." };
      }
      try {
        const config = await folderConfigStore.trustRepoScriptsAsync(
          folderPath,
          expectedHash.trim(),
        );
        return { ok: true as const, config };
      } catch (err) {
        return {
          ok: false as const,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  );
  ipcMain.handle("folder-config:export-repo", (event, folderPath: unknown) => {
    if (!isMainWindowSender(event) || typeof folderPath !== "string" || !folderPath.trim()) {
      return { ok: false as const, error: "Invalid folder path." };
    }
    try {
      const { filePath, effective } = folderConfigStore.exportToRepoConfig(folderPath);
      return { ok: true as const, filePath, config: effective };
    } catch (err) {
      return {
        ok: false as const,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });
  ipcMain.handle("folder-config:run-setup", async (event, input: unknown) => {
    if (!isMainWindowSender(event) || !input || typeof input !== "object") {
      return { ok: false as const, error: "Invalid setup request." };
    }
    const obj = input as Record<string, unknown>;
    const repoPath = typeof obj.repoPath === "string" ? obj.repoPath.trim() : "";
    const worktreePath = typeof obj.worktreePath === "string" ? obj.worktreePath.trim() : "";
    const branch = typeof obj.branch === "string" ? obj.branch.trim() : "";
    const scriptId = typeof obj.scriptId === "string" ? obj.scriptId.trim() : "";
    const runId = typeof obj.runId === "string" ? obj.runId.trim().slice(0, 80) : "";
    if (!repoPath || !worktreePath || !scriptId) {
      return { ok: false as const, error: "Missing repoPath, worktreePath, or scriptId." };
    }
    if (runId && activeSetupRuns.has(runId)) {
      return { ok: false as const, error: "A setup run with this id is already in progress." };
    }
    const controller = new AbortController();
    // Register BEFORE async awaits so early `cancel-setup` clicks never miss the active run.
    if (runId) activeSetupRuns.set(runId, controller);
    try {
      const membership = await resolveRegisteredWorktree(repoPath, worktreePath);
      if (!membership.ok) {
        return { ok: false as const, error: membership.error };
      }
      const resolution = await folderConfigStore.resolveScriptForExecutionAsync(repoPath, scriptId);
      if (!resolution) {
        return { ok: false as const, error: `Script "${scriptId}" was not found.` };
      }
      if (resolution.requiresTrust) {
        return {
          ok: false as const,
          requiresTrust: true as const,
          error: `Script "${resolution.script.name}" must be trusted before running.`,
        };
      }
      const loginEnv = await getLoginShellEnv();
      const result = await runWorktreeScriptCommand({
        repoPath: membership.repoPath,
        worktreePath: membership.worktreePath,
        branch: membership.branch || branch || "HEAD",
        isPrimary: membership.isPrimary,
        command: resolution.script.command,
        inheritedEnv: loginEnv,
        timeoutMs: 5 * 60 * 1000,
        signal: controller.signal,
      });
      return { ok: true as const, result };
    } finally {
      if (runId && activeSetupRuns.get(runId) === controller) {
        activeSetupRuns.delete(runId);
      }
    }
  });
  ipcMain.handle("folder-config:cancel-setup", (event, runId: unknown) => {
    if (!isMainWindowSender(event) || typeof runId !== "string" || !runId.trim()) {
      return false;
    }
    const ctrl = activeSetupRuns.get(runId.trim());
    if (!ctrl) return false;
    ctrl.abort();
    activeSetupRuns.delete(runId.trim());
    return true;
  });
  ipcMain.handle("accounts:events", (event, options: unknown): AccountEventRecord[] => {
    if (!isMainWindowSender(event)) throw new Error("accounts:events requires the app window");
    const opts = options && typeof options === "object" ? (options as Record<string, unknown>) : {};
    const limit = typeof opts.limit === "number" && Number.isFinite(opts.limit) ? opts.limit : 200;
    const accountId =
      typeof opts.accountId === "string" && isValidAccountId(opts.accountId) ? opts.accountId : null;
    return accountRegistry.listEvents({ limit, accountId });
  });
  const buildLiveForecasts = (): TimeToLimitForecast[] => {
    const snap = accountRegistry.snapshot();
    const out: TimeToLimitForecast[] = [];
    for (const acct of snap.accounts) {
      if (!acct.quota || acct.status === "signed_out" || acct.status === "api_key_mode") continue;
      out.push(
        computeTimeToLimitForecast({
          accountId: acct.id,
          harness: acct.harness,
          label: acct.label,
          usedPercent: Math.round(acct.quota.fiveHour.utilization * 100),
          resetsAt: acct.quota.fiveHour.resetsAt,
          windowHours: 5,
        }),
      );
    }
    return out;
  };
  const localTodayDateStr = (): string => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  };
  ipcMain.handle("accounts:analytics", async (event, input: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("accounts:analytics requires the app window");
    const opts = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
    const today = localTodayDateStr();
    const startDate = typeof opts.startDate === "string" && DATE_RE.test(opts.startDate) ? opts.startDate : today;
    const endDate = typeof opts.endDate === "string" && DATE_RE.test(opts.endDate) ? opts.endDate : startDate;
    const accountId =
      typeof opts.accountId === "string" && opts.accountId.trim() && opts.accountId.length <= 128
        ? opts.accountId.trim()
        : null;
    const projectPath =
      typeof opts.projectPath === "string" && opts.projectPath.trim() && opts.projectPath.length <= 512
        ? opts.projectPath.trim()
        : null;
    const throttleEvents = accountRegistry.listEvents({
      limit: 100,
      accountId: accountId && isValidAccountId(accountId) ? accountId : null,
      types: ["quota.warning", "quota.rate_limited", "auth.expired"],
    });
    return collectAccountAnalytics({
      startDate,
      endDate,
      accountId,
      projectPath,
      forecasts: buildLiveForecasts(),
      throttleEvents,
    });
  });
  ipcMain.handle("accounts:export-report", async (event, rawInput: unknown) => {
    if (!isMainWindowSender(event)) {
      return { ok: false, filename: "", content: "", mimeType: "text/plain", error: "App window required." };
    }
    const input = (rawInput && typeof rawInput === "object" ? rawInput : {}) as Partial<AccountReportExportInput>;
    const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
    const FORMATS: readonly AccountReportFormat[] = ["markdown", "csv", "json"];
    const format: AccountReportFormat = FORMATS.includes(input.format as AccountReportFormat)
      ? (input.format as AccountReportFormat)
      : "markdown";
    const today = localTodayDateStr();
    const startDate = typeof input.startDate === "string" && DATE_RE.test(input.startDate) ? input.startDate : today;
    const endDate = typeof input.endDate === "string" && DATE_RE.test(input.endDate) ? input.endDate : startDate;
    const accountId = typeof input.accountId === "string" && input.accountId.trim() ? input.accountId.trim() : null;
    const projectPath =
      typeof input.projectPath === "string" && input.projectPath.trim() ? input.projectPath.trim() : null;
    const redact = input.redact !== false;
    const throttleEvents = accountRegistry.listEvents({
      limit: 100,
      accountId: accountId && isValidAccountId(accountId) ? accountId : null,
      types: ["quota.warning", "quota.rate_limited", "auth.expired"],
    });
    const analytics = await collectAccountAnalytics({
      startDate,
      endDate,
      accountId,
      projectPath,
      forecasts: buildLiveForecasts(),
      throttleEvents,
    });
    return buildAccountUsageReport(analytics, { format, redact });
  });

  // Model Connections & Named Harness Profiles vault (Phase 2 / T-98).
  // Secrets stay strictly in main; only metadata views cross IPC.
  ipcMain.handle("profiles:list", (event) => {
    if (!isMainWindowSender(event)) throw new Error("profiles:list requires the app window");
    return harnessProfileStore.snapshot();
  });
  ipcMain.handle("profiles:save-connection", (event, input: unknown) => {
    if (!isMainWindowSender(event)) return { ok: false, error: "profiles:save-connection requires the app window" };
    try {
      const connection = harnessProfileStore.saveConnection(input as ModelConnectionInput);
      modelDiscoveryService.clearCache(connection.id);
      sendToWindow(mainWindow, "profiles:changed", harnessProfileStore.snapshot());
      return { ok: true, connection };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  ipcMain.handle("profiles:delete-connection", (event, id: unknown) => {
    if (!isMainWindowSender(event) || typeof id !== "string" || !PROFILE_ID_RE.test(id)) return { ok: false };
    const ok = harnessProfileStore.deleteConnection(id);
    if (ok) {
      modelDiscoveryService.clearCache(id);
      sendToWindow(mainWindow, "profiles:changed", harnessProfileStore.snapshot());
    }
    return { ok };
  });
  ipcMain.handle("profiles:list-models", async (event, input: unknown) => {
    if (!isMainWindowSender(event)) {
      return { ok: false, error: "profiles:list-models requires the app window" };
    }
    try {
      return await modelDiscoveryService.discover(
        input as ModelDiscoveryRequest,
        harnessProfileStore,
      );
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  ipcMain.handle("profiles:save-profile", (event, input: unknown) => {
    if (!isMainWindowSender(event)) return { ok: false, error: "profiles:save-profile requires the app window" };
    try {
      const profile = harnessProfileStore.saveProfile(input as HarnessProfileInput);
      sendToWindow(mainWindow, "profiles:changed", harnessProfileStore.snapshot());
      return { ok: true, profile };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  ipcMain.handle("profiles:delete-profile", (event, id: unknown) => {
    if (!isMainWindowSender(event) || typeof id !== "string" || !PROFILE_ID_RE.test(id)) return { ok: false };
    const ok = harnessProfileStore.deleteProfile(id);
    if (ok) sendToWindow(mainWindow, "profiles:changed", harnessProfileStore.snapshot());
    return { ok };
  });

  // Official ACP Registry & Custom CLI / Custom ACP agent store (Phase 3 / T-99).
  const broadcastCustomAgents = async () => {
    const runners = await getRunnerAvailability();
    sendToWindow(mainWindow, "custom-agents:changed", customAgentStore.snapshot(runners));
  };
  ipcMain.handle("custom-agents:list", async (event) => {
    if (!isMainWindowSender(event)) throw new Error("custom-agents:list requires the app window");
    const runners = await getRunnerAvailability();
    return customAgentStore.snapshot(runners);
  });
  ipcMain.handle("custom-agents:save", async (event, input: unknown) => {
    if (!isMainWindowSender(event)) return { ok: false, error: "custom-agents:save requires the app window" };
    try {
      const agent = customAgentStore.saveCustomAgent(input as CustomAgentInput);
      await broadcastCustomAgents();
      return { ok: true, agent };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  ipcMain.handle("custom-agents:set-enabled", async (event, id: unknown, enabled: unknown) => {
    if (
      !isMainWindowSender(event) ||
      typeof id !== "string" ||
      !CUSTOM_AGENT_ID_RE.test(id) ||
      typeof enabled !== "boolean"
    ) {
      return { ok: false, error: "invalid arguments" };
    }
    try {
      const agent = customAgentStore.setEnabled(id, enabled);
      await broadcastCustomAgents();
      return { ok: true, agent };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  ipcMain.handle("custom-agents:delete", async (event, id: unknown) => {
    if (!isMainWindowSender(event) || typeof id !== "string" || !CUSTOM_AGENT_ID_RE.test(id)) {
      return { ok: false };
    }
    const ok = customAgentStore.remove(id);
    if (ok) await broadcastCustomAgents();
    return { ok };
  });
  ipcMain.handle("acp-registry:fetch", async (event, options: unknown) => {
    if (!isMainWindowSender(event)) return { ok: false, error: "acp-registry:fetch requires the app window" };
    const forceRefresh =
      typeof options === "object" &&
      options !== null &&
      (options as Record<string, unknown>).forceRefresh === true;
    try {
      const [catalog, runners] = await Promise.all([
        acpRegistryClient.fetchCatalog({ forceRefresh }),
        getRunnerAvailability(forceRefresh),
      ]);
      return { ok: true, catalog, runners };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  ipcMain.handle("acp-registry:install", async (event, agentId: unknown) => {
    if (
      !isMainWindowSender(event) ||
      typeof agentId !== "string" ||
      !ACP_REGISTRY_ID_RE.test(agentId)
    ) {
      return { ok: false, error: "invalid registry agent id" };
    }
    try {
      const [catalog, runners] = await Promise.all([
        acpRegistryClient.fetchCatalog(),
        getRunnerAvailability(),
      ]);
      const entry = catalog.agents.find((a) => a.id === agentId);
      if (!entry) return { ok: false, error: `Agent "${agentId}" was not found in the ACP Registry.` };
      const agent = await customAgentStore.installRegistryAgent(entry, { runners });
      await broadcastCustomAgents();
      return { ok: true, agent };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  registerTaskIpc({
    handle: (channel, fn) => ipcMain.handle(channel, fn),
    allowed: isMainWindowSender,
    store: taskStore,
    runner: taskRunner,
    files: taskFiles,
    held: (ids) => chatAttachments.resolve(ids),
    quickLook: async (filePath, name) => {
      if (!mainWindow) return;
      if (process.platform === "darwin") mainWindow.previewFile(filePath, name);
      else {
        const failed = await shell.openPath(filePath);
        if (failed) throw new Error(failed);
      }
    },
  });

  registerWorkdeskLinksIpc({
    handle: (channel, fn) => ipcMain.handle(channel, fn),
    allowed: isMainWindowSender,
    service: workdeskBridgeService,
  });

  ipcMain.handle(
    "workdesk-links:resolve-then",
    async (event, workdeskId: unknown, taskId: unknown, clauseId: unknown, action: unknown) => {
      if (!isMainWindowSender(event)) {
        return { ok: false, error: "workdesk-links:resolve-then is only for the app's window" };
      }
      if (
        typeof workdeskId !== "string" ||
        !workdeskId ||
        typeof taskId !== "string" ||
        !taskId ||
        typeof clauseId !== "string" ||
        !clauseId ||
        (action !== "approve" && action !== "dismiss")
      ) {
        return { ok: false, error: "Invalid follow-up resolution input." };
      }
      try {
        const res = workdeskBridgeService.resolveThenClause(workdeskId, taskId, clauseId, action);
        const value =
          action === "dismiss"
            ? { action: "dismissed" }
            : res && typeof res === "object" && "action" in res
              ? { action: String(res.action), ...("taskId" in res && typeof res.taskId === "string" ? { taskId: res.taskId } : {}) }
              : { action: "approved" };
        return { ok: true, value };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  );

  registerSchedulesIpc({
    handle: (channel, fn) => ipcMain.handle(channel, fn),
    allowed: isMainWindowSender,
    store: scheduleStore,
    runner: scheduleRunner,
  });

  // Notifies a terminal that a browser tile has just been wired to it (see
  // src/canvas/ConnectionLayer.tsx's drag-to-connect +
  // src/actions/sceneConnectionActions.ts). Reuses the exact same
  // composer-submit pipeline as the message box — real injected user-turn
  // text, auto-submitted so the agent picks it up on its own without the user pressing Enter.
  // The waiting badge on an agent (src/canvas/ConnectionLayer.tsx): deliver
  // what is waiting now, or throw it away. Only the app's window, one
  // terminal at a time.
  ipcMain.handle("wire-mailbox:flush", async (event, terminalId: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("wire-mailbox:flush is only for the app's window");
    if (typeof terminalId !== "string" || !terminalId) throw new Error("terminalId is required");
    return apiServer.wireMailbox.flush(terminalId);
  });
  // The window is listening for wire events again: after a restart, what is
  // waiting is sent to it, and the agents waiting on interrupted questions
  // and tracked hand-offs are told (held until each has had a turn).
  ipcMain.handle("wires:window-ready", async (event) => {
    if (!isMainWindowSender(event)) throw new Error("wires:window-ready is only for the app's window");
    await apiServer.onWindowReady();
  });

  ipcMain.handle("wire-mailbox:discard", (event, terminalId: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("wire-mailbox:discard is only for the app's window");
    if (typeof terminalId !== "string" || !terminalId) throw new Error("terminalId is required");
    return { discarded: apiServer.discardWaiting(terminalId) };
  });

  // Whether a rule passing an agent's reply on would repeat an ask's answer:
  // the turn already went to that agent as the answer to its question.
  ipcMain.handle("wire:reply-answered", (event, input: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("wire:reply-answered is only for the app's window");
    const { from, to, key } = (input ?? {}) as Record<string, unknown>;
    const ok = (value: unknown, max: number): value is string =>
      typeof value === "string" && value.length > 0 && value.length <= max;
    if (!ok(from, 200) || !ok(to, 200) || !ok(key, 20_000)) throw new Error("from, to and key are required");
    return apiServer.replyAlreadyAnswered(from, to, key);
  });

  // Send, from a wire's panel: the user passing a page, a selection or a
  // note along a wire into a terminal. The text is labelled here, from the
  // envelope, not by the window, so a page is always marked as page content.
  ipcMain.handle("wire:send-to-terminal", async (event, request: unknown) => {
    if (!isMainWindowSender(event)) throw new Error("wire:send-to-terminal is only for the app's window");
    const parsed = parseWireSendRequest(request);
    if (!parsed.ok) return { ok: false, detail: parsed.detail };
    const { target, envelope } = parsed;
    // A sleeping agent counts: what's written to it wakes it.
    if (!ptyManager.isAlive(target.ptyId)) return { ok: false, detail: "That terminal isn't running." };
    const role = isAgentTerminalType(target.terminalType) ? "agent" : "shell";
    const text = deliveredText(envelope, role);
    if (text === null) {
      return { ok: false, detail: "A shell runs what it's given, so it only takes commands from an agent or another shell." };
    }
    return apiServer.deliverAlongWire({
      ...target,
      text,
      from: `${envelope.from.kind}:${envelope.from.id}`,
    });
  });

  ipcMain.handle(
    "browser:notify-wired",
    async (
      _event,
      target: {
        terminalId: string;
        ptyId: number;
        terminalType: ComposerSupportedTerminalType;
        worktreePath: string;
      },
      message: string,
    ) => {
      if (!ptyManager.isAlive(target.ptyId)) {
        return {
          ok: false,
          code: "target-not-running" as const,
          stage: "target" as const,
          error: "Target terminal is not running.",
          detail: "Target terminal is not running.",
        };
      }

      // Remembered before writing so the prompt hook — which can fire before
      // this call even returns — recognises the text coming back as ours.
      injectedText.note(target.terminalId, message);

      const request: ComposerSubmitRequest = {
        terminalId: target.terminalId,
        ptyId: target.ptyId,
        terminalType: target.terminalType,
        worktreePath: target.worktreePath,
        text: message,
        images: [],
        // Paste-only, as a drop is: this is a
        // notice the app decided to send, not something the user asked for,
        // so it must never spend the agent's turn on its own. It waits in
        // the input until the user actually wants it sent. Agent-to-agent
        // handoff (emit_event, electron/api-server.ts) deliberately still
        // auto-submits — delegation is supposed to run unattended.
        submit: false,
      };

      try {
        const result = await submitComposerRequest(
          request,
          createDefaultComposerSubmitDeps(
            process.platform as "darwin" | "win32" | "linux",
            dataUrlToPngBuffer,
            (ptyId: number, data: string) => {
              ptyManager.write(ptyId, data);
            },
          ),
        );
        if (!result.ok) {
          console.error("[Browser] Wire notification failed:", {
            terminalId: target.terminalId,
            ptyId: target.ptyId,
            terminalType: target.terminalType,
            stage: result.stage,
            code: result.code,
            detail: result.detail ?? result.error,
          });
        }
        return result;
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        console.error("[Browser] Wire notification crashed:", {
          terminalId: target.terminalId,
          detail,
        });
        return {
          ok: false,
          code: "internal-error" as const,
          stage: "submit" as const,
          error: detail,
          detail,
        };
      }
    },
  );
}

function getCliDir(): string {
  const prodDir = path.join(process.resourcesPath, "cli");
  if (fs.existsSync(prodDir)) return prodDir;
  return path.resolve(__dirname, "..", "dist-cli");
}

function getFeynestBridgeCliPath(): string | null {
  const prodPath = path.join(
    process.resourcesPath,
    "feynest-bridge",
    "feynest-bridge.js",
  );
  if (fs.existsSync(prodPath)) return prodPath;
  const devPath = path.resolve(
    __dirname,
    "..",
    "feynest-bridge",
    "dist",
    "feynest-bridge.js",
  );
  return fs.existsSync(devPath) ? devPath : null;
}

function dataUrlToPngBuffer(dataUrl: string): Buffer {
  const image = nativeImage.createFromDataURL(dataUrl);
  if (image.isEmpty()) {
    throw new Error("Invalid image data.");
  }
  return image.toPNG();
}

const CLI_NAMES = ["feyn", "axiom", "browse"];
const AGENT_SHIM_NAMES = ["codex", "claude", "opencode", "agy"];

function ensureCliLinks(): void {
  const cliDir = getCliDir();
  if (!fs.existsSync(cliDir)) return;

  for (const name of CLI_NAMES) {
    const jsFile = path.join(cliDir, `${name}.js`);
    try {
      ensureCliLauncher(jsFile);
    } catch {}
  }

  const shimDir = getAgentShimDir(cliDir);
  if (!fs.existsSync(shimDir)) return;
  for (const name of AGENT_SHIM_NAMES) {
    const jsFile = path.join(shimDir, `${name}.js`);
    try {
      ensureCliLauncher(jsFile);
    } catch {}
  }
}

function getSkillSourceDir(): string {
  return getSkillsSourceDir(process.resourcesPath, __dirname);
}

function installSkill(): boolean {
  return installSkillLinks({
    sourceDir: getSkillSourceDir(),
    appVersion: app.getVersion(),
  });
}

function ensureSkillInstalled(): boolean {
  const ok = ensureSkillLinks({
    sourceDir: getSkillSourceDir(),
    appVersion: app.getVersion(),
  });
  accountRegistry.provisionAllIsolatedAccounts();
  return ok;
}

if (process.defaultApp) {
  if (process.argv.length >= 2) {
    app.setAsDefaultProtocolClient("feynest", process.execPath, [
      path.resolve(process.argv[1]),
    ]);
  }
} else {
  app.setAsDefaultProtocolClient("feynest");
}

app.whenReady().then(async () => {
  await runStartupPhases(
    {
      preWindowInfra: async () => {
        // Before any terminal can open. If this fails, shell terminals start the
        // old way, and typing `claude` in one may miss its workspace tools.
        try {
          writeShellIntegrationFiles(SHELL_INTEGRATION_DIR);
        } catch (error) {
          fs.rmSync(SHELL_INTEGRATION_DIR, { recursive: true, force: true });
          console.error("[shell-integration] could not write startup files:", error);
          dbg(`shell-integration write failed: ${String(error)}`);
        }
        markAsking(GIT_HOOKS_DIR, false);
        secretShieldAvailable = startSecretShield(
          GIT_HOOKS_DIR,
          path.join(getCliDir(), "git-shield.mjs"),
          async () => {
            const node = resolveBridgeExecPath(process.execPath, await getLoginShellEnv());
            // The packaged app can't run as Node.
            return app.isPackaged && node === process.execPath ? null : { path: node, asNode: node === process.execPath };
          },
          (why) => {
            console.error("[secret-shield] could not set up:", why);
            dbg(`secret-shield setup failed: ${why}`);
          },
        );

  // A run left open by the last launch is resumed, or ended as idle.
  runTracker.restore();

  renderDiagnostics.recordMainEvent("app_ready", {
    app_version: app.getVersion(),
    isDev,
    platform: process.platform,
    user_data_path: app.getPath("userData"),
  });

  // Before any window exists, so nothing is holding a partition open: adopt
  // directories that predate the registry, drop entries whose directory is
  // gone, and collect removals the last run could not finish. The diff against
  // the workspace happens later, in the renderer, because the workspace is what
  // the renderer owns — and it only ever suggests.
  const partitionReport = browserPartitionStore.start();
  renderDiagnostics.recordMainEvent("browser_partitions_reconciled", { ...partitionReport });

  // Serve tasks' attachments and canvas background images from disk.
  // Path-traversal guard: resolved disk path must stay under one of these
  // roots. Renderer constructs URLs as tc-attachment://local/<abs-path>;
  // handler decodes pathname back to a real path and streams the file via
  // Electron's net.fetch.
  artifactSandboxes = createArtifactSandboxRegistry({
    lookup: (key) => artifactService.lookup(key),
    lookupForWorkdesk: (workdeskId, key) => artifactService.lookupForWorkdesk(workdeskId, key),
    viewersDir: artifactViewersDir,
    kitDir: artifactKitDir,
  });
  artifactSandboxSession = artifactSandboxes.getSession(null);
  const paperStore = new PaperSnapshotStore({
    storageDir: path.join(app.getPath("userData"), "surface-papers"),
  });
  installPaperProtocol(session.defaultSession, paperStore);
  surfaceLifecycle = new SurfaceLifecycleController({
    paperStore,
    guards: {
      isSecretLocked: (tileId) => apiServer.browser.isSecretLocked(tileId.replace(/^browser:/, "")),
      getSecretLockEpoch: (tileId) => apiServer.browser.getSecretLockEpoch(tileId.replace(/^browser:/, "")),
      hasActiveDownload: (wcId) => pageEvents.since(wcId, 0).some((e) => e.kind === "download" && e.state === "progressing"),
      isAgentActive: (tileId) => apiServer.browser.isDriven(tileId.replace(/^browser:/, "")),
    },
  });
  surfaceLifecycle.createOffscreenPool({
    guestPreloadPath: guestObserverPreloadPath(),
    shouldRefreshPaper: () =>
      Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized()),
    onPaperUpdated: (meta) => {
      sendToWindow(mainWindow, "surface:paper-updated", {
        workdeskId: meta.workdeskId,
        tileId: meta.tileId,
        url: meta.url,
        capturedAt: meta.capturedAt,
        width: meta.width,
        height: meta.height,
      });
    },
  });
  installArtifactThumbnails(session.defaultSession, {
    lookup: (key) => artifactService.lookup(key),
    viewersDir: artifactViewersDir,
    kitDir: artifactKitDir,
  });
  // Every workdesk's artifacts, read once, so their folders are watched from the start.
  void (async () => {
    for (const id of statePersistence.workdeskIds()) {
      await artifactService.list(id).catch((err) => console.warn("[artifacts] first read failed:", err));
    }
  })();
  scheduleRunner.start();
  void pruneOrphanedScheduleWorktrees(readSnapshotProjectDirs()).catch((err) =>
    console.warn("[schedules] orphan worktree prune failed:", err),
  );
  const ATTACHMENT_ROOTS = [path.join(FEYNEST_DIR, "tasks")];
  const CANVAS_BACKGROUNDS_ROOT = path.join(FEYNEST_DIR, "canvas-backgrounds");
  const LOCAL_MEDIA_ROOTS = [...ATTACHMENT_ROOTS, CANVAS_BACKGROUNDS_ROOT];
  protocol.handle("tc-attachment", async (request) => {
    try {
      const url = new URL(request.url);
      // A chat attachment, by the id main gave it: tc-attachment://chat/<id>.
      // Range requests pass through, so a video can seek.
      // A file tile's media, by the id file-tile:inspect gave it.
      if (url.host === "file") {
        const held = fileTiles.pathFor(decodeURIComponent(url.pathname.slice(1)));
        if (!held) return new Response("not found", { status: 404 });
        return await serveLocalFile(held, request);
      }
      // A picture an agent looked at, by the id chat:viewed-image gave it (T-80).
      if (url.host === "viewed") {
        const held = viewedImages.pathFor(decodeURIComponent(url.pathname.slice(1)));
        if (!held) return new Response("not found", { status: 404 });
        return await serveLocalFile(held, request);
      }
      if (url.host === "chat") {
        const parts = url.pathname.slice(1).split("/").map(decodeURIComponent);
        if (parts.length === 2 && parts[1] === "preview") {
          const preview = chatAttachments.previewPath(parts[0]);
          if (!preview) return new Response("not found", { status: 404 });
          return await serveLocalFile(preview, request);
        }
        if (parts.length !== 1) return new Response("not found", { status: 404 });
        const held = chatAttachments.get(parts[0]);
        if (!held) return new Response("not found", { status: 404 });
        return await serveLocalFile(held.path, request);
      }
      // A task's file, by the ids of its workdesk, task and file:
      // tc-attachment://task/<workdesk>/<task>/<file>[/preview].
      if (url.host === "task") {
        const [workdesk, taskId, fileId, which] = url.pathname.slice(1).split("/").map(decodeURIComponent);
        if (!workdesk || !taskId || !fileId || (which !== undefined && which !== "preview")) return new Response("not found", { status: 404 });
        const found = taskFiles.pathOf(workdesk, taskId, fileId, which === "preview" ? "preview" : "file");
        if (!found) return new Response("not found", { status: 404 });
        return await serveLocalFile(found.served, request);
      }
      const requestedPath = decodeURIComponent(url.pathname);
      const resolved = path.resolve(requestedPath);
      const allowed = LOCAL_MEDIA_ROOTS.some(
        (root) => resolved === root || resolved.startsWith(root + path.sep),
      );
      if (!allowed) {
        return new Response("forbidden", { status: 403 });
      }
      return await serveLocalFile(resolved, request);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return new Response(message, { status: 500 });
    }
  });

  app.on("web-contents-created", (_event, contents) => {
    // An artifact's page (a tile, the full view, a capture): it stays on its
    // own artifact, and gets none of a browser page's handling below.
    if (isArtifactSession(contents.session)) {
      guardArtifactContents(contents);
      return;
    }
    // A browser node's page, or a popup window one of them opened (a sign-in
    // popup runs in its opener's profile, so its session is a guest's).
    const isGuestPage =
      contents.getType() === "webview" ||
      (contents.getType() === "window" && guestSessionProfiles.has(contents.session));
    if (isGuestPage) {
      // As the Chrome it's built from, in the page and in its requests, so
      // Google lets it sign in (SHR-130). Electron's own user agent names
      // Electron, and its brand list leaves out Google Chrome.
      contents.setUserAgent(browserChromeIdentity().userAgent);
      presentPageAsChrome(contents);

      // Sign-in pages go to the system browser, since Google refuses them in
      // a node (SHR-130); FEYNEST_BROWSER_SIGNIN_IN_APP=1 keeps them here.
      const redirectAuthToSystemBrowser = (url: string): boolean => {
        if (!isSignInSentOut(url)) return false;
        if (isSafeExternalUrl(url)) openSignInOutside(contents, url);
        return true;
      };
      const noteGuestLoginNav = (url: string): void => {
        const identityId = guestSessionProfiles.get(contents.session);
        if (identityId) localSignInTracker.noteNavigation(identityId, url);
      };

      // Offer-to-save observer (strictly in main for managed webviews; passwords
      // never touch console, page JS, or renderer IPC). Ignores agent input and
      // "Show password" eye toggles; captures only on Enter or submit-like clicks
      // and clears pending offers on cross-site nav or destroy.
      const isManagedWebview = contents.getType() === "webview";
      let manualLoginDraft: {
        identityId: string;
        site: string;
        username: string;
        password: string;
        at: number;
      } | null = null;
      let spaOfferTimer: ReturnType<typeof setTimeout> | null = null;
      const emitSaveOfferIfReady = (navigatedUrl?: string) => {
        if (spaOfferTimer) {
          clearTimeout(spaOfferTimer);
          spaOfferTimer = null;
        }
        const draft = manualLoginDraft;
        manualLoginDraft = null;
        if (!draft || Date.now() - draft.at > 20_000) return;
        // If navigation went to a completely different site (e.g. user clicked a bookmark
        // or typed a new URL), discard the draft rather than offering for the old site.
        if (navigatedUrl) {
          const destOrigin = extractExactOriginSite(navigatedUrl);
          if (!destOrigin || destOrigin.site !== draft.site) return;
        }
        if (!browserLoginStore.isAvailable()) return;
        if (browserLoginStore.isNeverSave(draft.identityId, draft.site)) return;
        if (browserLoginStore.hasMatchingCredential(draft.identityId, draft.site, draft.username, draft.password)) return;
        const cardId = apiServer.browser.cardIdOfPage(contents.id) ?? "";
        const offer = pendingSaveOffers.offer({
          cardId,
          webContentsId: contents.id,
          identityId: draft.identityId,
          site: draft.site,
          username: draft.username,
          password: draft.password,
        });
        sendToWindow(mainWindow, "browser-logins:save-offer", offer);
      };
      const buildReadManualLoginJs = (clickPoint: { x: number; y: number } | null) => `(() => {
        const vis = (e) => { if (!e) return false; const s = getComputedStyle(e); if (s.display === "none" || s.visibility === "hidden") return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
        const pws = Array.from(document.querySelectorAll('input[type="password"]')).filter((e) => vis(e) && !e.disabled && !e.readOnly);
        if (pws.length !== 1) return null;
        const pw = pws[0];
        if (!pw.value || pw.value.length > 4096) return null;
        const pt = ${JSON.stringify(clickPoint)};
        if (pt) {
          const target = document.elementFromPoint(pt.x, pt.y);
          const btn = target && target.closest ? target.closest('button,input[type="submit"],input[type="image"],[role="button"]') : null;
          if (!btn) return null;
          const label = ((btn.innerText || btn.value || btn.getAttribute("aria-label") || btn.getAttribute("title") || "") + "").trim();
          // Ignore "Show password" / "Hide password" eye toggles.
          if (/show|hide|reveal|toggle|visibility|eye|显示|隐藏/i.test(label) && !/sign|log|submit|continue|next|登录/i.test(label)) return null;
          const ty = (btn.getAttribute("type") || "").toLowerCase();
          const isSub = ty === "submit" || ty === "image" || (btn.tagName === "BUTTON" && ty === "" && !!btn.closest("form")) || /sign in|log in|login|submit|continue|next|登录/i.test(label);
          if (!isSub) return null;
        }
        const scope = pw.form || pw.closest("form,dialog,[role=dialog],section,main") || document.body;
        if (!scope) return null;
        const inputs = Array.from(scope.querySelectorAll("input")).filter((e) => e !== pw && vis(e) && !e.disabled && !e.readOnly && ["text","email","tel","username",""].includes((e.getAttribute("type") || "text").toLowerCase()) && e.value && e.value.trim().length > 0 && e.value.trim().length <= 256);
        const user = inputs.find((e) => /username|email/i.test(e.getAttribute("autocomplete") || "")) || inputs.find((e) => (e.getAttribute("type") || "").toLowerCase() === "email") || inputs.find((e) => /email|user|login|account|phone/i.test([e.name, e.id, e.placeholder, e.getAttribute("aria-label")].filter(Boolean).join(" "))) || inputs[0];
        if (!user) return null;
        return { username: user.value.trim(), password: pw.value };
      })()`;
      const HAS_VISIBLE_PW_JS = `(() => Array.from(document.querySelectorAll('input[type="password"]')).some((e) => { const s = getComputedStyle(e); const r = e.getBoundingClientRect(); return s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.height > 0; }))()`;

      if (isManagedWebview) {
        contents.on("input-event", (_event, input) => {
          if (apiServer.browser.isSecretLockedForPage(contents.id)) return;
          if (apiServer.browser.isOwnInputForPage(contents.id, input as { type: string; x?: number; y?: number; key?: string })) return;
          const isEnter =
            (input.type === "keyDown" || input.type === "rawKeyDown") &&
            (input as { keyCode?: string }).keyCode === "Return";
          const isClick = input.type === "mouseDown";
          if (!isEnter && !isClick) return;
          const identityId = guestSessionProfiles.get(contents.session);
          if (!identityId) return;
          const origin = extractExactOriginSite(contents.getURL());
          if (!origin || isChromeManagedSignInHost(origin.site)) return;
          if (browserLoginStore.isNeverSave(identityId, origin.site)) return;
          const zoom = contents.getZoomFactor?.() || 1;
          const mouseInput = input as unknown as { x?: number; y?: number };
          const clickPoint =
            isClick && typeof mouseInput.x === "number" && typeof mouseInput.y === "number"
              ? { x: mouseInput.x / zoom, y: mouseInput.y / zoom }
              : null;
          void contents
            .executeJavaScriptInIsolatedWorld(914, [{ code: buildReadManualLoginJs(clickPoint) }])
            .then((res) => {
              if (!res || typeof res !== "object") return;
              const { username, password } = res as { username?: unknown; password?: unknown };
              if (typeof username !== "string" || !username || typeof password !== "string" || !password) return;
              manualLoginDraft = { identityId, site: origin.site, username, password, at: Date.now() };
              if (spaOfferTimer) clearTimeout(spaOfferTimer);
              spaOfferTimer = setTimeout(() => {
                spaOfferTimer = null;
                if (contents.isDestroyed() || !manualLoginDraft) return;
                void contents
                  .executeJavaScriptInIsolatedWorld(914, [{ code: HAS_VISIBLE_PW_JS }])
                  .then((stillHasPw) => {
                    if (stillHasPw === false) emitSaveOfferIfReady(contents.getURL());
                  })
                  .catch(() => {});
              }, 1800);
            })
            .catch(() => {});
        });
      }

      contents.on("will-navigate", (event, url) => {
        if (redirectAuthToSystemBrowser(url)) {
          event.preventDefault();
          return;
        }
        noteGuestLoginNav(url);
      });
      contents.on("will-redirect", (event, url) => {
        if (redirectAuthToSystemBrowser(url)) {
          event.preventDefault();
          return;
        }
        noteGuestLoginNav(url);
      });
      contents.on("did-navigate", (_event, url) => {
        noteGuestLoginNav(url);
        apiServer.browser.markPageNavigated(contents.id);
        emitSaveOfferIfReady(url);
      });
      contents.on("did-navigate-in-page", (_event, url) => {
        noteGuestLoginNav(url);
        emitSaveOfferIfReady(url);
      });
      contents.once("destroyed", () => {
        manualLoginDraft = null;
        pendingSaveOffers.clearForPage(contents.id);
        if (spaOfferTimer) {
          clearTimeout(spaOfferTimer);
          spaOfferTimer = null;
        }
      });
      // Some sites open sign-in in a popup rather than a top-level
      // redirect — this needs the same auth-domain check, or those
      // popups silently land in the user's real browser with no
      // explanation.
      //
      // Everything else now opens as a new canvas node instead of being
      // handed to the real browser. Ejecting on every target="_blank" was
      // the single largest hole in the record: a link click moved the work
      // somewhere Feynest cannot see, and made the app stop feeling like the
      // place the work happens. The popup inherits the source node's
      // profile, so it opens as the same signed-in person.
      //
      // Shared with the context menu below, so "Open Link in New Node" and a
      // target="_blank" click cannot disagree about where a link belongs.
      const reportGuestCopy = (): void => {
        setTimeout(() => {
          if (contents.isDestroyed()) return;
          sendToWindow(mainWindow, "handoff:guest-copied", { sourceWebContentsId: contents.id });
        }, 150);
      };
      const routeOpenedUrl = (url: string, scripted = false): "child-window" | "routed" => {
        const disposition = resolvePopupDisposition({
          url,
          profileId: guestSessionProfiles.get(contents.session),
          scripted,
          isAuthBlocked: isSignInSentOut,
          isSafeExternal: isSafeExternalUrl,
        });
        if (disposition.action !== "ignore") pageEvents.opened(contents.id, disposition.url, disposition.action === "child-window" ? "window" : disposition.action === "canvas-node" ? "tile" : "outside");
        if (disposition.action === "child-window") return "child-window";
        if (disposition.action === "canvas-node") {
          sendToWindow(mainWindow, "browser:popup-requested", {
            url: disposition.url,
            profileId: disposition.profileId,
            sourceWebContentsId: contents.id,
          });
        } else if (disposition.action === "system-browser") {
          if (disposition.reason === "auth") openSignInOutside(contents, disposition.url);
          else void shell.openExternal(disposition.url);
        }
        return "routed";
      };

      // A popup opened by script (window.open with features: how "Sign in
      // with Google" opens) runs as a real window of this page, in its
      // profile, keeping window.opener so it can hand the sign-in back and
      // close itself (SHR-131). Links still open as tiles on the canvas.
      contents.setWindowOpenHandler(({ url, disposition }) => {
        if (routeOpenedUrl(url, disposition === "new-window") !== "child-window") return { action: "deny" };
        return {
          action: "allow",
          overrideBrowserWindowOptions: {
            ...(mainWindow && !mainWindow.isDestroyed() ? { parent: mainWindow } : {}),
            autoHideMenuBar: true,
            webPreferences: {
              contextIsolation: true,
              nodeIntegration: false,
              sandbox: true,
              autoplayPolicy: "document-user-activation-required",
            },
          },
        };
      });

      // Right-click. Built here, in main, from Chromium's own report of what
      // was clicked — the renderer neither builds it nor learns that it
      // happened, and the page cannot ask for an item it was not offered.
      // "Open Link in New Node" deliberately goes through the same routing as
      // a target="_blank" popup, so an auth-blocked link still round-trips to
      // the real browser instead of opening a dead-end tile.
      contents.on("context-menu", (_contextEvent, params) => {
        const entries = buildBrowserContextMenu({
          linkUrl: params.linkURL,
          isEditable: params.isEditable,
          canCopy: params.editFlags.canCopy,
          canPaste: params.editFlags.canPaste,
          canGoBack: contents.navigationHistory.canGoBack(),
          canGoForward: contents.navigationHistory.canGoForward(),
          hasProfile: guestSessionProfiles.has(contents.session),
          isDev,
        });
        const run = (action: BrowserContextMenuAction): void => {
          if (contents.isDestroyed()) return;
          switch (action) {
            case "back": return contents.navigationHistory.goBack();
            case "forward": return contents.navigationHistory.goForward();
            case "reload": return contents.reload();
            case "copy":
              contents.copy();
              return reportGuestCopy();
            case "paste": return contents.paste();
            case "copy-link":
              clipboard.writeText(params.linkURL);
              return reportGuestCopy();
            case "open-link-in-node":
              routeOpenedUrl(params.linkURL);
              return;
            case "inspect": return contents.inspectElement(params.x, params.y);
          }
        };
        const menu = Menu.buildFromTemplate(
          entries.map((entry) =>
            entry.kind === "separator"
              ? { type: "separator" as const }
              : {
                  label: entry.label,
                  enabled: entry.enabled,
                  click: () => run(entry.action),
                },
          ),
        );
        // Anchored to the app window: a guest's webContents is not one, and
        // `popup()` with no window puts the menu on whatever is focused.
        menu.popup(mainWindow ? { window: mainWindow } : undefined);
      });

      // ⌘F and the zoom chords, pressed while the page owns the keyboard.
      // Nothing else is inspected and nothing but the resolved name is
      // forwarded — see browser-guest-shortcuts.ts on why this is kept that
      // tight. The renderer matches the webContents id back to a tile the same
      // way it does for popups.
      contents.on("before-input-event", (inputEvent, input) => {
        if (handleGuestSelectAll(inputEvent, input, contents)) return;
        // A copy in the page, for handoffs: only that it happened crosses,
        // after the page has had time to write the clipboard.
        if (isGuestCopyChord(input, process.platform)) reportGuestCopy();
        const shortcut = resolveGuestShortcut(input, process.platform);
        if (!shortcut) return;
        inputEvent.preventDefault();
        sendToWindow(mainWindow, "browser:guest-shortcut", {
          shortcut,
          sourceWebContentsId: contents.id,
        });
      });
    }
  });

  try {
    // Workers that outlive the app keep reporting to the same place.
    hookSocketPath = await hookReceiver.start(workerDaemonClient ? path.join(FEYNEST_DIR, "hook-receiver.sock") : undefined);
  } catch (error) {
    hookSocketPath = null;
    console.error("[HookReceiver] Startup disabled:", error);
  }
  // Instant local auth hydrate (<5 ms, zero network I/O); network verification
  // runs non-blocking after createWindow() via deferAuthAfterWindow: true.
  initAuthSync();
  setupIpc();
      },
      authInit: async () => {
        await verifyAuthInBackground();
      },
      windowCreate: () => {
        // Before the window opens: workers that outlived the last launch get their
        // process back, and those that ended while Feynest was closed are reported.
        survivorsFound = findSurvivingWorkers()
          .then(async () => {
            if (readFeatherweightFlagsFromDisk({ feynestDir: FEYNEST_DIR }).flags.pipeChats) {
              await chatEngine.reattachPipeSessions();
            }
          })
          .catch((err) => {
            console.error("[delegations] couldn't take stock after the restart:", err);
          });
        createWindow();
      },
      postWindowServices: () => {
        let previousSessionHistoryScope = new Map<string, string>();
        sessionScanner.start((sessions) => {
          const nextSessionHistoryScope = buildSessionHistoryScope(sessions);
          const { projectDirs, invalidatedFilePaths } = diffSessionHistoryScopes(
            previousSessionHistoryScope,
            nextSessionHistoryScope,
          );
          previousSessionHistoryScope = nextSessionHistoryScope;
          for (const filePath of invalidatedFilePaths) {
            invalidateSessionIndexForFile(filePath);
          }

          publishSessionList();
          emitSessionHistoryChanged({
            reason: "session_scan_changed",
            projectDirs,
          });
        }, { deferInitialScan: true });
        setImmediate(() => {
          ensureCliLinks();
          syncCliIntegrationOnStartup({
            autoRegisterEnabled: readCliIntegrationState().autoRegister,
            cliRegistered: isCliRegistered(getCliDir()),
            safeAppLocation: isAppLocationSafeForCliRegistration({
              platform: process.platform,
              isPackaged: app.isPackaged,
              exePath: app.getPath("exe"),
              isInApplicationsFolder:
                process.platform === "darwin" && typeof app.isInApplicationsFolder === "function"
                  ? app.isInApplicationsFolder()
                  : undefined,
            }),
            registerCli: () => registerCli(getCliDir()),
            ensureSkills: ensureSkillInstalled,
            persistAutoRegisterEnabled: (enabled) => {
              writeCliIntegrationState({ autoRegister: enabled });
            },
          });
        });
        // Reads this Mac's logs once things have settled, in short turns, so Usage opens with its numbers
        // here and on the phone.
        setTimeout(() => void prewarmUsage(), USAGE_PREWARM_DELAY_MS).unref();
        getDesktopAnalytics().start();
  try {
    const mobileAdapters = createWindowlessMobileAdapters({
      cache: mobileSnapshotCache,
      isWindowAvailable: isMainWindowOpen,
      isChatRunning: (id) => chatEngine.isRunning(id),
      renderer: {
        managers: () => mainWindow!.webContents.executeJavaScript("window.__tcApi?.mobileManagers?.() ?? []"),
        workdesks: () => mainWindow!.webContents.executeJavaScript("window.__tcApi?.mobileWorkdesks?.() ?? []"),
        workdeskNotes: (workdeskId) =>
          mainWindow!.webContents.executeJavaScript(`window.__tcApi?.mobileNotes?.(${JSON.stringify(workdeskId)}) ?? []`),
        startChat: (terminalId) =>
          mainWindow!.webContents.executeJavaScript(
            `window.__tcApi?.mobileStartChat?.(${JSON.stringify(terminalId)}) ?? { ok: false, refusal: "unsupported" }`,
          ),
        configureChat: (terminalId, change) =>
          mainWindow!.webContents.executeJavaScript(
            `window.__tcApi?.mobileConfigureChat?.(${JSON.stringify(terminalId)}, ${JSON.stringify(change)}) ?? { ok: false, refusal: "unsupported" }`,
          ),
        spawnAgent: (req) =>
          mainWindow!.webContents.executeJavaScript(
            `window.__tcApi?.mobileSpawnAgent?.(${JSON.stringify(req)}) ?? { ok: false, refusal: "unsupported" }`,
          ),
        spawnCloudAgent: (req) =>
          mainWindow!.webContents.executeJavaScript(
            `window.__tcApi?.mobileSpawnCloudAgent?.(${JSON.stringify(req)}) ?? { ok: false, refusal: "unsupported" }`,
          ),
        assignManager: (req) =>
          mainWindow!.webContents.executeJavaScript(
            `window.__tcApi?.mobileAssignManager?.(${JSON.stringify(req)}) ?? { ok: false, refusal: "unsupported" }`,
          ),
        removeManager: (req) =>
          mainWindow!.webContents.executeJavaScript(
            `window.__tcApi?.mobileRemoveManager?.(${JSON.stringify(req)}) ?? { ok: false, refusal: "unsupported" }`,
          ),
      },
      startHeadlessChat: async (spec) => {
        if (!path.isAbsolute(spec.cwd) || !fs.existsSync(spec.cwd) || !fs.statSync(spec.cwd).isDirectory()) {
          return { ok: false, refusal: "failed", detail: "The terminal's folder doesn't exist." };
        }
        const livePty = ptyManager.findByTerminal(spec.terminalId);
        if (livePty !== undefined) {
          await ptyManager.destroy(livePty);
        }
        await chatEngine.start({
          terminalId: spec.terminalId,
          agent: spec.type as ChatAgent,
          cwd: spec.cwd,
          sessionId: spec.sessionId,
          ...(spec.profileId ? { profileId: spec.profileId } : {}),
          ...(spec.customAgentId ? { customAgentId: spec.customAgentId } : {}),
          ...(spec.accountId ? { accountId: spec.accountId } : {}),
          // Fail-closed closed-window invariant: never enable fullAccess while windowless.
          ...(spec.type === "codex" || spec.type === "antigravity" ? { fullAccess: false } : {}),
        });
        return { ok: true };
      },
      configureHeadlessChat: async (terminalId, change) => {
        chatEngine.configure(terminalId, change);
        return { ok: true };
      },
      log: (line) => console.log(line),
    });

    mobileService = new MobileService({
      activityOf: (id) => activityPublisher.snapshot().items.find(item => item.terminalId === id) ?? null,
      executionOf: (id) => cloudRegistry.get(id),
      listPullIntents: () => pullOnWakeService.list(),
      requestPullOnWake: async (req) => {
        const res = pullOnWakeService.submit(req);
        if (res.ok) {
          void pullOnWakeService.drain().catch((err) => console.warn("[pull-on-wake] drain failed:", err));
        }
        return res;
      },
      cancelPullOnWake: async (intentId) => pullOnWakeService.cancel(intentId),
      confirmPullOnWake: async (req) => {
        const res = pullOnWakeService.confirmAfterResumeConflict(req);
        if (res.ok) {
          void pullOnWakeService.drain().catch((err) => console.warn("[pull-on-wake] drain failed:", err));
        }
        return res;
      },
      getUsage: (range) => multiDeviceUsageAggregator.getLocalSnapshot(range, { refreshAccounts: refreshRelayAccounts }),
      dir: FEYNEST_DIR,
      ...(!app.isPackaged ? { channel: "dev" as const } : {}),
      secrets: {
        available: () => safeStorage.isEncryptionAvailable(),
        encrypt: (text) => safeStorage.encryptString(text),
        decrypt: (data) => safeStorage.decryptString(data),
      },
      ...mobileAdapters,
      history: new MobileHistory({
        folders: async (workdeskId) => {
          if (isMainWindowOpen()) {
            const folders = await mainWindow!.webContents.executeJavaScript(`window.__tcApi?.mobileHistoryFolders?.(${JSON.stringify(workdeskId)}) ?? null`).catch(() => null);
            if (folders) return folders as HistoryFolder[];
          }
          // Windowless reads use the same saved project/worktree paths as desktop.
          const state = statePersistence.load() as { workspace?: { activeCanvasId: string; canvases: Array<{ id: string; scene?: { projects: import("../src/types").ProjectData[] } }> }; scene?: { projects: import("../src/types").ProjectData[] }; projects?: import("../src/types").ProjectData[] } | null;
          const canvas = state?.workspace?.canvases?.find(c => c.id === workdeskId);
          const projects = canvas?.scene?.projects ?? (state?.workspace?.activeCanvasId === workdeskId ? state?.scene?.projects : !state?.workspace && workdeskId === "default" ? state?.scene?.projects ?? state?.projects : []) ?? [];
          return projects.flatMap(p => [
            { folderId: `${p.id}:${p.worktrees.find(w => w.isPrimary)?.id ?? p.worktrees[0]?.id ?? ""}`, folderName: p.name, path: p.path,
              sessionIds: p.worktrees.flatMap(w => w.terminals.filter(t => !t.stashed).flatMap(t => t.sessionId ? [t.sessionId] : [])) },
            ...p.worktrees.filter(w => w.path !== p.path).map(w => ({ folderId: `${p.id}:${w.id}`, folderName: `${p.name} · ${w.name}`, path: w.path,
              sessionIds: w.terminals.filter(t => !t.stashed).flatMap(t => t.sessionId ? [t.sessionId] : []) })),
          ]);
        },
        read: async (entry) => timelineToChatEvents((await sessionScanner.loadReplay(entry.filePath)).events).reduce(reduceChat, EMPTY_TRANSCRIPT),
        continue: async (workdeskId, entry) => {
          if (!isMainWindowOpen()) return { ok: false, refusal: "failed", detail: "Reopen Feynest on your Mac to continue this session." };
          const result = await mainWindow!.webContents.executeJavaScript(`window.__tcApi?.mobileContinueSession?.(${JSON.stringify({ workdeskId, provider: entry.provider, sessionId: entry.sessionId, projectDir: entry.projectDir, title: entry.firstPrompt, accountId: accountIdOfSessionFile(entry.filePath) })}) ?? { ok: false, refusal: "unsupported" }`);
          if (!result.ok) return result;
          const workdesks = await mobileAdapters.workdesks() as Array<{ workdeskId: string; name: string; threads: Array<{ terminalId: string; name: string; type: string; chat: boolean; folderId: string; folderName: string }> }>;
          const wd = workdesks.find(w => w.workdeskId === workdeskId);
          const thread = wd?.threads.find(t => t.terminalId === result.terminalId);
          if (!wd || !thread) return { ok: false, refusal: "failed" };
          return { ok: true, thread: { ...thread, agent: thread.type as "claude" | "codex" | "opencode", workdeskId, workdeskName: wd.name } };
        },
      }),
      workdeskTasks: (workdeskId) => sortMobileTasks(taskStore.list(workdeskId).map(toMobileTaskSummary)),
      taskDetail: (workdeskId, taskId) => {
        const found = taskStore.find(workdeskId, taskId);
        return found ? toMobileTaskDetail(found) : null;
      },
      workdeskArtifacts: async (workdeskId) => {
        const items = await artifactService.list(workdeskId);
        return items.map((item) => toMobileArtifactSummary(workdeskId, item));
      },
      artifactPreview: async (workdeskId, key, theme) => {
        await artifactService.list(workdeskId);
        const found = artifactService.lookup(key);
        if (!found) return null;
        let markdown: string | undefined;
        const entryFile = resolveArtifactFile(found.dir, found.manifest.entry);
        if (entryFile && /\.(md|markdown|txt)$/i.test(found.manifest.entry)) {
          try {
            const raw = fs.readFileSync(entryFile, "utf8");
            if (raw.trim()) markdown = raw.slice(0, 120_000);
          } catch {
            // Fall through to rendered image.
          }
        }
        let image: { mime: string; data: Buffer; width?: number; height?: number } | null = null;
        // Prefer a fresh mobile-aspect capture when sandbox is ready; fall back to cached thumb.png.
        if (artifactSandboxSession && !markdown) {
          try {
            const png = await captureArtifact(artifactSandboxSession, key, found.manifest, { width: 460, height: 820, theme, settleMs: 900 });
            image = phoneImage(nativeImage.createFromBuffer(png));
          } catch {
            // Fall back to cached thumbnail below.
          }
        }
        if (!image) {
          const thumb = thumbnailPath(found.dir);
          if (fs.existsSync(thumb)) {
            image = phoneImage(nativeImage.createFromPath(thumb));
          }
        }
        if (!image && !markdown) return null;
        return { ...(image ? { image } : {}), ...(markdown ? { markdown } : {}) };
      },
      taskAsks: (id) => taskAsksForTerminal(taskStore.all(), id),
      answerTaskRequest: async ({ workdeskId, taskId, requestId, text }) => {
        try {
          const task = taskStore.get(workdeskId, taskId);
          const req = task?.requests.find((r) => r.id === requestId && !r.answer);
          if (task && req?.kind === "allow") {
            return { ok: false, refusal: "failed", detail: "Approve this permission in the agent's chat or terminal on your Mac." };
          }
          if (task && req?.kind === "stuck") {
            return { ok: false, refusal: "failed", detail: "This agent is stuck — open its chat, reply to the task, or start it over." };
          }
          if (task && req?.kind === "check") {
            // Finished work isn't a question: words about it accept it or send it back, as on the Mac's own card.
            if (saysLooksGood(text)) return { ok: true, task: toMobileTaskDetail(await taskRunner.close(workdeskId, taskId, "done", "user")) };
            const at = task.tries.find((t) => t.id === req.try);
            if (!at) return { ok: false, refusal: "failed", detail: "Nobody is on that task to send it back to." };
            const back = await taskRunner.handOver({ workdesk: workdeskId, id: taskId, terminal: at.terminal, part: at.part, note: text, how: "queue", elsewhere: true, by: "user" });
            return { ok: true, task: toMobileTaskDetail(back.task) };
          }
          const saved = await taskRunner.answer(workdeskId, taskId, requestId, text, "user");
          return { ok: true, task: toMobileTaskDetail(saved) };
        } catch (err) {
          const detail = err instanceof Error ? err.message : "Couldn't submit answer.";
          return { ok: false, refusal: "failed", detail };
        }
      },
      createTask: async ({ workdeskId, title, body }) => {
        try {
          const created = taskStore.create(workdeskId, { title, body: body ?? "" }, "user");
          return { ok: true, task: toMobileTaskDetail(created) };
        } catch (err) {
          const detail = err instanceof Error ? err.message : "Couldn't create task.";
          return { ok: false, refusal: "failed", detail };
        }
      },
      startTask: async ({ workdeskId, taskId, terminalId }) => {
        try {
          const res = await taskRunner.handOver({
            workdesk: workdeskId,
            id: taskId,
            terminal: terminalId,
            how: "queue",
            elsewhere: true,
            by: "user",
          });
          return { ok: true, task: toMobileTaskDetail(res.task) };
        } catch (err) {
          const detail = err instanceof Error ? err.message : "Couldn't start task.";
          return { ok: false, refusal: "failed", detail };
        }
      },
      replyTask: async ({ workdeskId, taskId, text }) => {
        try {
          // Said to whoever is on it (live, or stuck in a resumable state): without a try, it would only be kept on the task.
          const task = taskStore.get(workdeskId, taskId);
          const on = task?.closed
            ? undefined
            : task &&
              (activeTries(task).filter((t) => isLive(t.state)).at(-1) ??
                currentTries(task).filter((t) => canResume(t.state)).at(-1));
          const saved = await taskRunner.say(workdeskId, taskId, text, "user", "You", on?.id);
          return { ok: true, task: toMobileTaskDetail(saved) };
        } catch (err) {
          const detail = err instanceof Error ? err.message : "Couldn't send task reply.";
          return { ok: false, refusal: "failed", detail };
        }
      },
      completeTask: async ({ workdeskId, taskId, done }) => {
        try {
          const saved = done
            ? await taskRunner.close(workdeskId, taskId, "done", "user")
            : taskStore.change(workdeskId, taskId, "user", (t, ctx) => reopenTask(t, ctx));
          return { ok: true, task: toMobileTaskDetail(saved) };
        } catch (err) {
          const detail = err instanceof Error ? err.message : "Couldn't update task status.";
          return { ok: false, refusal: "failed", detail };
        }
      },
      resolveThenClause: async ({ workdeskId, taskId, clauseId, action }) => {
        try {
          workdeskBridgeService.resolveThenClause(workdeskId, taskId, clauseId, action);
          const updated = taskStore.get(workdeskId, taskId);
          return { ok: true, ...(updated ? { task: toMobileTaskDetail(updated) } : {}) };
        } catch (err) {
          const detail = err instanceof Error ? err.message : "Couldn't resolve follow-up.";
          return { ok: false, refusal: "failed", detail };
        }
      },
      workdeskLinks: (workdeskId) => ({
        links: workdeskBridgeService.listLinks(workdeskId).map(toMobileWorkdeskLink),
        targets: workdeskBridgeService.listTargets(workdeskId).map(toMobileWorkdeskLinkTarget),
        messages: workdeskBridgeService.listMessages(workdeskId).map(toMobileWorkdeskLinkMessage),
      }),
      createWorkdeskLink: async (req) => {
        try {
          workdeskBridgeService.createLink({
            fromWorkdeskId: req.workdeskId,
            partner: { hostId: req.partnerHostId, workdeskId: req.partnerWorkdeskId },
            userApproved: req.userApproved,
            ...(req.whoCanStart ? { whoCanStart: req.whoCanStart } : {}),
            ...(req.canSend ? { canSend: req.canSend } : {}),
            ...(req.whenAsleep ? { whenAsleep: req.whenAsleep } : {}),
          });
          return { ok: true };
        } catch (err) {
          const detail = err instanceof Error ? err.message : "Couldn't link workdesks.";
          return { ok: false, refusal: "failed", detail };
        }
      },
      updateWorkdeskLink: async (req) => {
        try {
          workdeskBridgeService.updateLink({
            linkId: req.linkId,
            viewerWorkdeskId: req.workdeskId,
            ...(req.whoCanStart ? { whoCanStart: req.whoCanStart } : {}),
            ...(req.canSend ? { canSend: req.canSend } : {}),
            ...(req.whenAsleep ? { whenAsleep: req.whenAsleep } : {}),
          });
          return { ok: true };
        } catch (err) {
          const detail = err instanceof Error ? err.message : "Couldn't update link rules.";
          return { ok: false, refusal: "failed", detail };
        }
      },
      removeWorkdeskLink: async ({ workdeskId, linkId }) => {
        try {
          const res = workdeskBridgeService.removeLink(linkId, workdeskId);
          return res.removed ? { ok: true } : { ok: false, refusal: "unknown_link" };
        } catch (err) {
          const detail = err instanceof Error ? err.message : "Couldn't unlink workdesks.";
          return { ok: false, refusal: "failed", detail };
        }
      },
      sendToLinkedWorkdesk: async ({ workdeskId, toHostId, toWorkdeskId, body }) => {
        try {
          await workdeskBridgeService.sendMessage({
            fromWorkdeskId: workdeskId,
            to: { hostId: toHostId, workdeskId: toWorkdeskId },
            body,
          });
          return { ok: true };
        } catch (err) {
          const detail = err instanceof Error ? err.message : "Couldn't send message to linked workdesk.";
          return { ok: false, refusal: "failed", detail };
        }
      },
      resolveAsleepLinkMessage: async ({ messageId, action }) => {
        try {
          await workdeskBridgeService.resolveAsleepMessage(messageId, action);
          return { ok: true };
        } catch (err) {
          const detail = err instanceof Error ? err.message : "Couldn't update held message.";
          return { ok: false, refusal: "failed", detail };
        }
      },
      workdeskSchedules: (workdeskId) => scheduleStore.list(workdeskId).map(toMobileScheduleSummary),
      scheduleDetail: (workdeskId, scheduleId) => {
        const def = scheduleStore.get(workdeskId, scheduleId);
        if (!def) return null;
        return toMobileScheduleDetail(def, scheduleStore.listRuns(workdeskId, scheduleId));
      },
      scheduleLog: (workdeskId, scheduleId, runId) => {
        const def = scheduleStore.get(workdeskId, scheduleId);
        if (!def) return null;
        const entry = scheduleStore.readLog(workdeskId, scheduleId, runId);
        if (entry === null) return null;
        return { log: entry.log, truncated: entry.truncated };
      },
      runScheduleNow: async ({ workdeskId, scheduleId }) => {
        try {
          const def = scheduleStore.get(workdeskId, scheduleId);
          if (!def) return { ok: false, refusal: "unknown_schedule" };
          // Start immediately without blocking the mobile RPC waiting for a long agent run.
          void scheduleRunner.runNow(workdeskId, scheduleId).catch((err) => {
            console.warn("[schedules] mobile runNow failed", err);
          });
          const refreshed = scheduleStore.get(workdeskId, scheduleId) ?? def;
          return { ok: true, schedule: toMobileScheduleDetail(refreshed, scheduleStore.listRuns(workdeskId, scheduleId)) };
        } catch (err) {
          const detail = err instanceof Error ? err.message : "Couldn't run schedule.";
          return { ok: false, refusal: "failed", detail };
        }
      },
      toggleSchedule: async ({ workdeskId, scheduleId, enabled }) => {
        try {
          const updated = scheduleStore.update(workdeskId, scheduleId, {
            enabled,
            ...(enabled ? { pausedReason: undefined, consecutiveFailures: 0 } : { pausedReason: "Paused from iPhone" }),
          });
          if (!updated) return { ok: false, refusal: "unknown_schedule" };
          return { ok: true, schedule: toMobileScheduleDetail(updated, scheduleStore.listRuns(workdeskId, scheduleId)) };
        } catch (err) {
          const detail = err instanceof Error ? err.message : "Couldn't update schedule.";
          return { ok: false, refusal: "failed", detail };
        }
      },
      chat: {
        running: (id) => chatEngine.isRunning(id),
        busy: (id) => chatEngine.isBusy(id),
        transcript: (id) => chatEngine.transcriptOf(id),
        historyTranscript: (id) => chatEngine.historyTranscriptOf(id),
        send: (id, text, attachments, opts) => chatEngine.send(id, text, attachments ?? [], { ...opts, fromHost: true, fromPhone: true }),
        accepted: (id, messageId) => chatEngine.accepted(id, messageId),
        sendQueued: (id, messageId) => chatEngine.sendQueued(id, messageId),
        editQueued: (id, messageId, text) => chatEngine.editQueued(id, messageId, text),
        removeQueued: (id, messageId) => chatEngine.removeQueued(id, messageId),
        react: (id, messageId, emoji) => chatEngine.react(id, messageId, emoji),
        viewedImage: (id, toolCallId) => chatEngine.viewedImage(id, toolCallId),
        interrupt: (id) => chatEngine.interrupt(id),
        answer: (id, requestId, decision, note) => chatEngine.answer(id, requestId, decision, note, { source: "phone" }),
        answerQuestion: (id, requestId, answers) => chatEngine.answerQuestion(id, requestId, answers),
        openAsks: () => chatEngine.openAsks(),
        lastReply: (id) => chatEngine.lastAssistantReply(id)?.text ?? null,
      },
      // A photo from the phone is kept like one pasted on the Mac, so the agent reads it by path and the desktop chat shows it.
      saveAttachment: async (name, _mime, data) => {
        const held = await chatAttachments.addImage(name, new Uint8Array(data));
        return chatAttachments.resolve([held.id])[0] ?? null;
      },
      readImage: async (filePath) => {
        if ((fs.statSync(filePath, { throwIfNoEntry: false })?.size ?? Infinity) > 50 * 1024 * 1024) return null;
        return phoneImage(nativeImage.createFromPath(filePath));
      },
      shrinkImage: async (data) => phoneImage(nativeImage.createFromBuffer(data)),
      tasks: (id) => chatTasks(taskStore.all(), id),
      changed: (status: MobileStatus) => {
        sendToWindow(mainWindow, "mobile:changed", status);
        syncDisposableTrayStatus();
      },
      remoteHostsChanged: (hosts) => sendToWindow(mainWindow, "hosts:changed", hosts),
      remoteHostRemoved: (hostId) => multiDeviceUsageAggregator.clearCachedHost(hostId),
      remoteEvent: (hostId, remote) => {
        remoteHostsUsageAdapter.handleRemoteEvent(hostId, remote);
        sendToWindow(mainWindow, "hosts:event", hostId, remote);
      },
      log: (line) => console.log(line),
    });
    void mobileService.resume().catch((err) => console.error("[mobile] couldn't start:", err));
    void pullOnWakeService.drain().catch((err) => console.warn("[pull-on-wake] startup drain failed:", err));
  } catch (err) {
    console.error("[mobile] couldn't initialize:", err);
    mobileService = null;
  }
  try {
    proService = new ProService({
      dir: FEYNEST_DIR,
      config: proConfig(),
      secrets: {
        available: () => safeStorage.isEncryptionAvailable(),
        encrypt: (text) => safeStorage.encryptString(text),
        decrypt: (data) => safeStorage.decryptString(data),
      },
      signer: () => (mobileService ? deviceSigner(mobileService.deviceKey) : null),
      deviceName: () => mobileService?.status().macName || os.hostname(),
      deviceKind: process.platform === "darwin" ? "mac" : "other",
      openExternal: (url) => shell.openExternal(url),
      changed: (state) => sendToWindow(mainWindow, "pro:changed", state),
      returned: () => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        if (process.platform === "darwin") app.focus({ steal: true });
        mainWindow.focus();
      },
    });
    proService.start();
  } catch (err) {
    console.error("[pro] couldn't start:", err instanceof Error ? err.message : err);
    proService = null;
  }
  try {
    const proCfg = proConfig();
    const bugStore = new BugReportStore(
      path.join(FEYNEST_DIR, "bug-reports"),
      (reports) => sendToWindow(mainWindow, "bug-reports:changed", reports),
    );
    const bugCapture = new BugReportCaptureManager({
      getWindowContentSize: () => {
        if (!mainWindow || mainWindow.isDestroyed()) return null;
        const [w, h] = mainWindow.getContentSize();
        return [w, h];
      },
      capturePage: async (rect) => {
        if (!mainWindow || mainWindow.isDestroyed()) {
          throw new Error("Main window is not available");
        }
        const image = await mainWindow.webContents.capturePage(rect);
        const { width, height } = image.getSize();
        return {
          bitmap: image.toBitmap(),
          width,
          height,
          format: "bgra",
        };
      },
      hasAnySecretLock: () => apiServer?.browser?.hasAnySecretLock() ?? false,
      getGlobalSecretLockEpoch: () => apiServer?.browser?.getGlobalSecretLockEpoch() ?? 0,
      encodeBgraToPng: (bgra, width, height) =>
        nativeImage.createFromBitmap(bgra, { width, height }).toPNG(),
    });
    const bugClient = new BugReportClient({
      apiBaseUrl: proCfg.apiUrl ?? undefined,
    });
    bugReportService = new BugReportService({
      store: bugStore,
      capture: bugCapture,
      client: bugClient,
      getDiagnosticsInput: (area, failure) => {
        const snapshot = statePersistence.load();
        const { view, tileCounts } = extractAllowlistedCountsFromSnapshot(snapshot);
        const version = app.getVersion();
        const osVersion =
          typeof process.getSystemVersion === "function"
            ? process.getSystemVersion()
            : os.release();
        return {
          appVersion: version,
          channel: deriveReleaseChannel(version, !!process.env.VITE_DEV_SERVER_URL),
          platform: process.platform,
          osVersion,
          arch: process.arch,
          area,
          view,
          errorCode: failure && /^[A-Za-z0-9_.:-]{1,64}$/.test(failure) ? failure : undefined,
          tileCounts,
        };
      },
      getScrubContext: () => {
        const snapshot = statePersistence.load();
        const extracted = extractScrubNamesFromSnapshot(snapshot, statePersistence.workdeskFolders());
        const canvases = readSnapshotCanvases();
        const workdeskNames = [
          ...new Set([
            ...(extracted.workdeskNames ?? []),
            ...canvases.map((c) => c.name).filter(Boolean),
          ]),
        ];
        return {
          homeDir: os.homedir(),
          hostname: os.hostname(),
          workdeskNames,
          repoNames: extracted.repoNames,
          branchNames: extracted.branchNames,
        };
      },
      getAuthToken: () => {
        if (!proCfg.apiUrl || !safeStorage.isEncryptionAvailable()) return null;
        try {
          const sessionStore = new ProSessionStore(FEYNEST_DIR, proCfg.apiUrl, {
            available: () => safeStorage.isEncryptionAvailable(),
            encrypt: (text) => safeStorage.encryptString(text),
            decrypt: (data) => safeStorage.decryptString(data),
          });
          return sessionStore.session?.token ?? null;
        } catch {
          return null;
        }
      },
      openExternal: (url) => shell.openExternal(url),
      writeClipboard: (text) => clipboard.writeText(text),
    });
    bugReportService.start();
  } catch (err) {
    console.error("[bug-reports] couldn't start:", err instanceof Error ? err.message : err);
    bugReportService = null;
  }
  notchIsland.start();
  disposableTray.start();
  syncDisposableTrayStatus();
  if (mainWindow) setupAutoUpdater(mainWindow);

  onAuthStateChange((user) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("auth:state-changed", user);
    }
    if (user) {
      backfillHistory().catch((err) =>
        console.error("[Auth] Backfill error:", err),
      );
      flushSyncQueue().catch((err) =>
        console.error("[Auth] Queue flush error:", err),
      );
    }
  });

  setInterval(() => {
    if (isLoggedIn()) {
      flushSyncQueue().catch((err) =>
        console.error("[UsageSync] Periodic flush error:", err),
      );
      syncRecentRecords().catch((err) =>
        console.error("[UsageSync] Periodic sync error:", err),
      );
    }
  }, 5 * 60_000);

  app.on("open-url", async (_event, url) => {
    if (url.startsWith("feynest://auth/callback")) {
      await handleAuthCallback(url);
    }
  });

  app.on("second-instance", (_event, argv) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
    const authUrl = argv.find((arg) =>
      arg.startsWith("feynest://auth/callback"),
    );
    if (authUrl) {
      handleAuthCallback(authUrl);
    }
  });

  app.on("activate", () => {
    if (isQuitting) return;
    if (!mainWindow || mainWindow.isDestroyed()) createWindow();
  });

  // A lost GPU process is started again by Chromium, but the page's WebGL
  // surfaces (terminals) are gone with it: recorded, then the window
  // repaints and the terminals rebuild their renderers.
  app.on("child-process-gone", (_event, details) => {
    renderDiagnostics.recordMainEvent("child_process_gone", {
      type: details.type,
      reason: details.reason,
      exit_code: details.exitCode,
      ...(details.serviceName ? { service_name: details.serviceName } : {}),
      ...(details.name ? { name: details.name } : {}),
    });
    if (details.type !== "GPU") return;
    dbg(`window:gpu-process-gone reason=${details.reason} exitCode=${details.exitCode}`);
    setTimeout(() => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      mainWindow.webContents.invalidate();
      sendToWindow(mainWindow, "tc:lifecycle:visible", { reason: "gpu_process_gone", timestamp: Date.now() });
    }, 1000);
  });
      },
    },
    {
      deferAuthAfterWindow: true,
      onPhaseComplete: (timing) => {
        renderDiagnostics.recordMainEvent("startup_phase", {
          phase: timing.phase,
          duration_ms: timing.durationMs,
          blocking: timing.blocking,
        });
      },
    },
  );
});

let resolvePendingFlush: (() => void) | undefined;
const FLUSH_BEFORE_QUIT_TIMEOUT_MS = 3000;

/**
 * Waits for the renderer to run one last state.save() before any PTYs get
 * destroyed. Autosave alone (5s debounce, 60s backstop — see App.tsx's
 * useAutoSave) leaves a real window where a quit shortly after a change
 * loses that change even on a clean, graceful quit — this closes that gap
 * for the actual quit path specifically. Bounded by a timeout so a
 * stuck/crashed renderer can never prevent the app from quitting; this is a
 * best-effort improvement, not an ironclad guarantee (a hard kill, e.g.
 * SIGKILL, still bypasses this entirely — nothing running in-process can
 * intercept that).
 */
function requestFinalFlushAndWait(win: BrowserWindow | null): Promise<void> {
  if (!sendToWindow(win, "app:flush-before-quit")) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolvePendingFlush = undefined;
      resolve();
    }, FLUSH_BEFORE_QUIT_TIMEOUT_MS);
    resolvePendingFlush = () => {
      clearTimeout(timer);
      resolvePendingFlush = undefined;
      resolve();
    };
  });
}

let isQuitting = false;
app.on("before-quit", () => {
  if (!disposableTray.isQuitting()) {
    disposableTray.beginQuit("keep_agents");
  }
});
app.on("will-quit", (event) => {
  desktopAnalytics?.stop();
  flushChatStateFilesSync();
  notchIsland.dispose();
  surfaceLifecycle?.dispose();
  disposableTray.dispose();
  memoryEngine.dispose();
  if (isQuitting) return;
  event.preventDefault();
  isQuitting = true;
  chromeLoginWatch?.close();
  // Before the agents stop, so their exits don't drop what waits for them or
  // count against the tasks they're on.
  try {
    apiServer.prepareToQuit();
    taskRunner.agentsStopping();
  } catch (error) {
    console.error("[quit] couldn't save what agents were waiting on", error);
  }
  activityPublisher.dispose();
  agentActivity.dispose();
  nodeWatches.dispose();
  delegationLifecycle.close();
  workdeskReplyTracker?.close();
  clearInterval(guardrailTimer);
  wakeOutbox.stop();
  scheduleRunner.stop();
  memoryNightlyTidy.stop();
  taskRunner.stop();
  architectureMaps.stop();
  stopWalkthroughs?.();
  repeatOffers.flushSync();
  const quitMode = disposableTray.getQuitMode() === "stop_all" ? "stop_all" : "keep_agents";
  proService?.stop();
  bugReportService?.stop();
  pullOnWakeService.close();
  // Chat-mode managers: detach daemon-hosted pipe chats cleanly unless stopping all.
  if (quitMode === "stop_all") {
    chatEngine.stopAll("restart");
  } else {
    chatEngine.detachForShutdown();
  }
  renderDiagnostics.recordMainEvent("app_will_quit", {
    platform: process.platform,
  });
  void (async () => {
    // Every step is best-effort. Without the finally, one throw anywhere in
    // here means `app.quit()` is never reached and the app sits half-quit
    // forever — window alive, unable to exit, and any pending update installer
    // waiting on a process that will never die.
    try {
      await requestFinalFlushAndWait(mainWindow);
      await mobileService?.prepareForShutdown(quitMode).catch(() => {});
      outputBatcher.dispose();
      // Phase 3: Detach daemonized workers WITHOUT killing them so long-running
      // agents survive app quits, crashes, and auto-updates.
      const detachedCount = ptyManager.detachAllDaemonized();
      if (detachedCount > 0) dbg(`will-quit detached ${detachedCount} daemonized worker(s)`);
      await ptyManager.destroyAll();
      gitWatcher.unwatchAll();
      fileTreeWatcher.unwatchAll();
      sessionWatcher.unwatchAll();
      hookReceiver.stop();
      stopAutoUpdater();
      apiServer.stop();
      turnStore.flush();
      cleanupPortFile();
    } catch (error) {
      console.error("[Feynest] teardown failed; quitting anyway:", error);
    } finally {
      // Drain any write overtaken by the first synchronous safeguard, then
      // capture state changed by stopping the agents before the final quit.
      try { await flushChatStateFiles(); }
      catch (error) { console.error("[quit] chat state async flush failed", error); }
      flushChatStateFilesSync();
      // Yield out of the current microtask drain before calling app.quit().
      // When all PTYs are asleep and mainWindow is already closed, every await
      // above resolves in a microtask while macOS -[NSApplication terminate:]
      // is still unwinding NSTerminateCancel from event.preventDefault(); a
      // re-entrant app.quit() in that same tick is silently dropped by Cocoa,
      // leaving a headless zombie process alive in the Dock and stalling the
      // auto-updater's detached install script.
      setImmediate(() => {
        app.quit();
        const forceExitTimer = setTimeout(() => {
          app.exit(0);
        }, 2000);
        forceExitTimer.unref?.();
      });
    }
  })();
});

// macOS convention: keep the process alive in the dock when the last window
// closes; the `activate` handler above re-creates a window when the user
// clicks the dock icon. Other platforms still quit. The preference is set
// from the renderer via `app:set-quit-on-last-window-closed` and lets the
// user opt out of the macOS behavior.
let quitOnLastWindowClosed = false;
ipcMain.on("app:set-quit-on-last-window-closed", (_event, value: unknown) => {
  quitOnLastWindowClosed = value === true;
});

app.on("window-all-closed", () => {
  if (disposableTray.handleWindowAllClosed()) return;
  if (process.platform !== "darwin" || quitOnLastWindowClosed) {
    app.quit();
  }
});

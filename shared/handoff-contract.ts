import type { CloudVendor } from "./execution-target";

/**
 * Shared Stage 2 Safe Handoff & Outbox contract.
 * Pure TypeScript with zero Electron or Node built-in dependencies so renderer,
 * main process, and tests share one authoritative schema.
 */

export const HANDOFF_STAGES = [
  "preflight",
  "quiescing",
  "snapshotted",
  "pushed",
  "launching",
  "verified",
  "committed",
] as const;

export type HandoffStage = (typeof HANDOFF_STAGES)[number];

export type HandoffDirection = "local_to_cloud" | "cloud_to_local";

export type HandoffStatus =
  | "active"
  | "committed"
  | "rolled_back"
  | "failed"
  | "blocked";

export type HandoffBlockerCode =
  | "not_git_repo"
  | "no_head"
  | "git_operation_in_progress"
  | "unmerged_conflicts"
  | "clean_filter_active"
  | "shallow_or_grafted"
  | "hidden_index_flags"
  | "submodule_unsupported"
  | "symlink_unsupported"
  | "lfs_pointer_unsupported"
  | "secret_detected"
  | "binary_requires_review"
  | "file_too_large"
  | "tree_limit_exceeded"
  | "no_remote"
  | "dirty_target_checkout"
  | "outbox_invalid"
  | "stale_epoch";

export interface HandoffBlocker {
  code: HandoffBlockerCode;
  message: string;
  /** Relative repository path when applicable. Never contains secret values. */
  path?: string;
  /** Heuristic category such as "env_file", "pem_key", or "token_pattern". */
  category?: string;
  recoverable?: boolean;
}

export type HandoffWarningCode =
  | "public_remote"
  | "ci_workflows_present"
  | "binary_files_present"
  | "untracked_excluded"
  | "claude_quota_turn"
  | "remote_cancel_unproven";

export interface HandoffWarning {
  code: HandoffWarningCode;
  message: string;
}

export interface HandoffPreflightRequest {
  terminalId: string;
  cwd: string;
  provider: CloudVendor;
  untrackedAllow?: string[];
  binaryAllow?: string[];
  outboxSlug?: string;
}

export interface HandoffPreflightReport {
  ok: boolean;
  cwd: string;
  branch: string | null;
  headOid: string | null;
  remoteName: string | null;
  remoteUrl: string | null;
  /** Null when repository visibility cannot be inferred locally. */
  isPublicRemote: boolean | null;
  trackedModified: string[];
  stagedFiles: string[];
  /** Candidate untracked files that require explicit opt-in. */
  untrackedFiles: string[];
  /** Binary files that require explicit review and opt-in. */
  binaryFiles: string[];
  /** Valid `.feynest/outbox/<slug>/` entries found in the checkout. */
  outboxSlugs: string[];
  blockers: HandoffBlocker[];
  warnings: HandoffWarning[];
  checkedAt: number;
}

export interface HandoffCapsuleV1 {
  schema: "feynest/handoff-capsule/v1";
  handoffId: string;
  sourceTerminalId: string;
  provider: CloudVendor;
  goal: string;
  summary: string;
  nextStep?: string;
  createdAt: number;
}

export interface MoveToCloudRequest {
  terminalId: string;
  cwd: string;
  provider: CloudVendor;
  goal: string;
  summary: string;
  nextStep?: string;
  untrackedAllow?: string[];
  binaryAllow?: string[];
  outboxSlug?: string;
  /** Push the WIP snapshot ref to origin when the vendor cloud reads from git remote. */
  pushRemote?: boolean;
  environmentId?: string;
  projectRef?: string;
  useLocalBundle?: boolean;
}

export interface HandoffRecordV1 {
  schema: "feynest/handoff/v1";
  handoffId: string;
  direction: HandoffDirection;
  sourceTerminalId: string;
  targetTerminalId?: string;
  provider: CloudVendor;
  cwd: string;
  stage: HandoffStage;
  status: HandoffStatus;
  ownershipEpoch: number;
  owner: "source" | "destination";
  headOid?: string;
  stagedCommitOid?: string;
  snapshotCommitOid?: string;
  wipRef?: string;
  remoteBranch?: string;
  outboxSlugs?: string[];
  error?: string;
  blockers?: HandoffBlocker[];
  createdAt: number;
  updatedAt: number;
}

export interface MoveToCloudResult {
  ok: boolean;
  record?: HandoffRecordV1;
  error?: string;
  blockers?: HandoffBlocker[];
}

export interface BringToMacPreflightRequest {
  terminalId: string;
  cwd: string;
  remoteBranch?: string;
  commitOid?: string;
}

export type RemoteBranchKind = "handoff" | "claude" | "codex" | "other";

export interface RemoteBranchCandidate {
  name: string;
  commitOid: string;
  kind: RemoteBranchKind;
  subject?: string;
  committedAt?: number | null;
  aheadCount?: number;
  isDefault?: boolean;
  /** Has the commit this chat was sent with, and newer ones: what the Cloud session pushed. */
  continuesHandoff?: boolean;
  /** Still exactly what this Mac sent, so bringing it back brings nothing new. */
  sentCopy?: boolean;
}

export interface ListRemoteBranchesRequest {
  terminalId: string;
  cwd: string;
}

export interface ListRemoteBranchesResult {
  ok: boolean;
  defaultBranch: string | null;
  remoteUrl: string | null;
  branches: RemoteBranchCandidate[];
  error?: string;
}

export interface OutboxCandidate {
  slug: string;
  fileCount: number;
  totalBytes: number;
  manifestSha256: string;
  existsLocally: boolean;
  title?: string;
  entry?: string;
}

export interface BringToMacPreflightReport {
  ok: boolean;
  terminalId: string;
  provider: CloudVendor;
  cwd: string;
  remoteBranch?: string;
  commitOid?: string;
  aheadCount: number;
  behindCount: number;
  lastPushedAt: number | null;
  /** True only when the vendor profile proves remote turn cancellation. */
  canCancelRemoteTurn: boolean;
  outbox: OutboxCandidate[];
  blockers: HandoffBlocker[];
  warnings: HandoffWarning[];
}

export type BringToMacMode = "isolated_worktree" | "artifacts_only" | "keep_branch";

export interface BringToMacRequest {
  terminalId: string;
  cwd: string;
  mode: BringToMacMode;
  remoteBranch?: string;
  commitOid?: string;
  worktreeName?: string;
  importOutboxSlugs?: string[];
  /** Slugs the user explicitly confirmed overwriting in local artifacts/. */
  overwriteExistingArtifacts?: string[];
}

export interface ImportedOutboxArtifact {
  slug: string;
  artifactDir: string;
  fileCount: number;
  manifestSha256: string;
}

export interface BringToMacResult {
  ok: boolean;
  handoffId?: string;
  worktreePath?: string;
  branch?: string;
  importedArtifacts: ImportedOutboxArtifact[];
  warning?: string;
  error?: string;
}

export interface LeavingDeskCandidate {
  terminalId: string;
  title: string;
  provider: CloudVendor;
  cwd: string;
  busy: boolean;
  eligible: boolean;
  reason?: string;
}

export const HONEST_HANDOFF_COPY =
  "Code and a summary move. Your original chat stays here." as const;

const HANDOFF_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{3,80}$/;
const OUTBOX_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function isValidHandoffId(id: string): boolean {
  return HANDOFF_ID_RE.test(id);
}

export function isValidOutboxSlug(slug: string): boolean {
  return OUTBOX_SLUG_RE.test(slug);
}

export function wipRefForHandoff(handoffId: string): string {
  if (!isValidHandoffId(handoffId)) {
    throw new Error("Invalid handoff ID");
  }
  return `refs/feynest/wip/${handoffId}`;
}

export function remoteWipBranchForHandoff(handoffId: string): string {
  if (!isValidHandoffId(handoffId)) {
    throw new Error("Invalid handoff ID");
  }
  return `feynest/wip/${handoffId}`;
}

export function handoffStageIndex(stage: HandoffStage): number {
  return HANDOFF_STAGES.indexOf(stage);
}

export function isTerminalHandoffStatus(status: HandoffStatus): boolean {
  return status === "committed" || status === "rolled_back" || status === "failed";
}

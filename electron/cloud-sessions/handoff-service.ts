import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { getVendorCloudProfile, isCloudVendor, type CloudLaunchRequest, type ExecutionTargetV1 } from "../../shared/execution-target";
import { isValidHandoffId, isValidOutboxSlug, remoteWipBranchForHandoff, type HandoffCapsuleV1, type HandoffRecordV1, type HandoffPreflightRequest, type HandoffPreflightReport, type MoveToCloudRequest, type MoveToCloudResult, type BringToMacPreflightRequest, type BringToMacPreflightReport, type BringToMacRequest, type BringToMacResult, type HandoffBlocker, type ListRemoteBranchesRequest, type ListRemoteBranchesResult, type RemoteBranchCandidate, type RemoteBranchKind } from "../../shared/handoff-contract";
import { HandoffMachine } from "./handoff-machine";
import { DEFAULT_POLICY, HandoffRefusal, git, gitText, importOutbox, inspectOutboxes, pinCommit, preflightSnapshot, safeRelative, sha256, snapshot, treeEntries, type SnapshotPolicy } from "./handoff-snapshot";
import { validateCloudTerminalId } from "./cloud-registry";

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const boundedText = (v: unknown, max = 4096): v is string => typeof v === "string" && v.length <= max && !v.includes("\0");
function validateList(v: unknown, slugs = false): void {
  if (!Array.isArray(v) || v.length > 10_000 || new Set(v).size !== v.length) throw new Error("Invalid handoff selection list");
  for (const item of v) { if (!boundedText(item)) throw new Error("Invalid selected path"); if (slugs) { if (!isValidOutboxSlug(item)) throw new Error("Invalid outbox slug"); } else safeRelative(item); }
}
function keys(v: Record<string, unknown>, allowed: string[]): void { if (Object.keys(v).some((k) => !allowed.includes(k))) throw new Error("Unknown handoff request field"); }
export function validateMoveRequest(v: unknown, start = false): asserts v is MoveToCloudRequest & HandoffPreflightRequest {
  if (!object(v)) throw new Error("Invalid handoff request");
  keys(v, ["terminalId", "cwd", "provider", "untrackedAllow", "binaryAllow", "outboxSlug", ...(start ? ["goal", "summary", "nextStep", "pushRemote", "environmentId", "projectRef", "useLocalBundle"] : [])]);
  validateCloudTerminalId(v.terminalId);
  if (!boundedText(v.cwd) || !path.isAbsolute(v.cwd) || !isCloudVendor(v.provider as string)) throw new Error("Invalid handoff target");
  for (const key of ["untrackedAllow", "binaryAllow"]) if (v[key] !== undefined) validateList(v[key]);
  if (v.outboxSlug !== undefined && (typeof v.outboxSlug !== "string" || !isValidOutboxSlug(v.outboxSlug))) throw new Error("Invalid outbox slug");
  if (start) {
    if (!boundedText(v.goal, 100_000) || !v.goal.trim() || !boundedText(v.summary, 100_000)) throw new Error("A goal and summary are required");
    for (const key of ["nextStep", "environmentId", "projectRef"]) if (v[key] !== undefined && !boundedText(v[key], key === "nextStep" ? 100_000 : 4096)) throw new Error(`Invalid ${key}`);
    for (const key of ["pushRemote", "useLocalBundle"]) if (v[key] !== undefined && typeof v[key] !== "boolean") throw new Error(`Invalid ${key}`);
  }
}
export function validateBringRequest(v: unknown, execute = false): asserts v is BringToMacRequest {
  if (!object(v)) throw new Error("Invalid Bring to Mac request");
  keys(v, ["terminalId", "cwd", "remoteBranch", "commitOid", ...(execute ? ["mode", "worktreeName", "importOutboxSlugs", "overwriteExistingArtifacts"] : [])]);
  validateCloudTerminalId(v.terminalId);
  if (!boundedText(v.cwd) || !path.isAbsolute(v.cwd)) throw new Error("Invalid local folder");
  if (v.commitOid !== undefined && (typeof v.commitOid !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(v.commitOid))) throw new Error("Use a full pinned commit OID");
  if (v.remoteBranch !== undefined && (!boundedText(v.remoteBranch, 255) || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(v.remoteBranch) || v.remoteBranch.includes("..") || v.remoteBranch.endsWith("/"))) throw new Error("Invalid remote branch");
  if (!v.commitOid && !v.remoteBranch) throw new Error("Select a commit OID or remote branch");
  if (execute) {
    if (!["isolated_worktree", "artifacts_only", "keep_branch"].includes(v.mode as string)) throw new Error("Invalid Bring to Mac mode");
    if (v.worktreeName !== undefined && (typeof v.worktreeName !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(v.worktreeName))) throw new Error("Invalid worktree name");
    for (const key of ["importOutboxSlugs", "overwriteExistingArtifacts"]) if (v[key] !== undefined) validateList(v[key], true);
    if ((v.overwriteExistingArtifacts as string[] | undefined)?.some((s) => !(v.importOutboxSlugs as string[] | undefined)?.includes(s))) throw new Error("Overwrite approval must refer to a selected outbox slug");
  }
}
export function validateListRemoteBranchesRequest(v: unknown): asserts v is ListRemoteBranchesRequest {
  if (!object(v)) throw new Error("Invalid remote branches request");
  keys(v, ["terminalId", "cwd"]);
  validateCloudTerminalId(v.terminalId);
  if (!boundedText(v.cwd) || !path.isAbsolute(v.cwd)) throw new Error("Invalid local folder");
}
export function validateHandoffId(value: unknown): asserts value is string { if (typeof value !== "string" || !isValidHandoffId(value)) throw new Error("Invalid handoff ID"); }
export interface HandoffServiceOptions {
  journalFile: string;
  worktreeRoot: string;
  getExecution: (terminalId: string) => ExecutionTargetV1 | null;
  quiesce: (request: MoveToCloudRequest) => Promise<void>;
  policy?: Partial<SnapshotPolicy>;
  /** Only install a launcher that can verify an actual destination session. */
  launchDestination?: (request: MoveToCloudRequest, record: HandoffRecordV1, context: { key: string; epoch: number }) => Promise<{ targetTerminalId: string; verified: boolean }>;
}
function blocker(error: unknown): HandoffBlocker { return error instanceof HandoffRefusal ? error.blocker : { code: "outbox_invalid", message: "Handoff operation failed. Inspect the repository locally for details." }; }
function safeRemote(repo: string): void {
  let remote: string;
  try { remote = gitText(repo, ["remote", "get-url", "origin"]); } catch { throw new HandoffRefusal("no_remote", "No origin remote is configured"); }
  // Do not allow Git remote-helper commands or credentials embedded in URLs.
  if (/^[a-z]+::/i.test(remote) || remote.startsWith("-") || /[\x00-\x20]/.test(remote)) throw new HandoffRefusal("no_remote", "The origin remote format is not supported");
  if (remote.includes("://")) {
    const url = new URL(remote); if (!["https:", "ssh:"].includes(url.protocol) || url.password || (url.protocol === "https:" && url.username)) throw new HandoffRefusal("no_remote", "Use an HTTPS or SSH origin without embedded credentials");
  } else if (!path.isAbsolute(remote) && !/^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[A-Za-z0-9_./-]+$/.test(remote)) throw new HandoffRefusal("no_remote", "The origin remote format is not supported");
}

function verifyCheckoutTree(repo: string, commitOid: string): void {
  const entries = treeEntries(repo, commitOid);
  for (const e of entries) { safeRelative(e.path); if (!["100644", "100755"].includes(e.mode)) throw new HandoffRefusal("symlink_unsupported", "Special files cannot be checked out automatically", e.path); }
  if (entries.length) {
    const attrs = git(repo, ["check-attr", `--source=${commitOid}`, "--all", "-z", "--stdin"], entries.map((e) => e.path).join("\0") + "\0").toString().split("\0");
    for (let i = 0; i + 2 < attrs.length; i += 3) if (attrs[i + 1] === "filter" && !["unset", "unspecified"].includes(attrs[i + 2])) throw new HandoffRefusal("clean_filter_active", "Snapshot checkout contains an active Git filter", attrs[i]);
  }
}

export class HandoffService {
  readonly machine: HandoffMachine;
  private readonly pending = new Map<string, { hash: string; run: Promise<MoveToCloudResult> }>();
  constructor(private readonly options: HandoffServiceOptions) { this.machine = new HandoffMachine(options.journalFile); }
  close(): void { this.machine.close(); }
  sourceFrozen(terminalId: string): boolean { return this.machine.list().some((r) => r.direction === "local_to_cloud" && r.sourceTerminalId === terminalId && (r.status === "active" || r.status === "committed")); }
  onChange(listener: (record: HandoffRecordV1) => void) { return this.machine.onChange(listener); }
  listHandoffs(): HandoffRecordV1[] { return this.machine.list(); }
  getHandoff(id: string): HandoffRecordV1 | null { validateHandoffId(id); return this.machine.get(id); }
  preflightMoveToCloud(request: HandoffPreflightRequest): HandoffPreflightReport { validateMoveRequest(request); return preflightSnapshot(request, this.options.policy); }
  startMoveToCloud(request: MoveToCloudRequest): Promise<MoveToCloudResult> {
    validateMoveRequest(request, true);
    const key = `${fs.realpathSync(request.cwd)}:${request.terminalId}`;
    const hash = sha256(JSON.stringify(request));
    const pending = this.pending.get(key);
    if (pending) return pending.hash === hash ? pending.run : Promise.resolve({ ok: false, error: "A different handoff request is already in progress for this source" });
    const run = this.move(request).finally(() => { if (this.pending.get(key)?.run === run) this.pending.delete(key); });
    this.pending.set(key, { hash, run }); return run;
  }
  private async move(request: MoveToCloudRequest): Promise<MoveToCloudResult> {
    const requestHash = sha256(JSON.stringify(request));
    const existing = this.machine.list().find((r) => r.direction === "local_to_cloud" && r.cwd === request.cwd && r.status === "active");
    if (existing) {
      const context = this.machine.receipt(existing.handoffId, "context") as { requestHash: string } | undefined;
      if (existing.sourceTerminalId !== request.terminalId || context?.requestHash !== requestHash) return { ok: false, record: existing, error: "An active handoff already owns this source. Resume or roll it back before starting another." };
      if (["launching", "verified", "committed"].includes(existing.stage)) return { ok: false, record: existing, error: "Destination launch needs reconciliation. It will not be retried automatically." };
      if (existing.stage === "pushed") return { ok: true, record: existing };
    }
    const handoffId = existing?.handoffId ?? randomUUID(); const now = existing?.createdAt ?? Date.now();
    const capsule: HandoffCapsuleV1 = { schema: "feynest/handoff-capsule/v1", handoffId, sourceTerminalId: request.terminalId, provider: request.provider, goal: request.goal, summary: request.summary, ...(request.nextStep ? { nextStep: request.nextStep } : {}), createdAt: now };
    const report = preflightSnapshot(request, this.options.policy, capsule);
    if (!report.ok) return { ok: false, blockers: report.blockers, error: "Handoff preflight is blocked" };
    let record = existing ? this.machine.claim(handoffId) : this.machine.create({ schema: "feynest/handoff/v1", handoffId, direction: "local_to_cloud", sourceTerminalId: request.terminalId, provider: request.provider, cwd: request.cwd, stage: "preflight", status: "active", ownershipEpoch: 1, owner: "source", headOid: report.headOid ?? undefined, createdAt: now, updatedAt: now }, { requestHash });
    const epoch = record.ownershipEpoch;
    try {
      if (record.stage === "preflight") record = this.machine.advance(handoffId, epoch, "preflight", { headOid: report.headOid });
      if (record.stage === "quiescing") {
        await this.options.quiesce(request); this.machine.assertEpoch(handoffId, epoch);
        // Re-scan after quiescence. The first preflight is not a promise about future bytes.
        const result = snapshot({ repo: request.cwd, handoffId, capsule, untrackedAllow: request.untrackedAllow, binaryAllow: request.binaryAllow, outboxSlug: request.outboxSlug, policy: this.options.policy });
        this.machine.patch(handoffId, epoch, { wipRef: result.ref, stagedCommitOid: result.stagedCommit, snapshotCommitOid: result.commit, outboxSlugs: result.manifest ? [result.manifest.slug] : [] });
        record = this.machine.advance(handoffId, epoch, "quiescing", { snapshotCommitOid: result.commit });
      }
      if (record.stage === "snapshotted") {
        if (!record.snapshotCommitOid || !record.wipRef) throw new Error("Snapshot evidence is missing");
        if (request.pushRemote) {
          safeRemote(request.cwd); const remoteBranch = remoteWipBranchForHandoff(handoffId); const target = `refs/heads/${remoteBranch}`;
          const readRemote = () => gitText(request.cwd, ["ls-remote", "--refs", "origin", target]).split(/\s/)[0];
          const current = readRemote();
          if (current && current !== record.snapshotCommitOid) throw new HandoffRefusal("stale_epoch", "The remote handoff branch contains different work");
          if (!current) {
            try { git(request.cwd, ["push", `--force-with-lease=${target}:`, "origin", `${record.snapshotCommitOid}:${target}`]); }
            catch { if (readRemote() !== record.snapshotCommitOid) throw new HandoffRefusal("no_remote", "Push failed or could not be verified. Source ownership is retained."); }
          }
          if (readRemote() !== record.snapshotCommitOid) throw new HandoffRefusal("no_remote", "Remote push verification failed");
          this.machine.patch(handoffId, epoch, { remoteBranch });
        }
        record = this.machine.advance(handoffId, epoch, "snapshotted", { remoteBranch: this.machine.get(handoffId)?.remoteBranch ?? null });
      }
      // Preparation alone is not a verified destination. Never fabricate launch evidence.
      if (this.options.launchDestination && record.stage === "pushed") {
        record = this.machine.advance(handoffId, epoch, "pushed");
        const destination = await this.options.launchDestination(request, record, { key: `${handoffId}:launching`, epoch });
        if (!destination.verified) throw new Error("Destination launch is not verified");
        validateCloudTerminalId(destination.targetTerminalId);
        this.machine.patch(handoffId, epoch, { targetTerminalId: destination.targetTerminalId });
        this.machine.advance(handoffId, epoch, "launching", { targetTerminalId: destination.targetTerminalId });
        this.machine.advance(handoffId, epoch, "verified");
        record = this.machine.advance(handoffId, epoch, "committed");
      }
      return { ok: true, record };
    } catch (error) {
      const current = this.machine.assertEpoch(handoffId, epoch);
      if (["launching", "verified", "committed"].includes(current.stage)) {
        record = this.machine.patch(handoffId, epoch, { error: "Destination outcome is unknown. Check the vendor before resuming either side." });
        return { ok: false, record, error: record.error };
      }
      const issue = blocker(error); this.machine.patch(handoffId, epoch, { blockers: [issue], error: issue.message }); record = this.machine.rollback(handoffId, epoch);
      return { ok: false, record, blockers: [issue], error: issue.message };
    }
  }
  bindDestination(terminalId: string, request: CloudLaunchRequest, alreadyRegistered = false): string | null {
    const candidates = this.machine.list().filter((r) => r.direction === "local_to_cloud" && (r.status === "active" || r.status === "committed") && r.cwd === request.cwd && r.provider === request.provider);
    const record = candidates.find((r) => r.targetTerminalId === terminalId) ?? candidates.find((r) => {
      if (!["pushed", "launching", "verified", "committed"].includes(r.stage) || !r.snapshotCommitOid || !request.prompt) return false;
      if (r.remoteBranch) return request.prompt.includes(r.remoteBranch) && request.prompt.includes(r.snapshotCommitOid);
      const capsule = JSON.parse(git(r.cwd, ["show", `${r.snapshotCommitOid}:.feynest/handoff/${r.handoffId}.capsule.json`]).toString()) as HandoffCapsuleV1;
      return request.prompt.includes(capsule.goal.trim()) && request.prompt.includes(capsule.summary.trim());
    });
    if (!record) return null;
    if (!record.targetTerminalId && alreadyRegistered) throw new Error("A handoff destination must be a fresh cloud terminal");
    if (record.targetTerminalId && record.targetTerminalId !== terminalId) throw new Error("A destination is already bound to this handoff");
    if (record.stage === "pushed") {
      this.machine.patch(record.handoffId, record.ownershipEpoch, { targetTerminalId: terminalId });
      this.machine.advance(record.handoffId, record.ownershipEpoch, "pushed", { targetTerminalId: terminalId });
    }
    return record.handoffId;
  }
  destinationRegistrationFailed(handoffId: string): void {
    const record = this.machine.get(handoffId);
    if (record?.stage === "launching" && record.status === "active") this.machine.rollback(handoffId, record.ownershipEpoch, true);
  }
  observeDestination(terminalId: string, execution: ExecutionTargetV1): void {
    const record = this.machine.list().find((r) => r.targetTerminalId === terminalId && r.direction === "local_to_cloud" && r.status === "active" && r.stage === "launching");
    if (!record || execution.location.kind !== "vendor_cloud" || execution.location.provider !== record.provider || !execution.location.cloudSessionId || execution.observation.remoteState === "failed") return;
    // This acknowledges session creation, not remote turn completion or cancellation.
    const epoch = record.ownershipEpoch;
    this.machine.advance(record.handoffId, epoch, "launching", { targetTerminalId: terminalId, sessionId: execution.location.cloudSessionId });
    this.machine.advance(record.handoffId, epoch, "verified");
    this.machine.advance(record.handoffId, epoch, "committed");
  }
  bundleCheckout(terminalId: string, originalCwd: string): string {
    const record = this.machine.list().find((r) => r.targetTerminalId === terminalId && r.direction === "local_to_cloud" && r.status === "active");
    if (!record?.snapshotCommitOid) return originalCwd;
    verifyCheckoutTree(originalCwd, record.snapshotCommitOid);
    const root = this.options.worktreeRoot; fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    if (fs.lstatSync(root).isSymbolicLink()) throw new Error("Bundle root must not be a symbolic link");
    const destination = path.join(root, `bundle-${record.handoffId}`);
    if (fs.existsSync(destination)) {
      if (fs.lstatSync(destination).isSymbolicLink() || gitText(destination, ["rev-parse", "HEAD"]) !== record.snapshotCommitOid || git(destination, ["status", "--porcelain", "--untracked-files=all"]).length) throw new Error("Prepared bundle checkout changed. It will not be uploaded.");
      return destination;
    }
    const staging = fs.mkdtempSync(path.join(root, ".feynest-bundle-"));
    try {
      git(staging, ["init", "-q"]);
      // Fetch only the pinned graph into a separate object database. A linked worktree
      // could expose unrelated branches if the vendor bundles every local ref.
      git(staging, ["-c", "protocol.file.allow=always", "fetch", "--no-tags", "--no-write-fetch-head", originalCwd, `${record.snapshotCommitOid}:refs/heads/feynest-bundle`]);
      git(staging, ["checkout", "-q", "feynest-bundle"]);
      const remotes = gitText(originalCwd, ["remote"]);
      if (remotes.split("\n").includes("origin")) { safeRemote(originalCwd); git(staging, ["remote", "add", "origin", gitText(originalCwd, ["remote", "get-url", "origin"])]); }
      if (gitText(staging, ["rev-parse", "HEAD"]) !== record.snapshotCommitOid) throw new Error("Bundle commit verification failed");
      fs.renameSync(staging, destination); return destination;
    } finally { fs.rmSync(staging, { recursive: true, force: true }); }
  }
  rollbackHandoff(id: string): { ok: boolean; record?: HandoffRecordV1; error?: string } {
    validateHandoffId(id); const record = this.machine.get(id); if (!record) return { ok: false, error: "Unknown handoff" };
    try { return { ok: true, record: this.machine.rollback(id, record.ownershipEpoch) }; }
    catch { return { ok: false, record, error: "This handoff cannot be rolled back without confirmed destination cancellation" }; }
  }
  private provider(terminalId: string) {
    const execution = this.options.getExecution(terminalId); if (execution?.location.kind === "vendor_cloud") return execution.location.provider;
    const record = this.machine.list().find((r) => r.targetTerminalId === terminalId || r.sourceTerminalId === terminalId);
    if (!record) throw new Error("No vendor execution is registered for this terminal"); return record.provider;
  }
  private resolveBring(request: BringToMacPreflightRequest): string {
    if (request.remoteBranch) {
      safeRemote(request.cwd); git(request.cwd, ["check-ref-format", "--branch", request.remoteBranch]);
      const ref = `refs/feynest/bring/${randomUUID()}`;
      git(request.cwd, ["fetch", "--no-tags", "--no-write-fetch-head", "origin", `refs/heads/${request.remoteBranch}:${ref}`]);
      const resolved = gitText(request.cwd, ["rev-parse", "--verify", `${ref}^{commit}`]);
      if (request.commitOid && request.commitOid !== resolved) throw new HandoffRefusal("stale_epoch", "Remote branch changed. Review the new pinned commit before continuing.");
      return pinCommit(request.cwd, resolved);
    }
    return pinCommit(request.cwd, request.commitOid!);
  }
  /** Brings in the pushed commits this checkout doesn't have, without moving any ref. */
  private fetchMissingTips(cwd: string, tips: ReadonlyArray<{ name: string; commitOid: string }>, order: (name: string) => number): void {
    const missing = tips.filter(({ commitOid }) => {
      try { git(cwd, ["cat-file", "-e", `${commitOid}^{commit}`]); return false; } catch { return true; }
    }).sort((a, b) => order(a.name) - order(b.name)).slice(0, 20);
    if (missing.length === 0) return;
    try {
      git(cwd, ["fetch", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", "origin", ...new Set(missing.map((b) => b.commitOid))]);
    } catch (error) {
      // The list still works; it only can't tell which branch has the Cloud's work.
      console.warn("[handoff] could not fetch pushed branches:", error instanceof Error ? error.message : error);
    }
  }
  listRemoteBranches(request: ListRemoteBranchesRequest): ListRemoteBranchesResult {
    validateListRemoteBranchesRequest(request);
    let remoteUrl: string | null = null;
    try {
      safeRemote(request.cwd);
      remoteUrl = gitText(request.cwd, ["remote", "get-url", "origin"]);
    } catch (error) {
      return {
        ok: false,
        defaultBranch: null,
        remoteUrl: null,
        branches: [],
        error: blocker(error).message,
      };
    }

    let defaultBranch: string | null = null;
    try {
      const sym = gitText(request.cwd, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
      if (sym.startsWith("origin/")) defaultBranch = sym.slice("origin/".length);
    } catch {
      // origin/HEAD may not be set locally; infer from ls-remote below.
    }

    let rawHeads = "";
    try {
      rawHeads = gitText(request.cwd, ["ls-remote", "--heads", "origin"]);
    } catch {
      return {
        ok: false,
        defaultBranch,
        remoteUrl,
        branches: [],
        error: "Could not reach origin to list pushed branches. Check your connection or enter a branch name manually.",
      };
    }

    const metaByOid = new Map<string, { subject?: string; committedAt?: number | null }>();
    try {
      const refLines = gitText(request.cwd, [
        "for-each-ref",
        "--format=%(objectname)\t%(committerdate:unix)\t%(subject)",
        "refs/remotes/origin/",
      ]);
      for (const line of refLines.split("\n")) {
        if (!line.trim()) continue;
        const [oid, unix, ...rest] = line.split("\t");
        if (!oid) continue;
        const ts = Number(unix);
        metaByOid.set(oid, {
          committedAt: Number.isFinite(ts) && ts > 0 ? ts * 1000 : null,
          subject: rest.join("\t").trim() || undefined,
        });
      }
    } catch {
      // Optional metadata enrichment; safe to omit.
    }

    let headOid: string | null = null;
    try {
      headOid = gitText(request.cwd, ["rev-parse", "HEAD"]);
    } catch {
      headOid = null;
    }

    const parsed: Array<{ name: string; commitOid: string }> = [];
    for (const line of rawHeads.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const [commitOid, ref] = trimmed.split(/\s+/);
      if (!commitOid || !ref?.startsWith("refs/heads/")) continue;
      const name = ref.slice("refs/heads/".length);
      if (!name) continue;
      parsed.push({ name, commitOid });
    }

    if (!defaultBranch) {
      if (parsed.some((b) => b.name === "main")) defaultBranch = "main";
      else if (parsed.some((b) => b.name === "master")) defaultBranch = "master";
    }

    const execution = this.options.getExecution(request.terminalId);
    const provider = execution?.location.kind === "vendor_cloud" ? execution.location.provider : null;
    const handoffBranch = execution?.location.kind === "vendor_cloud" ? execution.location.handoffBranch ?? null : null;

    const classify = (name: string): RemoteBranchKind => {
      if (name.startsWith("feynest/wip/")) return "handoff";
      if (/^claude[/\-]/i.test(name)) return "claude";
      if (/^codex[/\-]/i.test(name)) return "codex";
      return "other";
    };

    // The commit this chat left with. Whatever contains it and goes further is the Cloud's work.
    const sentOid = this.machine
      .list()
      .filter((r) => r.direction === "local_to_cloud" && r.targetTerminalId === request.terminalId && r.snapshotCommitOid)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0]?.snapshotCommitOid ?? null;
    if (sentOid) this.fetchMissingTips(request.cwd, parsed.filter((b) => b.name !== defaultBranch), (name) => {
      const kind = classify(name);
      return name === handoffBranch || kind === provider ? 0 : kind === "handoff" ? 2 : 1;
    });
    const continuesSent = (oid: string): boolean => {
      if (!sentOid || oid === sentOid) return false;
      try {
        git(request.cwd, ["merge-base", "--is-ancestor", sentOid, oid]);
        return true;
      } catch {
        return false;
      }
    };

    const candidates: RemoteBranchCandidate[] = parsed.map(({ name, commitOid }) => {
      let meta = metaByOid.get(commitOid);
      if (!meta) {
        try {
          const info = gitText(request.cwd, ["show", "-s", "--format=%ct\t%s", commitOid]);
          const [unix, ...rest] = info.split("\t");
          const ts = Number(unix);
          meta = {
            committedAt: Number.isFinite(ts) && ts > 0 ? ts * 1000 : null,
            subject: rest.join("\t").trim() || undefined,
          };
        } catch {
          meta = {};
        }
      }
      let aheadCount: number | undefined;
      if (headOid && meta.subject !== undefined) {
        try {
          const count = Number(gitText(request.cwd, ["rev-list", "--count", `${headOid}..${commitOid}`]));
          if (Number.isFinite(count)) aheadCount = count;
        } catch {
          aheadCount = undefined;
        }
      }
      return {
        name,
        commitOid,
        kind: classify(name),
        ...(meta.subject ? { subject: meta.subject } : {}),
        ...(meta.committedAt !== undefined ? { committedAt: meta.committedAt } : {}),
        ...(aheadCount !== undefined ? { aheadCount } : {}),
        isDefault: defaultBranch !== null && name === defaultBranch,
        ...(continuesSent(commitOid) ? { continuesHandoff: true } : {}),
        ...(sentOid === commitOid ? { sentCopy: true } : {}),
      };
    });

    const rank = (b: RemoteBranchCandidate): number => {
      if (b.isDefault) return 5;
      if (b.continuesHandoff) return -1;
      if (handoffBranch && b.name === handoffBranch) return 0;
      if (b.kind === "handoff") return 1;
      if (provider && b.kind === provider) return 2;
      if (b.kind === "claude" || b.kind === "codex") return 3;
      return 4;
    };

    candidates.sort((a, b) => {
      const dr = rank(a) - rank(b);
      if (dr !== 0) return dr;
      const dt = (b.committedAt ?? 0) - (a.committedAt ?? 0);
      if (dt !== 0) return dt;
      return a.name.localeCompare(b.name);
    });

    return {
      ok: true,
      defaultBranch,
      remoteUrl,
      branches: candidates.slice(0, 20),
    };
  }
  preflightBringToMac(request: BringToMacPreflightRequest): BringToMacPreflightReport {
    validateBringRequest(request); const provider = this.provider(request.terminalId);
    const report: BringToMacPreflightReport = { ok: false, terminalId: request.terminalId, provider, cwd: request.cwd, remoteBranch: request.remoteBranch, aheadCount: 0, behindCount: 0, lastPushedAt: null, canCancelRemoteTurn: getVendorCloudProfile(provider).ops.cancelTurn.support === "proven", outbox: [], blockers: [], warnings: [] };
    if (provider === "claude") report.warnings.push({ code: "claude_quota_turn", message: "Claude teleport runs a paid plan turn. This Git-only import does not invoke teleport or restore the conversation." });
    if (!report.canCancelRemoteTurn) report.warnings.push({ code: "remote_cancel_unproven", message: "Remote cancellation is unproven. Stop the turn at the vendor and verify it before continuing locally." });
    try {
      report.commitOid = this.resolveBring(request);
      const counts = gitText(request.cwd, ["rev-list", "--left-right", "--count", `HEAD...${report.commitOid}`]).split(/\s+/).map(Number);
      report.behindCount = counts[0]; report.aheadCount = counts[1]; report.outbox = inspectOutboxes(request.cwd, report.commitOid, { ...DEFAULT_POLICY, ...this.options.policy });
      // Git commit time is not push time. No authoritative push timestamp is available.
      report.ok = true;
    } catch (error) { report.blockers = [blocker(error)]; }
    return report;
  }
  async executeBringToMac(request: BringToMacRequest): Promise<BringToMacResult> {
    validateBringRequest(request, true);
    const report = this.preflightBringToMac({ terminalId: request.terminalId, cwd: request.cwd, remoteBranch: request.remoteBranch, commitOid: request.commitOid });
    if (!report.ok || !report.commitOid) return { ok: false, importedArtifacts: [], error: report.blockers[0]?.message ?? "Bring to Mac preflight failed" };
    const selected = request.importOutboxSlugs ?? []; const commitOid = report.commitOid;
    for (const slug of selected) {
      const candidate = report.outbox.find((box) => box.slug === slug);
      if (!candidate) return { ok: false, importedArtifacts: [], error: "Selected outbox is not in the pinned commit" };
      if (candidate.existsLocally && !request.overwriteExistingArtifacts?.includes(slug)) return { ok: false, importedArtifacts: [], error: "Artifact overwrite requires explicit approval" };
    }
    const handoffId = randomUUID(); const now = Date.now();
    let record = this.machine.create({ schema: "feynest/handoff/v1", handoffId, direction: "cloud_to_local", sourceTerminalId: request.terminalId, provider: report.provider, cwd: request.cwd, stage: "preflight", status: "active", ownershipEpoch: 1, owner: "source", snapshotCommitOid: commitOid, remoteBranch: request.remoteBranch, createdAt: now, updatedAt: now });
    const epoch = record.ownershipEpoch; const result: BringToMacResult = { ok: false, handoffId, importedArtifacts: [], warning: "Remote work is not cancelled. Local work is isolated; no merge into the current branch is performed." };
    try {
      record = this.machine.advance(handoffId, epoch, "preflight");
      this.machine.advance(handoffId, epoch, "quiescing", { remoteCancellation: "unproven", mode: request.mode });
      const branch = `feynest/return/${request.worktreeName ?? handoffId}`;
      if (request.mode === "isolated_worktree") {
        verifyCheckoutTree(request.cwd, commitOid);
        fs.mkdirSync(this.options.worktreeRoot, { recursive: true, mode: 0o700 });
        const target = path.join(this.options.worktreeRoot, request.worktreeName ?? handoffId);
        if (fs.existsSync(target)) throw new Error("Worktree already exists");
        git(request.cwd, ["worktree", "add", "-b", branch, target, commitOid]); result.worktreePath = target; result.branch = branch;
      } else if (request.mode === "keep_branch") {
        git(request.cwd, ["update-ref", `refs/heads/${branch}`, commitOid, "0".repeat(commitOid.length)]); result.branch = branch;
      }
      for (const slug of selected) result.importedArtifacts.push(importOutbox(request.cwd, commitOid, slug, { overwriteExistingArtifacts: request.overwriteExistingArtifacts, policy: { ...DEFAULT_POLICY, ...this.options.policy }, cleanupSourceWorktree: result.worktreePath }));
      // This is an import, not proof that the remote worker stopped or ownership moved.
      this.machine.patch(handoffId, epoch, { outboxSlugs: selected }); this.machine.advance(handoffId, epoch, "snapshotted", { importedArtifacts: result.importedArtifacts });
      result.ok = true; return result;
    } catch (error) {
      const issue = blocker(error); this.machine.block(handoffId, epoch, [issue], issue.message);
      return { ...result, error: issue.message };
    }
  }
}

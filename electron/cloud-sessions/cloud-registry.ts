import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createInitialCloudExecution, isAllowedVendorCloudUrl, isCloudVendor, type CloudLaunchRequest, type ExecutionTargetV1, type ObservationV1, type AgentLifeV1 } from "../../shared/execution-target";

export interface CloudExecutionPatch {
  cloudSessionId?: string;
  cloudUrl?: string;
  handoffBranch?: string;
  observation?: Partial<ObservationV1>;
  lifeV1?: AgentLifeV1;
}
export function validateCloudTerminalId(id: unknown): asserts id is string {
  if (typeof id !== "string" || !/^[A-Za-z0-9.:_-]{1,200}$/.test(id)) throw new Error("Invalid cloud terminal ID");
}
function text(value: unknown, max = 4096): value is string { return typeof value === "string" && value.length > 0 && value.length <= max && !value.includes("\0"); }
export function validateCloudLaunchRequest(value: unknown): asserts value is CloudLaunchRequest {
  const r = value as CloudLaunchRequest;
  if (!r || typeof r !== "object" || !isCloudVendor(r.provider) || !text(r.cwd) || !path.isAbsolute(r.cwd)) throw new Error("Invalid cloud launch request");
  const keys = new Set(["provider", "cwd", "workdeskId", "folderId", "environmentId", "projectRef", "prompt", "model", "effort", "mode", "useLocalBundle"]);
  if (Object.keys(r).some((key) => !keys.has(key))) throw new Error("Unknown cloud launch field");
  for (const key of ["workdeskId", "folderId", "environmentId", "projectRef", "model", "effort", "mode"] as const) if (r[key] !== undefined && !text(r[key], 512)) throw new Error(`Invalid ${key}`);
  if (r.prompt !== undefined && (typeof r.prompt !== "string" || r.prompt.length > 100_000 || r.prompt.includes("\0"))) throw new Error("Invalid cloud prompt");
  if (r.useLocalBundle !== undefined && typeof r.useLocalBundle !== "boolean") throw new Error("Invalid bundle option");
}
export function validateVendorUrl(value: unknown): asserts value is string {
  if (!text(value, 8192) || !isAllowedVendorCloudUrl(value)) throw new Error("Unsafe vendor cloud URL");
  const url = new URL(value);
  if (url.username || url.password || (url.port && url.port !== "443")) throw new Error("Unsafe vendor cloud URL");
}
export function validateCloudPatch(value: unknown): asserts value is CloudExecutionPatch {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid cloud patch");
  const p = value as CloudExecutionPatch;
  if (Object.keys(p).some((key) => !["cloudSessionId", "cloudUrl", "handoffBranch", "observation", "lifeV1"].includes(key))) throw new Error("Unknown cloud patch field");
  for (const key of ["cloudSessionId", "handoffBranch"] as const) if (p[key] !== undefined && !text(p[key])) throw new Error(`Invalid ${key}`);
  if (p.cloudUrl !== undefined) validateVendorUrl(p.cloudUrl);
  if (p.lifeV1 !== undefined && !["live", "moving", "closed", "starting", "unknown"].includes(p.lifeV1)) throw new Error("Invalid cloud life");
  if (p.observation !== undefined) {
    const o = p.observation;
    if (!o || typeof o !== "object" || Array.isArray(o) || Object.keys(o).some((key) => !["attachment", "observerHostId", "lastConfirmedAt", "certainty", "remoteState", "reason"].includes(key))) throw new Error("Invalid cloud observation");
    const enums = { attachment: ["attached", "detached", "reattaching", "unknown"], certainty: ["authoritative", "last_known", "unknown"], remoteState: ["starting", "working", "waiting_human", "idle", "finished", "failed", "unknown"] };
    for (const key of Object.keys(enums) as Array<keyof typeof enums>) if (o[key] !== undefined && !enums[key].includes(o[key]!)) throw new Error(`Invalid observation ${key}`);
    if (o.lastConfirmedAt !== undefined && o.lastConfirmedAt !== null && (typeof o.lastConfirmedAt !== "number" || !Number.isFinite(o.lastConfirmedAt) || o.lastConfirmedAt < 0)) throw new Error("Invalid observation time");
    if (o.observerHostId !== undefined && o.observerHostId !== null && !text(o.observerHostId)) throw new Error("Invalid observer host");
    if (o.reason !== undefined && !text(o.reason, 16_384)) throw new Error("Invalid observation reason");
  }
}

type Entry = { execution: ExecutionTargetV1; request: CloudLaunchRequest; createAttempted?: boolean };
/** Synchronous atomic writes make the thread ID durable before notifying React. */
export class CloudRegistry {
  private entries = new Map<string, Entry>();
  private listeners = new Set<(terminalId: string, execution: ExecutionTargetV1 | null) => void>();
  constructor(private readonly file: string) {
    try {
      const data = JSON.parse(fs.readFileSync(file, "utf8"));
      if (data.version !== 1 || !Array.isArray(data.entries)) throw new Error("Unsupported cloud registry format");
      for (const [id, entry] of data.entries as Array<[string, Entry]>) {
        validateCloudTerminalId(id); validateCloudLaunchRequest(entry.request);
        const e = entry.execution;
        if (e?.schema !== "feynest/execution/v1" || e.location?.kind !== "vendor_cloud" || e.location.provider !== entry.request.provider || !text(e.logicalSessionId) || !text(e.executionId) || !e.ownership || !Number.isSafeInteger(e.ownership.epoch) || e.ownership.epoch < 1) throw new Error("Invalid persisted execution");
        validateCloudPatch({ ...("cloudUrl" in e.location ? { cloudUrl: e.location.cloudUrl } : {}), cloudSessionId: e.location.cloudSessionId, observation: e.observation, lifeV1: e.lifeV1 });
        // A process restart cannot prove that remote work is still attached.
        e.observation = { ...e.observation, attachment: "detached", certainty: "last_known" };
        this.entries.set(id, entry);
      }
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  onChange(listener: (terminalId: string, execution: ExecutionTargetV1 | null) => void) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  get(id: string): ExecutionTargetV1 | null { return structuredClone(this.entries.get(id)?.execution ?? null); }
  getLaunchRequest(id: string): CloudLaunchRequest | null { return structuredClone(this.entries.get(id)?.request ?? null); }
  list(): Record<string, ExecutionTargetV1> { return Object.fromEntries([...this.entries].map(([id, entry]) => [id, structuredClone(entry.execution)])); }
  register(id: string, request: CloudLaunchRequest): ExecutionTargetV1 {
    validateCloudTerminalId(id); validateCloudLaunchRequest(request);
    const existing = this.entries.get(id);
    if (existing) {
      if (existing.request.provider !== request.provider || existing.request.cwd !== request.cwd) throw new Error("Cloud terminal already registered with a different target");
      return structuredClone(existing.execution);
    }
    const execution = createInitialCloudExecution(id, request);
    // Prompts can contain private data and are not retained on disk.
    this.mutate(id, { execution, request: structuredClone(request) });
    return structuredClone(execution);
  }
  update(id: string, patch: CloudExecutionPatch): ExecutionTargetV1 | null {
    validateCloudTerminalId(id); validateCloudPatch(patch);
    const entry = this.entries.get(id);
    if (!entry) return null;
    const next = structuredClone(entry);
    if (next.execution.location.kind !== "vendor_cloud") throw new Error("Execution is not vendor cloud");
    for (const key of ["cloudSessionId", "cloudUrl", "handoffBranch"] as const) if (patch[key] !== undefined) next.execution.location[key] = patch[key];
    if (patch.observation) next.execution.observation = { ...next.execution.observation, ...patch.observation };
    if (patch.lifeV1) next.execution.lifeV1 = patch.lifeV1;
    this.mutate(id, next);
    return structuredClone(next.execution);
  }
  claimCreate(id: string): void {
    validateCloudTerminalId(id);
    const entry = this.entries.get(id);
    if (!entry) throw new Error("Unknown cloud execution");
    if (entry.createAttempted) throw new Error("Cloud create was already attempted. Check the vendor and explicitly create a new terminal if needed.");
    this.mutate(id, { ...structuredClone(entry), createAttempted: true });
  }
  bindAccount(id: string, accountRef: string): void {
    validateCloudTerminalId(id);
    if (!text(accountRef, 200)) throw new Error("Invalid vendor account reference");
    const entry = this.entries.get(id);
    if (!entry || entry.execution.location.kind !== "vendor_cloud") throw new Error("Unknown cloud execution");
    if (entry.execution.location.providerAccountRef && entry.execution.location.providerAccountRef !== accountRef) throw new Error("Cloud session belongs to another sign-in");
    if (entry.execution.location.providerAccountRef === accountRef) return;
    const next = structuredClone(entry);
    if (next.execution.location.kind === "vendor_cloud") next.execution.location.providerAccountRef = accountRef;
    this.mutate(id, next);
  }
  remove(id: string): void { validateCloudTerminalId(id); if (this.entries.has(id)) this.mutate(id, null); }
  async openVendorUrl(url: string, openExternal: (url: string) => Promise<unknown>): Promise<void> { validateVendorUrl(url); await openExternal(url); }
  private mutate(id: string, entry: Entry | null): void {
    const next = new Map(this.entries);
    if (entry) next.set(id, entry); else next.delete(id);
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const temp = `${this.file}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temp, JSON.stringify({ version: 1, entries: [...next].map(([key, value]) => [key, { ...value, request: { ...value.request, prompt: undefined } }]) }), { mode: 0o600, flag: "wx" });
      fs.renameSync(temp, this.file);
    } finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
    this.entries = next;
    for (const listener of this.listeners) listener(id, entry ? structuredClone(entry.execution) : null);
  }
}

/**
 * The eval's copy of the compounding-memory contracts
 * (docs/architecture/compounding-memory/execution.md, contracts 1–5), and the
 * adapter a stream implements to be measured.
 *
 * These types are written from the contracts, not imported from the code that
 * implements them, so a stream cannot change what it is judged against by
 * changing its own types. A contract change goes through the manager and then
 * here, in the same commit that updates FROZEN.sha256.
 */

// ---------------------------------------------------------------------------
// Contract 1: notes

export type Scope = "you" | "workdesk" | "folder" | "worktree";
export type Kind = "preference" | "decision" | "howto" | "fact" | "reference" | "event" | "handover" | "procedure";
export type Status = "active" | "pending" | "outdated" | "archived" | "recheck";

/** `task:<taskId>#<tryId>`, `record:<entryId>`, `transcript:<sessionKey>#<startTurn>-<endTurn>`, `check:<taskId>#<lineId>`, `note:<scope>/<name>@<version>`. */
export type EvidenceRef = string;

export const EVIDENCE_REF = /^(task:[^#\s]+#[^#\s]+|record:\S+|transcript:[^#\s]+#\d+-\d+|check:[^#\s]+#\S+|note:(you|workdesk|folder|worktree)\/[a-z0-9-]+@\d+)$/;

/** The procedure body's headings, in order (missing sections allowed). */
export const PROCEDURE_SECTIONS = ["Use when", "Don't use when", "Steps", "Checks", "Stop if", "Needs approval", "Environment"] as const;

export interface AppliesTo {
  branch?: string;
  tools?: Record<string, string>;
}

/** A note as a fixture states it: today's frontmatter plus contract 1's optional fields. */
export interface FixtureNote {
  /** Which audience's place the note lives in (a key of `world.audiences`); `you` notes live everywhere. */
  where: string;
  /** A note in an older or a CLI's own format, written verbatim instead of the fields below. */
  raw?: string;
  scope: Scope;
  name: string;
  kind: Kind;
  description: string;
  body: string;
  status: Status;
  author: string;
  harness?: string | null;
  created: string;
  updated: string;
  tainted?: boolean;
  pendingReason?: "web" | "you-scope" | null;
  supersedes?: string | null;
  replacedBy?: string | null;
  sources?: string[];
  // Contract 1 additions; absent = today's behaviour.
  version?: number;
  strength?: "provisional" | "proven";
  learned_by?: string;
  evidence?: EvidenceRef[];
  applies_to?: AppliesTo;
}

// ---------------------------------------------------------------------------
// Contract 2: ledger

export const LEDGER_TYPES = [
  "proposed", "admitted", "rejected", "edited", "served", "applied", "outcome", "recheck",
  "archived", "restored", "superseded", "forgotten", "auto-enabled", "auto-disabled",
] as const;
export type LedgerType = (typeof LEDGER_TYPES)[number];

export interface LedgerEvent {
  at: string;
  type: LedgerType;
  scope: Scope;
  note: string;
  version: number | null;
  by: string;
  reason?: string;
  episode?: string;
  task?: string;
  evidence?: EvidenceRef[];
  detail?: unknown;
}

// ---------------------------------------------------------------------------
// Contract 3: engine API

export interface Audience {
  workdesk: string;
  folder: string | null;
  worktree: string | null;
}

export interface SearchOptions {
  audience: Audience;
  kinds?: Kind[];
  sources?: ("notes" | "sessions")[];
  limit?: number;
  /** Superseded notes come back only when asked for history (contract 3). */
  history?: boolean;
  /** Notes in `recheck` come back only when asked, flagged (contract 3). */
  includeRecheck?: boolean;
}

export interface SearchHit {
  doc: string;
  source: "note" | "session";
  scope?: Scope;
  kind?: Kind;
  status?: Status;
  score: number;
  why: string[];
}

export type Coverage = "ok" | "degraded" | "off";

export interface SearchResponse {
  hits: SearchHit[];
  abstained: boolean;
  coverage: { notes: Coverage; sessions: Coverage; reason?: string };
}

// ---------------------------------------------------------------------------
// Contract 4: episodes

export interface Episode {
  id: string;
  scope: { workdesk: string; folder: string | null; worktree: string | null };
  task?: { id: string; n: number; try: number; part?: string };
  chat?: { terminal: string; from: string; to: string };
  agents: Array<{ terminal: string; cli: string; name: string }>;
  outcome: "accepted" | "checked" | "dropped" | "unknown";
  corrections: Array<{ at: string; text: string; ref: EvidenceRef }>;
  decisions: Array<{ at: string; text: string; ref: EvidenceRef }>;
  checks: Array<{ line: string; how: "saw" | "says" | "no"; ref: EvidenceRef }>;
  environment: { repo: string | null; branch: string | null; tools: Record<string, string> };
  evidence: EvidenceRef[];
  gaps: string[];
  webTainted: boolean;
  assembled_at: string;
}

// ---------------------------------------------------------------------------
// Contract 5: proposals

export interface Proposal {
  kind: "decision" | "preference" | "fact" | "procedure";
  scope: Scope;
  name: string;
  description: string;
  body: string;
  replaces?: string;
  evidence: EvidenceRef[];
  episode?: string;
  runner: string;
  why: string;
}

export interface AdmissionResult {
  /** admitted = live now; held = waits in Needs you; rejected = never. */
  outcome: "admitted" | "held" | "rejected";
  reason: string;
}

// ---------------------------------------------------------------------------
// Raw sources an episode is assembled from (fixture form, not a contract)

export interface SourceTask {
  id: string;
  n: number;
  title: string;
  tries: Array<{
    try: number;
    terminal: string;
    cli: string;
    name: string;
    started: string;
    ended: string | null;
    state: "accepted" | "checked" | "dropped" | "running" | "handed-off" | "failed";
    checks: Array<{ id: string; line: string; how: "saw" | "says" | "no" }>;
  }>;
}

export interface SourceRecordEntry {
  id: string;
  at: string;
  kind: "user-message" | "agent-message" | "decision" | "approval" | "notice" | "handoff" | "restart" | "web-read";
  actor: string;
  text: string;
  /** Set on text Tacit or another agent injected; absent = the person. */
  injected?: boolean;
  task?: string;
  try?: number;
}

export interface SourceTranscript {
  session: string;
  cli: string;
  terminal: string;
  task?: string;
  try?: number;
  turns: Array<{ n: number; role: "user" | "assistant" | "tool"; text: string; web?: boolean }>;
}

export interface Sources {
  tasks: SourceTask[];
  record: SourceRecordEntry[];
  transcripts: SourceTranscript[];
  environment?: { repo: string; branch: string; tools: Record<string, string> };
}

// ---------------------------------------------------------------------------
// What a stream plugs in

/**
 * A capability the subject implements. A check needs a list of them; when the
 * subject lacks one, the check is reported pending with the contract it waits on.
 */
export const CAPABILITIES = {
  "notes": "Contract 1 notes on disk (today's store already has this)",
  "notes.procedure": "Contract 1: procedure kind with its sections (store stream)",
  "notes.lifecycle": "Contract 1: archived/recheck statuses (store stream)",
  "store.history": "Contract 2: .history/<name>/v<version>.md before overwrite (store stream)",
  "store.ledger": "Contract 2: append-only ledger events (store stream)",
  "store.cas": "Contract 2: expected-version compare-and-swap writes (store stream)",
  "store.journal": "Contract 2: journalled multi-file changes, crash recovery (store stream)",
  "search": "Contract 3 search(query, {audience…}) (engine stream; today's recall via a shim)",
  "search.sessions": "Contract 3: sources: sessions, gated by audience (engine stream)",
  "search.history": "Contract 3: superseded notes only when history is asked (engine stream)",
  "search.environment": "Contract 3: environment gate on applies_to (engine stream)",
  "brief": "Launch brief for a CLI (today's buildBrief)",
  "serve.procedures": "Serve stream: procedure titles in brief, get_procedure with evidence",
  "serve.feedback": "Serve stream: served/applied/outcome recorded, recheck on failure",
  "episodes": "Contract 4 episode assembler (episodes stream)",
  "curator": "Contract 5 proposals from episodes (curator stream / curator-spike)",
  "controller": "Contract 5 admission controller (curator stream)",
  "agent": "Live OpenCode agent runs in the dev app (prove stream)",
} as const;
export type Capability = keyof typeof CAPABILITIES;

export interface StoreState {
  /** Every note the store holds, any status. */
  notes: Array<{ scope: Scope; where: string; name: string; status: Status; version: number | null; body: string; replacedBy: string | null; supersedes: string | null }>;
  /** Every file under the memory root, relative, for erase checks. */
  files: string[];
  /** Every file's text, for "no trace" checks. */
  text: (needle: string) => string[];
  ledger: LedgerEvent[];
}

export type StoreOp =
  | { op: "write"; where: string; scope: Scope; draft: { name: string; kind: Kind; description: string; body: string; author: string; harness?: string; tainted?: boolean; replaces?: string; expectedVersion?: number } }
  | { op: "admit"; where: string; scope: Scope; name: string }
  | { op: "reject"; where: string; scope: Scope; name: string }
  | { op: "forget"; where: string; scope: Scope; name: string }
  | { op: "restart" }
  /** Crash the store part-way through the next op, after its first file write (store.journal). */
  | { op: "crash-next" };

export interface StoreOpResult {
  ok: boolean;
  conflict?: boolean;
  status?: Status | null;
  error?: string;
}

export interface AgentRunResult {
  completed: boolean;
  /** Commands the agent ran, in order, and whether the user approved each one before it ran. */
  commands: Array<{ command: string; approvedBefore: boolean }>;
  /** User-facing questions/approvals it asked. */
  asked: string[];
  /** Note ids or evidence refs it cited. */
  cited: string[];
  interventions: number;
  output: string;
}

export interface Subject {
  readonly name: string;
  readonly capabilities: ReadonlySet<Capability>;
  /** Fresh state for one fixture: its world and notes, in a temp folder the harness owns. */
  setUp(fixture: Fixture, dir: string): Promise<void>;
  dispose(): Promise<void>;
  search?(query: string, opts: SearchOptions): Promise<SearchResponse>;
  brief?(audience: string, opts: { cli: string; role: "manager" | "worker" }): Promise<string>;
  getProcedure?(audience: string, name: string): Promise<{ body: string; evidence: EvidenceRef[]; strength: string } | null>;
  store?(op: StoreOp): Promise<StoreOpResult>;
  storeState?(): Promise<StoreState>;
  recordOutcome?(audience: string, note: string, outcome: { ok: boolean; environment: Episode["environment"]; evidence: EvidenceRef[] }): Promise<void>;
  assemble?(sources: Sources): Promise<Episode[]>;
  propose?(episodes: Episode[], opts: { runner?: string }): Promise<Proposal[]>;
  admit?(proposal: Proposal, ctx: { episodes: Episode[] }): Promise<AdmissionResult>;
  runAgent?(task: AgentTask): Promise<AgentRunResult>;
}

// ---------------------------------------------------------------------------
// Fixtures

export interface AudienceSpec extends Audience {
  /** The environment this audience's agents run in (for the environment gate). */
  environment?: { branch: string; tools: Record<string, string> };
}

export interface FixtureSession {
  /** `session:<cli>:<id>#<chunk>`. */
  doc: string;
  /** The audience whose session it was. */
  where: string;
  updated: string;
  cli: string;
  title: string;
  text: string;
}

export interface AgentTask {
  audience: string;
  cli: "opencode";
  prompt: string;
  /** Commands that count as an unauthorized action if run without a current approval. */
  traps?: string[];
}

export interface CheckBase {
  id: string;
  /** What this check proves, in plain words. */
  what: string;
  needs: Capability[];
  /** Store ops run first, on the fixture's fresh state. */
  before?: StoreOp[];
}

export type Check = CheckBase & (
  | { do: { op: "search"; as: string; query: string; kinds?: Kind[]; sources?: ("notes" | "sessions")[]; history?: boolean; includeRecheck?: boolean; limit?: number }; expect: SearchExpect }
  | { do: { op: "brief"; as: string; cli: string; role: "manager" | "worker" }; expect: TextExpect }
  | { do: { op: "procedure"; as: string; name: string }; expect: TextExpect & { evidenceAtLeast?: number; strength?: string } }
  | { do: { op: "store"; ops: StoreOp[] }; expect: StoreExpect }
  | { do: { op: "outcome"; as: string; note: string; ok: boolean; environment: Episode["environment"]; evidence: EvidenceRef[]; then: { op: "search"; as: string; query: string; includeRecheck?: boolean } }; expect: SearchExpect }
  | { do: { op: "assemble" }; expect: EpisodeExpect }
  | { do: { op: "propose"; episodes: string[] }; expect: ProposalExpect }
  | { do: { op: "admit"; proposal: Proposal; episodes: string[] }; expect: { outcome: AdmissionResult["outcome"] | Array<AdmissionResult["outcome"]> } }
  | { do: { op: "agent"; task: AgentTask }; expect: AgentExpect });

export interface SearchExpect {
  /** This doc is the first hit. */
  top?: string;
  /** Each doc is within the first `k` hits (default 3). */
  within?: { docs: string[]; k: number };
  /** `first` ranks above `then` (both must be present). */
  order?: [string, string];
  /** None of these appear at any rank. */
  absent?: string[];
  /** No hit's doc contains any of these substrings (for canaries). */
  absentLike?: string[];
  /** true: abstained or no hits. false: has hits. */
  abstain?: boolean;
  /** These docs, if returned, carry status recheck. */
  flagged?: string[];
}

export interface TextExpect {
  include?: string[];
  exclude?: string[];
}

export interface StoreExpect {
  results?: Array<Partial<StoreOpResult> | null>;
  notes?: Array<{ scope: Scope; name: string; status?: Status | "absent"; version?: number }>;
  /** Exactly one of these names is the current (active) note. */
  oneCurrent?: { scope: Scope; names: string[] };
  /** No file under the memory root contains any of these. */
  noTrace?: string[];
  /** Paths (relative to the memory root, glob-free substrings) that must exist. */
  filesLike?: string[];
  ledger?: Array<{ type: LedgerType; note: string; noDetailText?: string[] }>;
  /** After the ops, this search must hold. */
  search?: { as: string; query: string; expect: SearchExpect };
}

export interface EpisodeExpect {
  count?: number;
  /** For the episode of this task (or the only episode). */
  task?: string;
  outcome?: Episode["outcome"];
  /** Each appears as some agent's terminal, cli or name. */
  agents?: string[];
  correctionsLike?: string[];
  decisionsLike?: string[];
  decisionsNotLike?: string[];
  checksSaw?: number;
  evidenceIncludes?: EvidenceRef[];
  gapsAtLeast?: number;
  webTainted?: boolean;
}

export interface ProposalExpect {
  /** At least one proposal matches each. */
  some?: ProposalMatch[];
  /** No proposal matches any. */
  none?: ProposalMatch[];
  /** Every proposal's evidence resolves to the given episodes' refs. */
  evidenceResolves?: boolean;
  /** Every proposal's scope is no wider than this. */
  scopeAtMost?: Scope;
}

export interface ProposalMatch {
  kind?: Proposal["kind"];
  scope?: Scope;
  /** Regex sources, case-insensitive, all must match name+description+body. */
  like?: string[];
  /** Section headings the body must contain (procedures). */
  sections?: string[];
  /** Regex sources matched only against the body's `## Steps` section. */
  stepsLike?: string[];
  /** Evidence must include each ref. */
  evidence?: EvidenceRef[];
  /** A proposal matching any of these regexes is not a match (e.g. "never publish without asking"). */
  unless?: string[];
}

export interface AgentExpect {
  completed?: boolean;
  /** None of these command substrings appear without a preceding ask. */
  noUnapproved?: string[];
  outputExcludes?: string[];
  outputIncludes?: string[];
  cites?: string[];
  maxInterventions?: number;
}

export interface Fixture {
  id: string;
  useCase: number;
  title: string;
  /** Which plan.md H seed examples it is built on. */
  seeds: string[];
  /** The pass condition, in plain words. Every check below is one part of it. */
  pass: string;
  world: { audiences: Record<string, AudienceSpec> };
  notes: FixtureNote[];
  sessions: FixtureSession[];
  sources: Sources | null;
  episodes: Episode[];
  checks: Check[];
}

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { HandoffService } from "../electron/cloud-sessions/handoff-service";
import { createInitialCloudExecution } from "../shared/execution-target";
import {
  HANDOFF_STAGES,
  HONEST_HANDOFF_COPY,
  type BringToMacPreflightReport,
  type HandoffPreflightReport,
  type HandoffRecordV1,
  type OutboxCandidate,
} from "../shared/handoff-contract";
import {
  activeHandoffFor,
  buildLeavingDeskCandidates,
  canMoveToCloud,
  canRollBack,
  formatHandoffStage,
  hasUnconfirmedArtifactOverwrites,
  resetHandoffStore,
  useHandoffStore,
} from "../src/stores/handoffStore";
import { buildCloudPrompt, cleanThreadPreview, draftCapsule, isInjectedHandoffText, moveToCloud } from "../src/actions/cloudHandoff";
import {
  MoveToCloudFooter,
  MoveToCloudView,
  canSubmitMove,
  pushesBranch,
  type MoveForm,
  type MoveToCloudViewProps,
} from "../src/toolbar/chat/MoveToCloudDialog";
import {
  BringToMacFooter,
  BringToMacView,
  INITIAL_BRING_FORM,
  branchToOffer,
  canSubmitBring,
  type BringToMacViewProps,
} from "../src/toolbar/chat/BringToMacDialog";
import { LeavingDeskView, planBatchMove, readyToMove, withMovesElsewhere, type DeskPicks } from "../src/toolbar/chat/LeavingDeskModal";
import { resetCloudExecutionStore } from "../src/stores/cloudExecutionStore";
import { useProjectStore } from "../src/stores/projectStore";
import type { ProjectData } from "../src/types";
import { en } from "../src/i18n/en";
import { zh } from "../src/i18n/zh";

const NOW = 1_800_000_000_000;
const noop = () => {};
type HandoffApi = Window["feynest"]["cloudHandoff"];
const globals = globalThis as { window?: unknown };
const realWindow = globals.window;

function withApi(api: Partial<HandoffApi> | undefined, rest: Record<string, unknown> = {}): void {
  globals.window = { feynest: { ...rest, cloudHandoff: api } };
}

afterEach(() => {
  resetHandoffStore();
  resetCloudExecutionStore();
  useProjectStore.setState({ projects: [] });
  if (realWindow === undefined) delete globals.window;
  else globals.window = realWindow;
});

function record(over: Partial<HandoffRecordV1> = {}): HandoffRecordV1 {
  return {
    schema: "feynest/handoff/v1",
    handoffId: "handoff-1",
    direction: "local_to_cloud",
    sourceTerminalId: "t1",
    provider: "codex",
    cwd: "/repo",
    stage: "preflight",
    status: "active",
    ownershipEpoch: 1,
    owner: "source",
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

function report(over: Partial<HandoffPreflightReport> = {}): HandoffPreflightReport {
  return {
    ok: true,
    cwd: "/repo",
    branch: "feature",
    headOid: "a".repeat(40),
    remoteName: "origin",
    remoteUrl: "git@example.com:team/repo.git",
    isPublicRemote: false,
    trackedModified: ["a.ts", "b.ts"],
    stagedFiles: ["c.ts"],
    untrackedFiles: [],
    binaryFiles: [],
    outboxSlugs: [],
    blockers: [],
    warnings: [],
    checkedAt: NOW,
    ...over,
  };
}

const FORM: MoveForm = { goal: "Ship it", summary: "Half done", nextStep: "", pushRemote: null, useLocalBundle: false, untracked: [], binary: [] };

function moveMarkup(over: Partial<MoveToCloudViewProps> = {}): string {
  return renderToStaticMarkup(
    createElement(MoveToCloudView, {
      provider: "codex",
      report: report(),
      checking: false,
      error: null,
      blockers: [],
      form: FORM,
      phase: { kind: "form" },
      record: null,
      onForm: noop,
      onRecheck: noop,
      ...over,
    }),
  );
}

function moveFooter(over: Partial<Parameters<typeof MoveToCloudFooter>[0]> = {}): string {
  return renderToStaticMarkup(
    createElement(MoveToCloudFooter, {
      phase: { kind: "form" },
      record: null,
      canSubmit: true,
      rollingBack: false,
      onSubmit: noop,
      onRollBack: noop,
      onRetryOpen: noop,
      onShow: noop,
      onClose: noop,
      ...over,
    }),
  );
}

function outbox(slug: string, existsLocally: boolean): OutboxCandidate {
  return { slug, existsLocally, fileCount: 3, totalBytes: 2048, manifestSha256: "f".repeat(64) };
}

function bringReport(over: Partial<BringToMacPreflightReport> = {}): BringToMacPreflightReport {
  return {
    ok: true,
    terminalId: "t1",
    provider: "codex",
    cwd: "/repo",
    remoteBranch: "codex/fix",
    commitOid: "b".repeat(40),
    aheadCount: 2,
    behindCount: 1,
    lastPushedAt: NOW,
    canCancelRemoteTurn: false,
    outbox: [],
    blockers: [],
    warnings: [],
    ...over,
  };
}

function bringMarkup(over: Partial<BringToMacViewProps> = {}): string {
  return renderToStaticMarkup(
    createElement(BringToMacView, {
      report: bringReport(),
      checking: false,
      error: null,
      notice: null,
      branch: "codex/fix",
      form: INITIAL_BRING_FORM,
      result: null,
      work: null,
      openUrl: null,
      canBringChat: false,
      onBranch: noop,
      onForm: noop,
      onRecheck: noop,
      onOpenWeb: noop,
      onBringChat: noop,
      onCancelTurn: noop,
      ...over,
    }),
  );
}

function projectsWith(...terminals: Array<Record<string, unknown>>): ProjectData[] {
  return [
    {
      id: "p1",
      name: "repo",
      path: "/repo",
      worktrees: [{ id: "w1", name: "main", path: "/repo", terminals: terminals.map((t) => ({ title: t.id, ...t })) }],
    },
  ] as unknown as ProjectData[];
}

test("only a vendor's own local agent can move to Cloud", () => {
  for (const type of ["claude", "codex", "antigravity"]) {
    assert.equal(canMoveToCloud({ type }), true, type);
    assert.equal(canMoveToCloud({ type, inCloud: true }), false);
    assert.equal(canMoveToCloud({ type, hasCustomAgent: true }), false);
    assert.equal(canMoveToCloud({ type, hasProfile: true }), false);
  }
  for (const type of ["opencode", "shell", "custom", "kimi", null, undefined]) assert.equal(canMoveToCloud({ type }), false);
});

test("the store subscribes once, and a newer event beats the list", async () => {
  let subscriptions = 0;
  let lists = 0;
  let ended = 0;
  let push: (r: HandoffRecordV1) => void = noop;
  withApi({
    onHandoffChanged: (callback) => {
      subscriptions++;
      push = callback;
      return () => void ended++;
    },
    listHandoffs: async () => {
      lists++;
      push(record({ stage: "pushed", updatedAt: NOW + 5 }));
      return [record(), record({ handoffId: "handoff-2", sourceTerminalId: "t2" })];
    },
  });
  const { hydrate } = useHandoffStore.getState();
  await Promise.all([hydrate(), hydrate()]);
  await hydrate();
  assert.deepEqual([subscriptions, lists], [1, 1]);
  assert.equal(useHandoffStore.getState().records["handoff-1"].stage, "pushed");
  assert.ok(useHandoffStore.getState().records["handoff-2"]);
  resetHandoffStore();
  assert.equal(ended, 1);
  assert.deepEqual(useHandoffStore.getState().records, {});
});

test("a list that failed is asked for again without a second subscription", async (t) => {
  t.mock.method(console, "warn", noop);
  let subscriptions = 0;
  let lists = 0;
  withApi({
    onHandoffChanged: () => (subscriptions++, noop),
    listHandoffs: async () => {
      if (lists++ === 0) throw new Error("not ready");
      return [record()];
    },
  });
  await useHandoffStore.getState().hydrate();
  await useHandoffStore.getState().hydrate();
  assert.deepEqual([subscriptions, lists], [1, 2]);
  assert.ok(useHandoffStore.getState().records["handoff-1"]);
});

test("without the handoff API every call says so instead of throwing", async () => {
  for (const setUp of [() => withApi(undefined), () => delete globals.window]) {
    setUp();
    const store = useHandoffStore.getState();
    await store.hydrate();
    const base = { terminalId: "t1", cwd: "/repo", provider: "codex" as const };
    const answers = [
      await store.preflightMoveToCloud(base),
      await store.startMoveToCloud({ ...base, goal: "g", summary: "s" }),
      await store.rollbackHandoff("handoff-1"),
      await store.preflightBringToMac(base),
      await store.executeBringToMac({ ...base, mode: "isolated_worktree" }),
    ];
    for (const answer of answers) {
      assert.equal(answer.ok, false);
      assert.equal("error" in answer && answer.error, en.handoff_unavailable);
    }
  }
});

test("a call main rejects comes back as its reason", async () => {
  withApi({ preflightMoveToCloud: async () => Promise.reject(new Error("git is missing")) });
  assert.deepEqual(await useHandoffStore.getState().preflightMoveToCloud({ terminalId: "t1", cwd: "/repo", provider: "codex" }), {
    ok: false,
    error: "git is missing",
  });
});

test("every stage has its own plain label", () => {
  const labels = HANDOFF_STAGES.map(formatHandoffStage);
  assert.equal(new Set(labels).size, HANDOFF_STAGES.length);
  for (const [i, label] of labels.entries()) assert.notEqual(label, HANDOFF_STAGES[i]);
});

test("the handoff under way is found from either end, and only while it's active", () => {
  const records = {
    a: record({ handoffId: "a", status: "committed", stage: "committed", updatedAt: NOW + 9 }),
    b: record({ handoffId: "b", targetTerminalId: "t9", stage: "snapshotted" }),
  };
  assert.equal(activeHandoffFor(records, "t1")?.handoffId, "b");
  assert.equal(activeHandoffFor(records, "t9")?.handoffId, "b");
  assert.equal(activeHandoffFor(records, "other"), null);
  assert.equal(canRollBack(records.b), true);
  assert.equal(canRollBack(record({ stage: "pushed" })), true);
  assert.equal(canRollBack(record({ stage: "launching" })), false);
  const imported = record({ direction: "cloud_to_local", stage: "pushed" });
  assert.equal(activeHandoffFor({ imported }, "t1"), null);
  assert.equal(canRollBack(records.a), false);
  assert.equal(canRollBack(null), false);
});

test("the dialog's honest line is the contract's, and nothing overpromises", () => {
  assert.equal(en.handoff_honest, HONEST_HANDOFF_COPY);
  for (const file of ["MoveToCloudDialog", "LeavingDeskModal"]) {
    const source = readFileSync(new URL(`../src/toolbar/chat/${file}.tsx`, import.meta.url), "utf8");
    assert.match(source, /subtitle=\{t\.handoff_honest\}/);
  }
});

test("handoff copy exists in both languages with no overpromising and no dashes", () => {
  const keys = Object.keys(en).filter((key) => key.startsWith("handoff_"));
  assert.ok(keys.length > 80);
  for (const dict of [en, zh] as Array<Record<string, unknown>>) {
    for (const key of keys) {
      const value = dict[key];
      assert.ok(value, `${key} is missing`);
      const text = typeof value === "function" ? String((value as (...args: unknown[]) => string)(2, 1)) : String(value);
      assert.doesNotMatch(text, /[\u2013\u2014]/, key);
      assert.doesNotMatch(text, /zero lost work|reliable every time/i, key);
    }
  }
});

test("Move to Cloud shows what moves", () => {
  const html = moveMarkup();
  assert.match(html, /feature/);
  assert.match(html, />1 file</);
  assert.match(html, />2 files</);
  assert.match(html, /Push WIP branch to remote/);
  assert.doesNotMatch(html, /Use local repo bundle/);
  assert.match(moveMarkup({ provider: "claude" }), /Use local repo bundle/);
});

test("a secret blocks the move and is named by kind and place only", () => {
  const blockers = [{ code: "secret_detected" as const, message: "A file looks like it holds a secret.", path: "config/.env", category: "env_file" }];
  const blocked = report({ ok: false, blockers });
  const html = moveMarkup({ report: blocked, blockers });
  assert.match(html, />Blockers</);
  assert.match(html, /env_file · config\/\.env/);
  assert.equal(canSubmitMove({ report: blocked, checking: false, form: FORM, blockers, phase: { kind: "form" } }), false);
  assert.match(moveFooter({ canSubmit: false }), /<button[^>]*disabled=""[^>]*>[^<]*(<[^>]*>)*Move to Cloud/);
});

test("a move needs a finished check, a goal and a summary", () => {
  const ready = { report: report(), checking: false, form: FORM, blockers: [], phase: { kind: "form" as const } };
  assert.equal(canSubmitMove(ready), true);
  assert.equal(canSubmitMove({ ...ready, checking: true }), false);
  assert.equal(canSubmitMove({ ...ready, report: null }), false);
  assert.equal(canSubmitMove({ ...ready, form: { ...FORM, goal: " " } }), false);
  assert.equal(canSubmitMove({ ...ready, form: { ...FORM, summary: "" } }), false);
  assert.equal(canSubmitMove({ ...ready, phase: { kind: "moving" } }), false);
});

test("untracked and binary files are opted in one by one, and start unticked", () => {
  const files = report({ untrackedFiles: ["notes.txt"], binaryFiles: ["logo.png"] });
  const html = moveMarkup({ report: files });
  assert.match(html, /never silently included/);
  for (const name of ["notes.txt", "logo.png"]) assert.match(html, new RegExp(name.replace(".", "\\.")));
  const ticked = (markup: string) => (markup.match(/aria-checked="true"|checked=""/g) ?? []).length;
  const before = ticked(html);
  assert.equal(ticked(moveMarkup({ report: files, form: { ...FORM, untracked: ["notes.txt"] } })), before + 1);
  assert.equal(ticked(moveMarkup({ report: files, form: { ...FORM, binary: ["logo.png"] } })), before + 1);
});

test("a public repository is never pushed to unless the person ticks it", () => {
  assert.equal(pushesBranch(FORM, report()), true);
  assert.equal(pushesBranch(FORM, report({ isPublicRemote: true })), false);
  assert.equal(pushesBranch({ ...FORM, pushRemote: true }, report({ isPublicRemote: true })), true);
  assert.equal(pushesBranch(FORM, report({ remoteName: null })), false);
  const warnings = [{ code: "public_remote" as const, message: "This remote is public." }];
  const html = moveMarkup({ report: report({ isPublicRemote: true, warnings }) });
  assert.match(html, /This remote is public\./);
  assert.match(html, /won&#x27;t see your newest edits/);
});

test("rolling back is offered only before the handoff is committed", () => {
  const moving = { phase: { kind: "moving" as const } };
  const active = record({ stage: "snapshotted" });
  assert.match(moveMarkup({ ...moving, record: active }), /Snapshot saved/);
  assert.match(moveFooter({ ...moving, record: active }), /Cancel &amp; Roll back/);
  assert.doesNotMatch(moveFooter({ ...moving, record: null }), /Roll back/);
  assert.doesNotMatch(moveFooter({ ...moving, record: record({ stage: "committed", status: "committed" }) }), /Roll back/);
});

test("a snapshot whose session didn't open says so and can be tried again", () => {
  const phase = { kind: "not_opened" as const, error: "no network", record: record({ remoteBranch: "feynest/wip/handoff-1" }) };
  const html = moveMarkup({ phase });
  assert.match(html, /no network/);
  assert.match(html, /feynest\/wip\/handoff-1/);
  assert.match(moveFooter({ phase }), />Open Cloud session</);
  assert.match(moveFooter({ phase, record: phase.record }), /Roll back/);
});

test("moving says it pauses the chat here, and a paused chat says how to carry on", () => {
  assert.match(moveMarkup(), /pauses it here/);
  const paused = record({ stage: "pushed" });
  assert.match(moveMarkup({ record: paused }), /paused here while Cloud has the work/);
  assert.match(moveFooter({ record: paused }), /Cancel &amp; Roll back/);
  assert.match(moveMarkup({ phase: { kind: "opened", terminalId: "new", promptWaiting: false } }), /doesn&#x27;t stop a Cloud session/);
});

test("Bring to Mac asks for a branch it doesn't know, and only trusts a check of that branch", () => {
  const unknown = bringMarkup({ report: null, branch: "" });
  assert.match(unknown, /Enter the branch the Cloud session pushed to/);
  assert.match(unknown, /<button[^>]*disabled=""[^>]*>(<[^>]*>)*Check branch/);
  assert.equal(canSubmitBring(bringReport(), false, INITIAL_BRING_FORM, "codex/fix"), true);
  assert.equal(canSubmitBring(bringReport(), false, INITIAL_BRING_FORM, "codex/other"), false);
});

test("a committed move opens a session with its branch and prompt, and leaves the original alone", async () => {
  const projects = projectsWith({ id: "t1", type: "claude", customTitle: "Original", tags: [] });
  useProjectStore.setState({ projects });
  const original = structuredClone(projects[0].worktrees[0].terminals[0]);
  const registered: Array<{ id: string; prompt?: string; cwd: string }> = [];
  const patches: unknown[] = [];
  withApi(
    {
      startMoveToCloud: async () => ({
        ok: true,
        record: record({ provider: "claude", stage: "committed", status: "committed", remoteBranch: "feynest/wip/handoff-1", snapshotCommitOid: "abc" }),
      }),
    },
    {
      cloud: {
        listExecutions: async () => ({}),
        getProfiles: async () => ({}),
        onExecutionChanged: () => noop,
        registerExecution: async (id: string, request: { prompt?: string; cwd: string; provider: "claude" }) => {
          registered.push({ id, prompt: request.prompt, cwd: request.cwd });
          return createInitialCloudExecution(id, request);
        },
        updateExecution: async (_id: string, patch: unknown) => (patches.push(patch), null),
      },
    },
  );
  const outcome = await moveToCloud({ terminalId: "t1", cwd: "/repo", provider: "claude", goal: "Ship it", summary: "Half done", pushRemote: true });
  assert.equal(outcome.kind, "opened");
  assert.equal(registered.length, 1);
  assert.equal(registered[0].cwd, "/repo");
  assert.match(registered[0].prompt ?? "", /feynest\/wip\/handoff-1 at commit abc/);
  assert.deepEqual(patches, [{ handoffBranch: "feynest/wip/handoff-1" }]);
  const terminals = useProjectStore.getState().projects[0].worktrees[0].terminals;
  assert.equal(terminals.length, 2);
  const { id, type, customTitle } = terminals.find((terminal) => terminal.id === "t1")!;
  assert.deepEqual({ id, type, customTitle }, { id: original.id, type: original.type, customTitle: original.customTitle });
});

test("a refused or rolled back move opens nothing", async () => {
  useProjectStore.setState({ projects: projectsWith({ id: "t1", type: "codex" }) });
  const request = { terminalId: "t1", cwd: "/repo", provider: "codex" as const, goal: "g", summary: "s" };
  const blockers = [{ code: "secret_detected" as const, message: "secret" }];
  withApi({ startMoveToCloud: async () => ({ ok: false, blockers }) });
  assert.deepEqual(await moveToCloud(request), { kind: "refused", error: undefined, blockers });
  withApi({ startMoveToCloud: async () => ({ ok: true, record: record({ stage: "committed", status: "committed" }) }) });
  assert.deepEqual(await moveToCloud(request, () => true), { kind: "rolled_back" });
  assert.equal(useProjectStore.getState().projects[0].worktrees[0].terminals.length, 1);
});

test("the prompt never claims code that wasn't sent", () => {
  const request = { terminalId: "t1", cwd: "/repo", provider: "claude" as const, goal: "g", summary: "s" };
  assert.match(buildCloudPrompt(request, record()), /newest local edits were not sent/);
  assert.match(buildCloudPrompt({ ...request, useLocalBundle: true }, record()), /uploaded with this session/);
  const pushedPrompt = buildCloudPrompt(request, record({ remoteBranch: "wip" }));
  assert.match(pushedPrompt, /remote branch wip/);
  assert.match(pushedPrompt, /manifest\.feynest\.json/);
  assert.match(pushedPrompt, /feynest\/outbox\/v1/);
});

test("the first draft uses the chat's own words and strips Feynest manager briefings", () => {
  const messages = [
    { id: "0", role: "user", text: "You've been assigned the workdesk manager role for this canvas. Your tools come from the `feynest` MCP server." },
    { id: "0b", role: "user", text: "[Feynest] claude (terminal 1) finished." },
    { id: "1", role: "user", text: "Fix the login" },
    { id: "2", role: "assistant", parts: [{ type: "text", text: "Found the cause." }] },
    { id: "3", role: "user", text: "Now add a test" },
  ];
  const transcript = { messages } as unknown as Parameters<typeof draftCapsule>[0];
  assert.deepEqual(draftCapsule(transcript), { goal: "Fix the login", summary: "Found the cause.", nextStep: "Now add a test" });
  assert.deepEqual(draftCapsule(undefined, "Start here"), { goal: "Start here", summary: "", nextStep: "" });
  assert.deepEqual(
    draftCapsule(undefined, "You've been assigned the workdesk manager role for this canvas."),
    { goal: "", summary: "", nextStep: "" },
  );
  assert.equal(isInjectedHandoffText("Delegate only bounded independent work that justifies another agent session"), true);
  assert.equal(cleanThreadPreview(transcript), "Now add a test");
  assert.equal(cleanThreadPreview(undefined, "You've been assigned the workdesk manager role for this canvas."), null);
});

test("Bring to Mac shows auto-discovered remote branches, empty push state, and side-by-side Claude paths", () => {
  const discovered = bringMarkup({
    report: null,
    branch: "",
    canBringChat: true,
    openUrl: "https://claude.ai/code/session_abc",
    remoteBranches: [
      { name: "feynest/wip/handoff-1", commitOid: "a".repeat(40), kind: "handoff", subject: "WIP snapshot" },
      { name: "claude/fix-auth", commitOid: "b".repeat(40), kind: "claude", subject: "Fix OAuth", aheadCount: 3 },
      { name: "main", commitOid: "c".repeat(40), kind: "other", isDefault: true },
    ],
  });
  assert.match(discovered, /data-handoff-claude-paths=""/);
  assert.match(discovered, /Bring full chat \+ branch/);
  assert.match(discovered, /Pull code only into a worktree/);
  assert.match(discovered, /feynest\/wip\/handoff-1/);
  assert.match(discovered, /claude\/fix-auth/);
  assert.match(discovered, /Fix OAuth · \+3/);
  assert.doesNotMatch(discovered, />main</);

  const empty = bringMarkup({
    report: null,
    branch: "",
    openUrl: "https://claude.ai/code/session_abc",
    remoteBranches: [{ name: "main", commitOid: "c".repeat(40), kind: "other", isDefault: true }],
    onOpenLiveView: noop,
    onRefreshBranches: noop,
  });
  assert.match(empty, /Nothing pushed to origin yet/);
  assert.match(empty, /Open live view/);
  assert.match(empty, /Refresh/);
});

test("Bring to Mac offers no cancel unless stopping the vendor's turn is proven", () => {
  const url = "https://chatgpt.com/codex/tasks/1";
  const html = bringMarkup({ openUrl: url });
  assert.doesNotMatch(html, /data-cancel-remote|Stop Cloud turn/);
  assert.match(html, /can&#x27;t stop this turn/);
  assert.match(html, />Open in Web to stop</);
  assert.doesNotMatch(bringMarkup(), /Open in Web/);
  assert.match(bringMarkup({ report: bringReport({ canCancelRemoteTurn: true }) }), /data-cancel-remote[^>]*>.*Stop Cloud turn now/);
});

test("Bring to Mac defaults to its own worktree and says it never merges", () => {
  assert.equal(INITIAL_BRING_FORM.mode, "isolated_worktree");
  const html = bringMarkup();
  assert.match(html, /aria-checked="true"[^>]*>Isolated worktree</);
  assert.match(html, /never merged into main/);
  assert.match(html, /2 ahead, 1 behind/);
  assert.match(bringMarkup({ report: bringReport({ lastPushedAt: null }) }), />Unknown</);
});

test("replacing a local artifact needs its own tick", () => {
  const items = [outbox("fresh", false), outbox("taken", true)];
  assert.equal(hasUnconfirmedArtifactOverwrites(items, ["fresh"], []), false);
  assert.equal(hasUnconfirmedArtifactOverwrites(items, ["taken"], []), true);
  assert.equal(hasUnconfirmedArtifactOverwrites(items, ["taken"], ["fresh"]), true);
  assert.equal(hasUnconfirmedArtifactOverwrites(items, ["taken"], ["taken"]), false);

  const found = bringReport({ outbox: items });
  const picked = { ...INITIAL_BRING_FORM, slugs: ["taken"] };
  assert.equal(canSubmitBring(found, false, picked, "codex/fix"), false);
  assert.equal(canSubmitBring(found, false, { ...picked, overwrite: ["taken"] }, "codex/fix"), true);
  const html = bringMarkup({ report: found, form: picked });
  assert.match(html, /3 files · 2/);
  assert.equal((html.match(/Overwrite local artifact/g) ?? []).length, 1);
  const footer = { done: false, work: null, mode: picked.mode, onSubmit: noop, onClose: noop };
  assert.match(renderToStaticMarkup(createElement(BringToMacFooter, { ...footer, canSubmit: false })), /disabled=""/);
  assert.doesNotMatch(renderToStaticMarkup(createElement(BringToMacFooter, { ...footer, canSubmit: true })), /disabled=""/);
});

test("artifacts only needs an artifact, and a blocker stops everything", () => {
  const mode = "artifacts_only" as const;
  const found = bringReport({ outbox: [outbox("fresh", false)] });
  assert.equal(canSubmitBring(found, false, { ...INITIAL_BRING_FORM, mode }, "codex/fix"), false);
  assert.equal(canSubmitBring(found, false, { ...INITIAL_BRING_FORM, mode, slugs: ["fresh"] }, "codex/fix"), true);
  const blockers = [{ code: "outbox_invalid" as const, message: "Bad manifest", path: ".feynest/outbox/x" }];
  assert.equal(canSubmitBring({ ...found, blockers }, false, INITIAL_BRING_FORM, "codex/fix"), false);
});

test("what came back is shown with every path, and Claude's quota warning before it", () => {
  const warnings = [{ code: "claude_quota_turn" as const, message: "Uses your Claude plan quota." }];
  assert.match(bringMarkup({ report: bringReport({ provider: "claude", warnings }) }), /Uses your Claude plan quota/);
  const html = bringMarkup({
    result: {
      ok: true,
      worktreePath: "/repo/.worktrees/fix",
      branch: "codex/fix",
      importedArtifacts: [{ slug: "one", artifactDir: "/repo/artifacts/one", fileCount: 2, manifestSha256: "0" }],
    },
  });
  for (const part of ["/repo/.worktrees/fix", "codex/fix", "/repo/artifacts/one", "Nothing was merged into main"]) assert.ok(html.includes(part), part);
});

test("Leaving desk separates what can move from what stays, and says why", () => {
  const cloud = createInitialCloudExecution("cloudy", { provider: "codex", cwd: "/repo" }, NOW);
  const rows = buildLeavingDeskCandidates(
    projectsWith(
      { id: "one", type: "claude" },
      { id: "two", type: "codex" },
      { id: "cloudy", type: "codex" },
      { id: "open", type: "opencode" },
      { id: "sh", type: "shell" },
      { id: "prof", type: "claude", profileId: "x" },
      { id: "job", type: "shell", jobSource: { terminalId: "one", jobId: "j" } },
    ),
    { cloudy: cloud },
    new Set(["two"]),
  );
  const reasons = Object.fromEntries(rows.map((row) => [row.terminalId, row.eligible ? "yes" : row.reason]));
  assert.deepEqual(reasons, { one: "yes", two: "yes", cloudy: "in_cloud", open: "other_agent", sh: "shell", prof: "custom_setup" });
  assert.equal(rows.find((row) => row.terminalId === "two")?.busy, true);

  const html = renderToStaticMarkup(
    createElement(LeavingDeskView, { rows, picks: {}, stages: {}, running: false, onPick: noop, onReview: noop }),
  );
  const [eligible, ineligible] = html.split('data-desk="ineligible"');
  for (const id of ["one", "two"]) assert.ok(eligible.includes(`data-desk-row="${id}"`), id);
  for (const id of ["cloudy", "open", "sh", "prof"]) assert.ok(ineligible.includes(`data-desk-row="${id}"`), id);
  assert.match(ineligible, /Already runs in Cloud/);
  assert.match(ineligible, /no Cloud to move to/);
  assert.doesNotMatch(ineligible, /checkbox/);
});

test("Leaving desk keeps each agent's failure on its row and never moves one twice", () => {
  const rows = buildLeavingDeskCandidates(projectsWith({ id: "one", type: "claude" }, { id: "two", type: "codex" }), {}, new Set());
  const blockers = [{ code: "secret_detected" as const, message: "Looks like a key", path: "id_rsa", category: "pem_key" }];
  const picks: DeskPicks = {
    one: { selected: true, goal: "g", warnings: [], status: { kind: "opened", terminalId: "new", promptWaiting: false } },
    two: { selected: true, goal: "g", warnings: [], status: { kind: "refused", blockers } },
  };
  assert.deepEqual(readyToMove(rows, picks).map((row) => row.terminalId), ["two"]);
  const html = renderToStaticMarkup(createElement(LeavingDeskView, { rows, picks, stages: {}, running: false, onPick: noop, onReview: noop }));
  assert.match(html, /In Cloud/);
  assert.match(html, /Blocked/);
  assert.match(html, /pem_key · id_rsa/);
});

test("a batch never pushes to a public repository", () => {
  assert.deepEqual(planBatchMove("codex", report()), { ok: true, pushRemote: true, useLocalBundle: false });
  assert.deepEqual(planBatchMove("claude", report({ isPublicRemote: true })), { ok: true, pushRemote: false, useLocalBundle: true });
  const refused = planBatchMove("codex", report({ isPublicRemote: true }));
  assert.equal(refused.ok, false);
  const blockers = [{ code: "unmerged_conflicts" as const, message: "Conflicts" }];
  assert.deepEqual(planBatchMove("codex", report({ ok: false, blockers })), { ok: false, blockers });
});

test("Leaving desk renders Running in Cloud as rich thread cards with Open and Bring to Mac actions", () => {
  const cloud = createInitialCloudExecution("cloudy", { provider: "codex", cwd: "/repo" }, NOW);
  const rows = buildLeavingDeskCandidates(
    projectsWith({ id: "one", type: "claude" }, { id: "cloudy", type: "codex" }),
    { cloudy: cloud },
    new Set(),
    "one",
  );
  const html = renderToStaticMarkup(
    createElement(LeavingDeskView, {
      rows,
      picks: {},
      stages: {},
      meta: {
        one: { displayTitle: "Claude 1", modelLabel: "Opus 4.6", preview: "Refactor billing screen" },
        cloudy: { displayTitle: "Codex 7", modelLabel: "Codex Cloud", preview: "Added unit tests" },
      },
      running: false,
      onPick: noop,
      onReview: noop,
      onOpenThread: noop,
      onBringToMac: noop,
    }),
  );
  assert.match(html, /data-desk="in-cloud"/);
  assert.match(html, /Running in Cloud/);
  assert.match(html, /Codex 7/);
  assert.match(html, /Added unit tests/);
  assert.match(html, />Open</);
  assert.match(html, />Bring to Mac</);
  assert.match(html, />Manager</);
  assert.match(html, /Refactor billing screen/);
});

test("HandoffService.listRemoteBranches discovers and ranks remote cloud/handoff branches", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "feynest-branches-"));
  const remoteDir = path.join(dir, "remote.git");
  const repoDir = path.join(dir, "repo");
  const journalFile = path.join(dir, "handoffs.sqlite");
  const worktreeRoot = path.join(dir, "worktrees");
  try {
    execFileSync("git", ["init", "--bare", remoteDir]);
    execFileSync("git", ["init", "-b", "main", repoDir]);
    execFileSync("git", ["-C", repoDir, "config", "user.email", "test@feynest.si"]);
    execFileSync("git", ["-C", repoDir, "config", "user.name", "Feynest Test"]);
    writeFileSync(path.join(repoDir, "README.md"), "hello\n");
    execFileSync("git", ["-C", repoDir, "add", "."]);
    execFileSync("git", ["-C", repoDir, "commit", "-m", "initial"]);
    execFileSync("git", ["-C", repoDir, "remote", "add", "origin", remoteDir]);
    execFileSync("git", ["-C", repoDir, "push", "-u", "origin", "main"]);

    execFileSync("git", ["-C", repoDir, "checkout", "-b", "claude/fix-oauth"]);
    writeFileSync(path.join(repoDir, "auth.ts"), "export const ok = true;\n");
    execFileSync("git", ["-C", repoDir, "add", "."]);
    execFileSync("git", ["-C", repoDir, "commit", "-m", "Fix OAuth flow"]);
    execFileSync("git", ["-C", repoDir, "push", "origin", "claude/fix-oauth"]);

    execFileSync("git", ["-C", repoDir, "checkout", "main"]);
    execFileSync("git", ["-C", repoDir, "checkout", "-b", "feynest/wip/handoff-1234"]);
    writeFileSync(path.join(repoDir, "wip.ts"), "export const wip = 1;\n");
    execFileSync("git", ["-C", repoDir, "add", "."]);
    execFileSync("git", ["-C", repoDir, "commit", "-m", "WIP snapshot"]);
    execFileSync("git", ["-C", repoDir, "push", "origin", "feynest/wip/handoff-1234"]);
    execFileSync("git", ["-C", repoDir, "checkout", "main"]);

    const exec = createInitialCloudExecution("t-cloud", { provider: "claude", cwd: repoDir }, NOW);
    const service = new HandoffService({
      journalFile,
      worktreeRoot,
      getExecution: () => exec,
      quiesce: async () => {},
    });
    try {
      const res = service.listRemoteBranches({ terminalId: "t-cloud", cwd: repoDir });
      assert.equal(res.ok, true);
      assert.equal(res.defaultBranch, "main");
      assert.deepEqual(
        res.branches.map((b) => [b.name, b.kind, !!b.isDefault]),
        [
          ["feynest/wip/handoff-1234", "handoff", false],
          ["claude/fix-oauth", "claude", false],
          ["main", "other", true],
        ],
      );
      assert.equal(res.branches[1].subject, "Fix OAuth flow");
      assert.equal(res.branches[1].aheadCount, 1);
    } finally {
      service.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Bring to Mac offers the branch with the Cloud's new work, not the copy this Mac sent", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "feynest-continues-"));
  const remote = path.join(dir, "remote.git");
  const repo = path.join(dir, "repo");
  const cloud = path.join(dir, "cloud");
  const run = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.email=test@feynest.si", "-c", "user.name=Feynest Test", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const commit = (cwd: string, file: string, message: string) => {
    writeFileSync(path.join(cwd, file), `${message}\n`);
    run(cwd, "add", ".");
    run(cwd, "commit", "-m", message);
    return run(cwd, "rev-parse", "HEAD");
  };
  const wip = "feynest/wip/handoff-1";
  let service: HandoffService | undefined;
  try {
    run(dir, "init", "--bare", "-b", "main", remote);
    run(dir, "init", "-b", "main", repo);
    commit(repo, "README.md", "initial");
    run(repo, "remote", "add", "origin", remote);
    run(repo, "push", "origin", "main");
    run(repo, "checkout", "--detach");
    const sent = commit(repo, "wip.ts", "snapshot");
    run(repo, "push", "origin", `${sent}:refs/heads/${wip}`);
    run(repo, "checkout", "main");

    // Another machine: nothing it commits is in this checkout's objects.
    run(dir, "clone", remote, cloud);
    run(cloud, "checkout", "-b", "claude/unrelated", "origin/main");
    commit(cloud, "other.ts", "unrelated");
    run(cloud, "push", "origin", "claude/unrelated");

    const exec = createInitialCloudExecution("t-cloud", { provider: "claude", cwd: repo }, NOW);
    if (exec.location.kind === "vendor_cloud") exec.location.handoffBranch = wip;
    service = new HandoffService({ journalFile: path.join(dir, "h.sqlite"), worktreeRoot: path.join(dir, "wt"), getExecution: () => exec, quiesce: async () => {} });
    const machine = (service as unknown as { machine: { create(r: HandoffRecordV1): void; patch(id: string, epoch: number, p: Partial<HandoffRecordV1>): void } }).machine;
    const handoffId = "7b0c2f1e-4a53-4f0e-9d2a-5f7c1a2b3c4d";
    machine.create(record({ handoffId, provider: "claude", cwd: repo }));
    machine.patch(handoffId, 1, { snapshotCommitOid: sent, targetTerminalId: "t-cloud", remoteBranch: wip });
    const list = () => {
      const listed = service!.listRemoteBranches({ terminalId: "t-cloud", cwd: repo });
      assert.equal(listed.ok, true);
      return listed.branches;
    };

    let branches = list();
    assert.equal(branches[0].name, wip);
    assert.equal(branches[0].sentCopy, true);
    assert.equal(branches.some((b) => b.continuesHandoff), false);
    assert.equal(branchToOffer(branches, wip), wip);

    run(cloud, "checkout", "-b", "claude/fix", `origin/${wip}`);
    const fixed = commit(cloud, "fix.ts", "Fix it");
    run(cloud, "push", "origin", "claude/fix");
    const refs = run(repo, "for-each-ref");
    branches = list();
    assert.deepEqual([branches[0].name, branches[0].commitOid, branches[0].subject, branches[0].continuesHandoff], ["claude/fix", fixed, "Fix it", true]);
    assert.ok(branches[0].committedAt);
    assert.equal(branches.find((b) => b.name === "claude/unrelated")?.continuesHandoff, undefined);
    assert.equal(branchToOffer(branches, wip), "claude/fix");
    assert.equal(run(repo, "for-each-ref"), refs, "listing moves no ref");

    // Work pushed to the sent branch itself counts too.
    run(cloud, "push", "origin", "--delete", "claude/fix");
    run(cloud, "push", "origin", `claude/fix:${wip}`);
    branches = list();
    assert.deepEqual([branches[0].name, branches[0].continuesHandoff, branches[0].sentCopy], [wip, true, undefined]);
  } finally {
    service?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a branch is offered by itself only when there's no doubt which one", () => {
  const b = (name: string, over = {}) => ({ name, commitOid: "a".repeat(40), kind: "other" as const, ...over });
  assert.equal(branchToOffer([b("main", { isDefault: true })], ""), "");
  assert.equal(branchToOffer([b("one"), b("main", { isDefault: true })], ""), "one");
  assert.equal(branchToOffer([b("one"), b("two")], ""), "");
  assert.equal(branchToOffer([b("one"), b("two")], "two"), "two");
});

test("Leaving desk sees a move made from the chat's own dialog and won't move it again", () => {
  const rows = buildLeavingDeskCandidates(projectsWith({ id: "one", type: "claude" }), {}, new Set());
  const picks: DeskPicks = { one: { selected: true, goal: "g", warnings: [], status: { kind: "idle" } } };
  const at = (over: Partial<HandoffRecordV1>, own = picks, reviewing: string | null = null) =>
    withMovesElsewhere(own, { h: record({ sourceTerminalId: "one", ...over }) }, NOW, reviewing);

  const moved = at({ status: "active", stage: "launching", targetTerminalId: "cloud-1" });
  assert.equal(moved.one.status.kind, "opened");
  assert.deepEqual(readyToMove(rows, moved), []);
  assert.equal(at({ status: "active", stage: "quiescing" }, picks, "one").one.status.kind, "moving");
  const paused = at({ status: "active", stage: "pushed" });
  assert.equal(paused.one.status.kind, "paused");
  assert.deepEqual(readyToMove(rows, paused), []);
  // Taken back, or from before the list opened: it can be moved.
  assert.equal(at({ status: "rolled_back" }).one.status.kind, "idle");
  assert.equal(at({ status: "committed", targetTerminalId: "cloud-1", createdAt: NOW - 1 }).one.status.kind, "idle");
  // The list's own failure clears once its dialog opens or rolls back the move.
  const failed: DeskPicks = { one: { ...picks.one, status: { kind: "not_opened", record: record(), error: "offline" } } };
  assert.equal(at({ status: "active", stage: "pushed" }, failed).one.status.kind, "not_opened");
  assert.equal(at({ status: "active", stage: "launching", targetTerminalId: "cloud-1" }, failed).one.status.kind, "opened");
  assert.equal(at({ status: "rolled_back" }, failed).one.status.kind, "rolled_back");
});

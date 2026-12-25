import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  createInitialCloudExecution,
  getAllVendorCloudProfiles,
  type CloudLaunchRequest,
  type CloudVendor,
  type ExecutionTargetV1,
  type ObservationV1,
} from "../shared/execution-target";
import {
  asLastKnown,
  buildCloudRequest,
  canOfferCloud,
  cloudOpensInChat,
  cloudStatus,
  resetCloudExecutionStore,
  useCloudExecutionStore,
} from "../src/stores/cloudExecutionStore";
import { CloudSessionBarView, cloudBarModel } from "../src/toolbar/chat/CloudSessionBar";
import { createCloudTerminalInScene } from "../src/actions/terminalSceneActions";
import { addCloudTerminal } from "../src/actions/dockActions";
import { useProjectStore } from "../src/stores/projectStore";

const NOW = 1_800_000_000_000;
const URLS: Record<CloudVendor, string> = {
  claude: "https://claude.ai/code/session_1",
  codex: "https://chatgpt.com/codex/tasks/1",
  antigravity: "https://antigravity.google/s/1",
};

function execution(
  provider: CloudVendor,
  location: { cloudSessionId?: string; cloudUrl?: string } = {},
  observation: Partial<ObservationV1> = {},
): ExecutionTargetV1 {
  const made = createInitialCloudExecution("t1", { provider, cwd: "/repo" }, NOW);
  assert.equal(made.location.kind, "vendor_cloud");
  return {
    ...made,
    location: { ...made.location, ...location } as ExecutionTargetV1["location"],
    observation: { ...made.observation, ...observation },
  };
}

function markup(exec: ExecutionTargetV1, profiles = getAllVendorCloudProfiles()): string {
  const model = cloudBarModel(exec, profiles);
  assert.ok(model);
  return renderToStaticMarkup(createElement(CloudSessionBarView, { terminalId: "t1", execution: exec, model }));
}

type CloudApi = Window["feynest"]["cloud"];
const globals = globalThis as { window?: unknown };
const realWindow = globals.window;

function withCloud(api: Partial<CloudApi>): void {
  globals.window = {
    feynest: {
      cloud: {
        listExecutions: async () => ({}),
        getProfiles: async () => getAllVendorCloudProfiles(),
        onExecutionChanged: () => () => {},
        ...api,
      },
    },
  };
}

function withProject(): void {
  useProjectStore.setState({
    projects: [
      {
        id: "p1",
        name: "repo",
        path: "/repo",
        collapsed: false,
        worktrees: [{ id: "w1", name: "main", path: "/repo", isPrimary: true, terminals: [] }],
      },
    ] as unknown as ReturnType<typeof useProjectStore.getState>["projects"],
    focusedProjectId: "p1",
    focusedWorktreeId: "w1",
  });
}

const terminals = () => useProjectStore.getState().projects[0].worktrees[0].terminals;

afterEach(() => {
  resetCloudExecutionStore();
  useProjectStore.setState({ projects: [], focusedProjectId: null, focusedWorktreeId: null });
  if (realWindow === undefined) delete globals.window;
  else globals.window = realWindow;
});

test("Cloud is offered for Claude, Codex and Antigravity only", () => {
  for (const type of ["claude", "codex", "antigravity"]) assert.equal(canOfferCloud({ type }), true, type);
  for (const type of ["opencode", "custom", "shell", "lazygit", "browser", undefined, null]) {
    assert.equal(canOfferCloud({ type }), false, String(type));
  }
  assert.equal(canOfferCloud({ type: "claude", hasCustomAgent: true }), false);
  assert.equal(canOfferCloud({ type: "claude", hasProfile: true }), false);
});

test("each vendor opens on the surface that's proven for it", () => {
  const profiles = getAllVendorCloudProfiles();
  assert.equal(profiles.codex.surface, "native_chat");
  assert.equal(profiles.claude.surface, "launch_and_link");
  assert.equal(profiles.antigravity.surface, "pty_terminal");
  assert.equal(cloudOpensInChat("codex"), true);
  assert.equal(cloudOpensInChat("claude"), false);
  assert.equal(cloudOpensInChat("antigravity"), false);
});

test("a launch request carries only what that vendor takes, and no blanks", () => {
  const all = { environmentId: " env_1 ", projectRef: " proj ", useLocalBundle: true };
  assert.deepEqual(buildCloudRequest("codex", "/repo", all, "p1"), { provider: "codex", cwd: "/repo", folderId: "p1", environmentId: "env_1" });
  assert.deepEqual(buildCloudRequest("claude", "/repo", all), { provider: "claude", cwd: "/repo", useLocalBundle: true });
  assert.deepEqual(buildCloudRequest("antigravity", "/repo", all), { provider: "antigravity", cwd: "/repo", projectRef: "proj" });
  assert.deepEqual(buildCloudRequest("codex", "/repo", { environmentId: "  " }), { provider: "codex", cwd: "/repo" });
});

test("the terminal is added only after main has the record, on the right surface", async () => {
  for (const [provider, chatMode] of [["codex", true], ["claude", false], ["antigravity", false]] as const) {
    withProject();
    let terminalsAtRegistration = -1;
    let registered: { id: string; req: CloudLaunchRequest } | null = null;
    withCloud({
      registerExecution: async (id, req) => {
        await Promise.resolve();
        terminalsAtRegistration = terminals().length;
        registered = { id, req };
        return createInitialCloudExecution(id, req, NOW, "mac-1");
      },
    });
    const created = await createCloudTerminalInScene({ projectId: "p1", worktreeId: "w1", cloud: { provider, cwd: "/repo" } });
    assert.equal(terminalsAtRegistration, 0, provider);
    assert.deepEqual(registered, { id: created.id, req: { provider, cwd: "/repo" } });
    const saved = terminals().find((terminal) => terminal.id === created.id);
    assert.equal(saved?.type, provider);
    assert.equal(saved?.chatMode, chatMode);
    assert.equal(saved?.execution?.ownership.authorityHostId, "mac-1");
  }
});

test("a launch main refuses, or can't record, adds no terminal", async () => {
  withProject();
  withCloud({
    registerExecution: async () => {
      throw new Error("refused");
    },
  });
  assert.equal(await addCloudTerminal("claude"), null);
  assert.equal(terminals().length, 0);
  assert.deepEqual(useCloudExecutionStore.getState().executions, {});

  globals.window = { feynest: {} };
  assert.equal(await addCloudTerminal("codex"), null);
  assert.equal(terminals().length, 0);
});

test("the store works without the Cloud API", async () => {
  const store = useCloudExecutionStore.getState();
  await store.hydrate();
  assert.equal(store.profiles.codex.provider, "codex");
  const made = await store.registerExecution("t1", { provider: "codex", cwd: "/repo" });
  assert.deepEqual(useCloudExecutionStore.getState().getForTerminal("t1"), made);
  assert.equal((await store.sendClaudeFollowUp("t1", "hi")).ok, false);
  assert.equal((await store.teleportClaude("t1", "/repo")).ok, false);
  assert.equal((await store.openVendorUrl(URLS.codex)).ok, false);
  assert.equal(store.getForTerminal("other"), null);
});

test("hydrating subscribes once, and a change heard meanwhile beats the list", async () => {
  let subscriptions = 0;
  let emit: Parameters<CloudApi["onExecutionChanged"]>[0] = () => {};
  let list: (value: Record<string, ExecutionTargetV1>) => void = () => {};
  withCloud({
    onExecutionChanged: (callback) => {
      subscriptions++;
      emit = callback;
      return () => {};
    },
    listExecutions: () => new Promise((resolve) => (list = resolve)),
  });
  const store = useCloudExecutionStore.getState();
  const waiting = Promise.all([store.hydrate(), store.hydrate()]);
  const newer = execution("codex", {}, { remoteState: "working" });
  emit({ terminalId: "t1", execution: newer });
  list({ t1: execution("codex"), t2: execution("claude") });
  await waiting;
  assert.equal(subscriptions, 1);
  assert.equal(store.getForTerminal("t1"), newer);
  assert.ok(store.getForTerminal("t2"));
});

test("only a vendor's own page is ever opened", async () => {
  const opened: string[] = [];
  withCloud({ openVendorUrl: async (url) => (opened.push(url), { ok: true }) });
  const store = useCloudExecutionStore.getState();
  assert.equal((await store.openVendorUrl("https://claude.ai.evil.test/x")).ok, false);
  assert.equal((await store.openVendorUrl("http://claude.ai/x")).ok, false);
  assert.equal((await store.openVendorUrl(URLS.claude)).ok, true);
  assert.deepEqual(opened, [URLS.claude]);
  const profiles = getAllVendorCloudProfiles();
  assert.equal(cloudBarModel(execution("claude", { cloudUrl: "https://evil.test" }), profiles)?.openUrl, null);
  assert.equal(cloudBarModel(execution("claude", { cloudUrl: URLS.claude }), profiles)?.openUrl, URLS.claude);
});

test("the bar is only for vendor Cloud sessions", () => {
  const profiles = getAllVendorCloudProfiles();
  assert.equal(cloudBarModel(null, profiles), null);
  assert.equal(cloudBarModel({ ...execution("codex"), location: { kind: "unknown", reason: "" } }, profiles), null);
});

test("Claude: consent note first, then follow up and bring back once linked", () => {
  const before = markup(execution("claude"));
  assert.match(before, /Approve folder trust and upload prompts in the terminal when asked\./);
  assert.doesNotMatch(before, /Queue follow-up|Bring to Mac|Open in Web/);
  const linked = markup(execution("claude", { cloudSessionId: "s1", cloudUrl: URLS.claude }));
  assert.match(linked, /Queue follow-up/);
  assert.match(linked, />Bring to Mac</);
  assert.match(linked, /clean git folder and uses some of your plan quota/);
  assert.match(linked, /Open in Web/);
  assert.doesNotMatch(linked, /Approve folder trust/);
});

test("Codex and Antigravity show their own notes and none of Claude's actions", () => {
  const codex = markup(execution("codex", { cloudSessionId: "s1", cloudUrl: URLS.codex }, { remoteState: "starting" }));
  assert.match(codex, /Starts in ~25 to 40s\. Do not retry while starting\./);
  assert.match(codex, /Local Mac tools \(browser tiles, Touch ID logins, local builds\) stay on your Mac/);
  const working = markup(execution("codex", { cloudSessionId: "s1" }, { remoteState: "working" }));
  assert.doesNotMatch(working, /Do not retry/);
  const antigravity = markup(execution("antigravity", { cloudSessionId: "s1", cloudUrl: URLS.antigravity }));
  assert.match(antigravity, /Mac hostname is visible to Google as default remote project name\./);
  for (const html of [codex, working, antigravity]) {
    // What was pushed can come back from any vendor; the conversation only from Claude.
    assert.match(html, />Bring to Mac</);
    assert.doesNotMatch(html, /Queue follow-up|Bringing the conversation back/);
  }
  assert.doesNotMatch(markup(execution("codex")), /Bring to Mac/);
});

test("an action whose operation isn't proven is not rendered", () => {
  const linked = execution("claude", { cloudSessionId: "s1", cloudUrl: URLS.claude });
  for (const support of ["experimental", "none"] as const) {
    const profiles = structuredClone(getAllVendorCloudProfiles());
    profiles.claude.ops.sendFollowUp.support = support;
    assert.doesNotMatch(markup(linked, profiles), /Queue follow-up/);
    assert.match(markup(linked, profiles), /Bringing the conversation back/);
    assert.equal(cloudBarModel(linked, profiles)?.bringBack, true);
    profiles.claude.ops.pullTranscript.support = support;
    assert.doesNotMatch(markup(linked, profiles), /Bringing the conversation back/);
    assert.equal(cloudBarModel(linked, profiles)?.bringBack, false);
  }
});

test("token usage is hidden where the profile says so", () => {
  const profiles = getAllVendorCloudProfiles();
  assert.equal(cloudBarModel(execution("codex"), profiles)?.hidesTokenUsage, true);
  assert.equal(cloudBarModel(execution("claude"), profiles)?.hidesTokenUsage, false);
  assert.equal(cloudBarModel(execution("antigravity"), profiles)?.hidesTokenUsage, false);
});

test("a Claude follow-up is queued, and Claude is never called finished", async () => {
  withCloud({ sendClaudeFollowUp: async () => ({ ok: true, status: "queued" }) });
  const store = useCloudExecutionStore.getState();
  assert.equal((await store.sendClaudeFollowUp("t1", "   ")).ok, false);
  assert.equal(useCloudExecutionStore.getState().queuedAt.t1, undefined);
  assert.equal((await store.sendClaudeFollowUp("t1", " go on ")).ok, true);
  assert.ok(useCloudExecutionStore.getState().queuedAt.t1);

  const ended = execution("claude", { cloudSessionId: "s1" }, { remoteState: "finished" });
  assert.deepEqual(cloudStatus(ended, NOW + 1, NOW + 2), { label: "", queued: true });
  assert.doesNotMatch(cloudStatus(ended, undefined, NOW).label, /Finished/);
  // Something heard since the follow-up takes over again.
  const later = execution("claude", { cloudSessionId: "s1" }, { remoteState: "working", lastConfirmedAt: NOW + 5 });
  assert.equal(cloudStatus(later, NOW + 1, NOW + 6).label, "Working in Cloud");
  // Codex reports its own turn ending.
  assert.match(cloudStatus(execution("codex", {}, { remoteState: "finished" }), undefined, NOW).label, /^Finished/);
});

test("a record restored with the terminal is only last known", () => {
  const label = cloudStatus(asLastKnown(execution("codex")), undefined, NOW + 120_000).label;
  assert.equal(label, "Last confirmed 2m ago");
});

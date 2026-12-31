import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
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
import { launchCloudTerminal } from "../src/actions/cloudLaunch";
import { currentManagerId, startCloudManager } from "../src/actions/managerSeat";
import { CloudStatusBadge, cloudIsActive, formatElapsed } from "../src/components/CloudGlyph";
import { useCanvasRegistryStore } from "../src/stores/canvasRegistryStore";
import { resetCloudExecutionStore, useCloudExecutionStore } from "../src/stores/cloudExecutionStore";
import { useProjectStore } from "../src/stores/projectStore";
import { CloudSessionBarView, cloudBarModel } from "../src/toolbar/chat/CloudSessionBar";

// Vite handles images and styles; Node can't load either, so the choosers that use them come in after this.
registerHooks({
  load: (url, context, next) =>
    /\.(png|svg|webp|css)$/.test(url) ? { format: "module", source: 'export default "";', shortCircuit: true } : next(url, context),
});
const { AgentLaunchOptions, CloudLaunchForm } = await import("../src/agents/AgentLaunchOptions");
const { dockEntry } = await import("../src/toolbar/dockEntries");

const saved = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v), removeItem: (k: string) => void saved.delete(k) },
});

const SRC = path.join(import.meta.dirname, "../src");
const globals = globalThis as { window?: unknown };
const realWindow = globals.window;

function execution(provider: CloudVendor, observation: Partial<ObservationV1> = {}, cloudSessionId?: string): ExecutionTargetV1 {
  const made = createInitialCloudExecution("t1", { provider, cwd: "/repo" });
  return {
    ...made,
    location: { ...made.location, ...(cloudSessionId ? { cloudSessionId } : {}) } as ExecutionTargetV1["location"],
    observation: { ...made.observation, ...observation },
  };
}

const badge = (exec: ExecutionTargetV1) => renderToStaticMarkup(createElement(CloudStatusBadge, { terminalId: "t1", execution: exec }));
const bar = (exec: ExecutionTargetV1) => {
  const model = cloudBarModel(exec, getAllVendorCloudProfiles());
  assert.ok(model);
  return renderToStaticMarkup(createElement(CloudSessionBarView, { terminalId: "t1", execution: exec, model }));
};

function withCloud(register: (id: string, req: CloudLaunchRequest) => Promise<ExecutionTargetV1>): void {
  globals.window = {
    feynest: {
      cloud: {
        listExecutions: async () => ({}),
        getProfiles: async () => getAllVendorCloudProfiles(),
        onExecutionChanged: () => () => {},
        registerExecution: register,
      },
    },
  };
}

function withProject(): void {
  useProjectStore.setState({
    projects: [
      { id: "p1", name: "repo", path: "/repo", collapsed: false, worktrees: [{ id: "w1", name: "main", path: "/repo", isPrimary: true, terminals: [] }] },
    ] as unknown as ReturnType<typeof useProjectStore.getState>["projects"],
    focusedProjectId: "p1",
    focusedWorktreeId: "w1",
  });
}

const terminals = () => useProjectStore.getState().projects[0].worktrees[0].terminals;
const seat = useCanvasRegistryStore.getState();

afterEach(() => {
  resetCloudExecutionStore();
  useProjectStore.setState({ projects: [], focusedProjectId: null, focusedWorktreeId: null });
  useCanvasRegistryStore.setState({ canvases: seat.canvases, activeCanvasId: seat.activeCanvasId });
  if (realWindow === undefined) delete globals.window;
  else globals.window = realWindow;
});

test("a busy session has a moving ring and a running count; the rest are still", () => {
  const now = Date.now();
  const starting = badge(execution("codex", { remoteState: "starting", lastConfirmedAt: now - 12_000 }));
  assert.match(starting, /animate-spin/);
  assert.match(starting, /Starting in Cloud/);
  assert.match(starting, /· 1[2-4]s/);
  assert.match(badge(execution("codex", { remoteState: "working", lastConfirmedAt: now - 28_000 })), /Working in Cloud.*· (28|29|30)s/);

  const ready = badge(execution("codex", { remoteState: "idle" }));
  assert.match(ready, /Ready for your first prompt/);
  assert.doesNotMatch(ready, /animate-spin/);
  // Once there's a session, an idle one isn't waiting for its first message.
  assert.doesNotMatch(badge(execution("codex", { remoteState: "idle", reason: undefined }, "s1")), /first prompt/);
});

test("the count goes on from when the state began, not from the last thing heard", () => {
  const now = Date.now();
  const first = execution("codex", { remoteState: "working", lastConfirmedAt: now - 60_000 });
  useCloudExecutionStore.setState({ executions: { t1: first } });
  const later = { ...first, observation: { ...first.observation, lastConfirmedAt: now } };
  useCloudExecutionStore.setState({ executions: { t1: later } });
  assert.match(badge(later), /· 1m 0\ds/);
});

test("nothing spins for a session that isn't being heard from", () => {
  const working = { remoteState: "working" } as const;
  assert.equal(cloudIsActive(execution("codex", working)), true);
  assert.equal(cloudIsActive(execution("codex", { ...working, attachment: "detached" })), false);
  assert.equal(cloudIsActive(execution("codex", { ...working, certainty: "unknown" })), false);
  assert.equal(cloudIsActive(execution("codex", { ...working, lastConfirmedAt: Date.now() - 10 * 60_000 })), false);
});

test("elapsed time reads in seconds, then minutes", () => {
  assert.equal(formatElapsed(-5), "0s");
  assert.equal(formatElapsed(59_999), "59s");
  assert.equal(formatElapsed(65_000), "1m 05s");
});

test("the bar shows one hint at most, and a failure says why instead", () => {
  const hints = (html: string) => (html.match(/<p /g) ?? []).length;
  assert.equal(hints(bar(execution("codex", { remoteState: "starting" }))), 1);
  assert.equal(hints(bar(execution("claude"))), 1);
  assert.equal(hints(bar(execution("codex", { remoteState: "idle" }))), 0);
  const failed = bar(execution("claude", { remoteState: "failed", reason: "Not signed in" }));
  assert.match(failed, /tc-chip-err/);
  assert.match(failed, /Not signed in/);
  assert.doesNotMatch(failed, /Approve folder trust/);
});

test("Claude can't start in Cloud without a task; Codex and Antigravity can", () => {
  const form = (id: "claude" | "codex" | "antigravity") =>
    renderToStaticMarkup(createElement(CloudLaunchForm, { entry: dockEntry(id), onLaunch: () => {} }));
  const button = (html: string) => /<button[^>]*data-tone="primary"[^>]*>/.exec(html)?.[0] ?? "";
  const claude = form("claude");
  assert.match(claude, /Task description/);
  assert.match(claude, /What should Claude work on in Cloud\?/);
  assert.match(button(claude), /disabled/);
  assert.match(claude, />Start Claude Code in Cloud</);
  for (const [id, label] of [["codex", "Start Codex in Cloud"], ["antigravity", "Start Antigravity in Cloud"]] as const) {
    const html = form(id);
    assert.ok(html.includes(label));
    assert.doesNotMatch(html, /Task description/);
    assert.doesNotMatch(button(html), /disabled/);
  }
});

test("a chooser opened on Cloud keeps Local one press away, and says what a Cloud manager can't do", () => {
  const html = renderToStaticMarkup(
    createElement(AgentLaunchOptions, {
      label: "Codex",
      entry: dockEntry("codex"),
      folders: [{ projectId: "p1", worktreeId: "w1", label: "repo" }],
      profiles: [],
      initialTarget: "cloud",
      cloudNote: "Cloud Managers run on vendor VMs",
      onLaunch: () => {},
      onLaunchCloud: () => {},
    }),
  );
  assert.match(html, /data-seg-val="local"/);
  assert.match(html, /Cloud Managers run on vendor VMs/);
});

test("a launch from the canvas carries the prompt and is placed where it was asked for", async () => {
  withProject();
  let request: CloudLaunchRequest | null = null;
  withCloud(async (id, req) => {
    request = req;
    return createInitialCloudExecution(id, req);
  });
  const created = await launchCloudTerminal("claude", { projectId: "p1", worktreeId: "w1" }, { input: { prompt: "Fix it" }, position: { x: 4000, y: 3000 } });
  assert.ok(created);
  assert.equal((request as CloudLaunchRequest | null)?.prompt, "Fix it");
  const tile = terminals().find((terminal) => terminal.id === created.id);
  assert.deepEqual([tile?.x, tile?.y], [4000, 3000]);
});

test("a Cloud manager takes the seat once it exists, and never when it's refused", async () => {
  useCanvasRegistryStore.setState({
    canvases: [{ id: "c1", name: "Desk" }] as unknown as ReturnType<typeof useCanvasRegistryStore.getState>["canvases"],
    activeCanvasId: "c1",
  });
  withProject();
  withCloud(async () => {
    throw new Error("refused");
  });
  assert.equal(await startCloudManager("claude", { input: { prompt: "Run it" } }), false);
  assert.equal(currentManagerId(), null);
  assert.equal(terminals().length, 0);

  withCloud(async (id, req) => createInitialCloudExecution(id, req));
  assert.equal(await startCloudManager("claude", { projectId: "p1", worktreeId: "w1", input: { prompt: "Run it" } }), true);
  assert.equal(currentManagerId(), terminals()[0].id);
});

test("a name on hover stays under every open menu", () => {
  const css = fs.readFileSync(path.join(SRC, "icons/pebbles/hoverLabel.css"), "utf8");
  assert.match(css, /#pb-tip \{[^}]*z-index: calc\(var\(--z-menu\) - 1\)/s);
});

test("a folder's + can be seen without hovering", () => {
  const source = fs.readFileSync(path.join(SRC, "toolbar/FolderAddMenu.tsx"), "utf8");
  const button = source.match(/ref=\{buttonRef\}[\s\S]*?className=\{`([^\n]*)`\}/)?.[1];
  assert.ok(button, "the + button's classes were found");
  // Always in full view: nothing fades or hides it until the row is pointed at.
  assert.doesNotMatch(button, /opacity-|invisible|hidden/);
});

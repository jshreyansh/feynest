import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  collectWorkdeskProcesses,
  detectLocalServerUrl,
} from "../src/toolbar/chat/localServerModel";
import type { ProjectData } from "../src/types";
import type { EffectiveFolderConfig } from "../shared/folder-config";
import type { ScheduleDefinition } from "../shared/schedules";

describe("detectLocalServerUrl", () => {
  it("extracts localhost, 127.0.0.1, 0.0.0.0, and IPv6 local URLs cleanly", () => {
    assert.deepEqual(detectLocalServerUrl("Local:   http://localhost:3000/"), {
      url: "http://localhost:3000",
      label: "localhost:3000",
      port: 3000,
    });
    assert.deepEqual(detectLocalServerUrl("Server listening on http://127.0.0.1:4000/api"), {
      url: "http://localhost:4000",
      label: "localhost:4000",
      port: 4000,
    });
    assert.deepEqual(detectLocalServerUrl("Ready at http://0.0.0.0:5173"), {
      url: "http://localhost:5173",
      label: "localhost:5173",
      port: 5173,
    });
    assert.deepEqual(detectLocalServerUrl("https://[::1]:8443/app"), {
      url: "https://localhost:8443",
      label: "localhost:8443",
      port: 8443,
    });
  });

  it("detects listening announcements and common port CLI flags", () => {
    assert.equal(detectLocalServerUrl("vite --port 4173")?.label, "localhost:4173");
    assert.equal(detectLocalServerUrl("PORT=3005 next dev")?.label, "localhost:3005");
    assert.equal(detectLocalServerUrl("App listening on port 8080")?.label, "localhost:8080");
    assert.equal(detectLocalServerUrl("Running unit tests (42 passed)"), null);
    assert.equal(detectLocalServerUrl(""), null);
  });
});

describe("collectWorkdeskProcesses", () => {
  it("collects running folder actions, standalone local dev servers, and active schedules", () => {
    const project = {
      id: "proj-1",
      name: "tacit",
      path: "/Users/openclaw/tacit",
      worktrees: [
        {
          id: "wt-1",
          name: "main",
          path: "/Users/openclaw/tacit",
          isPrimary: true,
          terminals: [
            {
              id: "term-dev",
              title: "Dev — tacit",
              type: "shell",
              ptyId: 101,
              status: "running",
              folderScript: { repoPath: "/Users/openclaw/tacit", scriptId: "dev", branch: "main", isPrimary: true },
            },
            {
              id: "term-build",
              title: "Build — tacit",
              type: "shell",
              ptyId: 102,
              status: "running",
              folderScript: { repoPath: "/Users/openclaw/tacit", scriptId: "build", branch: "main", isPrimary: true },
            },
            {
              id: "term-agent-srv",
              title: "Local preview",
              type: "shell",
              ptyId: 103,
              status: "running",
            },
            {
              id: "term-plain",
              title: "Shell",
              type: "shell",
              ptyId: 104,
              status: "running",
            },
          ],
        },
      ],
    } as unknown as ProjectData;

    const folderConfig = {
      scripts: [
        { id: "dev", name: "Dev Server", command: "pnpm dev", kind: "dev", openBrowserUrl: "http://localhost:$FEYNEST_PORT" },
        { id: "build", name: "Production Build", command: "pnpm build", kind: "build" },
      ],
    } as unknown as EffectiveFolderConfig;

    const schedule = {
      id: "sched-1",
      workdeskId: "desk-1",
      hostId: "host-1",
      title: "Nightly E2E check",
      prompt: "Run tests",
      cron: "0 2 * * *",
      timezone: "UTC",
      agent: { harness: "claude" },
      enabled: true,
      workspaceMode: "reuse",
      permissionProfile: "default",
    } as unknown as ScheduleDefinition;

    const summary = collectWorkdeskProcesses({
      projects: [project],
      runtimeByTerminal: {
        "term-dev": { ptyId: 101, status: "running" },
        "term-build": { ptyId: 102, status: "running" },
        "term-agent-srv": { ptyId: 103, status: "running" },
        "term-plain": { ptyId: 104, status: "running" },
      },
      getFolderConfig: () => folderConfig,
      readTail: (id) =>
        id === "term-agent-srv"
          ? ["ready - started server on http://localhost:4000"]
          : id === "term-plain"
            ? ["$ git status", "nothing to commit"]
            : null,
      schedules: [schedule],
      runningScheduleIds: { "sched-1": true },
    });

    assert.equal(summary.runningCount, 3);
    assert.equal(summary.items.length, 3);
    const dev = summary.items.find((i) => i.terminalId === "term-dev")!;
    assert.equal(dev.title, "Dev Server");
    assert.ok(dev.server?.label.startsWith("localhost:"));
    const build = summary.items.find((i) => i.terminalId === "term-build")!;
    assert.equal(build.title, "Production Build");
    assert.equal(build.server, null);
    const srv = summary.items.find((i) => i.terminalId === "term-agent-srv")!;
    assert.equal(srv.kind, "dev_server");
    assert.equal(srv.server?.url, "http://localhost:4000");
    assert.equal(summary.schedules.length, 1);
    assert.equal(summary.schedules[0].name, "Nightly E2E check");
  });
});

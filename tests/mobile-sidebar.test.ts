import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import type { MobileFolder, MobilePastSession, MobileThread, MobileWorkdesk } from "../shared/mobile-protocol";
import { emptyInbox } from "../mobile/app/src/chat/threadInboxModel";
import {
  dedupeFolders,
  folderDisplayName,
  matchesSidebarFilter,
  searchSidebar,
  sidebarThreads,
  sidebarUsage,
  threadFolderLabel,
} from "../mobile/app/src/ui/workdesk/sidebarModel";

const now = Date.parse("2026-12-31T12:00:00Z");
const inbox = {
  ...emptyInbox(now),
  settled: {
    settledOne: now,
  },
};

const thread = (id: string, over: Partial<MobileThread> = {}): MobileThread => ({
  terminalId: id,
  name: id,
  workdeskId: "studio",
  workdeskName: "Studio",
  folderId: "app",
  agent: "codex",
  isManager: false,
  chat: true,
  running: true,
  busy: false,
  openAsks: 0,
  lastAt: new Date(now - 1000).toISOString(),
  ...over,
});

const past = (key: string, over: Partial<MobilePastSession> = {}): MobilePastSession => ({
  sessionKey: key,
  sessionId: `sid-${key}`,
  agent: "claude",
  title: `Past ${key}`,
  folderId: "app",
  folderName: "orchard",
  startedAt: new Date(now - 86_400_000).toISOString(),
  lastActivityAt: new Date(now - 7_200_000).toISOString(),
  canContinue: true,
  ...over,
});

const workdesk = (threads: MobileThread[], folders?: MobileFolder[]): MobileWorkdesk => ({
  workdeskId: "studio",
  name: "Studio",
  active: true,
  managerId: "manager",
  folders: folders ?? [
    {
      folderId: "app",
      projectName: "orchard",
      isPrimary: true,
    },
    {
      folderId: "phone",
      projectName: "orchard-mobile",
      isPrimary: false,
    },
  ],
  threads,
  taskCounts: {
    needs: 0,
    working: 0,
    next: 0,
    done: 0,
    total: 0,
  },
  openAsks: 0,
  artifactCount: 0,
  noteCount: 0,
});

test("unified flat sidebar partitions live threads once and deduplicates past sessions without folder accordions", () => {
  const wd = workdesk([
    thread("manager", { isManager: true }),
    thread("quiet"),
    thread("working", { busy: true }),
    thread("needs", { openAsks: 1 }),
    thread("terminal", { chat: false }),
    thread("settledOne"),
    thread("orphan", { folderId: "removed", folderName: "Old folder" }),
    thread("legacy", { folderId: undefined }),
  ]);
  const sections = sidebarThreads(wd, inbox, now, null, [past("p1"), past("p2"), past("p1")]);
  assert.deepEqual(
    sections.active.map((t) => t.terminalId),
    ["needs", "working", "quiet", "orphan", "legacy"],
  );
  assert.deepEqual(
    sections.terminals.map((t) => t.terminalId),
    ["terminal"],
  );
  assert.deepEqual(
    sections.settled.map((t) => t.terminalId),
    ["settledOne"],
  );
  assert.deepEqual(
    sections.past.map((p) => p.sessionKey),
    ["p1", "p2"],
  );
  const allLive = [...sections.active, ...sections.terminals, ...sections.settled];
  assert.equal(allLive.length, 7);
  assert.equal(new Set(allLive.map((t) => t.terminalId)).size, 7);
});

test("folder labels and picker deduplication prevent duplicate project names", () => {
  const deduped = dedupeFolders([
    { folderId: "a", projectName: "tacit", isPrimary: true },
    { folderId: "a", projectName: "tacit", isPrimary: true },
    { folderId: "b", projectName: "tacit", isPrimary: false },
    { folderId: "c", projectName: "tacit", worktreeName: "feat/history", isPrimary: false },
    { folderId: "d", projectName: "tacit-business", isPrimary: true },
  ]);
  assert.deepEqual(
    deduped.map((f) => folderDisplayName(f)),
    ["tacit", "tacit · feat/history", "tacit-business"],
  );

  const wd = workdesk([], deduped);
  assert.equal(threadFolderLabel(thread("t1", { folderId: "c", folderName: undefined }), wd), "tacit · feat/history");
  assert.equal(threadFolderLabel(thread("t2", { folderId: "a", folderName: "tacit" }), wd), "tacit");
});

test("new activity wakes a settled chat and filters recognize terminal and Cloud attention", () => {
  const wd = workdesk([
    thread("settledOne", {
      lastAt: new Date(now + 1000).toISOString(),
      busy: true,
    }),
  ]);
  assert.equal(sidebarThreads(wd, inbox, now, null).settled.length, 0);
  assert.equal(matchesSidebarFilter(wd.threads[0], "run", inbox), true);
  assert.equal(
    matchesSidebarFilter(
      thread("term", {
        chat: false,
        terminalActivity: "waiting",
      }),
      "need",
      inbox,
    ),
    true,
  );
  assert.equal(
    matchesSidebarFilter(
      thread("unknown-terminal", {
        chat: false,
        busy: true,
      }),
      "run",
      inbox,
    ),
    false,
  );
  assert.equal(
    matchesSidebarFilter(
      thread("cloud", {
        execution: {
          kind: "vendor_cloud",
          remoteState: "waiting_human",
          attachment: "attached",
          certainty: "authoritative",
          lastConfirmedAt: now,
        },
      }),
      "need",
      inbox,
    ),
    true,
  );
});

test("live search includes reply text, settled chats, past sessions and folder names without duplicates", () => {
  const wd = workdesk([
    thread("manager", {
      isManager: true,
      lastReply: "Auth review",
    }),
    thread("login", {
      lastReply: "OAuth callback fixed",
    }),
    thread("settledOne", {
      name: "Old AUTH flow",
    }),
    thread("mobileWork", {
      folderId: "phone",
      name: "Drawer polish",
    }),
  ]);
  const sections = sidebarThreads(wd, inbox, now, null, [
    past("p-auth", { title: "Historical Auth migration", folderName: "orchard" }),
    past("p-other", { title: "Unrelated cleanup", folderName: "orchard-mobile" }),
  ]);
  const found = searchSidebar(wd, sections, "  AuTh  ");
  assert.deepEqual(
    found.active.map((t) => t.terminalId),
    ["manager", "login"],
  );
  assert.deepEqual(
    found.settled.map((t) => t.terminalId),
    ["settledOne"],
  );
  assert.deepEqual(
    found.past.map((p) => p.sessionKey),
    ["p-auth"],
  );

  const byFolder = searchSidebar(wd, sections, "orchard-mobile");
  assert.deepEqual(
    byFolder.active.map((t) => t.terminalId),
    ["mobileWork"],
  );
  assert.deepEqual(
    byFolder.past.map((p) => p.sessionKey),
    ["p-other"],
  );
  assert.equal(searchSidebar(wd, sections, "absent").active.length, 0);
});

test("mobile sidebar and history screens use Settled (never Archived) and contain zero sparkle icons", () => {
  const root = path.resolve(import.meta.dirname, "..");
  const files = [
    "mobile/app/src/ui/workdesk/WorkdeskDrawer.tsx",
    "mobile/app/src/ui/workdesk/ThreadActionsSheet.tsx",
    "mobile/app/src/ui/workdesk/ThreadRow.tsx",
    "mobile/app/src/ui/workdesk/sidebarModel.ts",
    "mobile/app/src/app/past.tsx",
  ];
  for (const rel of files) {
    const src = fs.readFileSync(path.join(root, rel), "utf8");
    assert.equal(/\bArchived\b|Archive thread/.test(src), false, `${rel} must not use Archived wording`);
    assert.equal(/\bSparkles?\b|[✦✨]/.test(src), false, `${rel} must not use sparkle icons`);
  }
});

test("usage glance distinguishes unavailable, fresh and cached five-hour windows", () => {
  assert.deepEqual(
    sidebarUsage({
      accounts: [],
      quotas: [],
    }),
    {
      label: "—",
      stale: false,
    },
  );
  assert.deepEqual(
    sidebarUsage({
      accounts: [],
      quotas: [
        {
          hostId: "mac",
          hostName: "Mac",
          provider: "codex",
          fiveHourPct: 53,
          fetchedAt: now,
          stale: true,
        },
      ],
    }),
    {
      label: "53%",
      stale: true,
    },
  );
  const account = {
    hostId: "mac",
    hostName: "Mac",
    id: "one",
    harness: "codex" as const,
    label: "Codex",
    status: "connected" as const,
    fiveHour: {
      usedPct: 64.8,
    },
  };
  assert.deepEqual(
    sidebarUsage({
      accounts: [
        account,
        {
          ...account,
          id: "two",
          fiveHour: {
            usedPct: 80,
          },
        },
      ],
      quotas: [],
    }),
    {
      label: "80%",
      stale: false,
    },
  );
});

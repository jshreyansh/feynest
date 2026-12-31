import assert from "node:assert/strict";
import test from "node:test";
import type { MobileThread, MobileWorkdesk } from "../shared/mobile-protocol";
import { emptyInbox } from "../mobile/app/src/chat/threadInboxModel";
import { matchesSidebarFilter, searchSidebar, sidebarFolders, sidebarUsage } from "../mobile/app/src/ui/workdesk/sidebarModel";
const now = Date.parse("2026-12-31T12:00:00Z");
const inbox = {
  ...emptyInbox(now),
  settled: {
    archived: now
  }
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
  ...over
});
const workdesk = (threads: MobileThread[]): MobileWorkdesk => ({
  workdeskId: "studio",
  name: "Studio",
  active: true,
  managerId: "manager",
  folders: [{
    folderId: "app",
    projectName: "orchard",
    isPrimary: true
  }, {
    folderId: "phone",
    projectName: "orchard-mobile",
    isPrimary: false
  }],
  threads,
  taskCounts: {
    needs: 0,
    working: 0,
    next: 0,
    done: 0,
    total: 0
  },
  openAsks: 0,
  artifactCount: 0,
  noteCount: 0
});
test("sidebar partitions each worker once, keeping active, terminal and archived groups inside its folder", () => {
  const wd = workdesk([thread("manager", {
    isManager: true
  }), thread("quiet"), thread("working", {
    busy: true
  }), thread("needs", {
    openAsks: 1
  }), thread("terminal", {
    chat: false
  }), thread("archived"), thread("orphan", {
    folderId: "removed",
    folderName: "Old folder"
  }), thread("legacy", {
    folderId: undefined
  })]);
  const folders = sidebarFolders(wd, inbox, now, null);
  assert.deepEqual(folders[0].active.map(t => t.terminalId), ["needs", "working", "quiet"]);
  assert.deepEqual(folders[0].terminals.map(t => t.terminalId), ["terminal"]);
  assert.deepEqual(folders[0].archived.map(t => t.terminalId), ["archived"]);
  assert.equal(folders[1].name, "orchard-mobile");
  const all = folders.flatMap(f => [...f.active, ...f.terminals, ...f.archived]);
  assert.equal(all.length, 7);
  assert.equal(new Set(all.map(t => t.terminalId)).size, 7);
  assert.equal(folders.find(f => f.id === "removed")?.name, "Old folder");
});
test("new activity wakes an archived chat and filters recognize terminal and Cloud attention", () => {
  const wd = workdesk([thread("archived", {
    lastAt: new Date(now + 1000).toISOString(),
    busy: true
  })]);
  assert.equal(sidebarFolders(wd, inbox, now, null)[0].archived.length, 0);
  assert.equal(matchesSidebarFilter(wd.threads[0], "run", inbox), true);
  assert.equal(matchesSidebarFilter(thread("term", {
    chat: false,
    terminalActivity: "waiting"
  }), "need", inbox), true);
  assert.equal(matchesSidebarFilter(thread("unknown-terminal", {
    chat: false,
    busy: true
  }), "run", inbox), false);
  assert.equal(matchesSidebarFilter(thread("cloud", {
    execution: {
      kind: "vendor_cloud",
      remoteState: "waiting_human",
      attachment: "attached",
      certainty: "authoritative",
      lastConfirmedAt: now
    }
  }), "need", inbox), true);
});
test("live search includes reply text, archived chats, managers and folder names without duplicating a result", () => {
  const wd = workdesk([thread("manager", {
    isManager: true,
    lastReply: "Auth review"
  }), thread("login", {
    lastReply: "OAuth callback fixed"
  }), thread("archived", {
    name: "Old AUTH flow"
  })]);
  const folders = sidebarFolders(wd, inbox, now, null);
  const found = searchSidebar(wd, folders, "  AuTh  ");
  assert.deepEqual(found.active.map(t => t.terminalId), ["manager", "login"]);
  assert.deepEqual(found.archived.map(t => t.terminalId), ["archived"]);
  assert.equal(searchSidebar(wd, folders, "orchard-mobile").folders[0].id, "phone");
  assert.equal(searchSidebar(wd, folders, "absent").active.length, 0);
});
test("usage glance distinguishes unavailable, fresh and cached five-hour windows", () => {
  assert.deepEqual(sidebarUsage({
    accounts: [],
    quotas: []
  }), {
    label: "—",
    stale: false
  });
  assert.deepEqual(sidebarUsage({
    accounts: [],
    quotas: [{
      hostId: "mac",
      hostName: "Mac",
      provider: "codex",
      fiveHourPct: 53,
      fetchedAt: now,
      stale: true
    }]
  }), {
    label: "53%",
    stale: true
  });
  const account = {
    hostId: "mac",
    hostName: "Mac",
    id: "one",
    harness: "codex" as const,
    label: "Codex",
    status: "connected" as const,
    fiveHour: {
      usedPct: 64.8
    }
  };
  assert.deepEqual(sidebarUsage({
    accounts: [account, {
      ...account,
      id: "two",
      fiveHour: {
        usedPct: 80
      }
    }],
    quotas: []
  }), {
    label: "80%",
    stale: false
  });
});

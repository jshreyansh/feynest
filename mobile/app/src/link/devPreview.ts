import type { ChatMessage } from "../../../../shared/chat-transcript";
import type {
  MobileActivity,
  MobileApprovalAsk,
  MobileArtifactSummary,
  MobileManager,
  MobileNoteSummary,
  MobileQuestionAsk,
  MobileTaskDetail,
  MobileTaskSummary,
  MobileWorkdesk,
} from "../../../../shared/mobile-protocol";
import type { LinkState } from "./macLink";

/**
 * Dev-only realistic multi-workdesk fixture for Simulator QA:
 * - 6 workdesks (tests scalable Workdesk Picker with search)
 * - 5 waiting agents (tests compact 1-row Needs You strip without burying Manager)
 * - Full tasks board, task detail, artifacts, notes, and a heavy 40-turn thread
 */
export function buildDevPreviewState(opts: { skeleton?: boolean } = {}): Partial<LinkState> {
  const now = Date.now();
  const heavyMessages: ChatMessage[] = [];
  for (let i = 0; i < 20; i++) {
    const at = new Date(now - (20 - i) * 180_000).toISOString();
    heavyMessages.push({
      role: "user",
      id: `dev-u-${i}`,
      text: i === 19 ? "is it done ??" : `Check step ${i + 1} of the release build and confirm all tests pass.`,
      at,
    });
    const tools = Array.from({ length: 12 }, (_, j) => ({
      type: "tool" as const,
      key: `dev-k-${i}-${j}`,
      callId: `dev-c-${i}-${j}`,
      name: j % 3 === 0 ? "Bash" : j % 3 === 1 ? "Read" : "Edit",
      inputJson: "",
      input:
        j % 3 === 0
          ? { command: `pnpm test --filter mobile-step-${j}` }
          : { file_path: `/Users/openclaw/tacit/src/toolbar/chat/Component${j}.tsx` },
      status: "done" as const,
      output: `Passed 64 tests in ${(j + 1) * 12}ms`,
      subagentSteps: 0,
    }));
    heavyMessages.push({
      role: "assistant",
      id: `dev-a-${i}`,
      done: true,
      outcome: "success",
      parts: [
        { type: "thinking", key: `dev-th-${i}`, text: `Inspecting turn ${i + 1} outputs and verifying build invariants.`, done: true },
        ...tools,
        {
          type: "text",
          key: `dev-tx-${i}`,
          done: true,
          text:
            i === 19
              ? [
                  "All checks passed and the build is green.",
                  "",
                  "- Upgraded all surfaces to Apple continuous squircles (`borderCurve: \"continuous\"`).",
                  "- Added reactive top `AgentOrb` with spring touch, hold-to-peek, and context sheet.",
                  "- Replaced loading blanks with smooth shimmer skeletons everywhere.",
                  "",
                  "| Surface | Status |",
                  "| --- | --- |",
                  "| Workdesk Drawer | 6 workdesks + pinned Manager |",
                  "| Needs You Strip | Compact 1-row for 5 waiting agents |",
                ].join("\n")
              : `Completed verification pass **#${i + 1}** across \`electron/mobile-bridge/bridge.ts\`.`,
        },
      ],
    });
  }

  const ask: MobileApprovalAsk = {
    kind: "approval",
    terminalId: "dev-live",
    requestId: "req-dev-1",
    at: new Date(now - 12_000).toISOString(),
    toolName: "Bash",
    readBack: "Run npx eas-cli update --channel production",
    detail: 'npx eas-cli update --channel production -m "Mobile v2 workdesk"',
    risk: "deploy",
    allowVia: ["face_id"],
  };

  const questionAsk: MobileQuestionAsk = {
    kind: "question",
    terminalId: "dev-question",
    requestId: "req-q-1",
    at: new Date(now - 8_000).toISOString(),
    secret: false,
    questions: [
      {
        id: "q1",
        header: "Tray behavior",
        question: "How should the question tray behave when you start typing in the main chat box?",
        multiSelect: false,
        allowOther: true,
        options: [
          {
            label: "Fold down to the compact lip",
            description: "Keeps full chat visible and lets you tap the lip to reopen",
            recommended: true,
          },
          {
            label: "Keep options pinned above the keyboard",
            description: "Best if you always answer before sending other chat messages",
          },
          {
            label: "Dismiss until manually reopened",
          },
        ],
      },
      {
        id: "q2",
        header: "Release timing",
        question: "Should we bundle Pebbles icons into v0.58.0 once you review them?",
        multiSelect: false,
        allowOther: true,
        options: [
          { label: "Yes, bundle with Mobile Bridge v2", recommended: true },
          { label: "Ship Mobile Bridge v2 first" },
        ],
      },
    ],
  };

  const activity: MobileActivity = {
    plan: [
      { text: "Extend E2EE protocol for Workdesks, Tasks & Artifacts", status: "done" },
      { text: "Upgrade AgentOrb & continuous squircle design system", status: "active" },
      { text: "Publish production OTA update", status: "pending" },
    ],
    jobs: [
      { id: "j1", kind: "shell", name: "Expo Metro bundler", state: "running", detail: "http://127.0.0.1:8081" },
      { id: "j2", kind: "agent", name: "Bridge Protocol QA", state: "done", summary: "64/64 unit tests green" },
    ],
    tasks: [{ id: "t125", n: 125, title: "Mobile v2 Workdesks, Spawn & Tasks", column: "working", partsDone: 4, partsTotal: 6 }],
  };

  const tasks: MobileTaskSummary[] = [
    {
      id: "t125",
      n: 125,
      workdeskId: "w1",
      title: "Mobile v2: Workdesks, All Threads, Spawn Agent & Tasks over E2EE relay",
      column: "needs",
      priority: "high",
      kind: "build",
      partsDone: 4,
      partsTotal: 6,
      doneWhenTotal: 5,
      doneWhenChecked: 4,
      openRequests: 1,
      activeAgents: ["Antigravity 11", "Codex Bridge"],
      updatedAt: new Date(now - 25_000).toISOString(),
    },
    {
      id: "t126",
      n: 126,
      workdeskId: "w1",
      title: "Stage 2: Interactive sandboxed WKWebView Artifacts in TestFlight build 18",
      column: "working",
      priority: "medium",
      kind: "build",
      partsDone: 1,
      partsTotal: 3,
      doneWhenTotal: 3,
      doneWhenChecked: 1,
      openRequests: 0,
      activeAgents: ["Claude Reviewer"],
      updatedAt: new Date(now - 600_000).toISOString(),
    },
    {
      id: "t120",
      n: 120,
      workdeskId: "w1",
      title: "Index panel redesign with Settled fold & tool strip",
      column: "done",
      priority: "medium",
      kind: "build",
      partsDone: 6,
      partsTotal: 6,
      doneWhenTotal: 4,
      doneWhenChecked: 4,
      openRequests: 0,
      activeAgents: [],
      updatedAt: new Date(now - 86_400_000).toISOString(),
    },
  ];

  const taskDetail: MobileTaskDetail = {
    ...tasks[0],
    body: "Upgrade Feynest Mobile from a flat Managers list to a **Workdesk-first multi-agent app** over the existing E2EE Cloudflare relay.\n\n- Pin Workdesk Manager at top with compact 1-row Needs You strip\n- Allow spawning Claude, Codex, Antigravity & OpenCode on registered folders only",
    leaveAlone: "Do not redeploy the Cloudflare relay or add any cloud sign-in.",
    doneWhen: [
      { id: "d1", text: "All surfaces use Apple continuous squircles", checked: true, proofText: "Verified in GlassSurface & UI components" },
      { id: "d2", text: "Top AgentOrb reacts on touch & hold", checked: true, proofText: "Spring press + Dynamic Peek card + Context Sheet" },
      { id: "d3", text: "Shimmer skeleton loaders replace blank screens everywhere", checked: true },
      { id: "d4", text: "Production OTA published and verified on Simulator", checked: false },
    ],
    parts: [
      { id: "p1", text: "Extend E2EE protocol and Mac bridge", state: "done" },
      { id: "p2", text: "Build squircle design system, Orb, and skeletons", state: "done" },
      { id: "p3", text: "Build Workdesk drawer, Spawn, Tasks, Artifacts UI", state: "doing" },
    ],
    requests: [
      {
        id: "r1",
        kind: "approve",
        byName: "Antigravity 11",
        text: "Publish production OTA update for TestFlight build 17?",
        why: "All 64 tests and Simulator Dark/Light checks passed.",
        at: new Date(now - 20_000).toISOString(),
      },
    ],
    decisions: [{ id: "dec1", text: "How to share Artifacts?", answer: "Two-stage over existing E2EE relay (OTA previews first, WKWebView next)", at: new Date(now - 300_000).toISOString() }],
    report: null,
    messages: [],
  };

  const artifacts: MobileArtifactSummary[] = [
    {
      key: "a1",
      id: "art_mobilev2wd",
      workdeskId: "w1",
      title: "Feynest Mobile v2 · Workdesk & Multi-Agent",
      kind: "html",
      version: 2,
      updatedAt: new Date(now - 120_000).toISOString(),
      placeLabel: "tacit",
      hasThumbnail: true,
    },
    {
      key: "a2",
      id: "art_filespanel",
      workdeskId: "w1",
      title: "Finder-Style Files Panel Spec",
      kind: "html",
      version: 3,
      updatedAt: new Date(now - 7_200_000).toISOString(),
      placeLabel: "tacit",
      hasThumbnail: true,
    },
  ];

  const notes: MobileNoteSummary[] = [
    {
      id: "n1",
      workdeskId: "w1",
      title: "Release v0.58.0 Checklist",
      preview: "Bundle Mac bridge v2 + Antigravity inline image fix + sync feynest.si & README.",
      body: "# Release v0.58.0 Checklist\n\n- Bundle Mac bridge v2 (`list_workdesks`, `spawn_agent`, `list_tasks`, `list_artifacts`)\n- Sync `feynest.si`, GitHub README, and `llms.txt`.",
    },
  ];

  const workdesks: MobileWorkdesk[] = [
    {
      workdeskId: "w1",
      name: "Tacit dev",
      active: true,
      managerId: "dev-heavy",
      folders: [
        { folderId: "p1:wt1", projectName: "tacit", isPrimary: true },
        { folderId: "p1:wt2", projectName: "tacit", worktreeName: "feat/mobile-chat-polish", isPrimary: false },
        { folderId: "p2:wt1", projectName: "tacit-business", isPrimary: true },
      ],
      threads: [
        {
          terminalId: "dev-heavy",
          workdeskId: "w1",
          workdeskName: "Tacit dev",
          folderId: "p1:wt1",
          folderName: "tacit",
          name: "Workdesk Manager",
          agent: "claude",
          isManager: true,
          chat: true,
          running: true,
          busy: false,
          openAsks: 0,
          lastReply: "All checks passed and the build is green. Ready to publish OTA?",
          lastAt: new Date(now - 120_000).toISOString(),
        },
        {
          terminalId: "dev-live",
          workdeskId: "w1",
          workdeskName: "Tacit dev",
          folderId: "p1:wt2",
          folderName: "tacit · feat/mobile-chat-polish",
          name: "Antigravity 11",
          agent: "antigravity",
          isManager: false,
          chat: true,
          running: true,
          busy: true,
          openAsks: 1,
          lastReply: "Ready to push the OTA update to TestFlight.",
          lastAt: new Date(now - 15_000).toISOString(),
        },
        {
          terminalId: "dev-codex",
          workdeskId: "w1",
          workdeskName: "Tacit dev",
          folderId: "p1:wt1",
          folderName: "tacit",
          name: "Bridge Protocol Worker",
          agent: "codex",
          isManager: false,
          chat: true,
          running: true,
          busy: true,
          openAsks: 1,
          lastReply: "Waiting to run integration suite.",
          lastAt: new Date(now - 45_000).toISOString(),
        },
        {
          terminalId: "dev-opencode",
          workdeskId: "w1",
          workdeskName: "Tacit dev",
          folderId: "p2:wt1",
          folderName: "tacit-business",
          name: "Docs & Website Sync",
          agent: "opencode",
          isManager: false,
          chat: true,
          running: true,
          busy: false,
          openAsks: 1,
          lastReply: "Prepared release changelog diff.",
          lastAt: new Date(now - 300_000).toISOString(),
        },
        {
          terminalId: "dev-settled-1",
          workdeskId: "w1",
          workdeskName: "Tacit dev",
          folderId: "p1:wt1",
          folderName: "tacit",
          name: "Index Panel QA",
          agent: "claude",
          isManager: false,
          chat: true,
          running: false,
          busy: false,
          openAsks: 0,
          lastReply: "Verified dark & light screenshots.",
          lastAt: new Date(now - 7_200_000).toISOString(),
        },
      ],
      taskCounts: { needs: 1, working: 1, next: 0, done: 1, total: 3 },
      artifactCount: 2,
      noteCount: 1,
      openAsks: 3,
    },
    {
      workdeskId: "w2",
      name: "Content Factory",
      active: false,
      managerId: "dev-handoff",
      folders: [{ folderId: "p3:wt1", projectName: "launch-film", isPrimary: true }],
      threads: [
        {
          terminalId: "dev-handoff",
          workdeskId: "w2",
          workdeskName: "Content Factory",
          name: "Launch Film Director",
          agent: "codex",
          isManager: true,
          chat: true,
          running: true,
          busy: false,
          openAsks: 1,
          lastReply: "Applied all of Claude's Director QA fixes across the final cut.",
          lastAt: new Date(now - 3_600_000).toISOString(),
        },
      ],
      taskCounts: { needs: 1, working: 2, next: 3, done: 4, total: 10 },
      artifactCount: 4,
      noteCount: 2,
      openAsks: 1,
    },
    {
      workdeskId: "w3",
      name: "Relay Edge",
      active: false,
      managerId: "dev-r3",
      folders: [{ folderId: "p4:wt1", projectName: "feynest-relay", isPrimary: true }],
      threads: [
        {
          terminalId: "dev-r3",
          workdeskId: "w3",
          workdeskName: "Relay Edge",
          name: "Relay Guard",
          agent: "opencode",
          isManager: true,
          chat: true,
          running: true,
          busy: false,
          openAsks: 1,
          lastReply: "All room limits verified.",
        },
      ],
      taskCounts: { needs: 0, working: 1, next: 1, done: 2, total: 4 },
      artifactCount: 1,
      noteCount: 0,
      openAsks: 1,
    },
    {
      workdeskId: "w4",
      name: "Website & Growth",
      active: false,
      managerId: null,
      folders: [{ folderId: "p5:wt1", projectName: "feynest.si", isPrimary: true }],
      threads: [],
      taskCounts: { needs: 0, working: 0, next: 2, done: 6, total: 8 },
      artifactCount: 3,
      noteCount: 2,
      openAsks: 0,
    },
    {
      workdeskId: "w5",
      name: "iOS Native Lab",
      active: false,
      managerId: null,
      folders: [{ folderId: "p6:wt1", projectName: "mobile-app", isPrimary: true }],
      threads: [],
      taskCounts: { needs: 0, working: 1, next: 0, done: 3, total: 4 },
      artifactCount: 2,
      noteCount: 1,
      openAsks: 0,
    },
    {
      workdeskId: "w6",
      name: "Memory Research",
      active: false,
      managerId: null,
      folders: [{ folderId: "p7:wt1", projectName: "compounding-memory", isPrimary: true }],
      threads: [],
      taskCounts: { needs: 0, working: 0, next: 4, done: 5, total: 9 },
      artifactCount: 1,
      noteCount: 4,
      openAsks: 0,
    },
  ];

  const managers: MobileManager[] = workdesks
    .flatMap((wd) => wd.threads.filter((t) => t.isManager))
    .map((t) => ({
      terminalId: t.terminalId,
      workdeskId: t.workdeskId,
      workdeskName: t.workdeskName,
      name: t.name,
      agent: t.agent,
      chat: t.chat,
      running: t.running,
      busy: t.busy,
      openAsks: t.openAsks,
      ...(t.lastReply ? { lastReply: t.lastReply } : {}),
      ...(t.lastAt ? { lastAt: t.lastAt } : {}),
    }));

  if (opts.skeleton) {
    return {
      paired: {
        macId: "dev-mac",
        macName: "MacBook Air 9",
        macAgreeKey: "dev",
        roomId: "r".repeat(43),
        relayUrl: "https://feynest-relay.example.workers.dev",
      },
      connection: { kind: "connecting" },
      macOnline: false,
      workdesksLoaded: false,
      workdesks: [],
      managers: [],
      chats: { "dev-loading": { messages: [], running: false, asks: [], activity: null, pending: [], loaded: false } },
      notice: null,
    };
  }

  return {
    paired: {
      macId: "dev-mac",
      macName: "MacBook Air 9",
      macAgreeKey: "dev",
      roomId: "r".repeat(43),
      relayUrl: "https://feynest-relay.example.workers.dev",
    },
    connection: { kind: "live" },
    macOnline: true,
    macSupportsV2: true,
    workdesksLoaded: true,
    workdesks,
    activeWorkdeskId: "w1",
    lastChatId: "dev-heavy",
    managers,
    asks: [ask],
    tasksByWorkdesk: { w1: { loaded: true, items: tasks } },
    taskDetails: { "w1|t125": { loading: false, task: taskDetail } },
    artifactsByWorkdesk: { w1: { loaded: true, items: artifacts } },
    notesByWorkdesk: { w1: { loaded: true, items: notes } },
    chats: {
      "dev-heavy": { messages: heavyMessages, running: false, asks: [], activity, pending: [], loaded: true },
      "dev-live": {
        messages: [
          { role: "user", id: "lu1", text: "Fix the mobile chat hang and test it in the simulator.", at: new Date(now - 45_000).toISOString() },
          {
            role: "assistant",
            id: "la1",
            done: false,
            parts: [
              { type: "thinking", key: "lt1", text: "Checking Metro bundle and Simulator screenshot.", done: true },
              { type: "tool", key: "lt2", callId: "lc1", name: "Bash", inputJson: "", input: { command: "npx tsc --noEmit" }, status: "done", output: "0 errors", subagentSteps: 0 },
              { type: "tool", key: "lt3", callId: "lc2", name: "Bash", inputJson: "", input: { command: "npx eas-cli update --channel production" }, status: "running", subagentSteps: 0 },
            ],
          },
        ],
        running: true,
        asks: [ask],
        activity,
        pending: [],
        loaded: true,
      },
      "dev-handoff": { messages: heavyMessages.slice(-6), running: false, asks: [], activity: null, pending: [], loaded: true },
      "dev-question": { messages: heavyMessages.slice(-6), running: false, asks: [questionAsk], activity, pending: [], loaded: true },
    },
    notice: null,
  };
}

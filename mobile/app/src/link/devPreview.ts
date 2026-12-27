import type { ChatMessage } from "../../../../shared/chat-transcript";
import { formatLocalDateKey, shiftDateKey, usageRangeCacheKey } from "../../../../shared/usage-relay";
import { LOOKS_GOOD, taskAskId } from "../../../../shared/mobile-protocol";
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
  const later = (hours: number) => new Date(now + hours * 3_600_000).toISOString();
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
          ? { command: `pnpm test --filter module-${j}` }
          : { file_path: `~/workspace/studio-app/src/components/Panel${j}.tsx` },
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
        ...(i === 19
          ? [
              {
                type: "tool" as const,
                key: "dev-spawn-claude",
                callId: "dev-spawn-claude",
                name: "mcp__feynest__spawn_terminal",
                inputJson: "",
                input: { type: "claude", name: "Bridge QA Reviewer", prompt: "Audit mobile bridge tests and security bounds" },
                status: "done" as const,
                output: JSON.stringify({ ok: true, id: "dev-live", name: "Bridge QA Reviewer" }),
                subagentSteps: 0,
              },
              {
                type: "tool" as const,
                key: "dev-spawn-codex",
                callId: "dev-spawn-codex",
                name: "mcp__feynest__spawn_terminal",
                inputJson: "",
                input: { type: "codex", name: "Bridge Protocol Worker", prompt: "Build manager lifecycle & PTY worker sync" },
                status: "done" as const,
                output: JSON.stringify({ ok: true, id: "dev-codex", name: "Bridge Protocol Worker" }),
                subagentSteps: 0,
              },
            ]
          : []),
        {
          type: "text",
          key: `dev-tx-${i}`,
          done: true,
          text:
            i === 19
              ? [
                  "All checks passed and the build is green across desktop, Mac bridge, and mobile.",
                  "",
                  "### What shipped",
                  "- Switched assistant replies to borderless editorial typography on the canvas so wide tables and code blocks breathe.",
                  "- Fixed live streaming updates in-place so tool steps and partial text never duplicate or collapse on refresh.",
                  "- Added smooth bottom-fade truncation with **Show more** for long replies and task updates.",
                  "- Built the Claude Duet-style Tasks Board (`Important`, `Queued`, `Resolved`) and Swipeable Task Deck with top category switcher and dot pager.",
                  "",
                  "| Surface | Status |",
                  "| --- | --- |",
                  "| Chat Streaming | Deterministic IDs + in-place merge |",
                  "| Tasks Board | Grouped sections + inline Start + Add task |",
                  "| Swipeable Deck | Category switcher + dot pager + Reply bar |",
                  "",
                  "Everything is verified and ready for the staging release.",
                ].join("\n")
              : `Completed verification pass **#${i + 1}** across \`src/bridge/session.ts\`.`,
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
    readBack: "Run pnpm run deploy:staging",
    detail: "pnpm run deploy:staging --env preview",
    risk: "deploy",
    allowVia: ["face_id"],
  };

  const questionAsk: MobileQuestionAsk = {
    kind: "question",
    terminalId: "dev-opencode",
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
        question: "Should we bundle the refreshed icon set into v1.4 once review finishes?",
        multiSelect: false,
        allowOther: true,
        options: [
          { label: "Yes, bundle with v1.4", recommended: true },
          { label: "Ship bridge improvements first" },
        ],
      },
    ],
  };

  const activity: MobileActivity = {
    plan: [
      { text: "Extend E2EE protocol for Workdesks, Tasks & Artifacts", status: "done" },
      { text: "Upgrade design system & responsive layouts", status: "active" },
      { text: "Deploy v1.4 release to staging", status: "pending" },
    ],
    jobs: [
      { id: "j1", kind: "shell", name: "Local dev server", state: "running", detail: "http://127.0.0.1:8081" },
      { id: "j2", kind: "agent", name: "Bridge Protocol QA", state: "done", summary: "64/64 unit tests green" },
    ],
    tasks: [{ id: "t125", n: 125, title: "Workdesks, Spawn & Tasks Sync", column: "working", partsDone: 4, partsTotal: 6 }],
    settings: {
      models: [
        { id: "opus", label: "Opus", description: "For the hardest work", efforts: ["low", "medium", "high"], defaultEffort: "medium", isDefault: true },
        { id: "sonnet", label: "Sonnet", description: "Fast, for everyday work", efforts: ["low", "medium", "high"] },
      ],
      modes: [
        { id: "default", label: "Ask before edits", description: "Asks before changing files or running commands", needsFaceId: false },
        { id: "acceptEdits", label: "Accept edits", description: "Edits files without asking; still asks for commands", needsFaceId: true },
        { id: "plan", label: "Plan", description: "Reads and plans; changes nothing until you approve", needsFaceId: false },
      ],
      model: "opus",
      effort: "medium",
      mode: "default",
    },
  };

  const reviewAsk: MobileQuestionAsk = {
    kind: "question",
    terminalId: "dev-review",
    requestId: taskAskId("w1", "t120"),
    at: new Date(now - 30_000).toISOString(),
    secret: false,
    questions: [{ id: "rc1", header: "T-120", question: "The index panel is redesigned: settled work folds away and the tool strip stays in reach.", options: [{ label: LOOKS_GOOD, recommended: true }], multiSelect: false, allowOther: true, kind: "check" }],
  };

  const tasks: MobileTaskSummary[] = [
    {
      id: "t125",
      n: 125,
      workdeskId: "w1",
      title: "Workdesks, All Threads, Spawn Agent & Tasks over E2EE relay",
      bodyPreview: "Upgrade mobile companion to a workdesk-first multi-agent app with swipeable tasks and borderless chat.",
      column: "needs",
      priority: "high",
      kind: "build",
      partsDone: 4,
      partsTotal: 6,
      doneWhenTotal: 5,
      doneWhenChecked: 4,
      openRequests: 1,
      activeAgents: ["Antigravity", "Codex Bridge"],
      ownerTerminalId: "dev-live",
      ownerName: "Antigravity",
      statusSummary: "Deploy v1.4 release build to staging?",
      updatedAt: new Date(now - 25_000).toISOString(),
    },
    {
      id: "t126",
      n: 126,
      workdeskId: "w1",
      title: "Interactive sandboxed Artifacts viewer",
      bodyPreview: "Render live interactive HTML artifacts inside the mobile app with dark/light theme sync.",
      column: "working",
      priority: "medium",
      kind: "build",
      partsDone: 1,
      partsTotal: 3,
      doneWhenTotal: 3,
      doneWhenChecked: 1,
      openRequests: 0,
      activeAgents: ["Claude Reviewer"],
      ownerTerminalId: "dev-worker-1",
      ownerName: "Claude Reviewer",
      statusSummary: "Building sandboxed viewer bridge",
      updatedAt: new Date(now - 600_000).toISOString(),
    },
    {
      id: "t127",
      n: 127,
      workdeskId: "w1",
      title: "Add hands-free voice triage & Apple Watch complications",
      bodyPreview: "Stream natural voice turns with hands-free approval read-backs and wrist glances.",
      column: "next",
      priority: "medium",
      kind: "build",
      partsDone: 0,
      partsTotal: 3,
      doneWhenTotal: 2,
      doneWhenChecked: 0,
      openRequests: 0,
      activeAgents: [],
      updatedAt: new Date(now - 7_200_000).toISOString(),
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
    body: "Upgrade the companion experience to a **Workdesk-first multi-agent app** over an end-to-end encrypted relay.\n\n- Pin Workdesk Manager at top with compact Needs You strip\n- Allow spawning Claude, Codex, Antigravity & OpenCode on registered folders only",
    leaveAlone: "Keep all workspace files local-first with no cloud account sign-in.",
    doneWhen: [
      { id: "d1", text: "All surfaces use continuous squircles", checked: true, proofText: "Verified across dark & light modes" },
      { id: "d2", text: "Top AgentOrb reacts on touch & hold", checked: true, proofText: "Spring press + Peek card + Context Sheet" },
      { id: "d3", text: "Shimmer skeleton loaders replace blank screens everywhere", checked: true },
      { id: "d4", text: "Staging deployment verified across iPhone and Watch", checked: false },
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
        byName: "Antigravity",
        text: "Deploy v1.4 release build to staging?",
        why: "All 64 tests and Dark/Light checks passed.",
        at: new Date(now - 20_000).toISOString(),
      },
    ],
    decisions: [{ id: "dec1", text: "How to share Artifacts?", answer: "End-to-end encrypted snapshots with live dark/light previews", at: new Date(now - 300_000).toISOString() }],
    report: null,
    messages: [],
  };

  const artifacts: MobileArtifactSummary[] = [
    {
      key: "a1",
      id: "art_mobilev2wd",
      workdeskId: "w1",
      title: "Workdesk & Multi-Agent Architecture",
      kind: "html",
      version: 2,
      updatedAt: new Date(now - 120_000).toISOString(),
      placeLabel: "studio-app",
      hasThumbnail: true,
    },
    {
      key: "a2",
      id: "art_filespanel",
      workdeskId: "w1",
      title: "Files Panel Design Spec",
      kind: "html",
      version: 3,
      updatedAt: new Date(now - 7_200_000).toISOString(),
      placeLabel: "studio-app",
      hasThumbnail: true,
    },
  ];

  const notes: MobileNoteSummary[] = [
    {
      id: "n1",
      workdeskId: "w1",
      title: "Release v1.4 Checklist",
      preview: "Bundle Mac bridge v2 + inline image support + update docs & changelog.",
      body: "# Release v1.4 Checklist\n\n- Bundle Mac bridge v2 (`list_workdesks`, `spawn_agent`, `list_tasks`, `list_artifacts`)\n- Verify Apple Watch sync and complications\n- Update release changelog and docs",
    },
  ];

  const workdesks: MobileWorkdesk[] = [
    {
      workdeskId: "w1",
      name: "Studio App",
      active: true,
      managerId: "dev-heavy",
      folders: [
        { folderId: "p1:wt1", projectName: "studio-app", isPrimary: true },
        { folderId: "p1:wt2", projectName: "studio-app", worktreeName: "feat/chat-polish", isPrimary: false },
        { folderId: "p2:wt1", projectName: "docs-site", isPrimary: true },
      ],
      threads: [
        {
          terminalId: "dev-heavy",
          workdeskId: "w1",
          workdeskName: "Studio App",
          folderId: "p1:wt1",
          folderName: "studio-app",
          name: "Workdesk Manager",
          agent: "claude",
          isManager: true,
          chat: true,
          running: true,
          busy: false,
          openAsks: 0,
          lastReply: "All checks passed and the build is green. Ready to deploy to staging?",
          lastAt: new Date(now - 120_000).toISOString(),
        },
        {
          terminalId: "dev-live",
          workdeskId: "w1",
          workdeskName: "Studio App",
          folderId: "p1:wt2",
          folderName: "studio-app · feat/chat-polish",
          name: "Antigravity",
          agent: "antigravity",
          isManager: false,
          chat: true,
          running: true,
          busy: true,
          openAsks: 1,
          lastReply: "Ready to run the staging deploy command.",
          lastAt: new Date(now - 15_000).toISOString(),
        },
        {
          terminalId: "dev-codex",
          workdeskId: "w1",
          workdeskName: "Studio App",
          folderId: "p1:wt1",
          folderName: "studio-app",
          name: "Bridge Protocol Worker",
          agent: "codex",
          isManager: false,
          chat: false,
          canChat: true,
          parentTerminalId: "dev-heavy",
          running: true,
          busy: true,
          openAsks: 0,
          lastReply: "Running integration suite across E2EE bridge.",
          lastAt: new Date(now - 45_000).toISOString(),
        },
        {
          terminalId: "dev-opencode",
          workdeskId: "w1",
          workdeskName: "Studio App",
          folderId: "p2:wt1",
          folderName: "docs-site",
          name: "Docs & Release Sync",
          agent: "opencode",
          isManager: false,
          chat: true,
          running: true,
          busy: false,
          openAsks: 1,
          lastReply: "Waiting on your choice for tray behavior and v1.4 timing.",
          lastAt: new Date(now - 300_000).toISOString(),
        },
        {
          terminalId: "dev-settled-1",
          workdeskId: "w1",
          workdeskName: "Studio App",
          folderId: "p1:wt1",
          folderName: "studio-app",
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
      taskCounts: { needs: 1, working: 1, next: 1, done: 1, total: 4 },
      artifactCount: 2,
      noteCount: 1,
      openAsks: 2,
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
          canChat: true,
          running: false,
          busy: false,
          openAsks: 0,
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
        macId: "demo-mac",
        macName: "Sample Mac Studio",
        macAgreeKey: "demo",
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
      macId: "demo-mac",
      macName: "Sample Mac Studio",
      macAgreeKey: "demo",
      roomId: "r".repeat(43),
      relayUrl: "https://feynest-relay.example.workers.dev",
    },
    connection: { kind: "live" },
    macOnline: true,
    macSupportsV2: true,
    macFeatures: ["task_checks", "chat_settings"],
    workdesksLoaded: true,
    workdesks,
    activeWorkdeskId: "w1",
    lastChatId: "dev-heavy",
    managers,
    asks: [ask, questionAsk],
    tasksByWorkdesk: { w1: { loaded: true, items: tasks } },
    taskDetails: {
      "w1|t125": { loading: false, task: taskDetail },
      "w1|t120": {
        loading: false,
        task: {
          ...taskDetail,
          ...tasks.find((t) => t.id === "t120")!,
          requests: [{ id: "rc1", kind: "check", byName: "Codex", text: reviewAsk.questions[0].question, at: reviewAsk.at }],
          report: { summary: "Settled work folds away and the tool strip stays in reach.", left: "The Intel build hasn't been tried.", at: reviewAsk.at, byName: "Codex", reasons: ["One line wasn't checked", "Something is left"], files: [] },
        },
      },
    },
    artifactsByWorkdesk: { w1: { loaded: true, items: artifacts } },
    notesByWorkdesk: { w1: { loaded: true, items: notes } },
    chats: {
      "dev-heavy": { messages: heavyMessages, running: false, asks: [], activity, pending: [], loaded: true },
      "dev-live": {
        messages: [
          { role: "user", id: "lu1", text: "Fix the chat layout lag and verify all checks pass.", at: new Date(now - 45_000).toISOString() },
          {
            role: "assistant",
            id: "la1",
            done: false,
            parts: [
              { type: "thinking", key: "lt1", text: "Verifying bundle build and test suite.", done: true },
              { type: "tool", key: "lt2", callId: "lc1", name: "Bash", inputJson: "", input: { command: "npx tsc --noEmit" }, status: "done", output: "0 errors", subagentSteps: 0 },
              { type: "tool", key: "lt3", callId: "lc2", name: "Bash", inputJson: "", input: { command: "pnpm run deploy:staging" }, status: "running", subagentSteps: 0 },
            ],
          },
        ],
        running: true,
        asks: [ask],
        activity,
        pending: [],
        loaded: true,
      },
      "dev-opencode": {
        messages: [
          { role: "user", id: "oq1", text: "Review the v1.4 release notes and confirm tray options.", at: new Date(now - 320_000).toISOString() },
          {
            role: "assistant",
            id: "oa1",
            done: true,
            outcome: "success",
            parts: [
              { type: "text", key: "ot1", done: true, text: "I prepared the v1.4 release summary and have two quick questions before finalizing." },
            ],
          },
        ],
        running: false,
        asks: [questionAsk],
        activity,
        pending: [],
        loaded: true,
      },
      "dev-handoff": { messages: heavyMessages.slice(-6), running: false, asks: [], activity: null, pending: [], loaded: true },
      "dev-settled-1": { messages: heavyMessages.slice(-4), running: false, asks: [], activity: null, pending: [], loaded: true },
      "dev-r3": { messages: heavyMessages.slice(-4), running: false, asks: [], activity: null, pending: [], loaded: true },
      "dev-review": { messages: heavyMessages.slice(-6), running: false, asks: [reviewAsk], activity, pending: [], loaded: true },
      "dev-question": { messages: heavyMessages.slice(-6), running: false, asks: [questionAsk], activity, pending: [], loaded: true },
    },
    usageByRange: {
      [usageRangeCacheKey({ period: "today", startDate: formatLocalDateKey(new Date(now)), endDate: formatLocalDateKey(new Date(now)) })]: {
        loading: false,
        fetchedAt: now,
        snapshot: {
          v: 1,
          hostId: "demo-mac",
          hostName: "Sample Mac Studio",
          kind: "desktop",
          capturedAt: new Date(now).toISOString(),
          range: {
            period: "today",
            startDate: formatLocalDateKey(new Date(now)),
            endDate: formatLocalDateKey(new Date(now)),
          },
          totals: {
            sessions: 7,
            input: 410_000,
            output: 92_000,
            cacheRead: 1_850_000,
            cacheCreate5m: 120_000,
            cacheCreate1h: 0,
            totalTokens: 2_472_000,
            cost: 4.86,
          },
          buckets: [
            { key: "h:09", label: "09:00", hourStart: 9, input: 140_000, output: 30_000, cacheRead: 620_000, cacheCreate5m: 40_000, cacheCreate1h: 0, cost: 1.62, calls: 18 },
            { key: "h:11", label: "11:00", hourStart: 11, input: 270_000, output: 62_000, cacheRead: 1_230_000, cacheCreate5m: 80_000, cacheCreate1h: 0, cost: 3.24, calls: 34 },
          ],
          models: [
            { model: "claude-opus-4-6", input: 260_000, output: 58_000, cacheRead: 1_250_000, cacheCreate5m: 85_000, cacheCreate1h: 0, cost: 3.42, calls: 31 },
            { model: "gpt-5.4", input: 150_000, output: 34_000, cacheRead: 600_000, cacheCreate5m: 35_000, cacheCreate1h: 0, cost: 1.44, calls: 21 },
          ],
          projects: [
            { name: "feynest", key: "feynest", input: 310_000, output: 70_000, cacheRead: 1_400_000, cacheCreate5m: 90_000, cacheCreate1h: 0, cost: 3.74, calls: 40 },
            { name: "relay", key: "relay", input: 100_000, output: 22_000, cacheRead: 450_000, cacheCreate5m: 30_000, cacheCreate1h: 0, cost: 1.12, calls: 12 },
          ],
          quotas: [
            { provider: "claude", fiveHourPct: 34, sevenDayPct: 22, fetchedAt: now },
            { provider: "codex", fiveHourPct: 18, sevenDayPct: 12, fetchedAt: now },
          ],
          accounts: [
            { id: "demo-work", harness: "claude", label: "Work", email: "you@example.com", orgName: "Example", planTier: "Max 20x", status: "connected", isDefault: true, fiveHour: { usedPct: 34, resetsAt: later(2.2) }, sevenDay: { usedPct: 22, resetsAt: later(76) }, fetchedAt: now },
            { id: "demo-home", harness: "claude", label: "Personal", email: "me@example.com", planTier: "Pro", status: "near_limit", fiveHour: { usedPct: 86, resetsAt: later(0.7) }, sevenDay: { usedPct: 51, resetsAt: later(120) }, fetchedAt: now },
            { id: "demo-codex", harness: "codex", label: "Codex", email: "you@example.com", planTier: "Plus", status: "connected", fiveHour: { usedPct: 18, resetsAt: later(3.5) }, sevenDay: { usedPct: 12, resetsAt: later(140) }, fetchedAt: now },
            {
              id: "demo-agy", harness: "antigravity", label: "Antigravity", planTier: "Pro", status: "connected", fetchedAt: now,
              groups: [
                { name: "Gemini", fiveHour: { usedPct: 41, resetsAt: later(1.4) }, sevenDay: { usedPct: 30, resetsAt: later(90) } },
                { name: "Claude & GPT", fiveHour: { usedPct: 8, resetsAt: later(4) }, sevenDay: { usedPct: 12, resetsAt: later(90) } },
              ],
            },
          ],
          readOnlyHarnesses: [{ harness: "opencode", title: "OpenCode", detail: "2 active providers", connected: true }],
          apiConnections: [{ id: "demo-api", name: "OpenRouter", presetId: "openrouter", defaultModel: "qwen3-coder" }],
          // A quiet weekend now and then, and none in the last week.
          heatmap: Array.from({ length: 90 }, (_, i) => ({ date: shiftDateKey(formatLocalDateKey(new Date(now)), -i), busy: i < 9 || i % 7 < 5 ? 1 + ((i * 7 + 2) % 5) : 0 }))
            .filter((d) => d.busy > 0)
            .map((d) => ({ date: d.date, tokens: d.busy * 824_000, cost: d.busy * 1.62 })),
          streaks: { activeDays: 67, current: 12, longest: 12, lastActiveDate: formatLocalDateKey(new Date(now)) },
        },
      },
    },
    notice: null,
  };
}

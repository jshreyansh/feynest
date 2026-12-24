import test from "node:test";
import assert from "node:assert/strict";
import {
  agentOfSessionFile,
  filterTurns,
  mayBeRunningElsewhere,
  minutesSinceChange,
  linkNodeIds,
  messageCount,
  readerLayout,
  readerLeft,
  readerTitle,
  resumeCommand,
  turnsOf,
} from "../src/toolbar/sessionReaderModel";
import type { TimelineEvent } from "../shared/sessions";

function ev(index: number, type: TimelineEvent["type"], textPreview: string, timestamp = `2026-10-11T18:${String(30 + index).padStart(2, "0")}:00Z`): TimelineEvent {
  return { index, timestamp, type, textPreview };
}

const events: TimelineEvent[] = [
  ev(0, "user_prompt", "You've been assigned the workspace manager role for this canvas. Your tools come from…"),
  ev(1, "assistant_text", "Ready."),
  ev(2, "user_prompt", "<pasted_content>a log</pasted_content>\nRun the approval test twice"),
  ev(3, "tool_use", "$ touch a.txt"),
  ev(4, "tool_result", ""),
  ev(5, "assistant_text", "Done twice."),
  ev(6, "user_prompt", "send on opencode a hi"),
  ev(7, "assistant_text", "Sent."),
];

test("the agent comes from where its session files live, and so does the resume command", () => {
  assert.equal(agentOfSessionFile("/home/me/.claude/projects/-repo/abc.jsonl"), "claude");
  assert.equal(agentOfSessionFile("C:\\Users\\me\\.codex\\sessions\\2026\\10\\11\\rollout-x.jsonl"), "codex");
  assert.equal(agentOfSessionFile("/home/me/.local/share/opencode/opencode.db"), null);
  assert.equal(resumeCommand("claude", "abc"), "claude --resume abc");
  assert.equal(resumeCommand("codex", "abc"), "codex resume abc");
});

test("a manager session is named as one, and its turns list the briefing by name, not its text", () => {
  assert.deepEqual(readerTitle(events), { kind: "manager" });
  const turns = turnsOf(events, "r");
  assert.deepEqual(
    turns.map((t) => ({ id: t.messageId, text: t.text, briefing: t.briefing, n: t.promptIndex })),
    [
      { id: "ru0", text: "", briefing: true, n: 0 },
      { id: "ru2", text: "Run the approval test twice", briefing: false, n: 1 },
      { id: "ru6", text: "send on opencode a hi", briefing: false, n: 2 },
    ],
  );
  assert.deepEqual(filterTurns(turns, "OPENCODE hi").map((t) => t.messageId), ["ru6"]);
  assert.equal(filterTurns(turns, "").length, 3);
  assert.equal(messageCount(events), 6);
});

test("terminal ids in an agent's text become chips by name; closed ones say so; code blocks are left alone", () => {
  const describe = (id: string) => (id === "1792004559435-3" ? { label: "Opencode", open: true } : { label: "closed terminal", open: false });
  const text = "I sent hi to `1792004559435-3`, not 1792234561950-1.\n```\nid 1792004559435-3\n```";
  const out = linkNodeIds(text, describe);
  assert.ok(out.includes('[Opencode](#feynest-node=1792004559435-3 "1792004559435-3")'));
  assert.ok(out.includes('[closed terminal](#feynest-node=1792234561950-1 "1792234561950-1 (closed)")'));
  assert.ok(out.endsWith("```\nid 1792004559435-3\n```"));
  // Not an id: too short, or no count.
  assert.equal(linkNodeIds("pid 12345-1 and 1792004559435", describe), "pid 12345-1 and 1792004559435");
  // A name with brackets can't break the link.
  assert.ok(linkNodeIds("1792004559435-3", () => ({ label: "a [b]", open: true })).startsWith("[a \\[b\\]]"));
});

test("a preview line reads terminal ids as names and drops Markdown's marks", async () => {
  const { previewLine } = await import("../src/toolbar/sessionReaderModel");
  const names: Record<string, string> = { "1792010924415-1": "claude · gym plan" };
  assert.equal(
    previewLine("**Done.** Worker `1792010924415-1` is on it; see [the plan](file:///p.md).\n\n- next", (id) => names[id] ?? null),
    "Done. Worker claude · gym plan is on it; see the plan. next",
  );
  // A closed terminal keeps its id; long text is cut.
  assert.equal(previewLine("ask 1792000000000-3", () => null), "ask 1792000000000-3");
  assert.equal(previewLine("x".repeat(200), () => null, 10), "xxxxxxxxx…");
});

test("the reader keeps its turns beside the conversation while there's room, folds them below that, and turns its actions into icons when narrow", () => {
  assert.deepEqual(readerLayout(900, false), { turnsBeside: true, compact: false });
  assert.deepEqual(readerLayout(900, true), { turnsBeside: false, compact: false });
  // The reader beside a 560 chat and the Dev panel in a 1280 window: 618 inside its border.
  assert.deepEqual(readerLayout(618, false), { turnsBeside: true, compact: true });
  assert.deepEqual(readerLayout(560, false), { turnsBeside: false, compact: true });
  assert.deepEqual(readerLayout(360, false), { turnsBeside: false, compact: true });
  // Not measured yet: laid out as wide, not squeezed.
  assert.deepEqual(readerLayout(0, false), { turnsBeside: false, compact: false });
});

test("the reader opens after the side panel when it fits, over the panel when not, and never hides", () => {
  // 1280 wide, chat 560 docked, the Dev panel 360 open: 252 left after it.
  const room = { viewport: 1280, afterPanels: 1008, afterChat: 640, right: 20 };
  assert.equal(readerLeft(room), 640, "over the panel, beside the chat");
  assert.equal(readerLeft({ ...room, viewport: 1600 }), 1008, "room enough after the panel");
  assert.equal(readerLeft({ ...room, viewport: 960 }), 580, "over the chat's edge, still 360 wide");
  assert.equal(readerLeft({ ...room, viewport: 300 }), 0, "a window narrower than the reader: all of it");
});


test("a session changed minutes ago and not open in Feynest may still be running elsewhere", () => {
  const now = Date.parse("2026-11-16T12:00:00Z");
  assert.equal(mayBeRunningElsewhere("2026-11-16T11:58:30Z", null, now), true);
  assert.equal(mayBeRunningElsewhere("2026-11-16T11:54:00Z", null, now), false);
  // Open in a Feynest terminal: Feynest already knows where it runs.
  assert.equal(mayBeRunningElsewhere("2026-11-16T11:59:59Z", "term-1", now), false);
});

test("minutes since a change are whole and never negative", () => {
  const now = Date.parse("2026-11-16T12:00:00Z");
  assert.equal(minutesSinceChange("2026-11-16T11:57:10Z", now), 2);
  assert.equal(minutesSinceChange("2026-11-16T12:03:00Z", now), 0);
  assert.equal(minutesSinceChange("not a date", now), Number.POSITIVE_INFINITY);
});

test("linkNodeIds does not mangle prefixed browser/file ids inside feynest:// links", async () => {
  const { linkNodeIds } = await import("../src/toolbar/sessionReaderModel.ts");
  const text = "Check [The Internet](feynest://focus/browser-1798092529364-1) and worker 1798092529364-2.";
  const out = linkNodeIds(text, (id) => (id === "1798092529364-2" ? { label: "Claude", open: true } : { label: "closed terminal", open: false }));
  assert.ok(out.includes("feynest://focus/browser-1798092529364-1"), `should preserve browser link: ${out}`);
  assert.ok(!out.includes("browser-closed terminal"), `must not turn browser id into closed terminal: ${out}`);
  assert.ok(out.includes("[Claude](#feynest-node=1798092529364-2"), `should still link real terminal id: ${out}`);
});

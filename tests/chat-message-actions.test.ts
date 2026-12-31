import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { CHAT_REACTIONS, isReaction, REACTION_MEANING, REACTION_NAMES, reactionNote, withReaction } from "../shared/chat-reactions";
import { extractReplyExcerpt, formatQuotedReply, parseQuotedReply } from "../shared/chat-reply";
import { EMPTY_TRANSCRIPT, reduceChat } from "../shared/chat-transcript";
import {
  buildTurnIndexMap,
  canForkAtMessage,
  crossForkTarget,
  effectiveForkCapability,
  extractMessageCopyText,
  lastFinishedAssistantId,
  resolveMessageForkMode,
  turnIndexForMessage,
} from "../src/toolbar/chat/messageActionsModel";
import { buildCarryOverForkBrief, sliceTranscriptThroughMessage } from "../shared/chat-handoff";
import { acpForkCapability } from "../electron/manager-chat/acp-driver";
import { useChatDraftStore } from "../src/stores/chatDraftStore";

describe("expanded semantic reactions", () => {
  it("supports all 6 semantic reactions consistently across names and meanings", () => {
    assert.deepEqual(CHAT_REACTIONS, ["👍", "👀", "✅", "❤️", "🔥", "🤔"]);
    for (const emoji of CHAT_REACTIONS) {
      assert.equal(isReaction(emoji), true);
      assert.ok(REACTION_MEANING[emoji].length > 0);
      assert.ok(Object.values(REACTION_NAMES).includes(emoji));
    }
    assert.equal(isReaction("🚀"), false);
    const r1 = withReaction(undefined, "user", "🔥");
    assert.deepEqual(r1, { user: "🔥" });
    assert.equal(withReaction(r1, "user", null), undefined);
    const note = reactionNote([{ emoji: "🤔", excerpt: "Try approach B" }]);
    assert.match(note, /🤔 \(unsure, worth rethinking\)/);
  });
});

describe("quoted reply formatting and parsing", () => {
  it("strips markdown noise into a compact excerpt and round-trips cleanly", () => {
    const excerpt = extractReplyExcerpt("## Summary\n- Fixed `parts.tsx` and [link](https://example.com)\n```ts\nconst x = 1;\n```");
    assert.equal(excerpt, "Summary - Fixed parts.tsx and link [code]");

    const wire = formatQuotedReply(
      { messageId: "m-1", role: "assistant", authorLabel: "Claude", excerpt: "Fixed `parts.tsx`" },
      "Can we add a regression test too?",
    );
    assert.equal(wire, "> Replying to Claude: Fixed parts.tsx\n\nCan we add a regression test too?");

    const parsed = parseQuotedReply(wire);
    assert.deepEqual(parsed, {
      author: "Claude",
      quote: "Fixed parts.tsx",
      body: "Can we add a regression test too?",
    });
  });

  it("ignores normal messages and single-block quotes without a reply body", () => {
    assert.equal(parseQuotedReply("Hello world"), null);
    assert.equal(parseQuotedReply("> Just a quote"), null);
    assert.equal(formatQuotedReply(null, "  plain text  "), "plain text");
  });
});

describe("message actions view-model", () => {
  it("extracts clean prose from sequential assistant turns with tools and thinking", () => {
    const text = extractMessageCopyText("assistant", [
      { type: "text", text: "Checking the files first." },
      { type: "reasoning", text: "hidden thinking" },
      { type: "tool-call" },
      { type: "text", text: "Done — updated both files." },
    ]);
    assert.equal(text, "Checking the files first.\n\nDone — updated both files.");
  });

  it("copies the user's own reply body cleanly when the bubble contains a quoted reply", () => {
    const text = extractMessageCopyText("user", [
      { type: "text", text: "> Replying to Codex: Found 2 bugs\n\nFix the second one first." },
    ]);
    assert.equal(text, "Fix the second one first.");
  });

  it("maps turn indices accurately with manager briefings as Turn 0 and skips non-turn notes", () => {
    const messages = [
      { role: "note" as const, id: "n-brief", kind: "briefing" as const, text: "Briefing" },
      { role: "assistant" as const, id: "a-0", parts: [{ type: "text" as const, key: "k0", text: "Ready", done: true }], done: true },
      { role: "note" as const, id: "n-comp", kind: "compacted" as const },
      { role: "user" as const, id: "u-1", text: "First task", at: "2026-12-31T00:00:00Z" },
      { role: "assistant" as const, id: "a-1", parts: [{ type: "text" as const, key: "k1", text: "Done 1", done: true }], done: true },
      { role: "user" as const, id: "u-2", text: "Second task", at: "2026-12-31T00:01:00Z" },
      { role: "assistant" as const, id: "a-2", parts: [{ type: "text" as const, key: "k2", text: "Streaming...", done: false }], done: false },
    ];
    const turns = buildTurnIndexMap(messages);
    assert.equal(turnIndexForMessage(turns, "a-0"), 0);
    assert.equal(turnIndexForMessage(turns, "u-1"), 1);
    assert.equal(turnIndexForMessage(turns, "a-1"), 1);
    assert.equal(turnIndexForMessage(turns, "a-1:wake-0"), 1);
    assert.equal(turnIndexForMessage(turns, "u-2"), 2);
    assert.equal(turnIndexForMessage(turns, "n-comp"), null);
    assert.equal(lastFinishedAssistantId(messages), "a-1");
  });

  it("gates fork capability honestly per provider and granularity", () => {
    assert.equal(effectiveForkCapability("claude", { sessionId: null, capabilities: null }), null);
    assert.equal(effectiveForkCapability("claude", { sessionId: "s1", capabilities: null }), "turn");
    assert.equal(effectiveForkCapability("codex", { sessionId: "s2", capabilities: null }), "turn");
    assert.equal(effectiveForkCapability("antigravity", { sessionId: "s3", capabilities: null }), null);
    assert.equal(
      effectiveForkCapability("opencode", { sessionId: "s4", capabilities: { models: [], modes: [], fork: "latest" } }),
      "latest",
    );
    assert.equal(
      effectiveForkCapability("custom", { sessionId: "s5", capabilities: { models: [], modes: [], fork: "latest" } }),
      "latest",
    );

    assert.equal(canForkAtMessage({ forkCapability: "turn", isLatestFinishedAssistant: false, turnIndex: 0 }), true);
    assert.equal(canForkAtMessage({ forkCapability: "latest", isLatestFinishedAssistant: false, turnIndex: 0 }), false);
    assert.equal(canForkAtMessage({ forkCapability: "latest", isLatestFinishedAssistant: true, turnIndex: 0 }), true);
    assert.equal(canForkAtMessage({ forkCapability: null, isLatestFinishedAssistant: true, turnIndex: 0 }), false);

    assert.equal(crossForkTarget("claude"), "codex");
    assert.equal(crossForkTarget("codex"), "claude");
    assert.equal(crossForkTarget("opencode"), null);
    assert.equal(crossForkTarget("antigravity"), null);
  });
});

describe("ACP fork capability negotiation and transcript preservation", () => {
  it("detects ACP v1 sessionCapabilities.fork and v2 session.fork honestly", () => {
    assert.equal(acpForkCapability({}), undefined);
    assert.equal(acpForkCapability({ agentCapabilities: { sessionCapabilities: { fork: false } } }), undefined);
    assert.equal(acpForkCapability({ agentCapabilities: { sessionCapabilities: { fork: true } } }), "latest");
    assert.equal(acpForkCapability({ agentCapabilities: { sessionCapabilities: { fork: {} } } }), "latest");
    assert.equal(acpForkCapability({ agentCapabilities: { session: { fork: {} } } }), "latest");
  });

  it("preserves fork capability across transcript capability updates", () => {
    let t = EMPTY_TRANSCRIPT;
    t = reduceChat(t, { kind: "capabilities", models: [], modes: [], fork: "latest" });
    assert.equal(t.capabilities?.fork, "latest");
    // A subsequent capabilities update without fork preserves the established fork capability.
    t = reduceChat(t, { kind: "capabilities", models: [], modes: [] });
    assert.equal(t.capabilities?.fork, "latest");
  });
});

describe("chatDraftStore reply quote lifecycle", () => {
  it("stores and clears replyTo alongside draft lifecycle", () => {
    const store = useChatDraftStore.getState();
    store.setReplyTo("chat-reply-test", {
      messageId: "m-9",
      role: "assistant",
      authorLabel: "Claude",
      excerpt: "Look at line 42",
    });
    assert.equal(useChatDraftStore.getState().replies["chat-reply-test"]?.messageId, "m-9");

    store.clearDraft("chat-reply-test");
    assert.equal(useChatDraftStore.getState().replies["chat-reply-test"], undefined);
  });
});

describe("universal carry-over fork fallback", () => {
  it("resolves native-turn, native-latest, and honest carry-over fallback per message", () => {
    assert.equal(
      resolveMessageForkMode({ forkCapability: "turn", isLatestFinishedAssistant: false, turnIndex: 1, hasTranscript: true }),
      "native-turn",
    );
    assert.equal(
      resolveMessageForkMode({ forkCapability: "latest", isLatestFinishedAssistant: true, turnIndex: 1, hasTranscript: true }),
      "native-latest",
    );
    // Earlier message on an ACP tip-only agent falls back honestly to carry-over.
    assert.equal(
      resolveMessageForkMode({ forkCapability: "latest", isLatestFinishedAssistant: false, turnIndex: 0, hasTranscript: true }),
      "carry-over",
    );
    // Any ACP / Antigravity / OpenCode / Custom ACP agent without native session/fork gets carry-over.
    assert.equal(
      resolveMessageForkMode({ forkCapability: null, isLatestFinishedAssistant: true, turnIndex: 0, hasTranscript: true }),
      "carry-over",
    );
    assert.equal(
      resolveMessageForkMode({ forkCapability: null, isLatestFinishedAssistant: false, turnIndex: null, hasTranscript: false }),
      null,
    );
  });

  it("slices transcript strictly up to the branched message without leaking later turns", () => {
    const transcript = {
      ...EMPTY_TRANSCRIPT,
      messages: [
        { role: "user" as const, id: "u-1", text: "Design the auth middleware", at: "2026-12-31T00:00:00Z" },
        { role: "assistant" as const, id: "a-1", parts: [{ type: "text" as const, key: "k1", text: "Drafted JWT verifier in src/auth.ts" }], done: true },
        { role: "user" as const, id: "u-2", text: "SECRET_FUTURE_TURN_SHOULD_NOT_LEAK", at: "2026-12-31T00:05:00Z" },
        { role: "assistant" as const, id: "a-2", parts: [{ type: "text" as const, key: "k2", text: "Future reply" }], done: true },
      ],
    };

    const slicedWake = sliceTranscriptThroughMessage(transcript, "a-1:wake-0");
    assert.equal(slicedWake.messages.length, 2);

    const brief = buildCarryOverForkBrief({
      sourceLabel: "Antigravity",
      sourceModel: "Gemini Neon",
      workspacePath: "/repo",
      transcript,
      messageId: "a-1",
    });
    assert.match(brief.prompt, /Continued in new chat from Antigravity \(Gemini Neon\)/);
    assert.match(brief.prompt, /not a native provider-state fork/i);
    assert.match(brief.prompt, /Design the auth middleware/);
    assert.match(brief.prompt, /Drafted JWT verifier/);
    assert.doesNotMatch(brief.prompt, /SECRET_FUTURE_TURN_SHOULD_NOT_LEAK/);
    assert.match(brief.prompt, /wait for the user's next direction/i);

    const userBranch = buildCarryOverForkBrief({
      sourceLabel: "Goose",
      transcript,
      messageId: "u-1",
    });
    assert.match(userBranch.prompt, /Continue from the user request above/i);
  });
});

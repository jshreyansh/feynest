import test from "node:test";
import assert from "node:assert/strict";
import { formatElapsed, turnSeed, turnStartedAt, waitsOnYou, workingWord } from "../src/toolbar/chat/workingModel";

const user = (id: string, at: string, steered = false) => ({ role: "user" as const, id, text: "x", at, ...(steered ? { steered } : {}) });
const reply = { role: "assistant" as const, id: "a1", parts: [], done: false };

test("a turn's time runs from the message that started it, not one that steered it", () => {
  const messages = [user("u1", "2026-11-29T10:00:00Z"), reply, user("u2", "2026-11-29T10:00:30Z", true)];
  assert.equal(turnStartedAt({ messages, running: true }), Date.parse("2026-11-29T10:00:00Z"));
  assert.equal(turnSeed({ messages }), "u1");
  assert.equal(turnStartedAt({ messages, running: false }), null);
  assert.equal(turnStartedAt({ messages: [reply], running: true }), null);
});

test("the word holds for a turn and can differ between turns", () => {
  const words = ["Tinkering", "Pondering", "Noodling", "Brewing", "Untangling"];
  assert.equal(workingWord("u1", words), workingWord("u1", words));
  assert.ok(words.includes(workingWord("u1", words)));
  const seen = new Set(Array.from({ length: 40 }, (_, i) => workingWord(`m${i}`, words)));
  assert.ok(seen.size > 2, `only ${[...seen].join(", ")}`);
  assert.equal(workingWord("u1", []), "");
});

test("elapsed reads as seconds, then minutes, then hours", () => {
  assert.equal(formatElapsed(8_400), "8s");
  assert.equal(formatElapsed(65_000), "1m 05s");
  assert.equal(formatElapsed(3_725_000), "1h 02m");
  assert.equal(formatElapsed(-5), "0s");
});

test("asking you something shows instead of a word; a question for after the turn doesn't", () => {
  assert.equal(waitsOnYou({ approvals: [], questions: [] }), false);
  assert.equal(waitsOnYou({ approvals: [{ requestId: "r", toolName: "Bash", input: {} }], questions: [] }), true);
  assert.equal(waitsOnYou({ approvals: [], questions: [{ requestId: "q", questions: [], afterTurn: true }] }), false);
  assert.equal(waitsOnYou({ approvals: [], questions: [{ requestId: "q", questions: [] }] }), true);
});

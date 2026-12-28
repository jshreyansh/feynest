// A made-up long Claude Code session: replies with code and tables, and turns
// with many tool calls, the last one biggest, as real working sessions run.
import { randomUUID } from "node:crypto";

export const markdown = (i) => `### Finding ${i}\n\nThe **scheduler** reads \`state.json\` and [the docs](https://example.com/${i}) before it writes, so a burst of edits costs one save.\n\n- first point about \`module-${i}.ts\`\n- second point with *emphasis*\n\n\`\`\`ts\nexport function f${i}(a: number) {\n  return a + ${i};\n}\n\`\`\`\n\n| a | b |\n|---|---|\n| ${i} | ${i * 2} |\n\n`;

export function longSession(sessionId, cwd, { turns = 18, tools = 12, lastTools = 120, output = 2000 } = {}) {
  const lines = [];
  let parent = null, at = Date.now() - 3 * 3600_000;
  const add = (type, message, more = {}) => {
    const uuid = randomUUID();
    lines.push(JSON.stringify({ parentUuid: parent, isSidechain: false, type, message, uuid, timestamp: new Date((at += 1500)).toISOString(), userType: "external", entrypoint: "cli", cwd, sessionId, version: "2.1.999", gitBranch: "main", ...more }));
    parent = uuid;
  };
  const say = (content, stop) => add("assistant", { model: "fake", id: `msg_${randomUUID()}`, type: "message", role: "assistant", content: [content], stop_reason: stop, stop_sequence: null, usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 1000, output_tokens: 50 } });
  for (let t = 0; t < turns; t++) {
    add("user", { role: "user", content: `Please look into part ${t} and tell me what you find.` });
    const n = t === turns - 1 ? lastTools : tools;
    for (let i = 0; i < n; i++) {
      const id = `toolu_${randomUUID()}`;
      if (i % 6 === 0) say({ type: "text", text: `Looking at step ${i}.` }, "tool_use");
      say({ type: "tool_use", id, name: ["Read", "Bash", "Edit"][i % 3], input: [{ file_path: `/repo/src/f${i}.ts` }, { command: `rg thing${i} src` }, { file_path: `/repo/src/f${i}.ts`, old_string: "a", new_string: "b" }][i % 3] }, "tool_use");
      add("user", { role: "user", content: [{ tool_use_id: id, type: "tool_result", content: "line of output\n".repeat(output / 15), is_error: false }] });
    }
    say({ type: "text", text: Array.from({ length: 3 }, (_, i) => markdown(t * 3 + i)).join("") }, "end_turn");
  }
  return `${lines.join("\n")}\n`;
}

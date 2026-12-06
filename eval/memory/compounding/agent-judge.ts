/** Headless development adapter for the *same* assigned-agent prompt/schema. No tools or repository access. */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import type { JudgmentRequest } from "../../../electron/curator-judgment.ts";
export const AGENT_MODELS = { claude: "claude-sonnet-5-5", codex: "gpt-6.1-sol" } as const;
export const AGENT_REASONING = { claude: "default", codex: "default" } as const;
export type AgentCli = keyof typeof AGENT_MODELS;
let lastCodexStart=0;
export async function agentJudge(cli: AgentCli, request: JudgmentRequest, dir: string) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const schema = path.join(dir, "schema.json"), last = path.join(dir, "answer.json");
  fs.writeFileSync(schema, request.schema);
  fs.writeFileSync(path.join(dir, "prompt.txt"), request.prompt);
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("FEYNEST_") || k.startsWith("CLAUDE_CODE") || k === "CLAUDECODE") delete env[k];
  const args = cli === "claude" ? ["-p", "--model", AGENT_MODELS.claude, "--output-format", "json", "--json-schema", request.schema,
    "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}', "--tools", "", "--setting-sources", "project", "--no-session-persistence"]
    : ["exec", "--model", AGENT_MODELS.codex, "--json", "--ephemeral", "--ignore-user-config", "--ignore-rules", "--skip-git-repo-check",
      "--sandbox", "read-only", "--disable", "shell_tool", "--disable", "unified_exec", "-c", 'approval_policy="never"', "--output-schema", schema, "--output-last-message", last, "-"];
  // Keep sequential bursts below five ~27k-token Codex requests per minute.
  // Two initial bursts stalled without an answer after their fifth completion.
  const throttleMs=cli === "codex" ? Math.max(0,15000-(Date.now()-lastCodexStart)) : 0;
  if(throttleMs)await new Promise(resolve=>setTimeout(resolve,throttleMs));
  if(cli === "codex")lastCodexStart=Date.now();
  const start = performance.now();
  const child = spawn(cli, args, { cwd: dir, env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "", stderr = "", timedOut = false;
  child.stdout.on("data", d => stdout += d);
  child.stderr.on("data", d => stderr += d);
  const kill = (signal: NodeJS.Signals) => { try { process.kill(-child.pid!, signal); } catch { /* already closed */ } };
  let hardKill: ReturnType<typeof setTimeout> | undefined;
  const timer = setTimeout(() => { timedOut = true; kill("SIGTERM"); hardKill = setTimeout(() => kill("SIGKILL"), 2000); }, 180_000);
  child.stdin.end(request.prompt);
  const code = await new Promise<number | null>((resolve, reject) => { child.on("error", reject); child.on("close", resolve); }).finally(() => { clearTimeout(timer); clearTimeout(hardKill); kill("SIGKILL"); });
  fs.writeFileSync(path.join(dir, "stdout.json"), stdout);
  fs.writeFileSync(path.join(dir, "stderr.txt"), stderr);
  if (code !== 0 || timedOut) throw Error(`${cli} exit ${code}, timeout=${timedOut}: ${stderr.slice(-1500)}`);
  if (cli === "claude") {
    const response = JSON.parse(stdout);
    if (response.is_error) throw Error(JSON.stringify(response));
    const usage = response.usage ?? {};
    const actual = Object.keys(response.modelUsage ?? {});
    if (!actual.some(m => m.startsWith(AGENT_MODELS.claude))) throw Error(`Unexpected Claude model: ${actual}`);
    return { raw: response.structured_output ?? JSON.parse(response.result), ms: Math.round(performance.now() - start), model: actual,
      tokens: { input: usage.input_tokens ?? 0, cached: usage.cache_read_input_tokens ?? 0, cacheWrite: usage.cache_creation_input_tokens ?? 0, output: usage.output_tokens ?? 0 } };
  }
  const events = stdout.trim().split("\n").map(s => JSON.parse(s));
  const usage = events.find(e => e.type === "turn.completed")?.usage;
  if (!usage) throw Error("Codex omitted completed usage");
  return { raw: JSON.parse(fs.readFileSync(last, "utf8")), ms: Math.round(performance.now() - start), model: [AGENT_MODELS.codex],
    tokens: { input: usage.input_tokens ?? 0, cached: usage.cached_input_tokens ?? 0, cacheWrite: 0, output: usage.output_tokens ?? 0 } };
}

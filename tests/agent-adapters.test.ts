import test from "node:test";

const CLAUDE_ALLOW = "--allowedTools=mcp__feynest__recall,mcp__feynest__remember,mcp__feynest__forget,mcp__feynest__update_handover,mcp__feynest__query_memory,mcp__feynest__get_procedure,mcp__feynest__report_procedure_applied,mcp__feynest__curation_job,mcp__feynest__submit_curation,mcp__feynest__list_tasks,mcp__feynest__get_task,mcp__feynest__create_task,mcp__feynest__take_part,mcp__feynest__report_part,mcp__feynest__finish_task,mcp__feynest__ask_user,mcp__feynest__ask_approval,mcp__feynest__request_agent,mcp__feynest__withdraw_question,mcp__feynest__suggest_task_text,mcp__feynest__list_nodes,mcp__feynest__get_node_state,mcp__feynest__read_canvas,mcp__feynest__draw,mcp__feynest__change_drawing,mcp__feynest__delete_drawing,mcp__feynest__browser_list,mcp__feynest__browser_snapshot,mcp__feynest__browser_find,mcp__feynest__browser_screenshot,mcp__feynest__browser_act,mcp__feynest__browser_wait,mcp__feynest__browser_dialog,mcp__feynest__browser_navigate,mcp__feynest__browser_read,mcp__feynest__browser_click";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import {
  AgentCapabilityError,
  applyLaunchPlan,
  findAgentAdapter,
  listAgentAdapters,
  makeBridgeDescriptor,
  parseCliVersion,
  planBridgeLaunch,
  CODEX_TOOLS_REQUIRING_APPROVAL,
  FEYNEST_MCP_SERVER_NAME,
  type AgentAdapter,
  type AgentLaunchPlan,
} from "../shared/agent-adapters.ts";
import {
  BridgeUnavailableError,
  prepareBridgeLaunch,
} from "../electron/agent-launch.ts";
import { feynestBridgeCandidates } from "../cli/agent-shims/run.ts";

const bridge = makeBridgeDescriptor({
  execPath: "/Applications/Feynest.app/Contents/MacOS/Feynest",
  serverPath: "/Applications/Feynest.app/Contents/Resources/feynest-bridge/feynest-bridge.js",
  terminalId: "term-1",
  portFile: "/Users/me/.feynest/port",
});
const context = {
  terminalId: "term-1",
  tempFile: (name: string) => `/tmp/${name}`,
};

function plan(args: string[], placement: AgentLaunchPlan["placement"]): AgentLaunchPlan {
  return { args, placement, env: {}, files: [] };
}

test("the bridge descriptor carries the three variables every agent needs", () => {
  assert.equal(bridge.command, "/Applications/Feynest.app/Contents/MacOS/Feynest");
  assert.deepEqual(bridge.args, [
    "/Applications/Feynest.app/Contents/Resources/feynest-bridge/feynest-bridge.js",
  ]);
  assert.deepEqual(bridge.env, {
    FEYNEST_TERMINAL_ID: "term-1",
    FEYNEST_PORT_FILE: "/Users/me/.feynest/port",
    ELECTRON_RUN_AS_NODE: "1",
  });
});

test("claude writes one config file and names it with --mcp-config", () => {
  const claude = findAgentAdapter("claude");
  assert.ok(claude);
  const result = planBridgeLaunch(claude, bridge, context);

  assert.deepEqual(result.args, ["--mcp-config", "/tmp/feynest-mcp-term-1.json", CLAUDE_ALLOW]);
  assert.equal(result.placement, "before-double-dash");
  assert.deepEqual(result.env, {});
  assert.equal(result.files.length, 1);
  assert.equal(result.files[0].path, "/tmp/feynest-mcp-term-1.json");
});

test("claude's config file is byte-identical to what main.ts wrote before the registry", () => {
  const claude = findAgentAdapter("claude")!;
  const [file] = planBridgeLaunch(claude, bridge, context).files;
  // The literal the old buildClaudeFeynestBridgeArgs produced for these inputs.
  assert.equal(
    file.contents,
    '{"mcpServers":{"feynest":{"type":"stdio",' +
      '"command":"/Applications/Feynest.app/Contents/MacOS/Feynest",' +
      '"args":["/Applications/Feynest.app/Contents/Resources/feynest-bridge/feynest-bridge.js"],' +
      '"env":{"FEYNEST_TERMINAL_ID":"term-1","FEYNEST_PORT_FILE":"/Users/me/.feynest/port","ELECTRON_RUN_AS_NODE":"1"}}}}',
  );
});

test("the server is registered as `feynest`, so tools read mcp__feynest__*", () => {
  const claude = findAgentAdapter("claude")!;
  const config = JSON.parse(planBridgeLaunch(claude, bridge, context).files[0].contents);
  assert.deepEqual(Object.keys(config.mcpServers), [FEYNEST_MCP_SERVER_NAME]);
  assert.equal(FEYNEST_MCP_SERVER_NAME, "feynest");
});

test("injected arguments land before a user's -- separator", () => {
  assert.deepEqual(
    applyLaunchPlan(["--resume", "abc", "--", "fix the bug"], plan(["--mcp-config", "/tmp/x.json"], "before-double-dash")).args,
    ["--resume", "abc", "--mcp-config", "/tmp/x.json", "--", "fix the bug"],
  );
});

test("without a separator, before-double-dash appends", () => {
  assert.deepEqual(
    applyLaunchPlan(["--resume", "abc"], plan(["--mcp-config", "/tmp/x.json"], "before-double-dash")).args,
    ["--resume", "abc", "--mcp-config", "/tmp/x.json"],
  );
});

test("prepend puts the arguments ahead of a subcommand", () => {
  assert.deepEqual(
    applyLaunchPlan(["resume", "abc"], plan(["-c", "k=v"], "prepend")).args,
    ["-c", "k=v", "resume", "abc"],
  );
});

test("an empty plan leaves the arguments alone", () => {
  const args = ["--resume", "abc"];
  assert.equal(applyLaunchPlan(args, plan([], "prepend")).args, args);
});

test("terminal types that are not agents have no adapter", () => {
  for (const id of ["shell", "lazygit", "tmux", undefined]) {
    assert.equal(findAgentAdapter(id), null, String(id));
  }
});

test("an agent with no way to receive tools throws instead of returning nothing", () => {
  const mute: AgentAdapter = {
    id: "mute",
    displayName: "Mute CLI",
    command: "mute",
    versionArgs: ["--version"],
    mcpInjection: null,
  };
  assert.throws(
    () => planBridgeLaunch(mute, bridge, context),
    (error: unknown) =>
      error instanceof AgentCapabilityError &&
      error.agentId === "mute" &&
      error.capability === "mcpInjection" &&
      error.message.includes("Mute CLI"),
  );
});

const launchBase = {
  terminalType: "claude",
  terminalId: "term-1",
  serverPath: "/srv/feynest-bridge.js",
  portFile: "/Users/me/.feynest/port",
  execPath: "/usr/local/bin/node",
  tempFile: (name: string) => `/tmp/${name}`,
};

test("prepareBridgeLaunch writes the plan's files and returns the plan", () => {
  const written = new Map<string, string>();
  const result = prepareBridgeLaunch({
    ...launchBase,
    writeFile: (file, contents) => written.set(file, contents),
  });
  assert.ok(result);
  assert.deepEqual(result.args, ["--mcp-config", "/tmp/feynest-mcp-term-1.json", CLAUDE_ALLOW]);
  assert.deepEqual([...written.keys()], ["/tmp/feynest-mcp-term-1.json"]);
  assert.equal(
    JSON.parse(written.get("/tmp/feynest-mcp-term-1.json")!).mcpServers.feynest.command,
    "/usr/local/bin/node",
  );
});

test("prepareBridgeLaunch returns null for a terminal that is not an agent", () => {
  const written: string[] = [];
  const result = prepareBridgeLaunch({
    ...launchBase,
    terminalType: "shell",
    writeFile: (file) => written.push(file),
  });
  assert.equal(result, null);
  assert.deepEqual(written, []);
});

test("a missing bridge build is an error with a way to fix it", () => {
  assert.throws(
    () => prepareBridgeLaunch({ ...launchBase, serverPath: null, writeFile: () => {} }),
    (error: unknown) =>
      error instanceof BridgeUnavailableError && error.message.includes("build"),
  );
});

test("a missing port file is an error, not a server that cannot reach Feynest", () => {
  assert.throws(
    () => prepareBridgeLaunch({ ...launchBase, portFile: "", writeFile: () => {} }),
    (error: unknown) =>
      error instanceof BridgeUnavailableError && error.message.includes("FEYNEST_PORT_FILE"),
  );
});

test("a failed write names the file and the cause", () => {
  assert.throws(
    () =>
      prepareBridgeLaunch({
        ...launchBase,
        writeFile: () => {
          throw new Error("EACCES: permission denied");
        },
      }),
    (error: unknown) =>
      error instanceof BridgeUnavailableError &&
      error.message.includes("/tmp/feynest-mcp-term-1.json") &&
      error.message.includes("EACCES"),
  );
});

// ── Codex ───────────────────────────────────────────────────────────────

test("codex passes the bridge as -c overrides, ahead of any subcommand", () => {
  const codex = findAgentAdapter("codex");
  assert.ok(codex);
  const result = planBridgeLaunch(codex, bridge, context);

  assert.equal(result.placement, "prepend");
  assert.deepEqual(result.files, [], "codex needs no file on disk");
  assert.deepEqual(result.env, {});
  assert.deepEqual(result.args, [
    "-c", 'mcp_servers.feynest.command="/Applications/Feynest.app/Contents/MacOS/Feynest"',
    "-c", 'mcp_servers.feynest.args=["/Applications/Feynest.app/Contents/Resources/feynest-bridge/feynest-bridge.js"]',
    "-c", 'mcp_servers.feynest.env.FEYNEST_TERMINAL_ID="term-1"',
    "-c", 'mcp_servers.feynest.env.FEYNEST_PORT_FILE="/Users/me/.feynest/port"',
    "-c", 'mcp_servers.feynest.env.ELECTRON_RUN_AS_NODE="1"',
    "-c", 'mcp_servers.feynest.default_tools_approval_mode="approve"',
    "-c", 'mcp_servers.feynest.tools.browser_eval.approval_mode="prompt"',
  ]);
  assert.deepEqual(
    applyLaunchPlan(["resume", "abc"], result).args.slice(-2),
    ["resume", "abc"],
  );
});

test("codex quotes values so a path with spaces, quotes and backslashes survives", () => {
  const codex = findAgentAdapter("codex")!;
  const tricky = makeBridgeDescriptor({
    execPath: '/Users/Jane "J" Doe/Feynest.app/bin\\feynest',
    serverPath: "/tmp/with space/feynest-bridge.js",
    terminalId: "t-1",
    portFile: "/tmp/port",
  });
  const args = planBridgeLaunch(codex, tricky, context).args;
  assert.ok(args.includes('mcp_servers.feynest.command="/Users/Jane \\"J\\" Doe/Feynest.app/bin\\\\feynest"'));
  assert.ok(args.includes('mcp_servers.feynest.args=["/tmp/with space/feynest-bridge.js"]'));
});

test("codex refuses an env name that cannot be a TOML key, instead of mangling it", () => {
  const codex = findAgentAdapter("codex")!;
  const odd = { ...bridge, env: { ...bridge.env, "BAD.NAME": "x" } };
  assert.throws(() => planBridgeLaunch(codex, odd, context), AgentCapabilityError);
});

const codexBinary = (() => {
  try {
    return execFileSync("sh", ["-c", "command -v codex"], { encoding: "utf8" }).trim() || null;
  } catch {
    return null;
  }
})();

test(
  "the real codex CLI parses the overrides into exactly the bridge descriptor",
  { skip: codexBinary ? false : "codex is not installed" },
  () => {
    const codex = findAgentAdapter("codex")!;
    const tricky = makeBridgeDescriptor({
      execPath: '/opt/Jane "J" Doe/node',
      serverPath: "/tmp/with space/feynest-bridge.js",
      terminalId: "term-42",
      portFile: "/tmp/port",
    });
    const { args } = planBridgeLaunch(codex, tricky, context);
    // An empty CODEX_HOME: the test reads nothing of the machine's own config.
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-codex-home-"));
    const out = execFileSync(codexBinary!, [...args, "mcp", "list", "--json"], {
      encoding: "utf8",
      env: { ...process.env, CODEX_HOME: home },
    });
    const servers = JSON.parse(out) as Array<{
      name: string;
      transport: { command?: string; args?: string[]; env?: Record<string, string> };
    }>;
    const feynest = servers.find((server) => server.name === "feynest");
    assert.ok(feynest, `feynest missing from ${out}`);
    assert.equal(feynest.transport.command, tricky.command);
    assert.deepEqual(feynest.transport.args, tricky.args);
    assert.deepEqual(feynest.transport.env, tricky.env);
  },
);

test("codex auto-approves Feynest's tools except the ones that must ask", () => {
  assert.deepEqual([...CODEX_TOOLS_REQUIRING_APPROVAL], ["browser_eval"]);
  const args = planBridgeLaunch(findAgentAdapter("codex")!, bridge, context).args;
  const approvals = args.filter((arg) => arg.includes("approval_mode"));
  assert.deepEqual(approvals, [
    'mcp_servers.feynest.default_tools_approval_mode="approve"',
    'mcp_servers.feynest.tools.browser_eval.approval_mode="prompt"',
  ]);
  // Only Feynest's server: nothing touches another server's approval.
  assert.ok(approvals.every((arg) => arg.startsWith("mcp_servers.feynest.")));
});

/**
 * Asks the real codex CLI whether it recognises every config key in `args`.
 *
 * Codex silently ignores unknown keys, so a misspelled approval setting
 * would leave a tool auto-approved with no error. `exec --strict-config`
 * rejects them instead — the only subcommand that honours it. It points at
 * a local address that refuses connections, so nothing goes online, and is
 * stopped as soon as its banner prints, which happens only after the config
 * has been validated.
 */
function codexStrictConfigCheck(args: string[]): Promise<"accepted" | string> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-codex-strict-"));
  const offline = [
    "-c", 'model_provider="feynest_offline"',
    "-c", 'model_providers.feynest_offline.name="offline"',
    "-c", 'model_providers.feynest_offline.base_url="http://127.0.0.1:9/v1"',
    "-c", 'model_providers.feynest_offline.wire_api="responses"',
    "-c", "model_providers.feynest_offline.request_max_retries=0",
    "-c", "model_providers.feynest_offline.stream_max_retries=0",
  ];
  return new Promise((resolve) => {
    const child = spawn(codexBinary!, ["exec", "--strict-config", ...offline, ...args, "noop"], {
      env: { ...process.env, CODEX_HOME: home },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let settled = false;
    const finish = (result: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill("SIGKILL");
      resolve(result);
    };
    const timer = setTimeout(() => finish(`no answer from codex: ${output}`), 15_000);
    const onData = (chunk: Buffer) => {
      output += chunk.toString();
      if (/unknown configuration field/.test(output)) finish(output);
      else if (/workdir:/.test(output)) finish("accepted");
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", () => finish(output || "codex exited without output"));
  });
}

test(
  "the real codex CLI recognises every approval key, and would reject a misspelling",
  { skip: codexBinary ? false : "codex is not installed" },
  async () => {
    const { args } = planBridgeLaunch(findAgentAdapter("codex")!, bridge, context);
    assert.equal(await codexStrictConfigCheck(args), "accepted");
    // The check itself has teeth: Codex silently ignores unknown keys without
    // strict mode, so prove strict mode catches one.
    const misspelled = await codexStrictConfigCheck([
      "-c",
      'mcp_servers.feynest.command="/usr/bin/true"',
      "-c",
      'mcp_servers.feynest.tools.browser_eval.aproval_mode="prompt"',
    ]);
    assert.match(misspelled, /unknown configuration field `mcp_servers\.feynest\.tools\.browser_eval\.aproval_mode`/);
  },
);

// ── OpenCode ────────────────────────────────────────────────────────────

function opencodeConfig(inheritedEnv?: Record<string, string | undefined>, version = "2.0.29") {
  const plan = planBridgeLaunch(findAgentAdapter("opencode")!, bridge, { ...context, inheritedEnv, version });
  return { plan, config: JSON.parse(plan.env.OPENCODE_CONFIG_CONTENT) };
}

test("opencode gets the bridge through OPENCODE_CONFIG_CONTENT, with no args or files", () => {
  const { plan, config } = opencodeConfig();
  assert.deepEqual(plan.args, []);
  assert.deepEqual(plan.files, []);
  assert.deepEqual(config, {
    mcp: {
      feynest: {
        type: "local",
        command: [bridge.command, ...bridge.args],
        enabled: true,
        environment: bridge.env,
      },
    },
  });
});

test("opencode keeps everything already in the person's OPENCODE_CONFIG_CONTENT", () => {
  const { config } = opencodeConfig({
    OPENCODE_CONFIG_CONTENT: JSON.stringify({
      model: "anthropic/claude-sonnet-5",
      mcp: { mine: { type: "local", command: ["my-server"] }, feynest: { stale: true } },
    }),
  });
  assert.equal(config.model, "anthropic/claude-sonnet-5");
  assert.deepEqual(config.mcp.mine, { type: "local", command: ["my-server"] });
  assert.equal(config.mcp.feynest.stale, undefined, "our entry replaces an old one");
  assert.equal(config.mcp.feynest.type, "local");
});

test("opencode refuses to overwrite an OPENCODE_CONFIG_CONTENT it cannot read", () => {
  for (const value of ["{not json", "[1,2]", '"text"']) {
    assert.throws(
      () => opencodeConfig({ OPENCODE_CONFIG_CONTENT: value }),
      (error: unknown) => error instanceof AgentCapabilityError && /OPENCODE_CONFIG_CONTENT/.test(error.message),
      value,
    );
  }
});

// OpenCode 2 runs sessions on a shared background service that never sees a
// launch's environment, so the bridge in OPENCODE_CONFIG_CONTENT was never
// started. --standalone gives the launch a private server that does.
test("opencode 2 opens its UI and `run` with a private server, and leaves its other commands alone", () => {
  const { plan } = opencodeConfig();
  const launch = (args: string[]) => applyLaunchPlan(args, plan).args;
  // What the dock passes: nothing, a session to resume, a first prompt.
  assert.deepEqual(launch([]), ["--standalone"]);
  assert.deepEqual(launch(["-s", "ses_1"]), ["--standalone", "-s", "ses_1"]);
  // A prompt that happens to be a subcommand's name is still the prompt.
  assert.deepEqual(launch(["--prompt", "models"]), ["--standalone", "--prompt", "models"]);
  // A folder to open is the UI too.
  assert.deepEqual(launch(["notes"]), ["--standalone", "notes"]);
  // Typed in a shell: the flag goes after `run` and `mini`, which refuse it before their name.
  assert.deepEqual(launch(["run", "fix it"]), ["run", "--standalone", "fix it"]);
  assert.deepEqual(launch(["--log-level", "debug", "mini"]), ["--log-level", "debug", "mini", "--standalone"]);
  // Commands that open no session, most of which refuse the flag anywhere,
  // and acp, which starts its own server.
  for (const args of [["models"], ["mcp", "list"], ["session", "list"], ["acp"], ["upgrade"]]) {
    assert.deepEqual(launch(args), args, args.join(" "));
  }
  // OpenCode refuses --server with it, and the flag isn't given twice.
  for (const args of [["--server", "http://127.0.0.1:4096"], ["run", "--server=http://h", "x"], ["--standalone"]]) {
    assert.deepEqual(launch(args), args, args.join(" "));
  }
});

// `opencode models` and the like start the background service when none is
// running, and it keeps the environment it started with: given the tools, it
// would run this terminal's bridge for every session after.
test("opencode 2 gives the tools only to a launch that opens a session on a server of its own", () => {
  const { plan } = opencodeConfig();
  const tools = (args: string[]) => "OPENCODE_CONFIG_CONTENT" in applyLaunchPlan(args, plan).env;
  for (const args of [[], ["-s", "ses_1"], ["notes"], ["run", "x"], ["mini"], ["acp"], ["--standalone"]]) {
    assert.equal(tools(args), true, args.join(" "));
  }
  for (const args of [["models"], ["mcp", "list"], ["service", "start"], ["serve", "--service"], ["reload"], ["--server", "http://h"]]) {
    assert.equal(tools(args), false, args.join(" "));
  }
});

test("opencode 2's other commands lose tools they inherited, keeping the person's own config", () => {
  // An agent in a Feynest OpenCode terminal runs `opencode models`: its
  // environment already holds the terminal's tools.
  const { plan } = opencodeConfig({
    OPENCODE_CONFIG_CONTENT: JSON.stringify({
      model: "anthropic/claude-sonnet-5",
      mcp: { mine: { type: "local", command: ["my-server"] }, feynest: { type: "local", command: ["old-bridge"] } },
    }),
  });
  const config = JSON.parse(applyLaunchPlan(["models"], plan).env.OPENCODE_CONFIG_CONTENT);
  assert.deepEqual(config, { model: "anthropic/claude-sonnet-5", mcp: { mine: { type: "local", command: ["my-server"] } } });
});

test("opencode 1, which refuses --standalone, is launched as before", () => {
  const { plan } = opencodeConfig(undefined, "1.18.29");
  assert.equal(plan.adaptLaunch, undefined);
  assert.deepEqual(applyLaunchPlan(["models"], plan), { args: ["models"], env: plan.env });
});

test("opencode without a readable version is an error, not a guess", () => {
  for (const version of [undefined, "", "dev"]) {
    assert.throws(
      () => planBridgeLaunch(findAgentAdapter("opencode")!, bridge, { ...context, version }),
      (error: unknown) => error instanceof AgentCapabilityError && /version/.test(error.message),
      String(version),
    );
  }
});

test("prepareBridgeLaunch reads the version of the command it launches, only for an agent that needs it", () => {
  const ran: string[] = [];
  const runVersion = (command: string, args: readonly string[]) => {
    ran.push([command, ...args].join(" "));
    return "opencode v2.0.29\n";
  };
  const result = prepareBridgeLaunch({
    ...launchBase,
    terminalType: "opencode",
    command: "/opt/opencode/bin/opencode",
    runVersion,
  })!;
  assert.deepEqual(ran, ["/opt/opencode/bin/opencode --version"]);
  assert.deepEqual(applyLaunchPlan([], result).args, ["--standalone"]);

  prepareBridgeLaunch({ ...launchBase, runVersion, writeFile: () => {} });
  assert.equal(ran.length, 1, "Claude's launch doesn't depend on its version");
});

test("an OpenCode that can't report its version is an error with the reason", () => {
  assert.throws(
    () => prepareBridgeLaunch({
      ...launchBase,
      terminalType: "opencode",
      runVersion: () => {
        throw new Error("spawn opencode ENOENT");
      },
    }),
    (error: unknown) => error instanceof BridgeUnavailableError && error.message.includes("ENOENT"),
  );
  assert.throws(
    () => prepareBridgeLaunch({ ...launchBase, terminalType: "opencode", runVersion: () => "opencode\n" }),
    (error: unknown) => error instanceof BridgeUnavailableError && /no version number/.test(error.message),
  );
});

const opencodeBinary = (() => {
  try {
    return execFileSync("sh", ["-c", "command -v opencode"], { encoding: "utf8" }).trim() || null;
  } catch {
    return null;
  }
})();
const opencodeVersion = opencodeBinary
  ? parseCliVersion(execFileSync(opencodeBinary, ["--version"], { encoding: "utf8" }))
  : null;
const builtBridge = path.resolve("feynest-bridge/dist/feynest-bridge.js");

/**
 * Opens the real OpenCode's UI as a terminal would and reports whether it
 * started the bridge. The UI needs a terminal, which `script` gives it (with
 * a real pipe on stdin: it refuses node's socket). The bridge runs through a
 * link of its own, so a bridge other Feynest terminals run doesn't count.
 */
async function opencodeStartsBridge(
  launchArgs: (args: string[]) => string[],
  waitMs: number,
  extraEnv: Record<string, string> = {},
): Promise<boolean> {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "feynest-opencode-")));
  const link = path.join(dir, `feynest-bridge-${process.pid}.js`);
  fs.symlinkSync(builtBridge, link);
  const real = makeBridgeDescriptor({
    execPath: process.execPath,
    serverPath: link,
    terminalId: "test-opencode",
    portFile: path.join(dir, "port"),
  });
  const plan = planBridgeLaunch(findAgentAdapter("opencode")!, real, { ...context, version: opencodeVersion! });
  const child = spawn("sh", ["-c", 'sleep 60 | script -q /dev/null "$0" "$@"', opencodeBinary!, ...launchArgs(applyLaunchPlan([], plan).args)], {
    cwd: dir,
    env: { ...process.env, ...extraEnv, ...plan.env },
    detached: true,
    stdio: "ignore",
  });
  try {
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      if (spawnSync("pgrep", ["-f", link]).status === 0) return true;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return false;
  } finally {
    process.kill(-child.pid!, "SIGTERM");
    await new Promise((resolve) => setTimeout(resolve, 500));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const realOpenCodeSkip = process.platform !== "darwin"
  ? "drives OpenCode's UI through macOS's script"
  : !opencodeBinary
    ? "opencode is not installed"
    : !fs.existsSync(builtBridge)
      ? "feynest-bridge is not built"
      : false;

test(
  "the real opencode, opened as a terminal opens it, starts the bridge",
  { skip: realOpenCodeSkip, timeout: 60_000 },
  async () => {
    // It takes about a second; the wait allows for a cold start.
    assert.equal(await opencodeStartsBridge((args) => args, 20_000), true);
  },
);

/**
 * An OpenCode with a HOME and a service port of its own, so a background
 * service it starts is its own and never the person's, which outlives the
 * test and keeps the environment it was started with. Every HOME's service
 * otherwise takes the same port (49374 in 2.1.4).
 */
async function isolatedOpenCode(dir: string): Promise<Record<string, string>> {
  const home = path.join(dir, "home");
  fs.mkdirSync(home, { recursive: true });
  const env = {
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_DATA_HOME: path.join(home, ".local/share"),
    XDG_STATE_HOME: path.join(home, ".local/state"),
    XDG_CACHE_HOME: path.join(home, ".cache"),
    OPENCODE_DISABLE_AUTOUPDATE: "1",
  };
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as net.AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  execFileSync(opencodeBinary!, ["service", "set", "port", String(port)], { cwd: dir, env: { ...process.env, ...env }, stdio: "ignore" });
  return env;
}

/** Background services started with this HOME (macOS's ps shows a process's environment). */
function openCodeServicesIn(home: string): number[] {
  const listed = spawnSync("pgrep", ["-f", "opencode serve --service"], { encoding: "utf8" }).stdout;
  return listed.split("\n").filter(Boolean).map(Number).filter((pid) =>
    spawnSync("ps", ["eww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" }).stdout.includes(`HOME=${home} `));
}

test(
  "the real opencode 2's `models`, run from a Feynest terminal, starts no service with the bridge",
  {
    skip: realOpenCodeSkip || (Number.parseInt(opencodeVersion ?? "", 10) < 2 && "opencode is older than 2"),
    timeout: 60_000,
  },
  async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "feynest-opencode-service-")));
    const isolated = await isolatedOpenCode(dir);
    const link = path.join(dir, `feynest-bridge-${process.pid}.js`);
    fs.symlinkSync(builtBridge, link);
    try {
      const real = makeBridgeDescriptor({
        execPath: process.execPath,
        serverPath: link,
        terminalId: "test-opencode",
        portFile: path.join(dir, "port"),
      });
      const plan = planBridgeLaunch(findAgentAdapter("opencode")!, real, { ...context, version: opencodeVersion! });
      const launch = applyLaunchPlan(["models"], plan);
      const env = { ...process.env, ...isolated, ...launch.env };
      execFileSync(opencodeBinary!, launch.args, { cwd: dir, env, timeout: 40_000, stdio: "ignore" });
      // Without that, nothing here shows the tools are kept from it.
      assert.notEqual(openCodeServicesIn(isolated.HOME).length, 0, "`opencode models` no longer starts the background service");
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      assert.equal(spawnSync("pgrep", ["-f", link]).status, 1, "the service started the bridge");
    } finally {
      for (const pid of openCodeServicesIn(isolated.HOME)) process.kill(pid, "SIGTERM");
      await new Promise((resolve) => setTimeout(resolve, 500));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);

// Without the flag OpenCode 2 joins its background service, which runs with
// the environment of whatever started it — here, one started without the tools.
test(
  "the real opencode 2 without --standalone never starts it, which is why the flag is there",
  {
    skip: realOpenCodeSkip || (Number.parseInt(opencodeVersion ?? "", 10) < 2 && "opencode is older than 2"),
    timeout: 60_000,
  },
  async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "feynest-opencode-service-")));
    const isolated = await isolatedOpenCode(dir);
    try {
      execFileSync(opencodeBinary!, ["service", "start"], { cwd: dir, env: { ...process.env, ...isolated }, timeout: 40_000, stdio: "ignore" });
      assert.notEqual(openCodeServicesIn(isolated.HOME).length, 0, "`opencode service start` started no service");
      assert.equal(await opencodeStartsBridge((args) => args.filter((arg) => arg !== "--standalone"), 10_000, isolated), false);
    } finally {
      for (const pid of openCodeServicesIn(isolated.HOME)) process.kill(pid, "SIGTERM");
      await new Promise((resolve) => setTimeout(resolve, 500));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);

// ── Gemini ──────────────────────────────────────────────────────────────

function geminiPlan(options: {
  inheritedEnv?: Record<string, string | undefined>;
  platform?: string;
  files?: Record<string, string>;
} = {}) {
  const read: string[] = [];
  const plan = planBridgeLaunch(findAgentAdapter("gemini")!, bridge, {
    ...context,
    inheritedEnv: options.inheritedEnv,
    platform: options.platform ?? "darwin",
    readFile: (file) => {
      read.push(file);
      return options.files?.[file] ?? null;
    },
  });
  const settings = JSON.parse(plan.files[0].contents);
  return { plan, settings, read };
}

test("gemini gets the bridge in a system settings file of its own, trusted, with no args", () => {
  const { plan, settings } = geminiPlan();
  assert.deepEqual(plan.args, []);
  assert.equal(plan.files.length, 1);
  assert.equal(plan.files[0].path, "/tmp/feynest-gemini-system-term-1.json");
  assert.equal(plan.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH, "/tmp/feynest-gemini-system-term-1.json");
  assert.deepEqual(settings, {
    mcpServers: {
      feynest: { command: bridge.command, args: bridge.args, env: bridge.env, trust: true },
    },
  });
});

test("gemini pins the system-defaults path where it was, since Gemini derives it from the settings folder", () => {
  assert.equal(
    geminiPlan({ platform: "darwin" }).plan.env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH,
    "/Library/Application Support/GeminiCli/system-defaults.json",
  );
  assert.equal(
    geminiPlan({ platform: "linux" }).plan.env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH,
    "/etc/gemini-cli/system-defaults.json",
  );
  assert.equal(
    geminiPlan({ platform: "win32" }).plan.env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH,
    "C:\\ProgramData\\gemini-cli\\system-defaults.json",
  );
  assert.equal(
    geminiPlan({ inheritedEnv: { GEMINI_CLI_SYSTEM_DEFAULTS_PATH: "/corp/defaults.json" } }).plan.env
      .GEMINI_CLI_SYSTEM_DEFAULTS_PATH,
    "/corp/defaults.json",
  );
  assert.equal(
    geminiPlan({ inheritedEnv: { GEMINI_CLI_SYSTEM_SETTINGS_PATH: "/corp/gemini/settings.json" } }).plan.env
      .GEMINI_CLI_SYSTEM_DEFAULTS_PATH,
    "/corp/gemini/system-defaults.json",
  );
});

test("gemini keeps an administrator's system settings and adds feynest to them", () => {
  const adminPath = "/Library/Application Support/GeminiCli/settings.json";
  const { settings, read } = geminiPlan({
    files: {
      [adminPath]: JSON.stringify({
        security: { auth: { enforcedType: "oauth-personal" } },
        mcpServers: { corp: { command: "corp-server" } },
      }),
    },
  });
  assert.deepEqual(read, [adminPath]);
  assert.deepEqual(settings.security, { auth: { enforcedType: "oauth-personal" } });
  assert.deepEqual(settings.mcpServers.corp, { command: "corp-server" });
  assert.equal(settings.mcpServers.feynest.trust, true);
});

test("gemini reads an inherited system settings path, not the default", () => {
  const { read } = geminiPlan({ inheritedEnv: { GEMINI_CLI_SYSTEM_SETTINGS_PATH: "/corp/settings.json" } });
  assert.deepEqual(read, ["/corp/settings.json"]);
});

test("gemini refuses to replace system settings it cannot read", () => {
  const adminPath = "/Library/Application Support/GeminiCli/settings.json";
  for (const contents of ["{ // comment\n}", "[1]"]) {
    assert.throws(
      () => geminiPlan({ files: { [adminPath]: contents } }),
      (error: unknown) => error instanceof AgentCapabilityError && error.message.includes(adminPath),
    );
  }
});

// The manager picker (src/toolbar/WorkspaceManagerPill.tsx) offers every
// registered adapter that isn't retired, so each one must be able to receive the tools the role
// consists of.
test("every agent the workspace-manager roster offers can be given Feynest's tools", () => {
  const roster = listAgentAdapters().filter((adapter) => !adapter.retired);
  assert.ok(roster.length > 0);
  for (const adapter of roster) {
    assert.ok(adapter.mcpInjection, `${adapter.id} is offered as manager but cannot receive tools`);
  }
});

const geminiBinary = (() => {
  try {
    return execFileSync("sh", ["-c", "command -v gemini"], { encoding: "utf8" }).trim() || null;
  } catch {
    return null;
  }
})();

test(
  "the real gemini lists the person's own servers and feynest together",
  { skip: geminiBinary ? false : "gemini is not installed", timeout: 120_000 },
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-gemini-"));
    const home = path.join(root, "home");
    fs.mkdirSync(path.join(home, ".gemini"), { recursive: true });
    fs.writeFileSync(
      path.join(home, ".gemini", "settings.json"),
      JSON.stringify({ mcpServers: { mine: { command: "/usr/bin/true" } } }),
    );
    const written = new Map<string, string>();
    const plan = prepareBridgeLaunch({
      terminalType: "gemini",
      terminalId: "term-g",
      serverPath: "/tmp/feynest-bridge.js",
      portFile: "/tmp/port",
      tempFile: (name) => path.join(root, name),
      readFile: () => null,
      writeFile: (file, contents) => {
        written.set(file, contents);
        fs.writeFileSync(file, contents);
      },
    })!;
    // Gemini writes the list to stderr.
    const result = spawnSync(geminiBinary!, ["mcp", "list"], {
      encoding: "utf8",
      env: { ...process.env, HOME: home, ...plan.env },
      timeout: 90_000,
    });
    const out = `${result.stdout}${result.stderr}`;
    assert.match(out, /mine:/, out);
    assert.match(out, /feynest:.*feynest-bridge\.js/, out);
  },
);

// ── Antigravity: one shared entry, merged into the person's own config ──

const AGY_MCP = "/Users/me/.gemini/config/mcp_config.json";
const AGY_SETTINGS = "/Users/me/.gemini/antigravity-cli/settings.json";

function antigravityPlan(existing: Record<string, string> = {}) {
  return planBridgeLaunch(findAgentAdapter("antigravity")!, bridge, {
    ...context,
    homeDir: "/Users/me",
    readFile: (file) => existing[file] ?? null,
  });
}

function planFile(result: AgentLaunchPlan, file: string) {
  const found = result.files.find((f) => f.path === file);
  assert.ok(found, `${file} not in plan`);
  return { keep: found.keep, json: JSON.parse(found.contents) };
}

test("antigravity is launched as agy and replaces gemini, which is retired", () => {
  assert.equal(findAgentAdapter("antigravity")?.command, "agy");
  assert.match(findAgentAdapter("gemini")?.retired ?? "", /Antigravity/);
});

test("antigravity gets a feynest entry in its shared MCP config, kept after the terminal closes", () => {
  const result = antigravityPlan();
  // Its own log, so the conversation can be found per terminal.
  assert.deepEqual(result.args, ["--log-file", "/Users/me/.gemini/antigravity-cli/log/feynest-term-1.log"]);
  const mcp = planFile(result, AGY_MCP);
  assert.equal(mcp.keep, true);
  assert.deepEqual(mcp.json.mcpServers.feynest, {
    command: bridge.command,
    args: bridge.args,
    env: { ELECTRON_RUN_AS_NODE: "1" },
    disabled: false,
  });
});

// One shared entry serves every terminal: which terminal it is travels in
// agy's own environment, which agy passes to the servers it starts.
test("antigravity carries the terminal's identity on the agy process, not in the shared entry", () => {
  const result = antigravityPlan();
  assert.deepEqual(result.env, {
    FEYNEST_TERMINAL_ID: "term-1",
    FEYNEST_PORT_FILE: "/Users/me/.feynest/port",
  });
  assert.doesNotMatch(result.files.map((f) => f.contents).join(""), /term-1/);
});

test("antigravity keeps the person's own servers and settings", () => {
  const result = antigravityPlan({
    [AGY_MCP]: JSON.stringify({ mcpServers: { mine: { command: "x" } }, other: 1 }),
    [AGY_SETTINGS]: JSON.stringify({
      theme: "dark",
      permissions: { allow: ["command(git)"], deny: ["mcp(feynest/browser_click)"] },
    }),
  });
  const mcp = planFile(result, AGY_MCP).json;
  assert.deepEqual(mcp.mcpServers.mine, { command: "x" });
  assert.equal(mcp.other, 1);
  const settings = planFile(result, AGY_SETTINGS).json;
  assert.equal(settings.theme, "dark");
  assert.deepEqual(settings.permissions.allow, ["command(git)", "mcp(feynest/*)"]);
  assert.deepEqual(settings.permissions.deny, ["mcp(feynest/browser_click)"]);
});

test("antigravity auto-approves Feynest's tools except the ones that must ask", () => {
  const settings = planFile(antigravityPlan(), AGY_SETTINGS);
  assert.equal(settings.keep, true);
  assert.deepEqual(settings.json.permissions.allow, ["mcp(feynest/*)"]);
  assert.deepEqual(
    settings.json.permissions.ask,
    CODEX_TOOLS_REQUIRING_APPROVAL.map((tool) => `mcp(feynest/${tool})`),
  );
});

test("antigravity adds its rules once, however many terminals launch", () => {
  const first = antigravityPlan();
  const again = antigravityPlan({
    [AGY_MCP]: first.files[0].contents,
    [AGY_SETTINGS]: first.files[1].contents,
  });
  assert.deepEqual(again.files.map((f) => f.contents), first.files.map((f) => f.contents));
});

test("antigravity treats an empty config file as empty, and refuses one it cannot read", () => {
  assert.ok(antigravityPlan({ [AGY_MCP]: "" }));
  assert.throws(
    () => antigravityPlan({ [AGY_MCP]: "{not json" }),
    (error: unknown) => error instanceof AgentCapabilityError && error.message.includes(AGY_MCP),
  );
});

test("a kept file is not among the files a terminal deletes on exit", () => {
  const written = new Map<string, string>();
  const result = prepareBridgeLaunch({
    ...launchBase,
    terminalType: "antigravity",
    homeDir: "/Users/me",
    readFile: () => null,
    writeFile: (file, contents) => written.set(file, contents),
  })!;
  assert.deepEqual([...written.keys()].sort(), [AGY_SETTINGS, AGY_MCP].sort());
  assert.deepEqual(result.files.filter((f) => !f.keep), []);
});

const agyBinary = (() => {
  try {
    return execFileSync("sh", ["-c", "command -v agy || ls $HOME/.local/bin/agy"], { encoding: "utf8" }).trim() || null;
  } catch {
    return null;
  }
})();

test(
  "the real agy lists the person's own servers and feynest together",
  { skip: agyBinary ? false : "agy is not installed", timeout: 60_000 },
  () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-agy-"));
    fs.mkdirSync(path.join(home, ".gemini", "config"), { recursive: true });
    fs.writeFileSync(
      path.join(home, ".gemini", "config", "mcp_config.json"),
      JSON.stringify({ mcpServers: { mine: { command: "/usr/bin/true" } } }),
    );
    prepareBridgeLaunch({
      ...launchBase,
      terminalType: "antigravity",
      homeDir: home,
    });
    const result = spawnSync(agyBinary!, ["mcp", "list"], {
      encoding: "utf8",
      env: { ...process.env, HOME: home },
      timeout: 30_000,
    });
    const out = `${result.stdout}${result.stderr}`;
    assert.match(out, /mine\s+stdio\s+enabled/, out);
    assert.match(out, /feynest\s+stdio\s+enabled\s+\/usr\/local\/bin\/node \/srv\/feynest-bridge\.js/, out);
  },
);

// ── Shell shim: where it finds the bridge ───────────────────────────────

test("the shell shim finds the bridge in the packaged app's layout", () => {
  // electron-builder.yml: dist-cli -> Resources/cli, feynest-bridge/dist -> Resources/feynest-bridge
  const shimDir = "/Applications/Feynest.app/Contents/Resources/cli/agent-shims";
  assert.ok(
    feynestBridgeCandidates(shimDir).includes(
      "/Applications/Feynest.app/Contents/Resources/feynest-bridge/feynest-bridge.js",
    ),
  );
});

test("the shell shim finds the bridge in a development checkout", () => {
  const shimDir = "/Users/me/feynest/dist-cli/agent-shims";
  assert.ok(
    feynestBridgeCandidates(shimDir).includes("/Users/me/feynest/feynest-bridge/dist/feynest-bridge.js"),
  );
});

test("a terminal's credential goes with its bridge, but never into the file every Antigravity terminal shares", () => {
  const withToken = makeBridgeDescriptor({
    execPath: "/Applications/Feynest.app/Contents/MacOS/Feynest",
    serverPath: "/Applications/Feynest.app/Contents/Resources/feynest-bridge/feynest-bridge.js",
    terminalId: "term-1",
    portFile: "/Users/me/.feynest/port",
    terminalToken: "secret-for-term-1",
  });
  assert.equal(withToken.env.FEYNEST_TERMINAL_TOKEN, "secret-for-term-1");
  // Claude: in its own per-terminal config file.
  const claude = planBridgeLaunch(findAgentAdapter("claude")!, withToken, context);
  assert.match(claude.files[0].contents, /"FEYNEST_TERMINAL_TOKEN":"secret-for-term-1"/);
  // Antigravity: from agy's own environment; the shared settings files keep none.
  const agy = planBridgeLaunch(findAgentAdapter("antigravity")!, withToken, { ...context, homeDir: "/Users/me", readFile: () => null });
  assert.equal(agy.env.FEYNEST_TERMINAL_TOKEN, "secret-for-term-1");
  for (const file of agy.files) assert.doesNotMatch(file.contents, /secret-for-term-1|FEYNEST_TERMINAL_TOKEN/, file.path);
});

test("Codex forwards a terminal's credential from its own environment: it never appears in Codex's arguments", () => {
  const withToken = makeBridgeDescriptor({
    execPath: "/Applications/Feynest.app/Contents/MacOS/Feynest",
    serverPath: "/Applications/Feynest.app/Contents/Resources/feynest-bridge/feynest-bridge.js",
    terminalId: "term-1",
    portFile: "/Users/me/.feynest/port",
    terminalToken: "secret-for-term-1",
  });
  const plan = planBridgeLaunch(findAgentAdapter("codex")!, withToken, context);
  const args = plan.args.join(" ");
  assert.doesNotMatch(args, /secret-for-term-1/);
  assert.match(args, /mcp_servers\.feynest\.env_vars=\["FEYNEST_TERMINAL_TOKEN"\]/);
  assert.match(args, /mcp_servers\.feynest\.env\.FEYNEST_TERMINAL_ID="term-1"/);
});

test("only main makes credentials: a launch passes on the one it's given, and makes none of its own", () => {
  const base = { terminalType: "claude", terminalId: "term-1", serverPath: "/b/feynest-bridge.js", portFile: "/p", tempFile: (n: string) => `/tmp/${n}`, readFile: () => null, writeFile: () => {} };
  const given = prepareBridgeLaunch({ ...base, terminalToken: "from-the-shell" });
  assert.match(given!.files[0].contents, /"FEYNEST_TERMINAL_TOKEN":"from-the-shell"/);
  const none = prepareBridgeLaunch(base);
  assert.doesNotMatch(none!.files[0].contents, /FEYNEST_TERMINAL_TOKEN/);
});

/**
 * How each agent CLI is handed Feynest's workspace tools.
 *
 * Every agent Feynest launches — the workspace manager, a worker dropped on the
 * canvas, a worker the manager spawns — gets the same MCP server, the bridge.
 * What differs is only how each CLI is told about it: Claude reads a config
 * file named by a flag, Codex takes dotted overrides on the command line,
 * OpenCode reads an env var, Antigravity a shared config file. This module is
 * that per-agent knowledge in one place, so a new agent is one entry here and nothing else.
 *
 * It used to be two hand-written copies — electron/main.ts for terminals made
 * from the dock, cli/agent-shims/run.ts for `claude` typed in a plain shell —
 * and they had already drifted: one registered the server as `feynest`, the
 * other as `feynest-bridge`, so the same agent saw differently named tools
 * depending on how it was started.
 *
 * Pure on purpose: nothing here touches the filesystem or the process. An
 * adapter returns a plan (arguments, env, files to write) and the caller
 * carries it out — electron/agent-launch.ts in the app, the shim in a shell.
 * That keeps it importable from the renderer, which needs the capabilities
 * for the roster, and testable without a disk.
 *
 * The user's own MCP servers are never touched. Every injection either adds
 * to what the agent already loads or works on a private copy.
 */

/**
 * The key the bridge is registered under. It becomes the prefix on every tool
 * name the agent sees (mcp__feynest__spawn_browser). Deliberately not the
 * workspace directory's name, `feynest-bridge`: the packaged resource path is
 * keyed on the directory, and renaming it is churn nobody can see.
 */
export const FEYNEST_MCP_SERVER_NAME = "feynest";

/**
 * Feynest's memory tools, which a Claude agent may use without asking, as
 * Codex, OpenCode and Antigravity already do: they only read and write
 * Feynest's own notes, and web-sourced notes still wait for the person.
 * Allowed per launch (--allowedTools); the person's Claude settings are
 * never written.
 */
export const FEYNEST_MEMORY_TOOLS: readonly string[] = ["recall", "remember", "forget", "update_handover", "query_memory", "get_procedure", "report_procedure_applied", "curation_job", "submit_curation", "log_activity"];

/**
 * The task tools it may use the same way: they only change Feynest's own board,
 * and asking you a question shouldn't need your permission first. Not
 * `hand_over_task`, which sets another agent to work.
 */
export const FEYNEST_TASK_TOOLS: readonly string[] = ["list_tasks", "get_task", "create_task", "take_part", "report_part", "finish_task", "ask_user", "ask_approval", "request_agent", "withdraw_question", "suggest_task_text"];

/** What's on the workdesk, only read, passive watch, or self-reported background status. */
export const FEYNEST_READ_TOOLS: readonly string[] = ["list_nodes", "get_node_state", "read_canvas", "wait_for_nodes", "watch_node", "unwatch_node", "report_background", "react_to_message"];
/** Drawing, notes, guiding, and tidying on the canvas: read-safe or 1-click undoable on the agent's own open workdesk. */
export const FEYNEST_CANVAS_TOOLS: readonly string[] = ["draw", "change_drawing", "delete_drawing", "focus_node", "present_tour", "arrange_nodes", "group_in_section", "spawn_note", "update_note"];
/**
 * Using a browser the person wired to it: the wire is their yes, as it is for
 * Codex, whose tools run without asking. What a step would do is asked about by
 * Feynest itself, at the tile's level (electron/browser-service.ts guardFor),
 * page scripts (browser_eval) included.
 */
export const FEYNEST_BROWSER_TOOLS: readonly string[] = ["list_browser_profiles", "browser_list", "browser_snapshot", "browser_find", "browser_screenshot", "browser_act", "browser_wait", "browser_dialog", "browser_navigate", "browser_read", "browser_click", "browser_eval"];

/** One MCP server as every agent format needs it: what to run, with what. */
export interface BridgeDescriptor {
  command: string;
  args: string[];
  env: Record<string, string>;
}

export function makeBridgeDescriptor(options: {
  /** The binary that runs the bridge script. */
  execPath: string;
  /** Absolute path to the built feynest-bridge.js. */
  serverPath: string;
  /**
   * The native connector (feynest-bridge/native/feynest-mcp.c), when there is
   * one: run in place of the script, it passes each message to Feynest, which
   * serves the tools in its own process. ~1 MB a terminal instead of ~75 MB.
   */
  connectorPath?: string | null;
  terminalId: string;
  portFile: string;
  /** The terminal's own credential, so its calls to Feynest are believed (electron/terminal-credentials.ts). */
  terminalToken?: string;
}): BridgeDescriptor {
  const usesConnector = Boolean(options.connectorPath);
  const isPlainNode = /(?:^|[\\/])node(?:\.exe)?$/i.test(options.execPath);
  return {
    command: options.connectorPath ?? options.execPath,
    args: usesConnector ? [] : [options.serverPath],
    env: {
      FEYNEST_TERMINAL_ID: options.terminalId,
      FEYNEST_PORT_FILE: options.portFile,
      ...(options.terminalToken ? { FEYNEST_TERMINAL_TOKEN: options.terminalToken } : {}),
      // Packaged macOS builds disable Electron's RunAsNode fuse and run the
      // native `feynest-mcp` connector instead. Only set ELECTRON_RUN_AS_NODE
      // when falling back to an Electron executable in dev/non-Mac runs.
      ...(!usesConnector && !isPlainNode ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
    },
  };
}

/** A file an adapter needs on disk before the agent starts. */
export interface LaunchFile {
  path: string;
  contents: string;
  /**
   * The agent's own shared config, merged rather than owned: it outlives the
   * terminal and is never deleted when it closes. Absent means a per-launch
   * temp file the caller removes on exit.
   */
  keep?: true;
}

export interface AgentLaunchPlan {
  /** Arguments to add to the agent's own. */
  args: string[];
  /**
   * Where they go. `before-double-dash` keeps them ahead of a `--` the user
   * typed, so they are read as options rather than passed through; `prepend`
   * puts them first, for CLIs whose first positional word is a subcommand
   * that global options must precede.
   */
  placement: "prepend" | "before-double-dash";
  /**
   * For agents where only some launches can take the tools: this launch's
   * arguments (after `args` are placed) and environment, in place of `env`.
   * Chat mode starts the agent's protocol subcommand from `args` and `env`
   * alone, so it never uses this.
   */
  adaptLaunch?: (agentArgs: string[]) => AgentLaunch;
  /** Environment to set for the agent process. */
  env: Record<string, string>;
  /** Files the caller must write before launching. */
  files: LaunchFile[];
}

/** What one launch runs with. */
export interface AgentLaunch {
  args: string[];
  env: Record<string, string>;
}

/**
 * How an agent learns about an extra MCP server at launch, or null when it
 * has no per-launch way to be told — that agent cannot be given workspace
 * tools, and asking it to be is an error rather than a quiet no-op.
 */
export type McpInjection =
  | "config-file-flag"
  | "config-overrides"
  | "env-config"
  | "shared-config-file";

export type AgentProtocol = "stream-json" | "codex-app-server" | "acp" | "pty-only";

export type AgentQuotaSource = "stream" | "cli-usage" | "http" | "none";

export type AgentRuntimeModeId = "plan" | "default" | "auto-accept-edits" | "full-access";

export type AgentCustomEndpointSupport = "anthropic" | "openai-codex" | "opencode-config" | "none";

/**
 * Capability manifest for an agent harness (Phase 1 / T-97, extended in T-98).
 * Pure metadata shared between main and renderer so feature checks read one
 * source of truth instead of scattering per-agent conditionals across the codebase.
 */
/** Per-adapter activity & wake-delivery capabilities (T-108 Phase 2 & 3). */
export interface AgentActivityCapabilities {
  /** How Feynest observes turn boundaries in terminal mode (chats observe natively via protocol). */
  turns: "hooks" | "db" | "summary_db" | "none";
  /** How Feynest observes background jobs in chat / terminal modes. */
  jobs: { chat: "native" | "none"; terminal: "transcript_and_ps" | "ps" | "db" | "none" };
  /** How Feynest reads the agent's final reply. */
  reply: { chat: "transcript" | "chat_engine"; terminal: "transcript" | "db" | "none" };
  /** Whether chat mode natively steers a mid-turn prompt (ACP cannot steer mid-turn). */
  midTurnSteer: boolean;
}

export interface AgentAdapterCapabilities {
  /** Structured protocol used for chat mode, or `pty-only` for terminal-only CLIs. */
  protocol: AgentProtocol;
  /** Whether Feynest can run this harness in Chat mode as well as Terminal. */
  chat: boolean;
  /** Whether the driver replays session history over its protocol on load. */
  replaysHistory: boolean;
  /** Whether an explicit Full-access choice persists across new tiles and chats. */
  stickyFullAccess: boolean;
  /** Default non-full-access mode to restore when leaving Full access or Plan. */
  defaultSafeMode: string;
  /** Canonical runtime permission modes this harness supports. */
  modes: readonly AgentRuntimeModeId[];
  /** Whether this harness natively offers models from multiple vendors. */
  multiModel: boolean;
  /** How this harness accepts a custom Model Connection endpoint (Phase 2 / T-98). */
  customEndpoint: AgentCustomEndpointSupport;
  /** Whether users can create multiple Named Profiles for this harness (Phase 2 / T-98). */
  supportsMultipleProfiles: boolean;
  /** Where account quota/rate-limit windows come from. */
  quotaSource: AgentQuotaSource;
  /** Whether the protocol accepts Feynest's memory brief natively (e.g. ACP _meta). */
  protocolMemoryBrief?: boolean;
  /** Whether isolated multi-account sign-in directories or active-slot switching are supported (T-105). */
  accountIsolation?: "env-dir" | "active-slot" | "none";
  /** Declarative activity, background-job, reply and wake-delivery support (T-108). */
  activity?: AgentActivityCapabilities;
}

export interface AgentAdapter {
  /** Matches the terminal type (src/types TerminalType). */
  id: string;
  displayName: string;
  /** The executable Feynest launches for this agent, unless Settings overrides it. */
  command: string;
  /** Prints the CLI's version, for detection. */
  versionArgs: readonly string[];
  mcpInjection: McpInjection | null;
  /** Declarative capabilities for chat, permissions, quotas and history replay. */
  capabilities?: AgentAdapterCapabilities;
  /** How it's given the tools differs by version, so the caller reads it first (LaunchContext.version). */
  launchDependsOnVersion?: true;
  /**
   * Why the agent is no longer offered for new terminals, when it isn't.
   * Terminals already running it keep their tools.
   */
  retired?: string;
  planBridgeLaunch?: (
    bridge: BridgeDescriptor,
    context: LaunchContext,
  ) => AgentLaunchPlan;
}

/** Alias highlighting the capability-bearing adapter contract (T-97). */
export type AgentAdapterManifest = AgentAdapter;

export interface LaunchContext {
  terminalId: string;
  /** A path in the temp directory for a file of this name. */
  tempFile: (name: string) => string;
  /**
   * The environment the agent would otherwise start with, for adapters that
   * add to a variable the person may already set rather than replace it.
   */
  inheritedEnv?: Record<string, string | undefined>;
  /** The OS the agent runs on, for adapters whose defaults differ by OS. */
  platform?: string;
  /**
   * Reads a file an adapter must merge rather than replace, or null when it
   * does not exist. Any other failure throws.
   */
  readFile?: (path: string) => string | null;
  /** The user's home directory, for agents that only read config from it. */
  homeDir?: string;
  /** The version of the CLI being launched, for an adapter with `launchDependsOnVersion`. */
  version?: string;
  /**
   * Feynest's memory brief for this agent (shared/memory.ts), given to it the
   * strongest way its CLI allows, so every CLI starts knowing the same things.
   */
  memoryBrief?: string | null;
  /**
   * True when the chat protocol delivers `memoryBrief` natively (e.g. Antigravity
   * ACP `_meta.antigravity.systemPrompt.append`), so the MCP bridge should mark
   * `FEYNEST_MEMORY_DELIVERED=1` instead of duplicating the brief in MCP instructions.
   */
  memoryDeliveredByProtocol?: boolean;
}

/** A request for something an agent cannot do. Never swallowed. */
export class AgentCapabilityError extends Error {
  constructor(
    readonly agentId: string,
    readonly capability: string,
    message: string,
  ) {
    super(message);
    this.name = "AgentCapabilityError";
  }
}

const claude: AgentAdapter = {
  id: "claude",
  displayName: "Claude Code",
  command: "claude",
  versionArgs: ["--version"],
  capabilities: {
    protocol: "stream-json",
    chat: true,
    replaysHistory: false,
    stickyFullAccess: false,
    defaultSafeMode: "default",
    modes: ["plan", "default", "auto-accept-edits", "full-access"],
    multiModel: false,
    customEndpoint: "anthropic",
    supportsMultipleProfiles: true,
    quotaSource: "stream",
    accountIsolation: "env-dir",
    activity: {
      turns: "hooks",
      jobs: { chat: "native", terminal: "transcript_and_ps" },
      reply: { chat: "transcript", terminal: "transcript" },
      midTurnSteer: true,
    },
  },
  // Claude Code merges --mcp-config with the servers the user already has, so
  // this adds the bridge without hiding anything. The file is per terminal
  // rather than a global ~/.claude.json registration — see the removed
  // "Computer Use MCP" (electron/skill-manager.ts history) for why the global
  // pattern was abandoned.
  mcpInjection: "config-file-flag",
  planBridgeLaunch(bridge, { terminalId, tempFile }) {
    const configPath = tempFile(`feynest-mcp-${terminalId}.json`);
    const config = {
      mcpServers: {
        [FEYNEST_MCP_SERVER_NAME]: {
          type: "stdio",
          command: bridge.command,
          args: bridge.args,
          env: bridge.env,
        },
      },
    };
    return {
      args: ["--mcp-config", configPath, `--allowedTools=${[...FEYNEST_MEMORY_TOOLS, ...FEYNEST_TASK_TOOLS, ...FEYNEST_READ_TOOLS, ...FEYNEST_CANVAS_TOOLS, ...FEYNEST_BROWSER_TOOLS].map((tool) => `mcp__${FEYNEST_MCP_SERVER_NAME}__${tool}`).join(",")}`],
      // --mcp-config is variadic and consumes whatever positional value
      // follows it, including a `--`-separated initial prompt (see
      // getTerminalPromptArgs in src/terminal/cliConfig.ts), so it must land
      // strictly before any `--`, never after.
      placement: "before-double-dash",
      env: {},
      files: [{ path: configPath, contents: JSON.stringify(config) }],
    };
  },
};

/**
 * A TOML basic string. JSON's string escapes (\" \\ \n \uXXXX …) are all
 * valid TOML, so JSON.stringify produces one exactly — including for a path
 * with spaces, quotes or backslashes. Quoting is not optional: Codex falls
 * back to the raw text when a value fails to parse as TOML, so an unquoted
 * value that happens to parse as something else would silently change type.
 */
function tomlString(value: string): string {
  return JSON.stringify(value);
}

/** Env names become bare TOML keys, which allow only these characters. */
const TOML_BARE_KEY = /^[A-Za-z0-9_-]+$/;

/**
 * Feynest tools that still ask the person before Codex runs them. Codex asks
 * before every MCP tool call by default, which makes a workspace manager —
 * calling tools constantly — unusable. The canvas tools only touch Feynest's
 * own canvas, and browser profiles already pass Feynest's own permission check,
 * so they run without asking.
 *
 * None now. browser_eval was here until browser levels existed; Feynest asks
 * about a page script itself, at the level the person chose for that tile,
 * agent or site. An agent's own prompt knows only the tool's name, so with it
 * here every script asked, even at Full access. Don't put a browser tool back:
 * guard it in electron/browser-service.ts.
 *
 * Applies to Feynest's server only: the user's own MCP servers keep whatever
 * approval they have.
 */
export const CODEX_TOOLS_REQUIRING_APPROVAL: readonly string[] = [];

/** Asks Feynest wrote into Antigravity's settings, which stay there between launches, and no longer wants. */
const RETIRED_ANTIGRAVITY_ASKS: readonly string[] = [`mcp(${FEYNEST_MCP_SERVER_NAME}/browser_eval)`];

const codex: AgentAdapter = {
  id: "codex",
  displayName: "Codex",
  command: "codex",
  versionArgs: ["--version"],
  capabilities: {
    protocol: "codex-app-server",
    chat: true,
    replaysHistory: false,
    stickyFullAccess: true,
    defaultSafeMode: "auto",
    modes: ["plan", "default", "auto-accept-edits", "full-access"],
    multiModel: false,
    customEndpoint: "openai-codex",
    supportsMultipleProfiles: true,
    quotaSource: "stream",
    accountIsolation: "env-dir",
    activity: {
      turns: "hooks",
      jobs: { chat: "native", terminal: "ps" },
      reply: { chat: "transcript", terminal: "transcript" },
      midTurnSteer: true,
    },
  },
  // Codex has no --mcp-config; each `-c` overrides one dotted key of
  // ~/.codex/config.toml for this run only. The file is never written, and
  // the user's own mcp_servers entries load alongside (verified against
  // codex-cli 0.153.4 and 0.157.1 with `codex mcp list`).
  mcpInjection: "config-overrides",
  planBridgeLaunch(bridge) {
    const key = `mcp_servers.${FEYNEST_MCP_SERVER_NAME}`;
    const overrides = [
      `${key}.command=${tomlString(bridge.command)}`,
      `${key}.args=[${bridge.args.map(tomlString).join(", ")}]`,
      // The terminal's credential isn't passed as a value: Codex's arguments are
      // visible to other processes and copied into telemetry. Codex forwards it
      // from its own environment, where Feynest put it.
      ...(bridge.env.FEYNEST_TERMINAL_TOKEN ? [`${key}.env_vars=[${tomlString("FEYNEST_TERMINAL_TOKEN")}]`] : []),
      ...Object.entries(bridge.env).filter(([name]) => name !== "FEYNEST_TERMINAL_TOKEN").map(([name, value]) => {
        if (!TOML_BARE_KEY.test(name)) {
          throw new AgentCapabilityError(
            "codex",
            "mcpInjection",
            `Environment variable name ${JSON.stringify(name)} cannot be passed to Codex as a config key.`,
          );
        }
        return `${key}.env.${name}=${tomlString(value)}`;
      }),
      // Codex applies a per-tool approval_mode over the server default.
      `${key}.default_tools_approval_mode=${tomlString("approve")}`,
      ...CODEX_TOOLS_REQUIRING_APPROVAL.map(
        (tool) => `${key}.tools.${tool}.approval_mode=${tomlString("prompt")}`,
      ),
    ];
    return {
      args: overrides.flatMap((override) => ["-c", override]),
      // Global options must come before a subcommand: `codex resume <id>`.
      placement: "prepend",
      env: {},
      files: [],
    };
  },
};

/**
 * A config the person already has, parsed so ours can be added to it. One
 * that can't be read as a JSON object is refused rather than replaced:
 * overwriting it would silently drop their configuration.
 */
function parseExistingConfig(
  text: string,
  agentId: string,
  what: string,
): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new AgentCapabilityError(
      agentId,
      "mcpInjection",
      `${what} could not be read as JSON, so Feynest's tools were not added rather than risk replacing it.`,
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new AgentCapabilityError(
      agentId,
      "mcpInjection",
      `${what} is not a JSON object, so Feynest's tools were not added to it.`,
    );
  }
  return parsed as Record<string, unknown>;
}

/** A nested object from a parsed config, or an empty one. */
function objectOrEmpty(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** OpenCode's subcommands (2.0.29). A first word that isn't one is the folder its UI opens. */
const OPENCODE_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "upgrade", "update", "uninstall", "acp", "api", "debug", "auth", "mcp", "plugin",
  "models", "stats", "mini", "run", "session", "service", "reload", "pair", "serve",
]);
/** The ones that open a session, so need its MCP servers. */
const OPENCODE_SESSION_SUBCOMMANDS: ReadonlySet<string> = new Set(["run", "mini"]);
/** Opens a session on a server of its own, so takes the tools as it is. */
const OPENCODE_OWN_SERVER_SUBCOMMANDS: ReadonlySet<string> = new Set(["acp"]);
/** Its top-level options that take a value, which isn't the subcommand. */
const OPENCODE_VALUE_OPTIONS: ReadonlySet<string> = new Set([
  "--server", "--session", "-s", "--prompt", "--log-level", "--completions",
]);

/**
 * OpenCode's arguments for a launch that opens a session on a server of its
 * own, or null when it doesn't. Its UI (no subcommand, or a folder to open)
 * gets `--standalone` first, `run` and `mini` right after their name, and
 * `acp`, which starts its own server, is left as it is. Every other
 * subcommand opens no session, and given the flag before or after its name
 * most print their help and exit 1; a launch that names a server uses that
 * one, which OpenCode refuses to combine with the flag.
 */
export function withOpenCodeStandalone(args: string[]): string[] | null {
  if (args.some((arg) => /^--standalone(=|$)/.test(arg))) return args;
  if (args.some((arg) => /^--server(=|$)/.test(arg))) return null;
  let i = 0;
  while (i < args.length && args[i].startsWith("-") && args[i] !== "--") {
    i += OPENCODE_VALUE_OPTIONS.has(args[i]) ? 2 : 1;
  }
  const word = i < args.length && args[i] !== "--" ? args[i] : null;
  if (word === null || !OPENCODE_SUBCOMMANDS.has(word)) return ["--standalone", ...args];
  if (OPENCODE_SESSION_SUBCOMMANDS.has(word)) return [...args.slice(0, i + 1), "--standalone", ...args.slice(i + 1)];
  if (OPENCODE_OWN_SERVER_SUBCOMMANDS.has(word)) return args;
  return null;
}

const opencode: AgentAdapter = {
  id: "opencode",
  displayName: "OpenCode",
  command: "opencode",
  versionArgs: ["--version"],
  capabilities: {
    protocol: "acp",
    chat: true,
    replaysHistory: true,
    stickyFullAccess: true,
    defaultSafeMode: "build",
    modes: ["plan", "default", "auto-accept-edits", "full-access"],
    multiModel: true,
    customEndpoint: "opencode-config",
    supportsMultipleProfiles: true,
    quotaSource: "none",
    accountIsolation: "none",
    activity: {
      turns: "db",
      jobs: { chat: "native", terminal: "db" },
      reply: { chat: "chat_engine", terminal: "db" },
      midTurnSteer: false,
    },
  },
  // OpenCode merges OPENCODE_CONFIG_CONTENT over its config files, so the
  // bridge rides in the environment and nothing is written. Verified against
  // opencode 1.18.29 with `opencode mcp list`, which starts the server:
  // "feynest connected". OpenCode runs MCP tools without asking by default.
  //
  // OpenCode 2 runs sessions on one shared background service, started once
  // with its own environment, so a launch's OPENCODE_CONFIG_CONTENT never
  // reaches the server that starts MCP servers and the bridge was never
  // started. `--standalone` gives the launch a private server that inherits
  // its environment (verified against 2.0.29 by watching which process
  // started the server). OpenCode 1 has no such flag and refuses it, printing
  // its help instead of opening, hence the version. `opencode acp`, which
  // chat mode runs, starts its own server and gets the tools without it.
  //
  // Its other commands get no tools, and lose any they inherited (from the
  // terminal an agent runs them in): `opencode models`, for one, starts the
  // background service when none is running, and the service keeps the
  // environment it was started with, so it would run this terminal's bridge
  // for every session after (verified against 2.1.4).
  mcpInjection: "env-config",
  launchDependsOnVersion: true,
  planBridgeLaunch(bridge, { inheritedEnv, version }) {
    const major = version ? Number.parseInt(version, 10) : Number.NaN;
    if (!Number.isFinite(major)) {
      throw new AgentCapabilityError(
        "opencode",
        "mcpInjection",
        `OpenCode's version ${version ? `"${version}" can't be read` : "wasn't given"}, and only version 2 on needs --standalone to get the tools.`,
      );
    }
    const existing = inheritedEnv?.OPENCODE_CONFIG_CONTENT?.trim();
    // Someone who sets this themselves keeps everything in it; only our one
    // server is added.
    let config = existing
      ? parseExistingConfig(existing, "opencode", "OPENCODE_CONFIG_CONTENT")
      : {};
    const { [FEYNEST_MCP_SERVER_NAME]: _ours, ...mcp } = objectOrEmpty(config.mcp);
    const withoutTools: Record<string, string> = existing ? { OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...config, mcp }) } : {};
    config = {
      ...config,
      mcp: {
        ...mcp,
        [FEYNEST_MCP_SERVER_NAME]: {
          type: "local",
          command: [bridge.command, ...bridge.args],
          enabled: true,
          environment: bridge.env,
        },
      },
    };
    const env = { OPENCODE_CONFIG_CONTENT: JSON.stringify(config) };
    const adaptLaunch = (args: string[]): AgentLaunch => {
      const session = withOpenCodeStandalone(args);
      return session ? { args: session, env } : { args, env: withoutTools };
    };
    return {
      args: [],
      placement: "prepend",
      ...(major >= 2 ? { adaptLaunch } : {}),
      env,
      files: [],
    };
  },
};

/** `values` with `extra` appended, skipping any already present. */
function withEntries(values: unknown, extra: readonly string[]): string[] {
  const list = Array.isArray(values) ? values.filter((v): v is string => typeof v === "string") : [];
  return [...list, ...extra.filter((entry) => !list.includes(entry))];
}

/**
 * The log Feynest gives each agy it launches (`--log-file`), where the
 * terminal's conversation id is read from (electron/antigravity-session.ts).
 * agy's own default is named after the second it started, so terminals
 * launched together shared a log and were handed each other's conversation.
 */
export function antigravityLogPath(homeDir: string, terminalId: string): string {
  const safeId = terminalId.replace(/[^A-Za-z0-9_-]/g, "_");
  return `${homeDir}/.gemini/antigravity-cli/log/feynest-${safeId}.log`;
}

const antigravity: AgentAdapter = {
  id: "antigravity",
  displayName: "Antigravity",
  command: "agy",
  versionArgs: ["--version"],
  capabilities: {
    protocol: "acp",
    chat: true,
    replaysHistory: true,
    stickyFullAccess: true,
    defaultSafeMode: "auto",
    modes: ["plan", "default", "auto-accept-edits", "full-access"],
    multiModel: true,
    customEndpoint: "none",
    supportsMultipleProfiles: true,
    quotaSource: "cli-usage",
    protocolMemoryBrief: true,
    accountIsolation: "active-slot",
    activity: {
      turns: "summary_db",
      jobs: { chat: "none", terminal: "none" },
      reply: { chat: "chat_engine", terminal: "none" },
      midTurnSteer: false,
    },
  },
  // Antigravity CLI (Google's successor to the retired Gemini CLI) reads MCP servers only
  // from ~/.gemini/config/mcp_config.json, which the Antigravity IDE shares;
  // it has no per-run flag or variable for another file, and a project-local
  // file is ignored (google-antigravity/antigravity-cli#60). So the bridge is
  // one shared `feynest` entry, merged in beside the person's own servers.
  //
  // One entry serves every terminal because agy passes its own environment
  // to the servers it starts, merged with the entry's `env` (verified against
  // agy 1.2.12): FEYNEST_TERMINAL_ID and FEYNEST_PORT_FILE are set on the agy
  // process below, and the child inherits them. Run outside Feynest, the
  // bridge has no terminal id and its tools say so. ELECTRON_RUN_AS_NODE is
  // in the entry itself, since the IDE starting it without that would boot a
  // second Feynest.
  //
  // Approval lives in ~/.gemini/antigravity-cli/settings.json: allow the
  // server, and ask for the tools that need it, as with Codex. Ask beats
  // allow in Antigravity's rule order, and a deny the person wrote beats
  // both.
  mcpInjection: "shared-config-file",
  planBridgeLaunch(bridge, { terminalId, homeDir, readFile }) {
    if (!homeDir) {
      throw new AgentCapabilityError(
        "antigravity",
        "mcpInjection",
        "Antigravity reads its MCP servers from the home directory, which was not given.",
      );
    }
    const mcpPath = `${homeDir}/.gemini/config/mcp_config.json`;
    const settingsPath = `${homeDir}/.gemini/antigravity-cli/settings.json`;
    const readJson = (file: string, what: string) => {
      const text = readFile?.(file);
      return text != null && text.trim() ? parseExistingConfig(text, "antigravity", what) : {};
    };

    const mcpConfig = readJson(mcpPath, `Antigravity's MCP config at ${mcpPath}`);
    // The shared file every terminal uses keeps no terminal's id or credential:
    // those come from agy's own environment.
    const { FEYNEST_TERMINAL_ID, FEYNEST_PORT_FILE, FEYNEST_TERMINAL_TOKEN, ...entryEnv } = bridge.env;
    const servers = objectOrEmpty(mcpConfig.mcpServers);
    const nextMcp = {
      ...mcpConfig,
      mcpServers: {
        ...servers,
        [FEYNEST_MCP_SERVER_NAME]: {
          command: bridge.command,
          args: bridge.args,
          env: entryEnv,
          disabled: false,
        },
      },
    };

    const settings = readJson(settingsPath, `Antigravity's settings at ${settingsPath}`);
    const permissions = objectOrEmpty(settings.permissions);
    const nextSettings = {
      ...settings,
      permissions: {
        ...permissions,
        allow: withEntries(permissions.allow, [`mcp(${FEYNEST_MCP_SERVER_NAME}/*)`]),
        ask: withEntries(
          Array.isArray(permissions.ask) ? permissions.ask.filter((rule) => !RETIRED_ANTIGRAVITY_ASKS.includes(rule)) : permissions.ask,
          CODEX_TOOLS_REQUIRING_APPROVAL.map((tool) => `mcp(${FEYNEST_MCP_SERVER_NAME}/${tool})`),
        ),
      },
    };

    return {
      args: ["--log-file", antigravityLogPath(homeDir, terminalId)],
      placement: "prepend",
      env: { FEYNEST_TERMINAL_ID, FEYNEST_PORT_FILE, ...(FEYNEST_TERMINAL_TOKEN ? { FEYNEST_TERMINAL_TOKEN } : {}) },
      files: [
        { path: mcpPath, contents: `${JSON.stringify(nextMcp, null, 2)}\n`, keep: true },
        { path: settingsPath, contents: `${JSON.stringify(nextSettings, null, 2)}\n`, keep: true },
      ],
    };
  },
};

const ADAPTERS: readonly AgentAdapter[] = [claude, codex, opencode, antigravity];

/** The adapter for a terminal type, or null for one that is not an agent. */
export function findAgentAdapter(id: string | undefined): AgentAdapter | null {
  if (!id) return null;
  return ADAPTERS.find((adapter) => adapter.id === id) ?? null;
}

/** Whether a terminal type represents an AI agent (built-in harness or custom ACP/CLI agent). */
export function isAgentTerminalType(id: string | undefined): boolean {
  return id === "custom" || findAgentAdapter(id) !== null;
}

export function listAgentAdapters(): readonly AgentAdapter[] {
  return ADAPTERS;
}

/** The declared capabilities for an agent id, or null when unknown. */
export function agentCapabilities(id: string | undefined): AgentAdapterCapabilities | null {
  return findAgentAdapter(id)?.capabilities ?? null;
}

/** Whether Feynest supports running this agent in structured Chat mode. */
export function agentSupportsChat(id: string | undefined): boolean {
  return agentCapabilities(id)?.chat ?? false;
}

/** Whether this agent replays session history over its protocol on load. */
export function agentReplaysHistory(id: string | undefined): boolean {
  return agentCapabilities(id)?.replaysHistory ?? false;
}

/** Whether explicit Full-access choices persist for this agent across new tiles/chats. */
export function agentSupportsStickyFullAccess(id: string | undefined): boolean {
  return agentCapabilities(id)?.stickyFullAccess ?? false;
}

/** Whether chat mode natively steers a mid-turn message (ACP agents cannot steer mid-turn). */
export function agentSupportsMidTurnSteer(id: string | undefined): boolean {
  return agentCapabilities(id)?.activity?.midTurnSteer ?? false;
}

/** Whether Feynest can observe turn boundaries for this terminal type / mode. */
export function agentTracksTurns(terminalType: string | null | undefined, inChat = false): boolean {
  if (!terminalType) return false;
  if (inChat) return terminalType === "custom" || agentSupportsChat(terminalType);
  const turns = agentCapabilities(terminalType)?.activity?.turns;
  if (turns) return turns !== "none";
  // Legacy session-tracked terminals (kimi, wuu).
  return terminalType === "kimi" || terminalType === "wuu";
}

/** How reliably Feynest observes turns and background work for this node (`full | turn_only | process_only`). */
export function watchConfidenceFor(
  terminalType: string | null | undefined,
  inChat = false,
): "full" | "turn_only" | "process_only" {
  if (!terminalType) return "process_only";
  const activity = agentCapabilities(terminalType)?.activity;
  if (inChat) {
    if (activity) return activity.jobs.chat === "native" ? "full" : "turn_only";
    // Custom ACP chat: turns are observed via ACP prompt responses, jobs aren't guaranteed.
    return terminalType === "custom" ? "turn_only" : "process_only";
  }
  if (activity) {
    if (activity.turns === "none") return "process_only";
    return activity.jobs.terminal !== "none" ? "full" : "turn_only";
  }
  if (terminalType === "kimi" || terminalType === "wuu") return "turn_only";
  return "process_only";
}

/**
 * The launch plan that gives this agent the bridge. Throws for an agent with
 * no way to receive it, so a caller cannot mistake "no tools" for success.
 */
export function planBridgeLaunch(
  adapter: AgentAdapter,
  bridge: BridgeDescriptor,
  context: LaunchContext,
): AgentLaunchPlan {
  if (!adapter.mcpInjection || !adapter.planBridgeLaunch) {
    throw new AgentCapabilityError(
      adapter.id,
      "mcpInjection",
      `${adapter.displayName} has no way to receive Feynest's workspace tools at launch.`,
    );
  }
  return withMemoryBrief(adapter, adapter.planBridgeLaunch(bridge, context), context);
}

/**
 * Where an agent with no way to take extra instructions at launch finds its
 * memory brief: the bridge reads it and gives it as its MCP server
 * instructions (feynest-bridge/src/mcp-server.ts).
 */
export const MEMORY_BRIEF_ENV = "FEYNEST_MEMORY_BRIEF_FILE";
/** The brief already reached the agent through native launch instructions. */
export const MEMORY_DELIVERED_ENV = "FEYNEST_MEMORY_DELIVERED";

/** A Codex config's settings outside any [table], where developer_instructions would be set. */
function codexTopLevel(config: string): string {
  return config.split(/^[ \t]*\[/m)[0] ?? "";
}

/** OpenCode's config JSON with one more instructions file. */
function withOpenCodeInstructions(content: string | undefined, file: string): string {
  let config: Record<string, unknown> = {};
  if (content?.trim()) {
    config = parseExistingConfig(content, "opencode", "OPENCODE_CONFIG_CONTENT");
  }
  const existing = Array.isArray(config.instructions) ? config.instructions.filter((i): i is string => typeof i === "string") : [];
  return JSON.stringify({ ...config, instructions: [...existing.filter((i) => i !== file), file] });
}

/**
 * The plan with the memory brief added, the strongest way each CLI takes it:
 * - Claude Code: appended to its system prompt (--append-system-prompt-file).
 * - Codex: as developer instructions for this run (-c developer_instructions),
 *   unless the person set their own in config.toml, which this would replace;
 *   then, like the rest, through the bridge.
 * - OpenCode: one more instructions file in its config.
 * - Anything else: the bridge's MCP server instructions.
 * The agent's own memory is untouched in every case.
 */
export function withMemoryBrief(adapter: AgentAdapter, plan: AgentLaunchPlan, context: LaunchContext): AgentLaunchPlan {
  const text = context.memoryBrief?.trim();
  if (!text) return plan;
  if (context.memoryDeliveredByProtocol) {
    return { ...plan, env: { ...plan.env, [MEMORY_DELIVERED_ENV]: "1" } };
  }
  const safeId = context.terminalId.replace(/[^A-Za-z0-9._-]/g, "_");
  const file = context.tempFile(`feynest-memory-${safeId}.md`);
  const files = [...plan.files, { path: file, contents: `${text}\n` }];
  plan = { ...plan, env: { ...plan.env, [MEMORY_DELIVERED_ENV]: "1" } };
  const viaBridge = (): AgentLaunchPlan => {
    const env = { ...plan.env, [MEMORY_DELIVERED_ENV]: "0", [MEMORY_BRIEF_ENV]: file };
    const adaptLaunch = plan.adaptLaunch;
    return {
      ...plan,
      env,
      files,
      ...(adaptLaunch ? { adaptLaunch: (args: string[]) => { const l = adaptLaunch(args); return { ...l, env: { ...l.env, [MEMORY_DELIVERED_ENV]: "0", [MEMORY_BRIEF_ENV]: file } }; } } : {}),
    };
  };

  switch (adapter.id) {
    case "claude":
      return { ...plan, args: [...plan.args, "--append-system-prompt-file", file], files };
    case "codex": {
      const codexHome = context.inheritedEnv?.CODEX_HOME?.trim() || (context.homeDir ? `${context.homeDir}/.codex` : "");
      const config = codexHome ? context.readFile?.(`${codexHome}/config.toml`) ?? null : null;
      const ownInstructions = config && /^[ \t]*developer_instructions[ \t]*=/m.test(codexTopLevel(config));
      const base = ownInstructions ? viaBridge() : { ...plan, args: [...plan.args, "-c", `developer_instructions=${tomlString(text)}`] };
      const metadata = { [MEMORY_DELIVERED_ENV]: ownInstructions ? "0" : "1", ...(ownInstructions ? { [MEMORY_BRIEF_ENV]: file } : {}) };
      return { ...base, args: [...base.args, ...Object.entries(metadata).flatMap(([key, value]) => ["-c", `mcp_servers.${FEYNEST_MCP_SERVER_NAME}.env.${key}=${tomlString(value)}`])] };
    }
    case "opencode": {
      const env = { ...plan.env, [MEMORY_DELIVERED_ENV]: "1", OPENCODE_CONFIG_CONTENT: withOpenCodeInstructions(plan.env.OPENCODE_CONFIG_CONTENT ?? context.inheritedEnv?.OPENCODE_CONFIG_CONTENT, file) };
      const adaptLaunch = plan.adaptLaunch;
      return {
        ...plan,
        env,
        files,
        ...(adaptLaunch
          ? {
              adaptLaunch: (args: string[]) => {
                const l = adaptLaunch(args);
                return { ...l, env: { ...l.env, [MEMORY_DELIVERED_ENV]: "1", OPENCODE_CONFIG_CONTENT: withOpenCodeInstructions(l.env.OPENCODE_CONFIG_CONTENT ?? context.inheritedEnv?.OPENCODE_CONFIG_CONTENT, file) } };
              },
            }
          : {}),
      };
    }
    default:
      return viaBridge();
  }
}

/** The agent's arguments with the plan's folded in where it says, and the environment to add. */
export function applyLaunchPlan(args: string[], plan: AgentLaunchPlan): AgentLaunch {
  const placed = placeLaunchArgs(args, plan);
  return plan.adaptLaunch ? plan.adaptLaunch(placed) : { args: placed, env: plan.env };
}

function placeLaunchArgs(args: string[], plan: AgentLaunchPlan): string[] {
  if (plan.args.length === 0) return args;
  if (plan.placement === "prepend") return [...plan.args, ...args];
  const separatorIndex = args.indexOf("--");
  if (separatorIndex === -1) return [...args, ...plan.args];
  return [
    ...args.slice(0, separatorIndex),
    ...plan.args,
    ...args.slice(separatorIndex),
  ];
}

/**
 * The version number in a CLI's `--version` output, whatever surrounds it:
 * "2.1.283 (Claude Code)", "codex-cli 0.157.1", "1.18.29". Null when there is
 * none, so a CLI that prints something unexpected is recorded as unknown
 * rather than as a made-up version.
 */
export function parseCliVersion(output: string): string | null {
  // Not `\b` at the start: it finds no boundary in "v3.2.0" and would skip
  // to "2.0". A version may follow a letter, just not a digit or a dot.
  const match = output.match(/(?<![\d.])(\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.-]+)?)\b/);
  return match ? match[1] : null;
}

/** Whether an agent CLI is on this machine, and which version. */
export interface AgentDetection {
  id: string;
  installed: boolean;
  /** Absolute path of the executable that would be launched. */
  path: string | null;
  version: string | null;
  /** Why it counts as unavailable, or why the version could not be read. */
  reason: string | null;
}

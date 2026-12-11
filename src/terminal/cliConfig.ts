import type {
  ComposerSupportedTerminalType,
  TerminalStatus,
  TerminalType,
} from "../types";
import type { CliCommandConfig } from "../stores/preferencesStore";

export type ComposerImageFallbackMode = "image-path" | "error";
export type ComposerInputMode = "type" | "bracketed-paste";
export type ComposerPasteStrategy = "aggregate" | "separate";

interface TerminalLaunchConfig {
  shell: string;
  resumeArgs: (id: string) => string[];
  newArgs: () => string[];
  autoApproveArgs?: () => string[];
  promptArgs?: (prompt: string) => string[];
}

export interface ComposerAdapterConfig {
  supportsComposer: boolean;
  allowedStatuses: readonly TerminalStatus[];
  inputMode: ComposerInputMode;
  supportsImages: boolean;
  pasteKeySequence: (
    platform: "darwin" | "win32" | "linux",
  ) => string;
  imageFallback: ComposerImageFallbackMode;
  pasteDelayMs: number;
  pasteStrategy: ComposerPasteStrategy;
}

interface TerminalAdapterConfig {
  type: TerminalType;
  launch?: TerminalLaunchConfig;
  composer?: ComposerAdapterConfig;
}

const READY_STATUSES = [
  "idle",
  "waiting",
  "completed",
  "success",
] as const satisfies readonly TerminalStatus[];

const INTERACTIVE_STATUSES = [
  "running",
  "active",
  "waiting",
  "completed",
  "success",
  "idle",
] as const satisfies readonly TerminalStatus[];

const NO_COMPOSER: ComposerAdapterConfig = {
  supportsComposer: false,
  allowedStatuses: [],
  inputMode: "type",
  supportsImages: false,
  pasteKeySequence: () => "",
  imageFallback: "error",
  pasteDelayMs: 120,
  pasteStrategy: "separate",
};

export const TERMINAL_CONFIG: Record<TerminalType, TerminalAdapterConfig> = {
  shell: {
    type: "shell",
    composer: {
      supportsComposer: true,
      allowedStatuses: INTERACTIVE_STATUSES,
      inputMode: "type",
      supportsImages: false,
      pasteKeySequence: () => "",
      imageFallback: "error",
      pasteDelayMs: 0,
      pasteStrategy: "separate",
    },
  },
  claude: {
    type: "claude",
    launch: {
      shell: "claude",
      resumeArgs: (id) => ["--resume", id],
      newArgs: () => [],
      autoApproveArgs: () => ["--dangerously-skip-permissions"],
      // Claude's variadic options, such as --mcp-config, otherwise consume
      // following positional prompts as additional option values.
      promptArgs: (prompt) => ["--", prompt],
    },
    composer: {
      supportsComposer: true,
      allowedStatuses: INTERACTIVE_STATUSES,
      inputMode: "bracketed-paste",
      supportsImages: true,
      pasteKeySequence: () => "",
      imageFallback: "image-path",
      pasteDelayMs: 120,
      pasteStrategy: "aggregate",
    },
  },
  codex: {
    type: "codex",
    launch: {
      shell: "codex",
      resumeArgs: (id) => ["resume", id],
      newArgs: () => [],
      autoApproveArgs: () => ["--dangerously-bypass-approvals-and-sandbox"],
    },
    composer: {
      supportsComposer: true,
      allowedStatuses: INTERACTIVE_STATUSES,
      inputMode: "bracketed-paste",
      supportsImages: true,
      pasteKeySequence: () => "",
      imageFallback: "error",
      pasteDelayMs: 120,
      pasteStrategy: "separate",
    },
  },
  kimi: {
    type: "kimi",
    launch: {
      shell: "kimi",
      resumeArgs: (id) => ["-S", id],
      newArgs: () => [],
      promptArgs: (prompt) => ["--prompt", prompt],
    },
    composer: {
      supportsComposer: true,
      allowedStatuses: INTERACTIVE_STATUSES,
      inputMode: "bracketed-paste",
      supportsImages: true,
      pasteKeySequence: () => "",
      imageFallback: "image-path",
      pasteDelayMs: 120,
      pasteStrategy: "separate",
    },
  },
  antigravity: {
    type: "antigravity",
    launch: {
      shell: "agy",
      resumeArgs: (id) => ["--conversation", id],
      newArgs: () => [],
      // agy 1.5.25: "Auto-approve all tool permission requests without prompting".
      autoApproveArgs: () => ["--dangerously-skip-permissions"],
      promptArgs: (prompt) => ["--prompt-interactive", prompt],
    },
    composer: {
      supportsComposer: true,
      allowedStatuses: INTERACTIVE_STATUSES,
      inputMode: "bracketed-paste",
      supportsImages: true,
      pasteKeySequence: () => "",
      imageFallback: "image-path",
      pasteDelayMs: 120,
      pasteStrategy: "separate",
    },
  },
  opencode: {
    type: "opencode",
    launch: {
      shell: "opencode",
      resumeArgs: (id) => ["-s", id],
      newArgs: () => [],
      // OpenCode's positional argument is the project folder, so the default
      // (the prompt as a bare argument) started it in a folder named after
      // the task.
      promptArgs: (prompt) => ["--prompt", prompt],
    },
    composer: {
      supportsComposer: true,
      allowedStatuses: INTERACTIVE_STATUSES,
      inputMode: "bracketed-paste",
      supportsImages: true,
      pasteKeySequence: () => "",
      imageFallback: "image-path",
      pasteDelayMs: 120,
      pasteStrategy: "separate",
    },
  },
  wuu: {
    type: "wuu",
    launch: {
      shell: "wuu",
      resumeArgs: (id) => ["--resume", id],
      newArgs: () => [],
      promptArgs: (prompt) => ["run", prompt],
    },
    composer: {
      supportsComposer: true,
      allowedStatuses: INTERACTIVE_STATUSES,
      inputMode: "bracketed-paste",
      supportsImages: false,
      pasteKeySequence: () => "",
      imageFallback: "error",
      pasteDelayMs: 120,
      pasteStrategy: "separate",
    },
  },
  lazygit: {
    type: "lazygit",
    launch: {
      shell: "lazygit",
      resumeArgs: () => [],
      newArgs: () => [],
    },
    composer: {
      supportsComposer: true,
      allowedStatuses: INTERACTIVE_STATUSES,
      inputMode: "type",
      supportsImages: false,
      pasteKeySequence: () => "",
      imageFallback: "error",
      pasteDelayMs: 0,
      pasteStrategy: "separate",
    },
  },
  tmux: {
    type: "tmux",
    launch: {
      shell: "tmux",
      resumeArgs: (name) => ["attach", "-t", name],
      newArgs: () => [],
    },
    composer: {
      supportsComposer: true,
      allowedStatuses: INTERACTIVE_STATUSES,
      inputMode: "type",
      supportsImages: false,
      pasteKeySequence: () => "",
      imageFallback: "error",
      pasteDelayMs: 0,
      pasteStrategy: "separate",
    },
  },
  custom: {
    type: "custom",
    composer: {
      supportsComposer: true,
      allowedStatuses: INTERACTIVE_STATUSES,
      inputMode: "bracketed-paste",
      supportsImages: false,
      pasteKeySequence: () => "",
      imageFallback: "image-path",
      pasteDelayMs: 120,
      pasteStrategy: "separate",
    },
  },
};

/**
 * Whether `value` names a terminal type Feynest can open. Types arrive as
 * plain strings from the API and from saved state, and a retired one
 * ("gemini", removed in T-91) has no config to launch from.
 */
export function isTerminalType(value: unknown): value is TerminalType {
  return typeof value === "string" && Object.hasOwn(TERMINAL_CONFIG, value);
}

export function getTerminalLaunchOptions(
  type: TerminalType,
  sessionId: string | undefined,
  autoApprove?: boolean,
  cliOverride?: CliCommandConfig,
): { shell: string; args: string[] } | null {
  const config = TERMINAL_CONFIG[type].launch;
  if (!config) return null;

  const shell = cliOverride?.command || config.shell;
  const extraArgs = cliOverride?.args ?? [];
  const base = sessionId ? config.resumeArgs(sessionId) : config.newArgs();
  const extra =
    autoApprove && config.autoApproveArgs
      ? config.autoApproveArgs()
      : [];

  return {
    shell,
    args: [...extraArgs, ...extra, ...base],
  };
}

/** Whether this agent has flags that run it without approvals. */
export function hasBypassArgs(type: TerminalType): boolean {
  return !!TERMINAL_CONFIG[type].launch?.autoApproveArgs;
}

export function getTerminalPromptArgs(
  type: TerminalType,
  prompt: string,
): string[] {
  const config = TERMINAL_CONFIG[type].launch;
  if (!config) return [prompt];
  return config.promptArgs ? config.promptArgs(prompt) : [prompt];
}

export function getComposerAdapter(
  type: TerminalType,
): ComposerAdapterConfig | null {
  const composer = TERMINAL_CONFIG[type].composer ?? NO_COMPOSER;
  return composer.supportsComposer ? composer : null;
}

export function isComposerSupportedTerminal(
  type: TerminalType,
): type is ComposerSupportedTerminalType {
  return getComposerAdapter(type) !== null;
}

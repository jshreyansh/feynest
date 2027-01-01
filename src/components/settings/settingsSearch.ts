import type { SettingsPage, SettingsSubpage } from "../../stores/settingsModalStore";

export interface SettingsSearchItem {
  id: string;
  title: string;
  description: string;
  page: SettingsPage;
  subpage: SettingsSubpage;
  breadcrumb: string;
  keywords: readonly string[];
}

/**
 * Complete search index covering all 46 preserved settings + legacy aliases
 * so users searching for moved or renamed items (WebGL, ACP, Notch, Compact,
 * Named Harness Profiles, Shortcuts, Advanced, Pro, Billing, Sign-ins, Daemon,
 * Wallpaper, Voice, Storage, Invoices, Host, Browser) land immediately on the
 * right page or drill-in.
 */
export const SETTINGS_SEARCH_ITEMS: readonly SettingsSearchItem[] = [
  // ── Plan & Account ───────────────────────────────────────────
  {
    id: "pro-plan",
    title: "Feynest Pro & Billing",
    description: "Manage subscription, Paddle or Apple billing, upgrade or cancel.",
    page: "account",
    subpage: null,
    breadcrumb: "Plan & Account",
    keywords: ["pro", "plan", "billing", "subscription", "paddle", "apple", "upgrade", "payment", "account"],
  },
  {
    id: "pro-voice",
    title: "Chief of Staff voice minutes",
    description: "Minutes used this month talking to your Chief of Staff, and when they start over.",
    page: "account",
    subpage: null,
    breadcrumb: "Plan & Account",
    keywords: ["voice", "dictation", "chief of staff", "relay", "assistant", "minutes", "quota", "pro"],
  },
  {
    id: "pro-storage",
    title: "Cloud artifact storage (10 GB)",
    description: "Synced and offloaded online artifacts usage meter.",
    page: "account",
    subpage: null,
    breadcrumb: "Plan & Account",
    keywords: ["storage", "10 gb", "10gb", "cloud", "artifacts", "sync", "offload", "backup", "pro"],
  },
  {
    id: "pro-invoices",
    title: "Payment history & Invoices",
    description: "Past charges, Paddle PDF invoices, and App Store receipts.",
    page: "account",
    subpage: null,
    breadcrumb: "Plan & Account",
    keywords: ["invoices", "receipts", "billing", "payments", "history", "pro"],
  },
  {
    id: "pro-linked-signins",
    title: "Linked sign-ins (Apple, Google, GitHub)",
    description: "Add or remove backup sign-in methods on your Feynest account.",
    page: "account",
    subpage: null,
    breadcrumb: "Plan & Account",
    keywords: ["linked", "apple", "google", "github", "account", "sign out", "pro"],
  },
  {
    id: "pro-trusted-devices",
    title: "Trusted devices & Delete account",
    description: "Approve or revoke signed-in devices, or delete your cloud account.",
    page: "account",
    subpage: null,
    breadcrumb: "Plan & Account",
    keywords: ["trusted", "devices", "revoke", "approve", "delete account", "pro"],
  },

  // ── General ──────────────────────────────────────────────────
  {
    id: "general-language",
    title: "Language",
    description: "Switch between English and 中文.",
    page: "general",
    subpage: null,
    breadcrumb: "General",
    keywords: ["language", "locale", "english", "chinese", "中文", "i18n"],
  },
  {
    id: "general-default-editor",
    title: "Default editor",
    description: "Which editor Open in actions offer first.",
    page: "general",
    subpage: null,
    breadcrumb: "General",
    keywords: ["editor", "cursor", "vscode", "zed", "open in", "ide"],
  },
  {
    id: "general-shell-cli",
    title: "Shell CLI integration",
    description: "Use the feynest command in your own terminal.",
    page: "general",
    subpage: null,
    breadcrumb: "General",
    keywords: ["shell", "cli", "path", "bin", "command line", "feynest", "tacit", "register"],
  },
  {
    id: "general-quit-last-window",
    title: "Quit when last window closes",
    description: "Quit Feynest instead of keeping it running in the macOS Dock.",
    page: "general",
    subpage: null,
    breadcrumb: "General",
    keywords: ["quit", "close", "window", "dock", "macos"],
  },
  {
    id: "general-global-search",
    title: "Global search (⌘K)",
    description: "Search across files, sessions, commits, memory, and actions.",
    page: "general",
    subpage: null,
    breadcrumb: "General",
    keywords: ["global search", "cmd+k", "command palette", "ripgrep", "features", "workflow"],
  },
  {
    id: "general-trackpad-swipe",
    title: "Trackpad swipe focus",
    description: "Swipe horizontally on the canvas to toggle between focused terminal and overview.",
    page: "general",
    subpage: null,
    breadcrumb: "General",
    keywords: ["trackpad", "swipe", "gesture", "focus", "input", "features", "macos"],
  },
  {
    id: "general-secret-shield",
    title: "Look for secrets before a commit or push",
    description: "Git in Feynest's terminals stops and asks when a commit or push holds a key, token or password.",
    page: "general",
    subpage: null,
    breadcrumb: "General",
    keywords: ["secret", "shield", "key", "token", "password", "git", "commit", "push", "hook", "privacy", "security"],
  },
  {
    id: "general-anonymous-analytics",
    title: "Anonymous active-user ping",
    description: "Opt out of the anonymous first-launch install and daily active-day ping (random install ID, app version, OS, and CPU arch only, zero personal data).",
    page: "general",
    subpage: null,
    breadcrumb: "General",
    keywords: ["analytics", "telemetry", "privacy", "ping", "posthog", "opt out", "do not track", "anonymous"],
  },

  // ── General › Keyboard shortcuts ─────────────────────────────
  {
    id: "shortcuts-overview",
    title: "Keyboard shortcuts",
    description: "See and change every shortcut, or reset them all.",
    page: "general",
    subpage: "shortcuts",
    breadcrumb: "General › Keyboard shortcuts",
    keywords: [
      "shortcuts",
      "keyboard",
      "keybindings",
      "hotkeys",
      "bindings",
      "reset",
      "workdesk",
      "navigation",
      "terminal",
      "panels",
      "canvases",
    ],
  },
  {
    id: "shortcuts-next-needs-me",
    title: "Next needs me shortcut",
    description: "Jump to the oldest waiting ask, approval, or agent.",
    page: "general",
    subpage: "shortcuts",
    breadcrumb: "General › Keyboard shortcuts",
    keywords: ["next needs me", "needs me", "waiting", "attention", "shortcut", "hotkey"],
  },

  // ── General › Advanced ───────────────────────────────────────
  {
    id: "advanced-renderer",
    title: "Terminal renderer (WebGL / DOM)",
    description: "Choose GPU WebGL rendering or DOM fallback for terminals.",
    page: "general",
    subpage: "advanced",
    breadcrumb: "General › Advanced",
    keywords: ["webgl", "dom", "renderer", "gpu", "terminal", "advanced", "appearance"],
  },
  {
    id: "advanced-contrast",
    title: "Minimum contrast ratio",
    description: "Keep terminal text readable against its background.",
    page: "general",
    subpage: "advanced",
    breadcrumb: "General › Advanced",
    keywords: ["contrast", "minimum contrast", "accessibility", "terminal", "advanced", "appearance"],
  },
  {
    id: "advanced-compact-columns",
    title: "Worktree compact columns",
    description: "Number of columns (1–6) when snapping terminals by worktree label.",
    page: "general",
    subpage: "advanced",
    breadcrumb: "General › Advanced",
    keywords: ["compact", "columns", "worktree", "grid", "layout", "advanced", "features"],
  },
  {
    id: "advanced-composer",
    title: "Floating canvas composer",
    description: "Route terminal input through the bottom floating composer bar.",
    page: "general",
    subpage: "advanced",
    breadcrumb: "General › Advanced",
    keywords: ["composer", "floating", "canvas", "input bar", "advanced", "features"],
  },
  {
    id: "advanced-completion-glow",
    title: "Completion glow",
    description: "Highlight screen edges when off-screen terminals finish.",
    page: "general",
    subpage: "advanced",
    breadcrumb: "General › Advanced",
    keywords: ["glow", "completion", "edge", "ambient", "advanced", "features"],
  },
  {
    id: "advanced-pet",
    title: "Ambient pet",
    description: "Show the canvas capybara companion reacting to terminal events.",
    page: "general",
    subpage: "advanced",
    breadcrumb: "General › Advanced",
    keywords: ["pet", "capybara", "ambient", "companion", "advanced", "features"],
  },
  {
    id: "advanced-cli-tools",
    title: "CLI executable overrides",
    description: "Custom binary paths and validation for claude, codex, kimi, antigravity, opencode, wuu.",
    page: "general",
    subpage: "advanced",
    breadcrumb: "General › Advanced",
    keywords: [
      "cli",
      "tools",
      "executable",
      "paths",
      "claude",
      "codex",
      "kimi",
      "antigravity",
      "opencode",
      "wuu",
      "validate",
      "advanced",
    ],
  },

  // ── Appearance ───────────────────────────────────────────────
  {
    id: "appearance-theme",
    title: "Theme (Light / Dark / Match system)",
    description: "Choose Light, Dark, or automatically match macOS system appearance.",
    page: "appearance",
    subpage: null,
    breadcrumb: "Appearance",
    keywords: ["theme", "light", "dark", "system", "match system", "appearance", "color"],
  },
  {
    id: "appearance-wallpaper",
    title: "Canvas wallpaper & look controls",
    description: "Pick background picture and tune Dim, Blur, Bottom fade, Fade height, and Grid dots.",
    page: "appearance",
    subpage: null,
    breadcrumb: "Appearance",
    keywords: [
      "wallpaper",
      "background",
      "image",
      "dim",
      "blur",
      "fade",
      "fade height",
      "dots",
      "grid dots",
      "canvas dots",
      "appearance",
    ],
  },
  {
    id: "appearance-font-size",
    title: "Terminal font size",
    description: "Adjust terminal text size from 6px to 24px.",
    page: "appearance",
    subpage: null,
    breadcrumb: "Appearance",
    keywords: ["font size", "terminal", "text size", "typography", "appearance"],
  },
  {
    id: "appearance-font-family",
    title: "Terminal font family",
    description: "Choose built-in or download Nerd/monospace fonts with live preview.",
    page: "appearance",
    subpage: null,
    breadcrumb: "Appearance",
    keywords: ["font", "font family", "geist mono", "jetbrains", "fira", "download", "terminal", "appearance"],
  },

  // ── Notifications ────────────────────────────────────────────
  {
    id: "notifications-attention",
    title: "Attention alerts",
    description: "Alert when an agent is waiting, a task needs you, an agent finished (and worker agents), or failed.",
    page: "notifications",
    subpage: null,
    breadcrumb: "Notifications",
    keywords: [
      "notifications",
      "attention",
      "alerts",
      "waiting",
      "task needs you",
      "finished",
      "worker agents",
      "failed",
      "features",
    ],
  },
  {
    id: "notifications-notch",
    title: "Notch Island",
    description: "Enable Notch Island, display choice, active/idle visibility, auto-peek approvals, and preview.",
    page: "notifications",
    subpage: null,
    breadcrumb: "Notifications",
    keywords: [
      "notch",
      "island",
      "auto-peek",
      "peek",
      "approvals",
      "display",
      "preview",
      "away",
      "idle",
      "notifications",
      "features",
    ],
  },

  // ── Agents ───────────────────────────────────────────────────
  {
    id: "agents-open-mode",
    title: "Open new agents in (Auto / Chat / Terminal)",
    description: "Default view mode when starting a new local agent.",
    page: "agent",
    subpage: null,
    breadcrumb: "Agents",
    keywords: ["agents", "open new", "mode", "auto", "chat", "terminal", "launch"],
  },
  {
    id: "agents-auto-compact",
    title: "Auto-summarise chat context",
    description: "How large a terminal agent's context grows before it summarises itself.",
    page: "agent",
    subpage: null,
    breadcrumb: "Agents",
    keywords: ["compact", "auto-compact", "summarise", "summarize", "context", "tokens", "agents"],
  },
  {
    id: "agents-sleep",
    title: "Sleep idle agents after",
    description: "Pause idle agent processes to free memory and resume seamlessly.",
    page: "agent",
    subpage: null,
    breadcrumb: "Agents",
    keywords: ["sleep", "idle", "memory", "suspend", "agents"],
  },
  {
    id: "agents-summaries",
    title: "Terminal summaries & writer (Claude / Codex)",
    description: "Automatically summarise terminal output and choose which CLI writes summaries.",
    page: "agent",
    subpage: null,
    breadcrumb: "Agents",
    keywords: ["summary", "summaries", "terminal summaries", "claude", "codex", "writer", "features", "agents"],
  },
  {
    id: "agents-harness-profiles",
    title: "Named Harness Profiles & Model Connections",
    description: "Configure OpenRouter, Ollama, API gateways, and reusable agent + model profiles.",
    page: "agent",
    subpage: null,
    breadcrumb: "Agents",
    keywords: ["named harness profiles", "harness", "profiles", "openrouter", "ollama", "model", "connections", "agents"],
  },
  {
    id: "agents-custom-acp",
    title: "Custom & ACP Registry Agents",
    description: "Install ACP registry agents or define custom CLI agent adapters.",
    page: "agent",
    subpage: null,
    breadcrumb: "Agents",
    keywords: ["acp", "custom", "custom agents", "registry", "aider", "protocol", "agents"],
  },
  {
    id: "agents-worker-daemon",
    title: "Persistent Worker Daemon",
    description: "Keep helper agents running in the background across Feynest quits and updates.",
    page: "agent",
    subpage: null,
    breadcrumb: "Agents",
    keywords: ["daemon", "worker", "persistent", "background", "service", "survival", "agents"],
  },

  // ── Sign-ins ─────────────────────────────────────────────────
  {
    id: "sign-ins-accounts",
    title: "CLI Sign-ins & Usage Quotas",
    description: "Manage Claude Code, Codex, Antigravity, and OpenCode accounts, quotas, and folder overrides.",
    page: "sign-ins",
    subpage: null,
    breadcrumb: "Sign-ins",
    keywords: [
      "sign-ins",
      "sign ins",
      "accounts",
      "claude",
      "codex",
      "antigravity",
      "opencode",
      "quota",
      "folder defaults",
      "folder overrides",
      "reauth",
      "api key",
      "legacy",
    ],
  },

  // ── Browser ──────────────────────────────────────────────────
  {
    id: "browser-toggle",
    title: "Built-in browser",
    description: "Enable built-in browser tiles and toolbar button.",
    page: "browser",
    subpage: null,
    breadcrumb: "Browser",
    keywords: ["browser", "built-in", "web", "tiles", "toolbar"],
  },
  {
    id: "browser-profiles",
    title: "Browser profiles & identities",
    description: "Manage imported Chrome profiles, cookie jars, and agent access.",
    page: "browser",
    subpage: null,
    breadcrumb: "Browser",
    keywords: ["browser", "profiles", "identities", "chrome", "cookies"],
  },
  {
    id: "browser-activity",
    title: "Recorded browsing activity & Erase",
    description: "View recorded pages and bytes stored locally, or erase history.",
    page: "browser",
    subpage: null,
    breadcrumb: "Browser",
    keywords: ["browser", "activity", "browsing", "history", "erase", "privacy", "recorded"],
  },
  {
    id: "browser-chat-boxes",
    title: "Remembered chat input boxes",
    description: "Forget sites where you picked a custom message input box.",
    page: "browser",
    subpage: null,
    breadcrumb: "Browser",
    keywords: ["browser", "chat", "input", "message boxes", "forget", "sites"],
  },
  {
    id: "browser-logins",
    title: "Saved browser logins",
    description: "Keychain-encrypted site passwords, Touch ID copy, and Chrome import.",
    page: "browser",
    subpage: null,
    breadcrumb: "Browser",
    keywords: ["browser", "logins", "passwords", "keychain", "touch id", "blind sign-in"],
  },

  // ── Phone & always on ────────────────────────────────────────
  {
    id: "phone-companion",
    title: "Phone companion & QR pairing",
    description: "Pair your iPhone, set this Mac's name, and manage companion host permissions.",
    page: "phone",
    subpage: null,
    breadcrumb: "Phone & always on",
    keywords: ["phone", "mobile", "iphone", "watch", "qr", "pair", "relay", "mac name"],
  },
  {
    id: "phone-always-on-host",
    title: "Always-on Host & Pull-on-wake",
    description: "Keep agents running around the clock on this Mac or another machine.",
    page: "phone",
    subpage: "host",
    breadcrumb: "Phone & always on",
    keywords: [
      "host",
      "always on",
      "always-on",
      "remote",
      "pull-on-wake",
      "queue",
      "launchd",
      "systemd",
      "24/7",
      "phone",
    ],
  },
];

/**
 * Instant multi-token search across all settings titles, descriptions,
 * breadcrumbs, and legacy aliases.
 */
export function searchSettings(rawQuery: string): SettingsSearchItem[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [];
  const tokens = query.split(/\s+/).filter(Boolean);

  const scored: Array<{ item: SettingsSearchItem; score: number }> = [];

  for (const item of SETTINGS_SEARCH_ITEMS) {
    const titleLower = item.title.toLowerCase();
    const descLower = item.description.toLowerCase();
    const crumbLower = item.breadcrumb.toLowerCase();
    const keywordsLower = item.keywords.map((k) => k.toLowerCase());
    const haystack = `${titleLower} ${descLower} ${crumbLower} ${keywordsLower.join(" ")}`;

    if (!tokens.every((tok) => haystack.includes(tok))) {
      continue;
    }

    let score = 0;
    if (titleLower === query) score += 100;
    else if (titleLower.startsWith(query)) score += 60;
    else if (titleLower.includes(query)) score += 40;

    for (const kw of keywordsLower) {
      if (kw === query) score += 80;
      else if (kw.startsWith(query)) score += 35;
      else if (kw.includes(query)) score += 20;
    }

    for (const tok of tokens) {
      if (titleLower.includes(tok)) score += 15;
      if (keywordsLower.some((kw) => kw.includes(tok))) score += 10;
      if (descLower.includes(tok)) score += 5;
    }

    scored.push({ item, score });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.map((entry) => entry.item);
}

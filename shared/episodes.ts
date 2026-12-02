/** Contract 4. Manifests contain evidence references, never transcript bodies. */
export interface Episode {
  id: string;
  scope: { workdesk: string; folder: string | null; worktree: string | null };
  task?: { id: string; n: number; try: number; part?: string };
  chat?: { terminal: string; from: string; to: string };
  agents: Array<{ terminal: string; cli: string; name: string }>;
  outcome: "accepted" | "checked" | "dropped" | "unknown";
  corrections: Array<{ at: string; text: string; ref: string }>;
  decisions: Array<{ at: string; text: string; ref: string }>;
  checks: Array<{ line: string; how: "saw" | "says" | "no"; ref: string }>;
  environment: { repo: string | null; branch: string | null; tools: Record<string, string> };
  evidence: string[];
  gaps: string[];
  webTainted: boolean;
  assembled_at: string;
}

/** A bounded join, already scoped by the adapter to a single task try or chat. */
export interface EpisodeInput {
  id: string;
  scope: Episode["scope"];
  task?: Episode["task"];
  chat?: Episode["chat"];
  agents: Episode["agents"];
  outcome: Episode["outcome"];
  signals: Array<{ at: string; text: string; ref: string; kind: "decision" | "correction" | "evidence"; user: boolean }>;
  checks: Episode["checks"];
  evidence: string[];
  gaps: string[];
  webTainted: boolean;
  environment?: Episode["environment"];
}

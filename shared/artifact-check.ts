/**
 * Shared types for honest artifact verification (`check_artifact`).
 * Pure types only: no Node, no Electron.
 */

export type ArtifactCheckSeverity = "p0" | "p1" | "info";

export interface ArtifactCheckIssue {
  severity: ArtifactCheckSeverity;
  code: string;
  viewport?: string;
  message: string;
  detail?: string;
}

export interface ArtifactCheckViewportProbe {
  name: string;
  width: number;
  height: number;
  theme: "dark" | "light";
  state?: string;
  ready: string | null;
  declaredTheme: string | null;
  bgColor: string;
  fgColor: string;
  bgLuminance: number;
  fgLuminance: number;
  textLength: number;
  scrollWidth: number;
  clientWidth: number;
  scrollHeight: number;
  clientHeight: number;
  brokenImages: Array<{ src: string; alt: string }>;
  runtimeErrors: Array<{ kind: string; message: string; source?: string; line?: number }>;
  discoveredStates: string[];
  fontsLoaded: string[];
  typography: {
    totalTextNodes: number;
    microTextNodes: number;
    bodyFontSize: number;
    maxHeadingSize: number;
  };
  distinctRadii: number;
  contrastFailures: Array<{ text: string; ratio: number; required: number; fontSize: number }>;
  clippedLabels: string[];
  tinyTouchTargets: number;
  borderedBoxes: number;
  blockedRequests: string[];
}

export interface ArtifactCheckOptions {
  /** Which saved version to inspect; omit for live files. */
  version?: number;
  /** Whether to capture and compare 1440px light mode alongside dark mode (default true). */
  checkLight?: boolean;
  /** Whether to capture the 390px phone viewport (default true). */
  checkPhone?: boolean;
  /** Whether to capture the 640x400 canvas tile viewport (default true). */
  checkTile?: boolean;
  /** Explicit `#state=<id>` values to inspect, or omit to auto-discover up to 6 states. */
  states?: string[];
  /** Extra settle time in ms after load (default 900). */
  settleMs?: number;
}

export interface ArtifactCheckReport {
  schema: "feynest/artifact-check/v1";
  artifactId: string;
  version: number;
  checkedAt: number;
  pass: boolean;
  themeResponds: boolean | null;
  discoveredStates: string[];
  checkedViewports: string[];
  p0: ArtifactCheckIssue[];
  p1: ArtifactCheckIssue[];
  info: ArtifactCheckIssue[];
  summary: string;
}

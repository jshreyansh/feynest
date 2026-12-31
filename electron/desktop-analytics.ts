import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Privacy-first, opt-out anonymous desktop launch & active-day counter.
 *
 * Sends at most two event types to PostHog (`surface: "desktop"`):
 *   - `app_installed`  — once on the first online launch of a fresh install
 *   - `app_active_day` — at most once per UTC calendar day per install
 *
 * Strict privacy guarantees:
 *   - `distinct_id` is a random local UUIDv4 stored in `desktop-analytics.json`.
 *   - `$process_person_profile: false` (anonymous events only).
 *   - Never sends usernames, emails, hostnames, paths, repo names, or prompts.
 *   - Respects the in-app Settings toggle as well as `DO_NOT_TRACK=1`,
 *     `FEYNEST_NO_TELEMETRY=1`, and CI/test automation environments.
 *   - Disabled in unpackaged dev builds unless `FEYNEST_ANALYTICS_DEBUG=1` is
 *     paired with an explicit non-production `FEYNEST_POSTHOG_HOST`.
 */

const DEFAULT_POSTHOG_KEY = "phc_mnnw497pRWVvhid3H2DFnp6osp39RYoLD3PLC9ZVXiVC";
const DEFAULT_POSTHOG_HOST = "https://us.i.posthog.com";
const STATE_FILENAME = "desktop-analytics.json";
const REQUEST_TIMEOUT_MS = 6_000;
const DAILY_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours

export interface DesktopAnalyticsState {
  installId: string;
  enabled: boolean;
  firstLaunchSent: boolean;
  lastActiveDay: string | null;
}

export interface DesktopAnalyticsStatus {
  enabled: boolean;
  envDisabled: boolean;
  saveError?: string;
}

export interface DesktopAnalyticsOptions {
  userDataDir: string;
  appVersion: string;
  isPackaged: boolean;
  platform?: NodeJS.Platform;
  arch?: string;
  osRelease?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  fetchImpl?: typeof fetch;
  posthogKey?: string;
  posthogHost?: string;
}

function isTruthyFlag(val: string | undefined): boolean {
  const norm = (val ?? "").trim().toLowerCase();
  return norm !== "" && norm !== "0" && norm !== "false";
}

export function isEnvTelemetryDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const dnt = (env.DO_NOT_TRACK ?? "").trim().toLowerCase();
  if (dnt === "1" || dnt === "true") return true;
  const noTel = (env.FEYNEST_NO_TELEMETRY ?? "").trim().toLowerCase();
  if (noTel === "1" || noTel === "true") return true;
  if (isTruthyFlag(env.CI)) return true;
  if ((env.NODE_ENV ?? "").trim().toLowerCase() === "test") return true;
  if (isTruthyFlag(env.VITEST)) return true;
  if ((env.JEST_WORKER_ID ?? "").trim() !== "") return true;
  if (isTruthyFlag(env.PLAYWRIGHT_TEST) || isTruthyFlag(env.PW_TEST)) return true;
  return false;
}

export function utcDayString(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

function majorOsRelease(release: string): string {
  const match = release.match(/^(\d+)/);
  return match ? match[1] : "unknown";
}

function readState(filePath: string): DesktopAnalyticsState {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<DesktopAnalyticsState>;
    if (
      parsed &&
      typeof parsed.installId === "string" &&
      parsed.installId.length >= 16
    ) {
      return {
        installId: parsed.installId,
        enabled: parsed.enabled !== false,
        firstLaunchSent: parsed.firstLaunchSent === true,
        lastActiveDay:
          typeof parsed.lastActiveDay === "string" ? parsed.lastActiveDay : null,
      };
    }
  } catch {
    // Missing or unreadable file — initialize fresh state below.
  }
  const fresh: DesktopAnalyticsState = {
    installId: crypto.randomUUID(),
    enabled: true,
    firstLaunchSent: false,
    lastActiveDay: null,
  };
  writeState(filePath, fresh);
  return fresh;
}

function writeState(
  filePath: string,
  state: DesktopAnalyticsState,
): { ok: true } | { ok: false; error: string } {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2) + "\n", {
      encoding: "utf8",
      mode: 0o600,
    });
    fs.renameSync(tmpPath, filePath);
    return { ok: true };
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // Ignore cleanup failure.
    }
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: message };
  }
}

export class DesktopAnalyticsService {
  private readonly filePath: string;
  private readonly appVersion: string;
  private readonly isPackaged: boolean;
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly osMajor: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly now: () => Date;
  private readonly fetchImpl: typeof fetch;
  private readonly posthogKey: string;
  private readonly posthogHost: string;
  private readonly hasCustomHost: boolean;
  private state: DesktopAnalyticsState;
  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private intervalHandle: ReturnType<typeof setInterval> | null = null;
  private activeController: AbortController | null = null;
  private inFlight: Promise<void> | null = null;
  private started = false;
  private stopped = false;

  constructor(options: DesktopAnalyticsOptions) {
    this.filePath = path.join(options.userDataDir, STATE_FILENAME);
    this.appVersion = options.appVersion;
    this.isPackaged = options.isPackaged;
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.osMajor = majorOsRelease(options.osRelease ?? os.release());
    this.env = options.env ?? process.env;
    this.now = options.now ?? (() => new Date());
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.posthogKey = (
      options.posthogKey ??
      this.env.FEYNEST_POSTHOG_KEY ??
      DEFAULT_POSTHOG_KEY
    ).trim();
    const explicitHost = (
      options.posthogHost ??
      this.env.FEYNEST_POSTHOG_HOST ??
      ""
    )
      .trim()
      .replace(/\/+$/, "");
    this.hasCustomHost = explicitHost.length > 0 && explicitHost !== DEFAULT_POSTHOG_HOST;
    this.posthogHost = explicitHost || DEFAULT_POSTHOG_HOST;
    this.state = readState(this.filePath);
  }

  getStatus(): DesktopAnalyticsStatus {
    const envDisabled = isEnvTelemetryDisabled(this.env);
    return {
      enabled: envDisabled ? false : this.state.enabled,
      envDisabled,
    };
  }

  setEnabled(enabled: boolean): DesktopAnalyticsStatus {
    const nextEnabled = enabled === true;
    this.state = {
      ...this.state,
      enabled: nextEnabled,
    };
    if (!nextEnabled) {
      this.abortActiveRequest();
    }
    const write = writeState(this.filePath, this.state);
    if (nextEnabled && !this.stopped && !isEnvTelemetryDisabled(this.env)) {
      void this.pingIfDue();
    }
    const status = this.getStatus();
    if (!write.ok) {
      return { ...status, saveError: write.error };
    }
    return status;
  }

  /**
   * Starts deferred, non-blocking daily active-user tracking.
   * Safe to call in `postWindowServices` without affecting startup latency.
   * Idempotent while already running.
   */
  start(initialDelayMs = 8_000): void {
    if (this.started && !this.stopped) return;
    this.stopped = false;
    this.started = true;

    this.startupTimer = setTimeout(() => {
      this.startupTimer = null;
      void this.pingIfDue();
    }, initialDelayMs);
    this.startupTimer.unref?.();

    if (!this.intervalHandle) {
      this.intervalHandle = setInterval(() => {
        void this.pingIfDue();
      }, DAILY_CHECK_INTERVAL_MS);
      this.intervalHandle.unref?.();
    }
  }

  stop(): void {
    this.stopped = true;
    this.started = false;
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.intervalHandle) {
      clearInterval(this.intervalHandle);
      this.intervalHandle = null;
    }
    this.abortActiveRequest();
  }

  shouldSend(): boolean {
    if (this.stopped) return false;
    if (!this.posthogKey || !this.posthogHost) return false;
    if (!this.state.enabled) return false;
    if (isEnvTelemetryDisabled(this.env)) return false;
    if (!this.isPackaged) {
      const debug = (this.env.FEYNEST_ANALYTICS_DEBUG ?? "").trim().toLowerCase();
      if ((debug !== "1" && debug !== "true") || !this.hasCustomHost) {
        return false;
      }
    }
    return typeof this.fetchImpl === "function";
  }

  async pingIfDue(): Promise<void> {
    if (!this.shouldSend()) return;
    if (this.inFlight) return this.inFlight;

    const run = async () => {
      const today = utcDayString(this.now());
      const isFirstLaunch = !this.state.firstLaunchSent;
      let changed = false;

      if (isFirstLaunch && this.shouldSend()) {
        const ok = await this.capture("app_installed", { is_first_launch: true });
        if (ok) {
          this.state = { ...this.state, firstLaunchSent: true };
          changed = true;
        }
      }

      if (this.state.lastActiveDay !== today && this.shouldSend()) {
        const ok = await this.capture("app_active_day", {
          is_first_launch: isFirstLaunch,
        });
        if (ok) {
          this.state = { ...this.state, lastActiveDay: today };
          changed = true;
        }
      }

      if (changed) {
        writeState(this.filePath, this.state);
      }
    };

    this.inFlight = run().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private abortActiveRequest(): void {
    const controller = this.activeController;
    this.activeController = null;
    if (controller) {
      try {
        controller.abort();
      } catch {
        // Ignore abort errors.
      }
    }
  }

  private async capture(
    event: "app_installed" | "app_active_day",
    extra: { is_first_launch: boolean },
  ): Promise<boolean> {
    if (!this.shouldSend()) return false;
    const controller = new AbortController();
    this.activeController = controller;
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    timeout.unref?.();
    try {
      const res = await this.fetchImpl(`${this.posthogHost}/capture/`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          api_key: this.posthogKey,
          event,
          distinct_id: this.state.installId,
          properties: {
            surface: "desktop",
            app_version: this.appVersion,
            os: this.platform,
            arch: this.arch,
            os_major: this.osMajor,
            is_first_launch: extra.is_first_launch,
            $process_person_profile: false,
          },
        }),
        signal: controller.signal,
      });
      return res.ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timeout);
      if (this.activeController === controller) {
        this.activeController = null;
      }
    }
  }
}

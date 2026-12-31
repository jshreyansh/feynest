import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  DesktopAnalyticsService,
  isEnvTelemetryDisabled,
} from "../electron/desktop-analytics.ts";

interface CapturedCall {
  url: string;
  body: {
    api_key: string;
    event: string;
    distinct_id: string;
    properties: Record<string, unknown>;
  };
}

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "feynest-analytics-test-"));
}

function makeMockFetch(ok = true, fail = false): {
  calls: CapturedCall[];
  fetchImpl: typeof fetch;
} {
  const calls: CapturedCall[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    if (fail) throw new Error("network offline");
    calls.push({
      url: String(input),
      body: JSON.parse(String(init?.body ?? "{}")),
    });
    return { ok, status: ok ? 200 : 500 } as Response;
  };
  return { calls, fetchImpl };
}

describe("DesktopAnalyticsService", () => {
  it("sends app_installed + app_active_day on first packaged launch, then dedupes same day", async () => {
    const dir = makeTempDir();
    const { calls, fetchImpl } = makeMockFetch(true);
    let current = new Date("2026-12-31T10:00:00.000Z");

    const svc = new DesktopAnalyticsService({
      userDataDir: dir,
      appVersion: "0.68.0",
      isPackaged: true,
      platform: "darwin",
      arch: "arm64",
      osRelease: "24.3.0",
      env: {},
      now: () => current,
      fetchImpl,
      posthogKey: "phc_test_key",
      posthogHost: "https://us.i.posthog.com",
    });

    await svc.pingIfDue();
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, "https://us.i.posthog.com/capture/");
    assert.equal(calls[0].body.event, "app_installed");
    assert.equal(calls[1].body.event, "app_active_day");
    assert.equal(calls[0].body.distinct_id, calls[1].body.distinct_id);
    assert.equal(calls[0].body.properties.surface, "desktop");
    assert.equal(calls[0].body.properties.app_version, "0.68.0");
    assert.equal(calls[0].body.properties.os, "darwin");
    assert.equal(calls[0].body.properties.arch, "arm64");
    assert.equal(calls[0].body.properties.os_major, "24");
    assert.equal(calls[0].body.properties.$process_person_profile, false);

    // Same day repeat should send nothing
    await svc.pingIfDue();
    assert.equal(calls.length, 2);

    // Next day sends only app_active_day
    current = new Date("2027-01-01T08:00:00.000Z");
    await svc.pingIfDue();
    assert.equal(calls.length, 3);
    assert.equal(calls[2].body.event, "app_active_day");
    assert.equal(calls[2].body.properties.is_first_launch, false);

    // Restarting with same userDataDir keeps the same installId & does not resend
    const svc2 = new DesktopAnalyticsService({
      userDataDir: dir,
      appVersion: "0.68.0",
      isPackaged: true,
      env: {},
      now: () => current,
      fetchImpl,
      posthogKey: "phc_test_key",
    });
    await svc2.pingIfDue();
    assert.equal(calls.length, 3);
  });

  it("skips unpackaged dev builds unless FEYNEST_ANALYTICS_DEBUG=1 with an explicit non-prod host", async () => {
    const dir = makeTempDir();
    const { calls, fetchImpl } = makeMockFetch(true);

    const devSvc = new DesktopAnalyticsService({
      userDataDir: dir,
      appVersion: "0.68.0",
      isPackaged: false,
      env: {},
      fetchImpl,
      posthogKey: "phc_test_key",
    });
    await devSvc.pingIfDue();
    assert.equal(calls.length, 0);

    // Debug flag without a custom host must NOT hit production PostHog
    const debugNoCustomHost = new DesktopAnalyticsService({
      userDataDir: dir,
      appVersion: "0.68.0",
      isPackaged: false,
      env: { FEYNEST_ANALYTICS_DEBUG: "1" },
      fetchImpl,
      posthogKey: "phc_test_key",
    });
    await debugNoCustomHost.pingIfDue();
    assert.equal(calls.length, 0);

    // Debug flag WITH an explicit non-production host sends to that endpoint
    const debugCustomHost = new DesktopAnalyticsService({
      userDataDir: dir,
      appVersion: "0.68.0",
      isPackaged: false,
      env: { FEYNEST_ANALYTICS_DEBUG: "1" },
      fetchImpl,
      posthogKey: "phc_test_key",
      posthogHost: "http://127.0.0.1:43199",
    });
    await debugCustomHost.pingIfDue();
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, "http://127.0.0.1:43199/capture/");
  });

  it("honors opt-out toggle and persists across restarts", async () => {
    const dir = makeTempDir();
    const { calls, fetchImpl } = makeMockFetch(true);

    const svc = new DesktopAnalyticsService({
      userDataDir: dir,
      appVersion: "0.68.0",
      isPackaged: true,
      env: {},
      fetchImpl,
      posthogKey: "phc_test_key",
    });
    const status = svc.setEnabled(false);
    assert.deepEqual(status, { enabled: false, envDisabled: false });

    await svc.pingIfDue();
    assert.equal(calls.length, 0);

    const svcReloaded = new DesktopAnalyticsService({
      userDataDir: dir,
      appVersion: "0.68.0",
      isPackaged: true,
      env: {},
      fetchImpl,
      posthogKey: "phc_test_key",
    });
    assert.deepEqual(svcReloaded.getStatus(), {
      enabled: false,
      envDisabled: false,
    });
    await svcReloaded.pingIfDue();
    assert.equal(calls.length, 0);
  });

  it("immediately aborts in-flight fetch and suppresses app_active_day on opt-out", async () => {
    const dir = makeTempDir();
    const eventsStarted: string[] = [];
    let aborted = false;
    let releaseFirst!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const fetchImpl: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      eventsStarted.push(body.event);
      releaseFirst();
      return await new Promise<Response>((resolve, reject) => {
        if (init?.signal?.aborted) {
          aborted = true;
          reject(new DOMException("Aborted", "AbortError"));
          return;
        }
        init?.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    };

    const svc = new DesktopAnalyticsService({
      userDataDir: dir,
      appVersion: "0.68.0",
      isPackaged: true,
      env: {},
      fetchImpl,
      posthogKey: "phc_test_key",
    });

    const pingPromise = svc.pingIfDue();
    await firstStarted;
    const status = svc.setEnabled(false);
    await pingPromise;

    assert.equal(status.enabled, false);
    assert.equal(aborted, true);
    assert.deepEqual(eventsStarted, ["app_installed"]);
  });

  it("honors DO_NOT_TRACK, FEYNEST_NO_TELEMETRY, and CI/test automation envs", async () => {
    assert.equal(isEnvTelemetryDisabled({ DO_NOT_TRACK: "1" }), true);
    assert.equal(isEnvTelemetryDisabled({ FEYNEST_NO_TELEMETRY: "true" }), true);
    assert.equal(isEnvTelemetryDisabled({ CI: "true" }), true);
    assert.equal(isEnvTelemetryDisabled({ NODE_ENV: "test" }), true);
    assert.equal(isEnvTelemetryDisabled({ VITEST: "1" }), true);
    assert.equal(isEnvTelemetryDisabled({ JEST_WORKER_ID: "1" }), true);
    assert.equal(isEnvTelemetryDisabled({ PLAYWRIGHT_TEST: "1" }), true);
    assert.equal(isEnvTelemetryDisabled({ CI: "false", NODE_ENV: "production" }), false);
    assert.equal(isEnvTelemetryDisabled({}), false);

    const dir = makeTempDir();
    const { calls, fetchImpl } = makeMockFetch(true);
    const svc = new DesktopAnalyticsService({
      userDataDir: dir,
      appVersion: "0.68.0",
      isPackaged: true,
      env: { CI: "true" },
      fetchImpl,
      posthogKey: "phc_test_key",
    });
    assert.deepEqual(svc.getStatus(), { enabled: false, envDisabled: true });
    assert.equal(svc.shouldSend(), false);
    await svc.pingIfDue();
    assert.equal(calls.length, 0);
  });

  it("stop() cancels initial startup timer, aborts in-flight work, and gates shouldSend", async () => {
    const dir = makeTempDir();
    const { calls, fetchImpl } = makeMockFetch(true);

    const svc = new DesktopAnalyticsService({
      userDataDir: dir,
      appVersion: "0.68.0",
      isPackaged: true,
      env: {},
      fetchImpl,
      posthogKey: "phc_test_key",
    });

    svc.start(25);
    svc.start(25); // idempotent
    svc.stop();
    assert.equal(svc.shouldSend(), false);
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(calls.length, 0);
  });

  it("surfaces saveError when preference persistence fails while disabling for current session", async () => {
    const dir = makeTempDir();
    // Create a directory at the exact state file path so renameSync fails reliably
    fs.mkdirSync(path.join(dir, "desktop-analytics.json"), { recursive: true });
    const { calls, fetchImpl } = makeMockFetch(true);

    const svc = new DesktopAnalyticsService({
      userDataDir: dir,
      appVersion: "0.68.0",
      isPackaged: true,
      env: {},
      fetchImpl,
      posthogKey: "phc_test_key",
    });

    const status = svc.setEnabled(false);
    assert.equal(status.enabled, false);
    assert.equal(typeof status.saveError, "string");
    assert.ok((status.saveError ?? "").length > 0);
    await svc.pingIfDue();
    assert.equal(calls.length, 0);
  });

  it("retries cleanly when an earlier launch was offline", async () => {
    const dir = makeTempDir();
    const offline = makeMockFetch(false, true);

    const svcOffline = new DesktopAnalyticsService({
      userDataDir: dir,
      appVersion: "0.68.0",
      isPackaged: true,
      env: {},
      fetchImpl: offline.fetchImpl,
      posthogKey: "phc_test_key",
    });
    await svcOffline.pingIfDue();

    const online = makeMockFetch(true, false);
    const svcOnline = new DesktopAnalyticsService({
      userDataDir: dir,
      appVersion: "0.68.0",
      isPackaged: true,
      env: {},
      fetchImpl: online.fetchImpl,
      posthogKey: "phc_test_key",
    });
    await svcOnline.pingIfDue();
    assert.equal(online.calls.length, 2);
    assert.equal(online.calls[0].body.event, "app_installed");
    assert.equal(online.calls[1].body.event, "app_active_day");
  });
});

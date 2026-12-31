import { describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { scrubText, type ScrubContext } from "../electron/bug-reports/scrub.ts";
import { collectDiagnostics } from "../electron/bug-reports/diagnose.ts";
import {
  ALLOWED_PNG_CHUNKS,
  SOLID_CIRCLE_COLOR,
  SOLID_COVER_COLOR,
  crc32,
  decodePngToRgba,
  encodeRgbaToPng,
  inspectPngChunks,
  renderRedactedPng,
  stripPngChunks,
} from "../electron/bug-reports/raster.ts";
import { BugReportCaptureManager, CaptureError } from "../electron/bug-reports/capture.ts";
import { solvePow, verifyPow } from "../electron/bug-reports/pow.ts";
import { BugReportStore } from "../electron/bug-reports/store.ts";
import { BugReportClient } from "../electron/bug-reports/client.ts";
import { BugReportService } from "../electron/bug-reports/service.ts";
import {
  buildDeadWindowGitHubUrl,
  openBugReportWithFallback,
  registerBugReportIpc,
} from "../electron/bug-reports/ipc.ts";
import { isToolAllowedInPack, type ToolPackId } from "../shared/mcp-tool-packs.ts";
import type { VisualMark } from "../shared/mark.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function injectPngChunkBeforeIend(png: Buffer, type: string, data: Buffer): Buffer {
  // IEND is always the final 12 bytes of a valid PNG.
  const iendStart = png.length - 12;
  assert.equal(png.subarray(iendStart + 4, iendStart + 8).toString("ascii"), "IEND");
  const chunk = Buffer.allocUnsafe(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, 4, "ascii");
  data.copy(chunk, 8);
  const crc = crc32(chunk.subarray(4, 8 + data.length));
  chunk.writeUInt32BE(crc, 8 + data.length);
  return Buffer.concat([png.subarray(0, iendStart), chunk, png.subarray(iendStart)]);
}

function makePatternRgba(width: number, height: number): Uint8Array {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      rgba[idx] = (x * 7 + 40) & 0xff;
      rgba[idx + 1] = (y * 11 + 80) & 0xff;
      rgba[idx + 2] = ((x + y) * 5 + 120) & 0xff;
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

describe("electron/bug-reports/scrub", () => {
  const ctx: ScrubContext = {
    homeDir: "/Users/alice",
    username: "alice",
    hostname: "alices-mbp.local",
    workdeskNames: ["BillingRefactor"],
    repoNames: ["secret-payments"],
    branchNames: ["feat/stripe-v3"],
  };

  it("redacts secrets, paths, emails, IPs, URL credentials/queries, and local names", () => {
    const sample = [
      "User alice on alices-mbp.local in BillingRefactor (repo secret-payments, branch feat/stripe-v3)",
      "File: /Users/alice/code/secret-payments/src/index.ts and /var/log/app.json and C:\\Users\\alice\\app.log",
      "Home only: /Users/alice",
      "Contact: alice.smith@acme-corp.example",
      "Hosts: 192.168.1.42 and 2001:db8::8a2e:370:7334 and fe80::1 (version 0.67.0 at 14:02:35)",
      "URL: https://admin:superpass@api.example.com/v1/items?api_key=xyz#frag",
      "Clean asset: https://artifacts.feynest.si/report-assets/ra_0123456789abcdef0123456789abcdef.png",
      "Keys: sk-ant-123456789012345678901234 fs_abcdef1234567890 adm_zyxwvu9876543210 sk_live_1234567890abcdefghij",
      "Env: MY_API_TOKEN=supersecretvalue12345",
      "HighEntropy: aB9kL2mP7qR4xV8nZ3wC6yF1tH5jD0sE9uK2",
    ].join("\n");

    const first = scrubText(sample, ctx);
    assert.equal(first.changed, true);

    // Must not contain any planted sensitive value.
    for (const leaked of [
      "alice",
      "alices-mbp",
      "BillingRefactor",
      "secret-payments",
      "feat/stripe-v3",
      "/Users/alice",
      "src/index.ts",
      "app.json",
      "alice.smith@acme-corp.example",
      "192.168.1.42",
      "2001:db8::8a2e:370:7334",
      "fe80::1",
      "admin:superpass",
      "api_key=xyz",
      "#frag",
      "sk-ant-123456789012345678901234",
      "fs_abcdef1234567890",
      "adm_zyxwvu9876543210",
      "sk_live_1234567890abcdefghij",
      "supersecretvalue12345",
      "aB9kL2mP7qR4xV8nZ3wC6yF1tH5jD0sE9uK2",
    ]) {
      assert.equal(first.text.includes(leaked), false, `Expected "${leaked}" to be scrubbed, got:\n${first.text}`);
    }

    // Preserves file extensions, clean asset URLs, versions, and timestamps.
    assert.ok(first.text.includes("[path].ts"));
    assert.ok(first.text.includes("[path].json"));
    assert.ok(first.text.includes("[path].log"));
    assert.ok(first.text.includes("[home]"));
    assert.ok(first.text.includes("[email]"));
    assert.ok(first.text.includes("[ip]"));
    assert.ok(first.text.includes("0.67.0"));
    assert.ok(first.text.includes("14:02:35"));
    assert.ok(first.text.includes("https://api.example.com/v1/items"));
    assert.ok(
      first.text.includes(
        "https://artifacts.feynest.si/report-assets/ra_0123456789abcdef0123456789abcdef.png",
      ),
    );

    // Strict idempotency: scrubbing already-scrubbed text produces identical output.
    const second = scrubText(first.text, ctx);
    assert.equal(second.text, first.text);
    assert.equal(second.changed, false);
  });
});

describe("electron/bug-reports/raster", () => {
  it("strips injected metadata chunks keeping only the 5 allowed PNG chunks and validates CRC32", () => {
    const rgba = makePatternRgba(24, 16);
    const basePng = encodeRgbaToPng(rgba, 24, 16);

    const withText = injectPngChunkBeforeIend(
      basePng,
      "tEXt",
      Buffer.from("Comment\0/Users/alice/secret-file.ts", "utf8"),
    );
    const withExif = injectPngChunkBeforeIend(withText, "eXIf", Buffer.from("Exif\0\0secret-camera"));
    const withPhys = injectPngChunkBeforeIend(withExif, "pHYs", Buffer.from([0, 0, 0x0b, 0x13, 0, 0, 0x0b, 0x13, 1]));

    const beforeTypes = inspectPngChunks(withPhys).map((c) => c.type);
    assert.ok(beforeTypes.includes("tEXt"));
    assert.ok(beforeTypes.includes("eXIf"));
    assert.ok(beforeTypes.includes("pHYs"));

    const stripped = stripPngChunks(withPhys);
    const afterChunks = inspectPngChunks(stripped);
    for (const c of afterChunks) {
      assert.ok(ALLOWED_PNG_CHUNKS.has(c.type), `Unexpected chunk ${c.type}`);
    }
    assert.equal(afterChunks[0].type, "IHDR");
    assert.equal(afterChunks[afterChunks.length - 1].type, "IEND");
    assert.equal(stripped.toString("utf8").includes("secret-file"), false);

    // Output PNG still decodes cleanly to identical pixels.
    const decoded = decodePngToRgba(stripped);
    assert.equal(decoded.width, 24);
    assert.equal(decoded.height, 16);
    assert.deepEqual(decoded.rgba, rgba);

    // Corrupted CRC-32 is rejected.
    const corrupted = Buffer.from(stripped);
    corrupted[corrupted.length - 1] ^= 0xff;
    assert.throws(() => stripPngChunks(corrupted), /CRC-32/);

    // Trailing data after IEND is rejected.
    const withTrailing = Buffer.concat([stripped, Buffer.from("TRAILING")]);
    assert.throws(() => stripPngChunks(withTrailing), /Trailing/);
  });

  it("paints solid opaque cover pixels with zero original leakage and scales long edge to <= 2000px", () => {
    const width = 100;
    const height = 80;
    const rgba = makePatternRgba(width, height);
    const marks: VisualMark[] = [
      { kind: "cover", box: { x: 0.2, y: 0.25, w: 0.4, h: 0.5 }, why: "content" },
      { kind: "brush", points: [{ x: 0.05, y: 0.1 }, { x: 0.15, y: 0.1 }], width: 0.06 },
      { kind: "circle", points: [{ x: 0.8, y: 0.2 }, { x: 0.85, y: 0.25 }] },
    ];

    const rendered = renderRedactedPng({
      bitmap: rgba,
      width,
      height,
      format: "rgba",
      marks,
    });
    const decoded = decodePngToRgba(rendered.png);
    assert.equal(decoded.width, width);
    assert.equal(decoded.height, height);

    // Every single pixel inside the covered box [20..60) x [20..60) must be exact SOLID_COVER_COLOR.
    for (let y = 20; y < 60; y++) {
      for (let x = 20; x < 60; x++) {
        const idx = (y * width + x) * 4;
        assert.equal(decoded.rgba[idx], SOLID_COVER_COLOR.r, `R mismatch at (${x},${y})`);
        assert.equal(decoded.rgba[idx + 1], SOLID_COVER_COLOR.g, `G mismatch at (${x},${y})`);
        assert.equal(decoded.rgba[idx + 2], SOLID_COVER_COLOR.b, `B mismatch at (${x},${y})`);
        assert.equal(decoded.rgba[idx + 3], SOLID_COVER_COLOR.a, `A mismatch at (${x},${y})`);
      }
    }

    // Circle stroke center pixel at (80, 16) should be SOLID_CIRCLE_COLOR.
    const cIdx = (16 * width + 80) * 4;
    assert.equal(decoded.rgba[cIdx], SOLID_CIRCLE_COLOR.r);
    assert.equal(decoded.rgba[cIdx + 1], SOLID_CIRCLE_COLOR.g);
    assert.equal(decoded.rgba[cIdx + 2], SOLID_CIRCLE_COLOR.b);
    assert.equal(decoded.rgba[cIdx + 3], 255);

    // Scaling caps long edge at <= 2000px.
    const wide = makePatternRgba(2400, 12);
    const scaled = renderRedactedPng({
      bitmap: wide,
      width: 2400,
      height: 12,
      format: "rgba",
      marks: [{ kind: "cover", box: { x: 0, y: 0, w: 1, h: 1 }, why: "page" }],
      maxEdgePx: 2000,
    });
    assert.equal(scaled.width, 2000);
    assert.equal(scaled.height, 10);
  });
});

describe("electron/bug-reports/capture", () => {
  it("refuses capture when a secret lock is active before or starts during capture, and protects locked covers", async () => {
    let locked = true;
    let epoch = 1;
    const frame = Buffer.from(makePatternRgba(40, 30));

    const mgr = new BugReportCaptureManager({
      getWindowContentSize: () => [400, 300],
      capturePage: async () => ({ bitmap: Buffer.from(frame), width: 40, height: 30, format: "rgba" }),
      hasAnySecretLock: () => locked,
      getGlobalSecretLockEpoch: () => epoch,
    });

    await assert.rejects(
      () => mgr.capture("br_lock_before", { x: 0, y: 0, width: 40, height: 30 }, []),
      (err: unknown) => err instanceof CaptureError && err.code === "capture_locked",
    );

    // Lock appears DURING capturePage (epoch changes mid-flight).
    locked = false;
    const racingMgr = new BugReportCaptureManager({
      getWindowContentSize: () => [400, 300],
      capturePage: async () => {
        epoch++;
        return { bitmap: Buffer.from(frame), width: 40, height: 30, format: "rgba" };
      },
      hasAnySecretLock: () => false,
      getGlobalSecretLockEpoch: () => epoch,
    });

    await assert.rejects(
      () => racingMgr.capture("br_lock_during", { x: 0, y: 0, width: 40, height: 30 }, []),
      (err: unknown) => err instanceof CaptureError && err.code === "capture_locked",
    );

    // Normal capture preserves locked covers even if applyMarks tries to remove them, and finalize drops session.
    const okMgr = new BugReportCaptureManager({
      getWindowContentSize: () => [400, 300],
      capturePage: async () => ({ bitmap: Buffer.from(frame), width: 40, height: 30, format: "rgba" }),
      hasAnySecretLock: () => false,
      getGlobalSecretLockEpoch: () => 5,
    });
    const cap = await okMgr.capture("br_ok_1", { x: 0, y: 0, width: 40, height: 30 }, [
      { id: "c1", kind: "cover", box: { x: 0, y: 0, w: 0.5, h: 0.5 }, why: "locked", locked: true },
    ]);
    assert.equal(okMgr.hasSession("br_ok_1"), true);
    assert.ok(cap.previewDataUrl.startsWith("data:image/png;base64,"));

    const updated = okMgr.applyMarks("br_ok_1", []);
    assert.equal(updated.marks.length, 1);
    assert.equal(updated.marks[0].kind === "cover" && updated.marks[0].locked, true);

    const finalized = okMgr.finalizeForReview("br_ok_1", []);
    assert.ok(finalized);
    assert.equal(okMgr.hasSession("br_ok_1"), false);
  });
});

describe("electron/bug-reports/pow", () => {
  it("solves a challenge off the main event loop and verifies strictly", async () => {
    const input = {
      salt: "salty_test_123",
      installId: "ri_test_install",
      reportId: "br_test_report",
      bits: 10,
    };
    const sol = await solvePow(input);
    assert.equal(verifyPow({ ...input, nonce: sol.nonce }), true);
    assert.equal(verifyPow({ ...input, reportId: "br_other", nonce: sol.nonce }), false);
    assert.equal(sol.hash.length, 64);
  });
});

describe("electron/bug-reports/store", () => {
  it("writes files with 0600 permissions, prunes 14-day drafts, and recovers publishing -> uncertain on restart", () => {
    const dir = makeTempDir("feynest-bug-store-");
    let now = 1_700_000_000_000;
    try {
      const store1 = new BugReportStore(dir, () => {}, () => now);
      const png = encodeRgbaToPng(makePatternRgba(4, 4), 4, 4);
      store1.writeAssetPng("ra_0123456789abcdef", png);

      store1.put({
        reportKey: "secret_report_key_1234567890",
        report: {
          id: "br_in_flight_1",
          rev: 2,
          state: "publishing",
          origin: { by: "you" },
          title: "Crash during publish",
          body: "Body",
          area: "chat",
          diagnostics: { include: false, facts: [] },
          credit: { mode: "none" },
          createdAt: now,
          updatedAt: now,
        },
      });
      store1.put({
        reportKey: "secret_report_key_old_draft_01",
        report: {
          id: "br_expired_draft",
          rev: 1,
          state: "draft",
          origin: { by: "you" },
          title: "Old draft",
          body: "Old",
          area: "other",
          diagnostics: { include: false, facts: [] },
          credit: { mode: "none" },
          asset: { id: "ra_0123456789abcdef", sha256: "a".repeat(64), bytes: png.length, width: 4, height: 4 },
          createdAt: now - 20 * 86_400_000,
          updatedAt: now - 20 * 86_400_000,
        },
      });

      const stateMode = fs.statSync(path.join(dir, "reports.json")).mode & 0o777;
      const assetMode = fs.statSync(path.join(dir, "assets", "ra_0123456789abcdef.png")).mode & 0o777;
      assert.equal(stateMode, 0o600);
      assert.equal(assetMode, 0o600);

      // Simulate restart: store reloads, prunes 20-day draft + its PNG, and recovers `publishing` -> `uncertain`.
      const store2 = new BugReportStore(dir, () => {}, () => now);
      assert.equal(store2.get("br_expired_draft"), undefined);
      assert.equal(store2.readAssetPng("ra_0123456789abcdef"), null);

      const recovered = store2.recoverInFlight();
      assert.deepEqual(recovered, ["br_in_flight_1"]);
      assert.equal(store2.get("br_in_flight_1")?.report.state, "uncertain");
      assert.deepEqual(store2.uncertainIds(), ["br_in_flight_1"]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("moves unreadable reports.json aside instead of crashing", () => {
    const dir = makeTempDir("feynest-bug-corrupt-");
    try {
      fs.writeFileSync(path.join(dir, "reports.json"), "{not-valid-json", { mode: 0o600 });
      const store = new BugReportStore(dir, () => {}, () => 12345);
      assert.equal(store.wasUnreadable(), true);
      assert.equal(fs.existsSync(path.join(dir, "reports.json.unreadable-12345")), true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("electron/bug-reports/service + security invariants", () => {
  it("persists publishing to disk BEFORE any network call, handles uncertain reconciliation, and enforces agent-cannot-publish", async () => {
    const dir = makeTempDir("feynest-bug-svc-");
    let fetchCount = 0;
    let stateOnDiskWhenReserveCalled: string | null = null;
    let copiedClipboard = "";
    let openedExternal = "";

    try {
      const store = new BugReportStore(dir);
      const capture = new BugReportCaptureManager({
        getWindowContentSize: () => [400, 300],
        capturePage: async () => ({
          bitmap: Buffer.from(makePatternRgba(20, 20)),
          width: 20,
          height: 20,
          format: "rgba",
        }),
        hasAnySecretLock: () => false,
        getGlobalSecretLockEpoch: () => 0,
      });

      const client = new BugReportClient({
        apiBaseUrl: "https://api.feynest.test",
        artifactsBaseUrl: "https://artifacts.feynest.test",
        fetchImpl: async (url, init) => {
          fetchCount++;
          const u = new URL(url);
          if (u.pathname === "/v1/bug-reports" && init.method === "POST") {
            // Inspect disk BEFORE answering: state MUST already be `publishing`!
            const raw = JSON.parse(fs.readFileSync(path.join(dir, "reports.json"), "utf8"));
            stateOnDiskWhenReserveCalled = raw.records[0]?.report?.state ?? null;
            return new Response(JSON.stringify({ schema: "feynest/cloud/v1", ok: true, body: { reportId: "ok" } }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          if (u.pathname.endsWith("/publish")) {
            // Simulate timeout / 502 -> must transition to `uncertain`, never blind retry.
            return new Response("Bad Gateway", { status: 502 });
          }
          if (init.method === "GET" && u.pathname.startsWith("/v1/bug-reports/br_")) {
            return new Response(
              JSON.stringify({
                schema: "feynest/cloud/v1",
                ok: true,
                body: { state: "filed", issueNumber: 812, issueUrl: "https://github.com/jshreyansh/feynest/issues/812" },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          return new Response(JSON.stringify({ ok: false }), { status: 404 });
        },
      });

      const svc = new BugReportService({
        store,
        capture,
        client,
        getDiagnosticsInput: (area) => ({ appVersion: "0.67.0", channel: "stable", osVersion: "15.2", arch: "arm64", area }),
        getScrubContext: () => ({ homeDir: "/Users/alice", username: "alice", hostname: "alice-mac" }),
        getAuthToken: () => "signed_in_token",
        openExternal: async (u) => {
          openedExternal = u;
        },
        writeClipboard: (text) => {
          copiedClipboard = text;
        },
      });

      // Local workflow: open, edit, review must make ZERO network calls.
      const opened = await svc.open({ area: "chat" });
      assert.ok(opened.ok && opened.data);
      const edited = await svc.edit(opened.data.id, opened.data.rev, {
        title: "Receipt clips at 320px for alice",
        body: "Happened in /Users/alice/work/chat.ts with email alice@example.com",
      });
      assert.ok(edited.ok && edited.data);
      assert.equal(edited.data.title.includes("alice"), false);
      assert.equal(edited.data.body.includes("/Users/alice"), false);

      const reviewed = await svc.review(edited.data.id, edited.data.rev);
      assert.ok(reviewed.ok && reviewed.data);
      assert.equal(fetchCount, 0, "open/edit/review must make zero network calls");

      // Publish persists `publishing` before network, and 502 produces `uncertain`.
      const pub = await svc.publish(edited.data.id, reviewed.data.approvalHash);
      assert.equal(stateOnDiskWhenReserveCalled, "publishing");
      assert.ok(pub.ok && pub.data?.state === "uncertain");

      // Reconcile uncertain -> filed.
      const reconciled = await svc.reconcileUncertain(edited.data.id);
      assert.equal(reconciled?.state, "filed");
      assert.equal(reconciled?.receipt?.number, 812);

      // Open in GitHub fallback copies full body when encoded URL exceeds 7,000 chars.
      const bigOpen = await svc.open({ area: "canvas" });
      assert.ok(bigOpen.ok && bigOpen.data);
      // ~3,870 chars of body with punctuation that URL-encodes past 7,000 chars while staying <= bodyMax (4,000).
      const longBody = `Line 0\n${'[{]}"% '.repeat(550)}\nLine End`;
      assert.ok(longBody.length <= 4000);
      const bigEdit = await svc.edit(bigOpen.data.id, bigOpen.data.rev, {
        title: "Long manual fallback",
        body: longBody,
      });
      assert.ok(bigEdit.ok && bigEdit.data);
      const bigRev = await svc.review(bigEdit.data.id, bigEdit.data.rev);
      assert.ok(bigRev.ok && bigRev.data);
      const manual = await svc.openInGitHub(bigEdit.data.id, bigRev.data.approvalHash);
      assert.ok(manual.ok && manual.data);
      assert.equal(manual.data.copied, true);
      assert.ok(copiedClipboard.includes("Line 0"));
      assert.ok(copiedClipboard.includes("Line End"));
      assert.ok(copiedClipboard.includes(`<!-- feynest-report:${bigOpen.data.id} -->`));
      assert.ok(!openedExternal.includes("body="));

      // Agent draft workflow: one draft per chat, waiting_for_you, and editing after review clears approval!
      const diag = svc.diagnoseForAgent("terminal");
      assert.ok(diag.areas.includes("terminal"));
      assert.ok(diag.facts.some((f) => f.key === "version" && f.value === "0.67.0"));

      const agent1 = svc.upsertAgentDraft({
        terminalId: "term-mgr-1",
        title: "Terminal freezes on resize",
        body: "Repro steps from /Users/alice/app.ts",
        area: "terminal",
      });
      assert.equal(agent1.status, "waiting_for_you");
      assert.equal(agent1.state, "draft");
      assert.equal(agent1.updatedExisting, false);

      // User reviews the agent's draft.
      const agentRev = await svc.review(agent1.reportId, agent1.rev);
      assert.ok(agentRev.ok && agentRev.data?.report.state === "reviewed");
      assert.ok(agentRev.data?.report.approval?.hash);

      // Agent edits again -> MUST update same draft, clear approval, and return state to `draft`!
      const agent2 = svc.upsertAgentDraft({
        terminalId: "term-mgr-1",
        title: "Terminal freezes on split resize",
        body: "Updated repro steps.",
        area: "terminal",
      });
      assert.equal(agent2.reportId, agent1.reportId);
      assert.equal(agent2.updatedExisting, true);
      assert.equal(agent2.state, "draft");

      const afterAgentEdit = store.get(agent1.reportId)?.report;
      assert.equal(afterAgentEdit?.state, "draft");
      assert.equal(afterAgentEdit?.approval, undefined);

      // Attempting to publish with the old approval hash fails.
      const stalePub = await svc.publish(agent1.reportId, agentRev.data!.approvalHash);
      assert.equal(stalePub.ok, false);
      assert.equal(stalePub.error?.code, "approval_stale");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces MCP tool pack gating, no agent publish route/tool, IPC sender guard, and Help dead-window fallback", async () => {
    const allPacks: ToolPackId[] = ["full", "implementor", "researcher", "reviewer", "browser", "curator"];
    for (const pack of allPacks) {
      assert.equal(isToolAllowedInPack("bug_diagnose", pack), true, `bug_diagnose must be allowed in ${pack}`);
      assert.equal(
        isToolAllowedInPack("bug_report", pack),
        pack === "full",
        `bug_report must be full-pack only (pack=${pack})`,
      );
    }

    // Verify source code has NO agent publish route in api-server.ts and NO publish tool in mcp-server.ts.
    const apiServerSrc = fs.readFileSync(path.resolve("electron/api-server.ts"), "utf8");
    const mcpServerSrc = fs.readFileSync(path.resolve("feynest-bridge/src/mcp-server.ts"), "utf8");
    assert.equal(/\/bug-reports\/[^"']*publish/.test(apiServerSrc), false);
    assert.equal(/bug_publish|bug_approve/.test(mcpServerSrc), false);

    // IPC sender guard rejects guest/non-app senders on every registered channel.
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>();
    registerBugReportIpc({
      ipcMain: {
        handle: (channel, fn) => {
          handlers.set(channel, fn as (event: unknown, ...args: unknown[]) => Promise<unknown>);
        },
      },
      service: () => null,
      isAppSender: (event) => (event as { isApp?: boolean }).isApp === true,
    });
    assert.ok(handlers.size >= 12);
    for (const [channel, fn] of handlers.entries()) {
      await assert.rejects(
        () => fn({ isApp: false }),
        /require the app window/,
        `Channel ${channel} must reject non-app senders`,
      );
    }

    // Help menu fallback: acked vs timed-out / dead window.
    const listeners = new Map<string, Set<(event: { sender: unknown }, nonce?: unknown) => void>>();
    const fakeIpc = {
      on(ch: string, fn: (event: { sender: unknown }, nonce?: unknown) => void) {
        if (!listeners.has(ch)) listeners.set(ch, new Set());
        listeners.get(ch)!.add(fn);
      },
      removeListener(ch: string, fn: (event: { sender: unknown }, nonce?: unknown) => void) {
        listeners.get(ch)?.delete(fn);
      },
    };

    const openedUrls: string[] = [];
    const responsiveWebContents = {
      isDestroyed: () => false,
      isCrashed: () => false,
      send: (_ch: string, payload?: unknown) => {
        const nonce = (payload as { nonce?: string })?.nonce;
        for (const fn of [...(listeners.get("bug-report:open-ack") ?? [])]) {
          fn({ sender: responsiveWebContents }, nonce);
        }
      },
    };
    const acked = await openBugReportWithFallback({
      mainWindow: { isDestroyed: () => false, webContents: responsiveWebContents },
      ipcMain: fakeIpc,
      openExternal: (u) => {
        openedUrls.push(u);
      },
      appVersion: "0.67.0",
      osVersion: "15.2",
      timeoutMs: 100,
    });
    assert.equal(acked.acknowledged, true);
    assert.equal(openedUrls.length, 0);

    // Unresponsive renderer times out and opens GitHub new-issue URL with only version + macOS version.
    const silentWebContents = {
      isDestroyed: () => false,
      isCrashed: () => false,
      send: () => {},
    };
    const timedOut = await openBugReportWithFallback({
      mainWindow: { isDestroyed: () => false, webContents: silentWebContents },
      ipcMain: fakeIpc,
      openExternal: (u) => {
        openedUrls.push(u);
      },
      appVersion: "0.67.0",
      osVersion: "15.2",
      platform: "darwin",
      timeoutMs: 30,
    });
    assert.equal(timedOut.acknowledged, false);
    assert.equal(openedUrls.length, 1);
    assert.equal(
      openedUrls[0],
      buildDeadWindowGitHubUrl({ appVersion: "0.67.0", osVersion: "15.2", platform: "darwin" }),
    );
    const parsedUrl = new URL(openedUrls[0]);
    assert.equal(parsedUrl.searchParams.get("body"), "Feynest version: 0.67.0\nmacOS version: 15.2\n");

    // Verify allowlisted diagnostics never leak extra keys.
    const facts = collectDiagnostics({
      appVersion: "0.67.0",
      channel: "stable",
      platform: "darwin",
      osVersion: "15.2",
      arch: "arm64",
      area: "canvas",
      view: "canvas",
      tileCounts: { terminals: 2, browsers: 1 },
    });
    assert.deepEqual(
      facts.map((f) => f.key),
      ["version", "channel", "os", "arch", "area", "view", "tiles"],
    );
  });
});

describe("bug reporter concurrent draft and cloud wire contracts", () => {
  function harness() {
    const dir = makeTempDir("bug-report-race-");
    const store = new BugReportStore(dir);
    let releaseFrame!: () => void;
    const frameReady = new Promise<void>((resolve) => { releaseFrame = resolve; });
    const capture = new BugReportCaptureManager({
      getWindowContentSize: () => [20, 20],
      capturePage: async () => {
        await frameReady;
        return { bitmap: Buffer.from(makePatternRgba(20, 20)), width: 20, height: 20, format: "rgba" };
      },
      hasAnySecretLock: () => false,
      getGlobalSecretLockEpoch: () => 0,
    });
    let reserves = 0;
    const client = new BugReportClient({
      fetchImpl: async (url, init) => {
        if (url.endsWith("/publish")) return Response.json({ schema: "feynest/cloud/v1", ok: true, body: { state: "filed", issueNumber: 1, issueUrl: "https://github.com/jshreyansh/feynest/issues/1" } });
        reserves++;
        const input = JSON.parse(String(init.body));
        return Response.json({ schema: "feynest/cloud/v1", ok: true, body: { reportId: input.reportId, state: "reserved" } });
      },
    });
    const svc = new BugReportService({
      store, capture, client,
      getDiagnosticsInput: (area) => ({ appVersion: "0.68.0", channel: "dev", osVersion: "15.2", arch: "arm64", area }),
      getScrubContext: () => ({}), getAuthToken: () => "signed-in",
      openExternal: async () => {}, writeClipboard: () => {},
    });
    return { svc, store, capture, releaseFrame, reserves: () => reserves, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
  }

  it("does not overwrite an edit while review hashes are in flight", async () => {
    const h = harness();
    try {
      const draft = h.svc.upsertAgentDraft({ terminalId: "agent", title: "Layout failure", body: "The pane clips content." });
      const review = h.svc.review(draft.reportId, draft.rev);
      await h.svc.edit(draft.reportId, draft.rev, { title: "Newer title" });
      const result = await review;
      assert.equal(result.ok, false);
      assert.equal(h.store.get(draft.reportId)?.report.title, "Newer title");
      assert.equal(h.store.get(draft.reportId)?.report.approval, undefined);
    } finally { h.cleanup(); }
  });

  it("does not resurrect a discarded draft after capture resolves", async () => {
    const h = harness();
    try {
      const draft = h.svc.upsertAgentDraft({ terminalId: "agent", title: "Layout failure", body: "The pane clips content." });
      const pending = h.svc.capture(draft.reportId, { x: 0, y: 0, width: 20, height: 20 }, []);
      await h.svc.discard(draft.reportId);
      h.releaseFrame();
      assert.equal((await pending).ok, false);
      assert.equal(h.store.get(draft.reportId), undefined);
      assert.equal(h.capture.hasSession(draft.reportId), false);
    } finally { h.cleanup(); }
  });

  it("allows only one concurrent publish to reserve and file the approved draft", async () => {
    const h = harness();
    try {
      const draft = h.svc.upsertAgentDraft({ terminalId: "agent", title: "Layout failure", body: "The pane clips content." });
      const reviewed = await h.svc.review(draft.reportId, draft.rev);
      assert.ok(reviewed.ok);
      const results = await Promise.all([
        h.svc.publish(draft.reportId, reviewed.data.approvalHash),
        h.svc.publish(draft.reportId, reviewed.data.approvalHash),
      ]);
      assert.equal(h.reserves(), 1);
      assert.equal(results.filter((r) => r.ok).length, 1);
      assert.equal(h.store.get(draft.reportId)?.report.state, "filed");
    } finally { h.cleanup(); }
  });

  it("reads cloud's nested upload ticket and top-level duplicate receipt", async () => {
    let duplicate = false;
    const client = new BugReportClient({ fetchImpl: async () => Response.json({ schema: "feynest/cloud/v1", ok: true, body: duplicate
      ? { reportId: "br_existing123", duplicate: true, state: "filed", issueNumber: 42, issueUrl: "https://github.com/jshreyansh/feynest/issues/42" }
      : { reportId: "br_test123456", state: "reserved", upload: { assetId: "ra_test123456", ticket: "rat_example", url: "https://artifacts.feynest.si/v1/report-assets/ra_test123456" } } }) });
    const payload = { reportId: "br_test123456", reportKey: "a".repeat(32), title: "Title", body: "Body", labels: [], contentHash: "b".repeat(64) };
    const reserved = await client.reserve(payload);
    assert.ok(reserved.kind === "ok");
    assert.equal(reserved.data.uploadTicket, "rat_example");
    assert.match(reserved.data.uploadUrl!, /\/v1\/report-assets\//);
    duplicate = true;
    const existing = await client.reserve(payload);
    assert.ok(existing.kind === "ok");
    assert.equal(existing.data.existing?.issueNumber, 42);
  });

  it("rejects non-finite and excessive proof-of-work iteration budgets", async () => {
    for (const maxIterations of [NaN, Infinity, -1, 0, 1.5, 20_000_001]) {
      await assert.rejects(solvePow({ salt: "test", installId: "test", reportId: "test", bits: 0, maxIterations }), /iteration limit/);
    }
  });
});

it("scrubs quoted environment values and current scene branch names idempotently", async () => {
  const { extractScrubNamesFromSnapshot } = await import("../electron/bug-reports/scrub.ts");
  const names = extractScrubNamesFromSnapshot({ canvases: [{ name: "PrivateDesk", scene: { projects: [{ name: "PrivateRepo", worktrees: [{ branch: "private-client-branch" }] }] } }] });
  assert.deepEqual(names.branchNames, ["private-client-branch"]);
  const raw = `{"ACCESS_TOKEN":"two sensitive words"}\nMY_SECRET='more secret words'\nprivate-client-branch pdl_live_apikey_12345678901234567890`;
  const clean = scrubText(raw, names).text;
  for (const secret of ["sensitive", "more secret words", "private-client-branch", "pdl_live_apikey"]) assert.equal(clean.includes(secret), false);
  assert.equal(scrubText(clean, names).text, clean);
});

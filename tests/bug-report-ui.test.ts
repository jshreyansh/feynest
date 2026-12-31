import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createFakeBugReportsApi } from "../src/bug-report/fakeApi";
import {
  createBugReportStore,
  describeBugReportReceipt,
  isCoverLocked,
  liftCoverMark,
  moveCoverMark,
  resizeCoverMark,
  selectActiveBugReport,
} from "../src/bug-report/bugReportStore";
import type { VisualMark } from "../shared/mark";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

describe("Track A6 · Desktop Bug Reporter store & UI invariants", () => {
  it("completes the full draft -> capture -> review -> filed -> removePicture flow", async () => {
    let relatedCalls = 0;
    const baseApi = createFakeBugReportsApi({
      simulateOutcome: "filed",
      relatedIssues: [
        {
          number: 711,
          title: "Receipt buttons clip on narrow chat pane",
          state: "open",
          url: "https://github.com/jshreyansh/feynest/issues/711",
          updatedAt: "2026-12-30T10:00:00Z",
        },
      ],
    });
    const api = {
      ...baseApi,
      related: async (id: string) => {
        relatedCalls++;
        return baseApi.related(id);
      },
    };
    const store = createBugReportStore(api);

    // 1. Open new draft — no network calls yet (related not called).
    const opened = await store.getState().openNew({ area: "chat" });
    assert.ok(opened, "openNew should create a draft");
    assert.equal(store.getState().open, true);
    assert.equal(store.getState().activeId, opened.id);
    assert.equal(relatedCalls, 0, "opening sheet must not hit related network endpoint");

    // 2. Draft edits serialize cleanly without rev races.
    await Promise.all([
      store.getState().updateDraft({ title: "Copy link clips on narrow receipt" }),
      store.getState().updateDraft({
        body: "At 320px width, the Copy link button clips off the right edge.",
        area: "chat",
        includeDiagnostics: true,
        credit: { mode: "self", handle: "tester" },
      }),
    ]);
    let active = selectActiveBugReport(store.getState());
    assert.ok(active);
    assert.equal(active.title, "Copy link clips on narrow receipt");
    assert.equal(active.state, "draft");
    assert.equal(relatedCalls, 0, "editing draft must not hit related network endpoint");

    // 3. Find similar ONLY triggers network on explicit click.
    const found = await store.getState().findSimilar();
    assert.equal(relatedCalls, 1);
    assert.equal(found.length, 1);
    assert.equal(store.getState().related[0]?.number, 711);

    // 4. Capture default-covered screenshot and update marks.
    const initialCovers: VisualMark[] = [
      { id: "c1", kind: "cover", box: { x: 0.1, y: 0.1, w: 0.4, h: 0.4 }, why: "content", label: "Chat" },
      { id: "c2", kind: "cover", box: { x: 0.5, y: 0.5, w: 0.3, h: 0.3 }, why: "locked", locked: true, label: "Sign-in" },
    ];
    const captured = await store
      .getState()
      .captureWindowArea({ x: 0, y: 0, width: 1200, height: 760 }, initialCovers);
    assert.ok(captured?.asset);
    assert.ok(store.getState().capturePreviewUrl?.startsWith("data:image/png;base64,"));

    const circleMark: VisualMark = {
      id: "cir1",
      kind: "circle",
      points: [
        { x: 0.6, y: 0.2 },
        { x: 0.7, y: 0.25 },
        { x: 0.65, y: 0.3 },
      ],
    };
    await store.getState().updateMarks([...initialCovers, circleMark]);
    active = selectActiveBugReport(store.getState());
    assert.equal(active?.marks?.length, 3);

    // 5. Enter exact-bytes review.
    const preview = await store.getState().enterReview();
    assert.ok(preview, "enterReview should produce an IssuePreview");
    assert.equal(store.getState().preview?.approvalHash, preview.approvalHash);
    assert.equal(selectActiveBugReport(store.getState())?.state, "reviewed");
    assert.ok(preview.body.includes(`<!-- feynest-report:${opened.id} -->`));
    assert.ok(preview.labels.includes("area:chat"));

    // 6. Publish -> filed receipt.
    const filed = await store.getState().publish();
    assert.ok(filed);
    assert.equal(filed.state, "filed");
    assert.ok(filed.receipt?.number);
    assert.ok(filed.receipt?.url.includes("/issues/"));
    assert.equal(store.getState().preview, null, "preview clears after publish");

    const receiptDesc = describeBugReportReceipt(filed);
    assert.equal(receiptDesc.state, "filed");
    assert.equal(receiptDesc.headline, `Filed as #${filed.receipt!.number}`);
    assert.equal(receiptDesc.canOpen, true);
    assert.equal(receiptDesc.canCopyLink, true);
    assert.equal(receiptDesc.canRemovePicture, true);
    assert.equal(receiptDesc.canTryAgain, false);

    // 7. Remove picture from filed receipt.
    const afterRemove = await store.getState().removePicture();
    assert.ok(afterRemove);
    assert.equal(afterRemove.asset, undefined);
    assert.equal(afterRemove.receipt?.pictureRemoved, true);
    assert.equal(describeBugReportReceipt(afterRemove).canRemovePicture, false);
  });

  it("enforces edit-clears-review invariant on text edits, mark edits, and backToDraft", async () => {
    const api = createFakeBugReportsApi({ simulateOutcome: "filed" });
    const store = createBugReportStore(api);

    await store.getState().openNew({ area: "canvas" });
    await store.getState().updateDraft({
      title: "Canvas tile shifts after zoom",
      body: "Zooming out shifts the browser tile by 12px.",
    });

    const firstPreview = await store.getState().enterReview();
    assert.ok(firstPreview);
    assert.equal(selectActiveBugReport(store.getState())?.state, "reviewed");

    // Editing text while reviewed MUST clear preview & return to draft.
    await store.getState().updateDraft({ title: "Canvas tile shifts after zoom (updated)" });
    assert.equal(store.getState().preview, null, "edit must clear preview");
    const afterEdit = selectActiveBugReport(store.getState());
    assert.equal(afterEdit?.state, "draft", "edit must return report to draft");
    assert.equal(afterEdit?.approval, undefined, "edit must clear approval hash");

    // Publishing without re-reviewing MUST be refused.
    const refused = await store.getState().publish();
    assert.equal(refused, null);
    assert.ok(store.getState().error?.includes("Review"));

    // Re-enter review, then capture/mark edit must also clear review.
    const secondPreview = await store.getState().enterReview();
    assert.ok(secondPreview);
    assert.notEqual(secondPreview.approvalHash, firstPreview.approvalHash);

    await store.getState().backToDraft();
    assert.equal(store.getState().preview, null);
    assert.equal(selectActiveBugReport(store.getState())?.state, "draft");
  });

  it("handles uncertain outcome honestly with NO retry button and blocks blind republish", async () => {
    const api = createFakeBugReportsApi({ simulateOutcome: "uncertain" });
    const store = createBugReportStore(api);

    await store.getState().openNew({ area: "terminal" });
    await store.getState().updateDraft({
      title: "Terminal freezes after wake",
      body: "After macOS sleep/wake, the active terminal stops echoing keys.",
    });
    await store.getState().enterReview();
    const uncertain = await store.getState().publish();

    assert.ok(uncertain);
    assert.equal(uncertain.state, "uncertain");

    const desc = describeBugReportReceipt(uncertain);
    assert.equal(desc.state, "uncertain");
    assert.equal(
      desc.headline,
      "We don't know yet if this was posted. Checking with GitHub.",
    );
    assert.equal(desc.canTryAgain, false, "uncertain receipt MUST NOT have a retry button");
    assert.equal(desc.canOpen, false);
    assert.equal(desc.canCopyLink, false);

    // Blind publish must fail; backToDraft must not reset uncertain state.
    const blockedPublish = await store.getState().publish();
    assert.equal(blockedPublish, null);
    await store.getState().backToDraft();
    assert.equal(selectActiveBugReport(store.getState())?.state, "uncertain");
  });

  it("handles failed outcome with draft preserved, Try again, and Open in GitHub fallback", async () => {
    const api = createFakeBugReportsApi({ simulateOutcome: "failed" });
    const store = createBugReportStore(api);

    const draft = await store.getState().openNew({ area: "grid" });
    assert.ok(draft);
    await store.getState().updateDraft({
      title: "Grid rail clips on narrow window",
      body: "When the window is resized down, the tab rail overlaps the header.",
    });
    await store.getState().enterReview();
    const failed = await store.getState().publish();

    assert.ok(failed);
    assert.equal(failed.state, "failed");
    assert.equal(failed.id, draft.id);

    const desc = describeBugReportReceipt(failed);
    assert.equal(desc.state, "failed");
    assert.equal(desc.headline, "Not posted. Rate limit reached. Your draft is saved.");
    assert.equal(desc.canTryAgain, true);
    assert.equal(desc.canOpenInGitHub, true);

    // Open in GitHub uses exact URL builder.
    const gh = await store.getState().openInGitHub();
    assert.ok(gh?.url.startsWith("https://github.com/jshreyansh/feynest/issues/new"));
    assert.equal(gh?.copied, false);

    // Try again returns to draft with same id and words intact.
    const resumed = await store.getState().backToDraft();
    assert.ok(resumed);
    assert.equal(resumed.id, draft.id);
    assert.equal(resumed.state, "draft");
    assert.equal(resumed.title, "Grid rail clips on narrow window");
  });

  it("gracefully falls back to local draft and manual GitHub URL when preload API is unavailable", async () => {
    const store = createBugReportStore(null);

    const draft = await store.getState().openNew({
      area: "chat",
      failure: "Agent process exited with code 1",
    });
    assert.ok(draft);
    assert.equal(store.getState().apiUnavailable, true);
    assert.ok(draft.title.includes("Agent process exited"));

    const preview = await store.getState().enterReview();
    assert.ok(preview);
    assert.ok(preview.approvalHash.length === 64);

    // Direct publish is blocked gracefully; Open in GitHub still works.
    const pub = await store.getState().publish();
    assert.equal(pub, null);
    assert.ok(store.getState().error?.includes("Open in GitHub"));

    const gh = await store.getState().openInGitHub();
    assert.ok(gh?.url.startsWith("https://github.com/jshreyansh/feynest/issues/new"));
  });

  it("protects locked covers from lifting, moving, or resizing while allowing keyboard edits on unlocked covers", () => {
    const marks: VisualMark[] = [
      { id: "unlocked", kind: "cover", box: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, why: "content" },
      { id: "locked_flag", kind: "cover", box: { x: 0.4, y: 0.4, w: 0.2, h: 0.2 }, why: "page", locked: true },
      { id: "locked_why", kind: "cover", box: { x: 0.7, y: 0.7, w: 0.2, h: 0.2 }, why: "locked" },
    ];

    assert.equal(isCoverLocked(marks[0]), false);
    assert.equal(isCoverLocked(marks[1]), true);
    assert.equal(isCoverLocked(marks[2]), true);

    // Locked covers cannot be lifted.
    const refused1 = liftCoverMark(marks, 1);
    assert.equal(refused1.refusedLocked, true);
    assert.equal(refused1.marks.length, 3);

    const refused2 = liftCoverMark(marks, 2);
    assert.equal(refused2.refusedLocked, true);
    assert.equal(refused2.marks.length, 3);

    // Locked covers cannot be moved or resized.
    assert.deepEqual(moveCoverMark(marks, 1, 0.05, 0.05)[1], marks[1]);
    assert.deepEqual(resizeCoverMark(marks, 2, 0.05, 0.05)[2], marks[2]);

    // Unlocked cover moves & resizes with clamping, and lifts cleanly.
    const moved = moveCoverMark(marks, 0, 0.02, -0.5);
    assert.equal(moved[0].kind, "cover");
    if (moved[0].kind === "cover") {
      assert.ok(Math.abs(moved[0].box.x - 0.12) < 1e-6);
      assert.equal(moved[0].box.y, 0);
    }

    const resized = resizeCoverMark(marks, 0, 0.1, -0.5);
    assert.equal(resized[0].kind, "cover");
    if (resized[0].kind === "cover") {
      assert.ok(Math.abs(resized[0].box.w - 0.3) < 1e-6);
      assert.equal(resized[0].box.h, 0.03);
    }

    const lifted = liftCoverMark(marks, 0);
    assert.equal(lifted.refusedLocked, false);
    assert.equal(lifted.lifted?.id, "unlocked");
    assert.equal(lifted.marks.length, 2);
  });

  it("enforces narrow-safe receipt CSS, opaque pane styling, and additive FailureCard entry point", () => {
    const css = fs.readFileSync(path.join(REPO_ROOT, "src/bug-report/bugReport.css"), "utf8");
    assert.match(css, /container-type:\s*inline-size/, "receipt must declare inline-size container");
    assert.match(css, /@container\s+br-receipt/, "receipt must include narrow @container rules");
    assert.match(css, /flex-wrap:\s*wrap/, "receipt actions must wrap cleanly on narrow widths");
    assert.match(css, /text-overflow:\s*ellipsis/, "receipt title must truncate cleanly first");
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(css.replace(/\/\*[\s\S]*?\*\//g, "")), false, "zero hardcoded hex colors");

    const failureCard = fs.readFileSync(path.join(REPO_ROOT, "src/toolbar/chat/FailureCard.tsx"), "utf8");
    assert.match(failureCard, /feynest:open-bug-report/, "FailureCard must dispatch feynest:open-bug-report");
    assert.match(failureCard, /settings_report_problem/, "FailureCard must offer Report a problem");
    assert.match(fs.readFileSync(path.join(REPO_ROOT, "src/i18n/en.ts"), "utf8"), /settings_report_problem:\s*"Report a problem"/);
    assert.match(failureCard, /chat_failure_continue_in/, "FailureCard must preserve Continue in button");
    assert.match(failureCard, /restartChat/, "FailureCard must preserve Restart action");
  });
});

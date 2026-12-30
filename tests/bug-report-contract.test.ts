import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildManualGitHubIssueUrl,
  canTransitionReport,
  computeApprovalHash,
  lintIssue,
  renderIssue,
} from "../shared/bug-report.ts";
import { clampMarkBox, relocateDiffLineMark, unionMarkBoxes } from "../shared/mark.ts";
import { createFakeBugReportsApi } from "../src/bug-report/fakeApi.ts";

describe("shared/mark", () => {
  it("clamps and unions normalized boxes strictly within 0..1", () => {
    const a = clampMarkBox({ x: -0.2, y: 0.1, w: 0.5, h: 0.2 });
    assert.deepEqual(a, { x: 0, y: 0.1, w: 0.5, h: 0.2 });
    const u = unionMarkBoxes({ x: 0.1, y: 0.2, w: 0.2, h: 0.2 }, { x: 0.25, y: 0.15, w: 0.3, h: 0.4 });
    assert.equal(Number(u.x.toFixed(2)), 0.1);
    assert.equal(Number(u.y.toFixed(2)), 0.15);
    assert.equal(Number((u.x + u.w).toFixed(2)), 0.55);
    assert.equal(Number((u.y + u.h).toFixed(2)), 0.55);
  });

  it("relocates diff line marks on exact move and refuses to guess on edits", () => {
    const lines = ["a", "b", "c", "const x = 1;", "return x;", "d"];
    const exact = relocateDiffLineMark({ startLine: 4, endLine: 5, snippet: "const x = 1;\nreturn x;" }, lines);
    assert.equal(exact.status, "exact");
    assert.equal(exact.startLine, 4);

    const movedLines = ["pad1", "pad2", ...lines];
    const moved = relocateDiffLineMark({ startLine: 4, endLine: 5, snippet: "const x = 1;\nreturn x;" }, movedLines);
    assert.equal(moved.status, "moved");
    assert.equal(moved.startLine, 6);
    assert.equal(moved.endLine, 7);

    const editedLines = ["a", "b", "c", "const x = 2;", "return x;", "d"];
    const changed = relocateDiffLineMark({ startLine: 4, endLine: 5, snippet: "const x = 1;\nreturn x;" }, editedLines);
    assert.equal(changed.status, "changed");
  });
});

describe("shared/bug-report", () => {
  it("renders, escapes untrusted mentions/refs, and passes lint identically", async () => {
    const rendered = renderIssue({
      id: "br_test_1",
      title: "Copy link clips in narrow chat",
      body: "Saw @stranger mention #42 and owner/repo#99 in logs.",
      area: "chat",
      diagnostics: { include: true, facts: [{ key: "version", label: "Version", value: "0.67.0" }] },
      credit: { mode: "verified", handle: "jshreyansh" },
    });
    assert.ok(rendered.body.includes("`@ stranger`"));
    assert.ok(rendered.body.includes("`#42`"));
    assert.ok(rendered.body.includes("`owner/repo#99`"));
    assert.ok(rendered.body.includes("Reported by @jshreyansh"));
    assert.ok(rendered.body.includes("<!-- feynest-report:br_test_1 -->"));

    const violations = lintIssue({
      reportId: "br_test_1",
      title: rendered.title,
      body: rendered.body,
      verifiedCreditHandle: "jshreyansh",
    });
    assert.deepEqual(violations, []);

    const h1 = await computeApprovalHash({ reportId: "br_test_1", ...rendered });
    const h2 = await computeApprovalHash({ reportId: "br_test_1", ...rendered });
    assert.equal(h1, h2);
    assert.equal(h1.length, 64);
  });

  it("refuses secrets, HTML tags, unverified mentions, and external images", () => {
    const violations = lintIssue({
      reportId: "br_bad",
      title: "Leak",
      body: "Token sk-ant-1234567890123456789012 <script>x</script> @someone ![x](https://evil.test/a.png) <!-- feynest-report:br_bad -->",
    });
    assert.ok(violations.length >= 4);
  });

  it("never truncates body silently in manual GitHub fallback URL", () => {
    const huge = "x".repeat(8000);
    const res = buildManualGitHubIssueUrl({ repository: "jshreyansh/feynest", title: "Big report", body: huge });
    assert.equal(res.bodyIncludedInUrl, false);
    assert.ok(!res.url.includes("body="));
  });

  it("enforces state transitions and fakeApi exact-hash publishing", async () => {
    assert.equal(canTransitionReport("draft", "reviewed"), true);
    assert.equal(canTransitionReport("draft", "publishing"), false);
    assert.equal(canTransitionReport("publishing", "uncertain"), true);
    assert.equal(canTransitionReport("uncertain", "filed"), true);

    const api = createFakeBugReportsApi({ simulateOutcome: "filed" });
    const opened = await api.open({ area: "chat" });
    assert.ok(opened.ok && opened.data);
    const edited = await api.edit(opened.data.id, opened.data.rev, {
      title: "Narrow receipt clips",
      body: "Dismiss button is clipped at 320px.",
    });
    assert.ok(edited.ok && edited.data);
    const rev = await api.review(edited.data.id, edited.data.rev);
    assert.ok(rev.ok && rev.data);
    const badPublish = await api.publish(edited.data.id, "wrong_hash");
    assert.equal(badPublish.ok, false);
    const okPublish = await api.publish(edited.data.id, rev.data.approvalHash);
    assert.ok(okPublish.ok && okPublish.data?.state === "filed");
    assert.ok(okPublish.data?.receipt?.number);
  });
});

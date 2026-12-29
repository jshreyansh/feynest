import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  antigravityTrusts,
  antigravityWithTrust,
  normalizeTrustPath,
  resolveTrustedParentRepo,
  trustAxiomFolder,
} from "../electron/agent-folder-trust";
import { trustOnboardingFolder } from "../electron/onboarding-starter";

function makeTempDir(t: test.TestContext, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeAgySettings(home: string, content: string | Record<string, unknown>, mode = 0o600): string {
  const dir = path.join(home, ".gemini", "antigravity-cli");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, "settings.json");
  const raw = typeof content === "string" ? content : `${JSON.stringify(content, null, 2)}\n`;
  fs.writeFileSync(file, raw, { mode });
  return file;
}

test("normalizeTrustPath strips trailing separators cleanly while preserving root", () => {
  assert.equal(normalizeTrustPath("/work/app/"), "/work/app");
  assert.equal(normalizeTrustPath("/work/app///"), "/work/app");
  assert.equal(normalizeTrustPath("/work/a/../app/"), "/work/app");
  assert.equal(normalizeTrustPath("/"), "/");
});

test("antigravityTrusts and antigravityWithTrust handle normalization, idempotency, malformed config, and key preservation", () => {
  const original = {
    model: "gemini-3-pro",
    colorScheme: "quiet-dark",
    permissions: { allow: ["mcp(feynest/*)"], ask: ["mcp(feynest/spawn_terminal)"] },
    mcpServers: { custom: { command: "node" } },
    customUnknownFlag: { nested: [1, 2, 3] },
    trustedWorkspaces: ["/work/app/"],
  };

  // Exact match & trailing slash normalization
  assert.equal(antigravityTrusts(original, "/work/app"), true);
  assert.equal(antigravityTrusts(original, "/work/app/"), true);
  assert.equal(antigravityTrusts(original, "/work/app/.worktrees/fw-v67"), false);

  // Already trusted -> null
  assert.equal(antigravityWithTrust(original, "/work/app"), null);
  assert.equal(antigravityWithTrust(original, "/work/app/"), null);

  // Appends normalized path & preserves every other key untouched without mutating input
  const next = antigravityWithTrust(original, "/work/app/.worktrees/fw-v67/");
  assert.ok(next);
  assert.deepEqual(next.trustedWorkspaces, ["/work/app/", "/work/app/.worktrees/fw-v67"]);
  assert.deepEqual(original.trustedWorkspaces, ["/work/app/"], "input array not mutated");
  assert.equal(next.model, "gemini-3-pro");
  assert.equal(next.colorScheme, "quiet-dark");
  assert.deepEqual(next.permissions, original.permissions);
  assert.deepEqual(next.mcpServers, original.mcpServers);
  assert.deepEqual(next.customUnknownFlag, original.customUnknownFlag);

  // Missing trustedWorkspaces initializes cleanly
  const fromEmpty = antigravityWithTrust({ model: "gemini-3-pro" }, "/work/app/");
  assert.deepEqual(fromEmpty, {
    model: "gemini-3-pro",
    trustedWorkspaces: ["/work/app"],
  });

  // Malformed non-array trustedWorkspaces is never clobbered
  for (const bad of ["/work/app", { "/work/app": true }, null, 42, true]) {
    assert.equal(antigravityTrusts({ trustedWorkspaces: bad }, "/work/app"), false);
    assert.equal(antigravityWithTrust({ trustedWorkspaces: bad }, "/work/app"), null);
  }
});

test("trustAxiomFolder for antigravity trusts subfolder atomically, preserves mode, handles BOM and repeats", (t) => {
  const home = makeTempDir(t, "agy-trust-home-");
  const root = makeTempDir(t, "agy-trust-repo-");
  const repo = path.join(root, "repo");
  const wt = path.join(repo, ".worktrees", "fw-v67-a");
  fs.mkdirSync(wt, { recursive: true });

  // Write with UTF-8 BOM and mode 0600
  const settingsFile = writeAgySettings(
    home,
    `\uFEFF${JSON.stringify({ model: "gemini-3-pro", trustedWorkspaces: [repo] }, null, 2)}\n`,
    0o600,
  );

  assert.deepEqual(trustAxiomFolder({ agent: "antigravity", repo, folder: wt, home }), {
    status: "trusted",
  });
  const rawAfter = fs.readFileSync(settingsFile, "utf8");
  assert.equal(rawAfter.endsWith("\n"), true);
  assert.equal(fs.statSync(settingsFile).mode & 0o777, 0o600);
  const parsed = JSON.parse(rawAfter);
  assert.equal(parsed.model, "gemini-3-pro");
  assert.deepEqual(parsed.trustedWorkspaces, [repo, wt]);
  assert.deepEqual(
    fs.readdirSync(path.dirname(settingsFile)).filter((f) => f.includes(".tmp")),
    [],
  );

  // Repeat call is idempotent
  assert.deepEqual(trustAxiomFolder({ agent: "antigravity", repo, folder: wt, home }), {
    status: "already",
  });
});

test("trustAxiomFolder for antigravity rejects untrusted repo, outside folder, equal folder, and missing/corrupt files", (t) => {
  const home = makeTempDir(t, "agy-trust-neg-home-");
  const root = makeTempDir(t, "agy-trust-neg-repo-");
  const repo = path.join(root, "repo");
  const wt = path.join(repo, ".worktrees", "wt1");
  const outside = path.join(root, "outside");
  fs.mkdirSync(wt, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });

  // Missing settings.json -> failed cleanly without creating file
  const missingOutcome = trustAxiomFolder({ agent: "antigravity", repo, folder: wt, home });
  assert.equal(missingOutcome.status, "failed");
  assert.equal(fs.existsSync(path.join(home, ".gemini", "antigravity-cli", "settings.json")), false);

  // Repo not trusted -> repo_not_trusted, file unchanged
  const settingsFile = writeAgySettings(home, { trustedWorkspaces: [outside] });
  const beforeUntrusted = fs.readFileSync(settingsFile, "utf8");
  assert.deepEqual(trustAxiomFolder({ agent: "antigravity", repo, folder: wt, home }), {
    status: "repo_not_trusted",
  });
  assert.equal(fs.readFileSync(settingsFile, "utf8"), beforeUntrusted);

  // Folder outside repo or equal to repo -> not_inside_repo
  writeAgySettings(home, { trustedWorkspaces: [repo] });
  const beforeValid = fs.readFileSync(settingsFile, "utf8");
  assert.deepEqual(trustAxiomFolder({ agent: "antigravity", repo, folder: outside, home }), {
    status: "not_inside_repo",
  });
  assert.deepEqual(trustAxiomFolder({ agent: "antigravity", repo, folder: repo, home }), {
    status: "not_inside_repo",
  });
  assert.equal(fs.readFileSync(settingsFile, "utf8"), beforeValid);

  // Corrupt JSON -> failed cleanly without modifying file
  const corrupt = "{ not valid json";
  writeAgySettings(home, corrupt);
  assert.equal(trustAxiomFolder({ agent: "antigravity", repo, folder: wt, home }).status, "failed");
  assert.equal(fs.readFileSync(settingsFile, "utf8"), corrupt);
});

test("trustAxiomFolder blocks symlinks inside repo escaping outside (both live and dangling) and symlinked settings.json", (t) => {
  const home = makeTempDir(t, "agy-trust-sym-home-");
  const root = makeTempDir(t, "agy-trust-sym-root-");
  const repo = path.join(root, "repo");
  const outside = path.join(root, "outside");
  fs.mkdirSync(path.join(repo, ".worktrees"), { recursive: true });
  fs.mkdirSync(outside, { recursive: true });

  const escapeLink = path.join(repo, ".worktrees", "escape");
  fs.symlinkSync(outside, escapeLink, "dir");

  const danglingLink = path.join(repo, ".worktrees", "dangling-escape");
  fs.symlinkSync(path.join(outside, "future-dir"), danglingLink, "dir");

  const settingsFile = writeAgySettings(home, { trustedWorkspaces: [repo] });
  const before = fs.readFileSync(settingsFile, "utf8");

  // Live escaping symlink blocked
  assert.deepEqual(trustAxiomFolder({ agent: "antigravity", repo, folder: escapeLink, home }), {
    status: "not_inside_repo",
  });
  // Subpath under escaping symlink blocked
  assert.deepEqual(
    trustAxiomFolder({ agent: "antigravity", repo, folder: path.join(escapeLink, "sub"), home }),
    { status: "not_inside_repo" },
  );
  // Dangling symlink pointing outside repo blocked
  assert.deepEqual(trustAxiomFolder({ agent: "antigravity", repo, folder: danglingLink, home }), {
    status: "not_inside_repo",
  });
  assert.equal(fs.readFileSync(settingsFile, "utf8"), before);

  // Symlinked settings.json is refused without touching target
  const targetFile = path.join(root, "victim.json");
  const victimPayload = JSON.stringify({ trustedWorkspaces: [repo] });
  fs.writeFileSync(targetFile, victimPayload, { mode: 0o600 });
  fs.unlinkSync(settingsFile);
  fs.symlinkSync(targetFile, settingsFile);

  const validWt = path.join(repo, ".worktrees", "legit");
  fs.mkdirSync(validWt, { recursive: true });
  const symOutcome = trustAxiomFolder({ agent: "antigravity", repo, folder: validWt, home });
  assert.equal(symOutcome.status, "failed");
  assert.equal(fs.readFileSync(targetFile, "utf8"), victimPayload, "symlink target must remain untouched");
});

test("resolveTrustedParentRepo resolves explicit repoPath, nested worktrees, deepest repo, and rejects outside/escaping paths", (t) => {
  const root = makeTempDir(t, "agy-resolve-");
  const repo = path.join(root, "repo");
  const nestedPkg = path.join(repo, "packages", "sub");
  const nestedWt = path.join(nestedPkg, ".worktrees", "feat-1");
  const repoWt = path.join(repo, ".worktrees", "fw-v67-x");
  const other = path.join(root, "other");
  const outside = path.join(root, "outside");
  fs.mkdirSync(nestedWt, { recursive: true });
  fs.mkdirSync(repoWt, { recursive: true });
  fs.mkdirSync(other, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });

  // Explicit repoPath inside workdesk
  assert.equal(resolveTrustedParentRepo(repoWt, [repo, other], repo), repo);

  // Nested .worktrees/foo inside workdesk repo (no workflowId / explicitRepo needed)
  assert.equal(resolveTrustedParentRepo(repoWt, [other, repo]), repo);

  // Deepest (most specific) containing candidate wins
  assert.equal(resolveTrustedParentRepo(nestedWt, [repo, nestedPkg, other]), nestedPkg);

  // Unrelated workdesk folders ignored & outside path rejected
  assert.equal(resolveTrustedParentRepo(outside, [repo, other]), null);
  assert.equal(resolveTrustedParentRepo(path.join(outside, ".worktrees", "w1"), [repo, other]), null);
  assert.equal(resolveTrustedParentRepo(path.join(outside, ".worktrees", "w1"), [repo, other], outside), null);

  // Equal folder is not a child worktree
  assert.equal(resolveTrustedParentRepo(repo, [repo]), null);

  // Explicit repoPath above workdesk root cannot widen scope (falls back to workdesk repo)
  assert.equal(resolveTrustedParentRepo(repoWt, [repo], root), repo);

  // Escaping symlink inside repo is rejected
  const escapeLink = path.join(repo, ".worktrees", "escape");
  fs.symlinkSync(outside, escapeLink, "dir");
  assert.equal(resolveTrustedParentRepo(escapeLink, [repo]), null);
});

test("resolveTrustedParentRepo and trustAxiomFolder support verified sibling git worktrees ONLY within workdesk repos", (t) => {
  const home = makeTempDir(t, "agy-gitwt-home-");
  const root = makeTempDir(t, "agy-gitwt-root-");
  const mainRepo = path.join(root, "main-repo");
  const siblingWt = path.join(root, "sibling-wt");
  const forgedWt = path.join(root, "forged-wt");
  const other = path.join(root, "other");
  const gitWtMeta = path.join(mainRepo, ".git", "worktrees", "sibling-wt");

  fs.mkdirSync(gitWtMeta, { recursive: true });
  fs.mkdirSync(siblingWt, { recursive: true });
  fs.mkdirSync(forgedWt, { recursive: true });
  fs.mkdirSync(other, { recursive: true });

  // Bidirectional real git worktree metadata
  fs.writeFileSync(path.join(siblingWt, ".git"), `gitdir: ${gitWtMeta}\n`, "utf8");
  fs.writeFileSync(path.join(gitWtMeta, "gitdir"), `${path.join(siblingWt, ".git")}\n`, "utf8");
  fs.writeFileSync(path.join(gitWtMeta, "commondir"), "../..\n", "utf8");

  // Forged worktree trying to claim mainRepo's gitdir without matching back-reference
  fs.writeFileSync(path.join(forgedWt, ".git"), `gitdir: ${gitWtMeta}\n`, "utf8");

  // Resolved when mainRepo is one of the workdesk's folders
  assert.equal(resolveTrustedParentRepo(siblingWt, [mainRepo, siblingWt]), mainRepo);

  // Rejected when mainRepo is NOT in this workdesk's folders
  assert.equal(resolveTrustedParentRepo(siblingWt, [other, siblingWt]), null);

  // Forged `.git` file rejected even when mainRepo IS in the workdesk
  assert.equal(resolveTrustedParentRepo(forgedWt, [mainRepo, forgedWt]), null);

  // End-to-end trustAxiomFolder works for verified sibling worktree and rejects forged one
  writeAgySettings(home, { trustedWorkspaces: [mainRepo] });
  assert.deepEqual(
    trustAxiomFolder({ agent: "antigravity", repo: mainRepo, folder: siblingWt, home }),
    { status: "trusted" },
  );
  assert.deepEqual(
    trustAxiomFolder({ agent: "antigravity", repo: mainRepo, folder: forgedWt, home }),
    { status: "not_inside_repo" },
  );
});

test("trustOnboardingFolder supports antigravity (fresh 0600 file, merge, already, malformed left_alone, symlink rejection)", (t) => {
  const home = makeTempDir(t, "agy-onboard-home-");
  const projectA = path.join(home, "project-a");
  const projectB = path.join(home, "project-b");
  fs.mkdirSync(projectA, { recursive: true });
  fs.mkdirSync(projectB, { recursive: true });

  const settingsFile = path.join(home, ".gemini", "antigravity-cli", "settings.json");

  // Fresh home creates directory (0700) & settings.json (0600)
  const first = trustOnboardingFolder({
    folder: projectA,
    agents: ["antigravity"],
    home,
  });
  assert.deepEqual(first, [{ agent: "antigravity", status: "trusted" }]);
  assert.equal(fs.statSync(path.dirname(settingsFile)).mode & 0o777, 0o700);
  assert.equal(fs.statSync(settingsFile).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(fs.readFileSync(settingsFile, "utf8")), {
    trustedWorkspaces: [projectA],
  });

  // Already trusted -> already
  const repeat = trustOnboardingFolder({
    folder: `${projectA}/`,
    agents: ["antigravity"],
    home,
  });
  assert.deepEqual(repeat, [{ agent: "antigravity", status: "already" }]);

  // Merges cleanly with existing settings keys
  writeAgySettings(home, {
    model: "gemini-3-pro",
    permissions: { allow: ["mcp(feynest/*)"] },
    trustedWorkspaces: [projectA],
  });
  const merged = trustOnboardingFolder({
    folder: projectB,
    agents: ["claude", "codex", "antigravity"],
    home,
  });
  assert.deepEqual(
    merged.map((r) => [r.agent, r.status]),
    [
      ["claude", "trusted"],
      ["codex", "trusted"],
      ["antigravity", "trusted"],
    ],
  );
  const parsed = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
  assert.equal(parsed.model, "gemini-3-pro");
  assert.deepEqual(parsed.permissions, { allow: ["mcp(feynest/*)"] });
  assert.deepEqual(parsed.trustedWorkspaces, [projectA, projectB]);

  // Malformed trustedWorkspaces -> left_alone without clobbering
  const malformedHome = makeTempDir(t, "agy-onboard-bad-");
  const badFile = writeAgySettings(malformedHome, {
    model: "gemini-3-pro",
    trustedWorkspaces: "corrupted-scalar",
  });
  const beforeBad = fs.readFileSync(badFile, "utf8");
  const badRes = trustOnboardingFolder({
    folder: projectA,
    agents: ["antigravity"],
    home: malformedHome,
  });
  assert.deepEqual(badRes, [{ agent: "antigravity", status: "left_alone" }]);
  assert.equal(fs.readFileSync(badFile, "utf8"), beforeBad);

  // Symlinked settings.json -> failed cleanly without modifying target
  const symHome = makeTempDir(t, "agy-onboard-sym-");
  const victim = path.join(symHome, "victim.json");
  fs.writeFileSync(victim, '{"trustedWorkspaces":[]}\n', { mode: 0o600 });
  const symDir = path.join(symHome, ".gemini", "antigravity-cli");
  fs.mkdirSync(symDir, { recursive: true, mode: 0o700 });
  fs.symlinkSync(victim, path.join(symDir, "settings.json"));
  const symRes = trustOnboardingFolder({
    folder: projectA,
    agents: ["antigravity"],
    home: symHome,
  });
  assert.equal(symRes[0]?.status, "failed");
  assert.equal(fs.readFileSync(victim, "utf8"), '{"trustedWorkspaces":[]}\n');

  // Dangling symlink at onboarding target fails fast without creating target
  const danglingHome = makeTempDir(t, "agy-onboard-dangling-");
  const danglingTarget = path.join(danglingHome, "never-created.json");
  const danglingDir = path.join(danglingHome, ".gemini", "antigravity-cli");
  fs.mkdirSync(danglingDir, { recursive: true, mode: 0o700 });
  fs.symlinkSync(danglingTarget, path.join(danglingDir, "settings.json"));
  const danglingRes = trustOnboardingFolder({
    folder: projectA,
    agents: ["antigravity"],
    home: danglingHome,
  });
  assert.equal(danglingRes[0]?.status, "failed");
  assert.equal(fs.existsSync(danglingTarget), false);
});

test("adversarial regression: forged commondir bypass in .git worktree metadata is rejected", (t) => {
  const home = makeTempDir(t, "agy-commondir-home-");
  const root = makeTempDir(t, "agy-commondir-root-");
  const mainRepo = path.join(root, "main-repo");
  const evilDir = path.join(root, "evil");
  const fakeGitDir1 = path.join(evilDir, "fake-meta");
  const fakeGitDir2 = path.join(evilDir, ".git-repo", ".git", "worktrees", "fake-wt");

  fs.mkdirSync(path.join(mainRepo, ".git"), { recursive: true });
  fs.mkdirSync(fakeGitDir1, { recursive: true });
  fs.mkdirSync(fakeGitDir2, { recursive: true });

  // Attack 1: evil/.git -> evil/fake-meta with commondir pointing to mainRepo/.git
  const evilWt1 = path.join(evilDir, "wt1");
  fs.mkdirSync(evilWt1, { recursive: true });
  fs.writeFileSync(path.join(evilWt1, ".git"), `gitdir: ${fakeGitDir1}\n`, "utf8");
  fs.writeFileSync(path.join(fakeGitDir1, "gitdir"), `${path.join(evilWt1, ".git")}\n`, "utf8");
  fs.writeFileSync(path.join(fakeGitDir1, "commondir"), `${path.join(mainRepo, ".git")}\n`, "utf8");

  // Attack 2: evil/.git-repo/.git/worktrees/fake-wt has matching layout, but commondir redirects to mainRepo/.git
  const evilWt2 = path.join(evilDir, "wt2");
  fs.mkdirSync(evilWt2, { recursive: true });
  fs.writeFileSync(path.join(evilWt2, ".git"), `gitdir: ${fakeGitDir2}\n`, "utf8");
  fs.writeFileSync(path.join(fakeGitDir2, "gitdir"), `${path.join(evilWt2, ".git")}\n`, "utf8");
  fs.writeFileSync(path.join(fakeGitDir2, "commondir"), `${path.join(mainRepo, ".git")}\n`, "utf8");

  writeAgySettings(home, { trustedWorkspaces: [mainRepo] });

  assert.equal(resolveTrustedParentRepo(evilWt1, [mainRepo, evilWt1]), null);
  assert.equal(resolveTrustedParentRepo(evilWt2, [mainRepo, evilWt2]), null);
  assert.deepEqual(
    trustAxiomFolder({ agent: "antigravity", repo: mainRepo, folder: evilWt1, home }),
    { status: "not_inside_repo" },
  );
  assert.deepEqual(
    trustAxiomFolder({ agent: "antigravity", repo: mainRepo, folder: evilWt2, home }),
    { status: "not_inside_repo" },
  );
});

test("adversarial regression: relative dangling symlink through live symlink and symlink loops fail closed", (t) => {
  const home = makeTempDir(t, "agy-relsym-home-");
  const root = makeTempDir(t, "agy-relsym-root-");
  const repo = path.join(root, "repo");
  const outsideNested = path.join(root, "outside", "nested");
  fs.mkdirSync(path.join(repo, ".worktrees"), { recursive: true });
  fs.mkdirSync(outsideNested, { recursive: true });

  // Live symlink inside repo pointing to outside/nested, containing a relative dangling symlink `../secret`
  // Lexically `repo/.worktrees/live/../secret` would appear inside repo, but physically it resolves to `root/outside/secret`!
  const liveLink = path.join(repo, ".worktrees", "live");
  fs.symlinkSync(outsideNested, liveLink, "dir");
  fs.symlinkSync("../secret-not-yet-created", path.join(outsideNested, "dangling-rel"), "dir");

  // Symlink loop inside repo (ELOOP must fail closed, never fall back to lexical path)
  const loopA = path.join(repo, ".worktrees", "loop-a");
  const loopB = path.join(repo, ".worktrees", "loop-b");
  fs.symlinkSync(loopB, loopA, "dir");
  fs.symlinkSync(loopA, loopB, "dir");

  writeAgySettings(home, { trustedWorkspaces: [repo] });

  const relEscape = path.join(liveLink, "dangling-rel");
  assert.equal(resolveTrustedParentRepo(relEscape, [repo]), null);
  assert.deepEqual(
    trustAxiomFolder({ agent: "antigravity", repo, folder: relEscape, home }),
    { status: "not_inside_repo" },
  );

  assert.equal(resolveTrustedParentRepo(loopA, [repo]), null);
  assert.deepEqual(
    trustAxiomFolder({ agent: "antigravity", repo, folder: loopA, home }),
    { status: "not_inside_repo" },
  );
});

test("adversarial regression: NUL bytes, non-absolute paths, non-string repoPath, and empty candidateRepos fail closed", (t) => {
  const home = makeTempDir(t, "agy-inputval-home-");
  const root = makeTempDir(t, "agy-inputval-root-");
  const repo = path.join(root, "repo");
  const wt = path.join(repo, ".worktrees", "wt1");
  fs.mkdirSync(wt, { recursive: true });

  writeAgySettings(home, { trustedWorkspaces: [repo, "relative/path", "/bad\0path"] });

  // antigravityTrusts ignores relative & NUL entries and rejects invalid queries
  assert.equal(antigravityTrusts({ trustedWorkspaces: ["relative/path"] }, "relative/path"), false);
  assert.equal(antigravityTrusts({ trustedWorkspaces: ["/bad\0path"] }, "/bad\0path"), false);
  assert.equal(antigravityWithTrust({ trustedWorkspaces: [] }, "relative/path"), null);
  assert.equal(antigravityWithTrust({ trustedWorkspaces: [] }, "/bad\0path"), null);

  // Empty candidateRepos must ALWAYS return null (even with explicitRepo)
  assert.equal(resolveTrustedParentRepo(wt, [], repo), null);

  // Non-string explicitRepo must be ignored safely without throwing
  assert.equal(resolveTrustedParentRepo(wt, [repo], { bad: true } as unknown as string), repo);
  assert.equal(resolveTrustedParentRepo(wt, [repo], 123 as unknown as string), repo);

  // Non-absolute or NUL-byte folder/repo rejected across all trust APIs
  assert.equal(resolveTrustedParentRepo("relative/wt", [repo]), null);
  assert.equal(resolveTrustedParentRepo(`${wt}\0evil`, [repo]), null);
  assert.deepEqual(
    trustAxiomFolder({ agent: "antigravity", repo: "relative/repo", folder: wt, home }),
    { status: "not_inside_repo" },
  );
  assert.deepEqual(
    trustAxiomFolder({ agent: "antigravity", repo, folder: `${wt}\0evil`, home }),
    { status: "not_inside_repo" },
  );
  const badOnboard = trustOnboardingFolder({
    folder: "relative/folder",
    agents: ["antigravity"],
    home,
  });
  assert.equal(badOnboard[0]?.status, "failed");
  const nulOnboard = trustOnboardingFolder({
    folder: `${wt}\0evil`,
    agents: ["antigravity"],
    home,
  });
  assert.equal(nulOnboard[0]?.status, "failed");
});

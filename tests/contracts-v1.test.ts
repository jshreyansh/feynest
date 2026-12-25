import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import type { PublishedActivity } from "../shared/agent-activity";
import type { MobileThread } from "../shared/mobile-protocol";
import { createInitialCloudExecution, type ContractCapabilitiesV1 } from "../packages/contracts/src/execution-target";
import { negotiateCapabilities, serializeLegacyActivity, normalizeObservation, routeRequestedExecution, computeExportWindow } from "../packages/contracts/src/compatibility";
import { isAllowedHostBaseUrl, isValidHostId, isValidPullIntentId, buildHostServiceTemplate } from "../packages/contracts/src/host";

const fixture = (name: string) => JSON.parse(fs.readFileSync(new URL(`../packages/contracts/fixtures/golden-legacy-${name}.json`, import.meta.url), "utf8"));
const capabilities: ContractCapabilitiesV1 = { schema: "feynest/capabilities/v1", protocols: { cloud: [1], execution: [1], outbox: [1] }, features: ["execution_v1"] };
const execution = createInitialCloudExecution("terminal-legacy", { cwd: "/repo", provider: "codex" }, 1000);

test("frozen activity preserves the exact legacy wire and never leaks extension fields", () => {
  const legacy: PublishedActivity = fixture("activity");
  const input = { ...legacy, executionV1: execution, privateField: "must not leak" };
  assert.deepEqual(serializeLegacyActivity(input, execution), legacy);
  assert.equal(JSON.stringify(serializeLegacyActivity(input, execution)), JSON.stringify(legacy));
  assert.deepEqual(serializeLegacyActivity(input, execution, capabilities), { ...legacy, executionV1: execution });
  assert.equal(serializeLegacyActivity({ ...legacy, tool: "Read" }).tool, "Read");
});
test("frozen mobile payload remains accepted without a new enum or extension", () => {
  const legacy: MobileThread = fixture("mobile");
  assert.deepEqual(Object.keys(legacy), ["terminalId", "workdeskId", "workdeskName", "name", "agent", "isManager", "chat", "running", "busy", "openAsks"]);
  assert.equal(legacy.agent, "codex"); assert.equal("executionV1" in legacy, false);
  assert.equal(routeRequestedExecution("vendor_cloud", false).ok, false);
});
for (const peer of [undefined, null, {}, { ...capabilities, schema: "feynest/capabilities/v2" }, { ...capabilities, protocols: { cloud: [2], execution: [1], outbox: [1] } }, { ...capabilities, features: [] }]) test(`capability negotiation fails closed: ${JSON.stringify(peer)}`, () => {
  assert.equal(negotiateCapabilities(peer as ContractCapabilitiesV1), false);
});
test("capability negotiation intersects versions and does not route unknown requests locally", () => {
  assert.equal(negotiateCapabilities(capabilities), true);
  assert.equal(negotiateCapabilities({ ...capabilities, protocols: { cloud: [2, 1], execution: [1, 2], outbox: [] } }), true);
  for (const kind of ["local", "paired_host", "vendor_cloud"]) assert.deepEqual(routeRequestedExecution(kind, true), { ok: true, kind });
  assert.deepEqual(routeRequestedExecution("hosted_container", true), { ok: false, error: { code: "unsupported_operation" } });
});
for (const time of [null, -1, NaN, Infinity, 50.5, 500_000]) test(`stale or invalid observation becomes unknown: ${String(time)}`, () => {
  const observation = normalizeObservation({ ...execution.observation, lastConfirmedAt: time }, 100_000);
  assert.equal(observation.remoteState, "unknown"); assert.equal(observation.certainty, "unknown");
});
test("fresh, detached, malformed, and aged observation handling is honest", () => {
  assert.equal(normalizeObservation(execution.observation, 1001).remoteState, "idle");
  assert.equal(normalizeObservation({ ...execution.observation, remoteState: "starting" }, 1001).remoteState, "starting");
  assert.equal(normalizeObservation(execution.observation, 100_000).remoteState, "unknown");
  assert.equal(normalizeObservation({ ...execution.observation, attachment: "detached" }, 1001).remoteState, "unknown");
  assert.equal(normalizeObservation({ ...execution.observation, remoteState: "invented" as never }, 1001).remoteState, "unknown");
});
test("export ends exactly 90 days after paid access ends and rejects invalid input", () => {
  assert.equal(computeExportWindow(1000), 1000 + 90 * 86_400_000);
  for (const value of [-1, NaN, Infinity, Number.MAX_SAFE_INTEGER]) assert.throws(() => computeExportWindow(value));
});
for (const url of ["http://127.0.0.1:7080", "http://localhost:7080", "http://[::1]:7080", "https://host.example.com"]) test(`host URL permitted: ${url}`, () => assert.equal(isAllowedHostBaseUrl(url), true));
for (const url of ["http://example.com", "javascript:alert(1)", "https://user:pass@host.example.com", "https://host.example.com?a=b", "https://host.example.com/#token", "http://127.0.0.1.evil.com", " https://host.example.com"]) test(`host URL refused: ${url}`, () => assert.equal(isAllowedHostBaseUrl(url), false));
test("host and intent identifiers reject traversal and ambiguous characters", () => {
  for (const validate of [isValidHostId, isValidPullIntentId]) {
    for (const id of ["host_1234", "ab-cd", "a".repeat(128)]) assert.equal(validate(id), true);
    for (const id of ["abc", "../escape", "a/bcd", "foo\\bar", "a".repeat(129), "bad\nvalue", null]) assert.equal(validate(id), false);
  }
});
for (const platform of ["darwin", "linux"] as const) test(`service template is explicit and printable on ${platform}`, () => {
  const template = buildHostServiceTemplate(platform, { bind: "127.0.0.1", port: 7081 });
  assert.ok(template.content.includes("7081")); assert.ok(template.installPath.startsWith("~/"));
  assert.ok(template.installCommand.includes(platform === "darwin" ? "launchctl" : "systemctl"));
  assert.ok(template.content.includes(platform === "darwin" ? "<string>host</string>" : "host start"));
});
test("published package is self contained and zero dependency", (t) => {
  const pkgDir = path.resolve("packages/contracts"); const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8"));
  assert.equal(pkg.name, "@feynest/contracts"); assert.equal(pkg.version, "1.0.0"); assert.equal(pkg.dependencies, undefined);
  execFileSync(process.execPath, [path.join(pkgDir, "build.mjs")]);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "contracts-consumer-")); t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const installed = path.join(temp, "node_modules/@feynest/contracts"); fs.mkdirSync(installed, { recursive: true });
  fs.cpSync(path.join(pkgDir, "dist"), path.join(installed, "dist"), { recursive: true });
  fs.writeFileSync(path.join(installed, "package.json"), JSON.stringify(pkg));
  const output = execFileSync(process.execPath, ["--input-type=module", "-e", `import { HOST_SCHEMA_V1 } from "@feynest/contracts"; import { computeExportWindow } from "@feynest/contracts/compatibility"; console.log(HOST_SCHEMA_V1); if(computeExportWindow(0)!==7776000000) throw Error("Export mismatch");`], { encoding: "utf8", cwd: temp });
  assert.equal(output.trim(), "feynest/host/v1");
  for (const file of fs.readdirSync(path.join(installed, "dist/shared"))) assert.ok(!/from ["'](?:node:|electron|react)/.test(fs.readFileSync(path.join(installed, "dist/shared", file), "utf8")));
});

test("legacy nested activity fields are whitelisted and new life values are refused", () => {
  const activity: PublishedActivity = fixture("activity");
  const input = { ...activity, turn: { ...activity.turn, providerSecret: "private" }, work: { state: "holding", jobs: [{ name: "job", class: "finite", commandLine: "private command" }] } };
  const result = serializeLegacyActivity(input as PublishedActivity); assert.equal(JSON.stringify(result).includes("private"), false);
  assert.throws(() => serializeLegacyActivity({ ...activity, life: "starting" as never }), /Unsupported/);
});

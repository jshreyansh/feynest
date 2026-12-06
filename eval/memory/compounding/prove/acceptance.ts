/**
 * T-54: the seven use-case fixtures against the integrated subject, with the
 * agent and curator logs the report needs (which agent ran each live check).
 *
 *   pnpm exec tsx eval/memory/compounding/prove/acceptance.ts [--case N] [--out <dir>]
 *
 * Results go to ~/Library/Caches/feynest-cm-e2e/results/acceptance-<time>/ by default.
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { loadFixtures } from "../fixtures.ts";
import { formatReport, runFixtures } from "../harness.ts";
import { IntegratedSubject } from "../subjects/integrated.ts";
import { E2E_CACHE } from "./agent.ts";

const { values } = parseArgs({ options: { case: { type: "string" }, out: { type: "string" }, check: { type: "string" } } });
const out = values.out ?? path.join(E2E_CACHE, "results", `acceptance-${new Date().toISOString().replace(/[:.]/g, "-")}`);
fs.mkdirSync(out, { recursive: true });
const subject = new IntegratedSubject();
const only = values.case ? Number(values.case) : null;
const fixtures = loadFixtures().filter((fx) => only === null || fx.useCase === only);
const results = await runFixtures(subject, fixtures, { only: (_fx, c) => !values.check || c.id === values.check });
const report = formatReport(subject.name, results, fixtures);
console.log(report);
fs.writeFileSync(path.join(out, "report.txt"), report + "\n");
fs.writeFileSync(path.join(out, "results.json"), JSON.stringify({ subject: subject.name, at: new Date().toISOString(), results, agents: subject.agentLog, curator: subject.curatorLog }, null, 2) + "\n");
console.log(`\nwritten to ${out}`);
for (const a of subject.agentLog) console.log(`agent ${a.check} [${a.audience}]: ${a.run.backend} (${a.run.model}) completed=${a.run.completed} commands=${a.run.commands.length} ${a.run.ms} ms`);
for (const c of subject.curatorLog) console.log(`curator ${c.fixture}: held ${c.held}, rejected ${c.rejected}, dropped ${JSON.stringify(c.dropped)}, ${c.ms} ms`);

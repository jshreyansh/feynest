/**
 * Runs the seven use-case fixtures against a subject and prints per-case results.
 *
 *   pnpm eval:memory:acceptance                      # today's Feynest
 *   pnpm eval:memory:acceptance --subject <module>   # a stream's subject (default export: () => Subject)
 *   pnpm eval:memory:acceptance --json <file>        # also write the results as JSON
 *   pnpm eval:memory:acceptance --case 3             # one use case
 *
 * Exit code 1 when any check fails; pending checks don't fail the run, and
 * are listed with the contract each one waits on.
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import type { Subject } from "./contracts.ts";
import { loadFixtures } from "./fixtures.ts";
import { formatReport, runFixtures } from "./harness.ts";
import createToday from "./subjects/today.ts";

const { values } = parseArgs({ options: { subject: { type: "string" }, json: { type: "string" }, case: { type: "string" } } });

const subject: Subject = values.subject
  ? ((await import(pathToFileURL(path.resolve(values.subject)).href)).default as () => Subject)()
  : createToday();
const only = values.case ? Number(values.case) : null;
const fixtures = loadFixtures().filter((fx) => only === null || fx.useCase === only);
const results = await runFixtures(subject, fixtures);
console.log(formatReport(subject.name, results, fixtures));
if (values.json) fs.writeFileSync(values.json, JSON.stringify({ subject: subject.name, capabilities: [...subject.capabilities], at: new Date().toISOString(), results }, null, 2) + "\n");
if (results.some((r) => r.status === "fail")) process.exitCode = 1;

/**
 * Structural check for blind retrieval set v4. It prints counts only, never
 * question or corpus text.
 *
 * 1. The validator passes on the set.
 * 2. Validator self-tests: each mutant of the set must be rejected.
 * 3. Privacy scan: no emails, URLs, home paths, key-like strings or IPs.
 * 4. Manifest: SHA256SUMS lists every other file here and each hash matches.
 *
 *   pnpm exec tsx eval/memory/compounding/blind-retrieval-v4/structure.ts           # check
 *   pnpm exec tsx eval/memory/compounding/blind-retrieval-v4/structure.ts --write   # also rewrite STRUCTURAL-CHECKS.json
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { load, summary, validate, V4Error, V4_DIR, type Dataset } from "./validate.ts";

const clone = (ds: Dataset): Dataset => ({
  docs: ds.docs.map((d) => ({ ...d, note: d.note ? { ...d.note } : undefined })),
  questions: ds.questions.map((q) => ({ ...q, expected: [...q.expected], forbidden: [...q.forbidden], evidence: q.evidence?.map((e) => ({ ...e })) })),
  design: JSON.parse(JSON.stringify(ds.design)),
  sessionClis: new Map(ds.sessionClis),
});

const firstOf = (ds: Dataset, cat: string) => ds.questions.find((q) => q.category === cat)!;

const MUTANTS: Array<[string, (ds: Dataset) => void]> = [
  ["expected label does not resolve", (ds) => { firstOf(ds, "reworded").expected[0] += "-missing"; }],
  ["forbidden label does not resolve", (ds) => { firstOf(ds, "superseded").forbidden[0] += "-missing"; }],
  ["evidence quote not in its doc", (ds) => { firstOf(ds, "howto").evidence![0].quote += " (not there)"; }],
  ["negative question with an expected doc", (ds) => { firstOf(ds, "negative").expected.push(ds.docs[0].id); }],
  ["question expects an outdated note", (ds) => { const q = firstOf(ds, "superseded"); q.expected = [...q.forbidden.filter((id) => ds.docs.find((d) => d.id === id)?.status === "outdated")]; q.forbidden = []; }],
  ["question forbids an active note", (ds) => { firstOf(ds, "decision").forbidden.push(ds.docs.find((d) => d.status === "active" && !firstOf(ds, "decision").expected.includes(d.id))!.id); }],
  ["superseded question forbids nothing", (ds) => { const q = ds.questions.find((x) => x.category === "superseded" && x.forbidden.length)!; q.forbidden = []; ds.design.supersession = []; }],
  ["category missing", (ds) => { ds.questions = ds.questions.filter((q) => q.category !== "temporal"); }],
  ["fewer than 12 unrelated questions", (ds) => { const keep = new Set(Object.keys(ds.design.nearDomainNegatives)); ds.questions = ds.questions.filter((q) => q.category !== "negative" || keep.has(q.id)); }],
  ["unknown category", (ds) => { (firstOf(ds, "session") as { category: string }).category = "other"; }],
  ["duplicate question id", (ds) => { ds.questions[1].id = ds.questions[0].id; }],
  ["broken supersession back-link", (ds) => { const d = ds.docs.find((x) => x.status === "outdated")!; d.note!.replacedBy = "nothing-here"; }],
  ["look-alikes linked by supersession", (ds) => { const [a, b] = ds.design.activeLookAlikes[0].notes.map((id) => ds.docs.find((d) => d.id === id)!); a.note!.supersedes = b.note!.name; }],
  ["near-domain absent term present in the corpus", (ds) => { const [id, spec] = Object.entries(ds.design.nearDomainNegatives)[0]; void id; ds.docs[0].text += ` ${spec.absent[0]}`; }],
  ["near-domain shared term missing from the corpus", (ds) => { Object.values(ds.design.nearDomainNegatives)[0].shared.push("zzqvocab"); }],
  ["session question expects a note", (ds) => { firstOf(ds, "session").expected.push(ds.docs.find((d) => d.source === "note" && d.status === "active")!.id); }],
  ["session id with no chunk", (ds) => { const d = ds.docs.find((x) => x.source === "session")!; ds.sessionClis.set(d.id.replace(/#\d+$/, ""), ds.sessionClis.get(d.id)!); d.id = d.id.replace(/#\d+$/, ""); }],
];

const PRIVACY: Array<[string, RegExp]> = [
  ["email", /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/],
  ["url", /\bhttps?:\/\//i],
  ["home path", /\/(Users|home)\/[A-Za-z]/],
  ["key-like", /\b(sk|pk|ghp|xox[bap])[-_][A-Za-z0-9]{10,}/],
  ["ipv4", /\b\d{1,3}(\.\d{1,3}){3}\b/],
];

function manifest(dir: string): { files: number; ok: boolean; problems: string[] } {
  const problems: string[] = [];
  const listed = new Map<string, string>();
  for (const line of fs.readFileSync(path.join(dir, "SHA256SUMS"), "utf8").split("\n").filter(Boolean)) {
    const m = /^([0-9a-f]{64}) {2}(.+)$/.exec(line);
    if (!m) { problems.push("malformed manifest line"); continue; }
    listed.set(m[2], m[1]);
  }
  const walk = (rel: string): string[] => fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(rel, e.name)) : [path.join(rel, e.name)]));
  const files = walk("").filter((f) => f !== "SHA256SUMS");
  for (const f of files) {
    const want = listed.get(f);
    if (!want) { problems.push(`not in manifest: ${f}`); continue; }
    const got = crypto.createHash("sha256").update(fs.readFileSync(path.join(dir, f))).digest("hex");
    if (got !== want) problems.push(`hash differs: ${f}`);
  }
  for (const f of listed.keys()) if (!files.includes(f)) problems.push(`listed but missing: ${f}`);
  return { files: listed.size, ok: problems.length === 0, problems };
}

const ds = load();
validate(ds);

const mutants = MUTANTS.map(([name, mutate]) => {
  const m = clone(ds);
  mutate(m);
  try {
    validate(m);
    return { name, rejected: false };
  } catch (e) {
    if (!(e instanceof V4Error)) throw e;
    return { name, rejected: true };
  }
});

const texts = [
  ...fs.readdirSync(path.join(V4_DIR, "notes")).flatMap((s) => fs.readdirSync(path.join(V4_DIR, "notes", s)).map((f) => fs.readFileSync(path.join(V4_DIR, "notes", s, f), "utf8"))),
  fs.readFileSync(path.join(V4_DIR, "sessions.jsonl"), "utf8"),
  fs.readFileSync(path.join(V4_DIR, "questions.jsonl"), "utf8"),
  fs.readFileSync(path.join(V4_DIR, "DESIGN.json"), "utf8"),
];
const privacy = PRIVACY.map(([name, re]) => ({ name, hits: texts.filter((t) => re.test(t)).length }));

const report = {
  set: "blind-retrieval-v4",
  validator: "pass",
  counts: summary(ds),
  validatorSelfTests: { total: mutants.length, rejected: mutants.filter((m) => m.rejected).length, mutants },
  privacyScan: privacy,
};

const problems: string[] = [];
for (const m of mutants) if (!m.rejected) problems.push(`mutant accepted: ${m.name}`);
for (const p of privacy) if (p.hits) problems.push(`privacy: ${p.name}`);

const out = path.join(V4_DIR, "STRUCTURAL-CHECKS.json");
const json = JSON.stringify(report, null, 2) + "\n";
if (process.argv.includes("--write")) fs.writeFileSync(out, json);
else if (!fs.existsSync(out) || fs.readFileSync(out, "utf8") !== json) problems.push("STRUCTURAL-CHECKS.json is out of date");

if (!process.argv.includes("--write") || fs.existsSync(path.join(V4_DIR, "SHA256SUMS"))) {
  const man = manifest(V4_DIR);
  if (!process.argv.includes("--write")) problems.push(...man.problems);
  console.log(`manifest: ${man.files} files${man.ok ? ", all match" : `, ${man.problems.length} problems`}`);
}
console.log(`validator self-tests: ${report.validatorSelfTests.rejected}/${mutants.length} mutants rejected`);
console.log(`privacy scan: ${privacy.map((p) => `${p.name}=${p.hits}`).join(" ")}`);
if (problems.length) {
  for (const p of problems) console.error(`FAIL ${p}`);
  process.exit(1);
}
console.log("structure OK");

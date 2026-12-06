/** T-59 agent-only development scoring. No blind-set loader. Sequential CLI calls. */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { AgentCuratorRunner } from "../../../electron/curator-agent-runner.ts";
import { agentJudge, AGENT_MODELS, AGENT_REASONING, type AgentCli } from "./agent-judge.ts";
import { proposalMatches } from "./harness.ts";
import createEpisodes from "./subjects/episodes.ts";
import type { Episode, Fixture, Proposal, Sources, ProposalExpect, ProposalMatch } from "./contracts.ts";
import type { KnownNote } from "./curator-select.ts";
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const base = path.join(repo, "eval/memory/compounding");
const cache = path.join(process.env.HOME!, "Library/Caches/feynest-cm-e2e/agent-curator-r3");
const freeze = path.join(base, "curator-freeze-agent-r3.json");
const sha = (p: string) => createHash("sha256").update(fs.readFileSync(p)).digest("hex");
const code = ["package.json", "scripts/test-bounded.mjs","electron/curator-judgment.ts", "electron/curator-agent-runner.ts", "electron/curator-setup.ts", "electron/main.ts", "electron/api-server.ts",
 "electron/memory-curator.ts", "electron/memory-curator-service.ts", "electron/episode-assembler.ts", "feynest-bridge/src/mcp-server.ts", "shared/curator.ts", "shared/agent-adapters.ts",
 "eval/memory/compounding/curator-select.ts", "eval/memory/compounding/curator-agent-r3.ts", "eval/memory/compounding/agent-judge.ts", "eval/memory/compounding/contracts.ts",
 "eval/memory/compounding/harness.ts", "eval/memory/compounding/subjects/episodes.ts", "tests/memory-curator-judgment.test.ts", "tests/memory-curator-runners.test.ts", "tests/agent-adapters.test.ts", "tests/curator-package-v1.test.ts", "eval/memory/compounding/prove/live-agent-curator.mjs",
 "electron-builder.yml", "scripts/check-curator-runtime.cjs", "scripts/check-curator-runtime-package.cjs"];
const development = [...fs.readdirSync(path.join(base, "curator-dev-r2/cases")).sort().map(f => `eval/memory/compounding/curator-dev-r2/cases/${f}`),
 ...fs.readdirSync(path.join(base, "prove/future-v1")).sort().map(f => `eval/memory/compounding/prove/future-v1/${f}`)];
if (process.argv[2] === "--freeze") {
 fs.writeFileSync(freeze, JSON.stringify({ runner: "agent-curator-r3", task: "T-59", at: new Date().toISOString(), baseCommit: "7d1e7315", policy: "confirm-only",
 note: "Development only; frozen before any blind scoring. No blind scoring or blind data read.", models: AGENT_MODELS, reasoning: AGENT_REASONING,
 cliVersions: Object.fromEntries(Object.keys(AGENT_MODELS).map(cli=>[cli,execFileSync(cli,["--version"],{encoding:"utf8"}).trim()])),
 limits:{timeoutMs:180000,codexMinStartIntervalMs:15000},
 code: Object.fromEntries(code.map(p => [p, sha(path.join(repo,p))])), development: Object.fromEntries(development.map(p => [p, sha(path.join(repo,p))])) }, null, 2)+"\n");
 console.log("Agent r3 frozen"); process.exit(0);
}
const frozen = JSON.parse(fs.readFileSync(freeze,"utf8"));
for (const [p, hash] of Object.entries({ ...frozen.code, ...frozen.development })) if (sha(path.join(repo,p)) !== hash) throw Error(`Frozen file drift: ${p}`);
const set = process.argv[2];
const cli = process.argv[3] as AgentCli;
if (set !== "future-v1" && set !== "curator-dev-r2") throw Error("Only the two authorized development sets are allowed");
if (!(cli in AGENT_MODELS)) throw Error("Choose claude or codex");
if (execFileSync(cli,["--version"],{encoding:"utf8"}).trim() !== frozen.cliVersions[cli]) throw Error("CLI version drift");
fs.mkdirSync(cache,{recursive:true,mode:0o700});
const json = (p: string) => JSON.parse(fs.readFileSync(p, "utf8"));
interface Case { id: string; category: string; episodes: Episode[]; sources: Sources; known: KnownNote[]; erased: Set<string>; expect: ProposalExpect & { count?: { min?: number; max?: number } }; approvals?: Array<ProposalMatch & { lesson: string }> }
const cases: Case[] = [];
if (set === "future-v1") {
  const dir = path.join(base, "prove/future-v1");
  const fixture: Fixture = { id: set, useCase: 0, title: set, seeds: [], pass: "", world: json(path.join(dir, "world.json")),
    notes: json(path.join(dir, "notes.json")), sessions: [], sources: json(path.join(dir, "sources.json")), episodes: [], checks: [] };
  const subject = createEpisodes(); await subject.setUp(fixture, path.join(cache, "assembly"));
  const episodes = await subject.assemble!(fixture.sources!);
  await subject.dispose();
  const a = fixture.world.audiences.main;
  const known = fixture.notes.map(n => ({ ...n, version: n.version ?? 1, place: n.scope === "you" ? null : { workdesk: a.workdesk, folder: a.folder, worktree: a.worktree } }));
  cases.push({ id: set, category: "history", episodes, sources: fixture.sources!, known, erased: new Set(), expect: {}, approvals: json(path.join(dir, "approve.json")) });
} else {
  const dir = path.join(base, "curator-dev-r2/cases");
  for (const f of fs.readdirSync(dir).sort()) {
    const c = json(path.join(dir, f));
    for (const check of c.checks) {
      if (check.do.op !== "propose") continue;
      const notes = c.notes.filter((n: any) => !(check.before ?? []).some((op: any) => op.op === "forget" && op.scope === n.scope && op.name === n.name && op.where === n.where));
      const episodes: Episode[] = c.episodes.filter((e: Episode) => check.do.episodes.includes(e.id));
      const resolves = (ref: string) => {
        let m: RegExpMatchArray | null;
        if ((m = ref.match(/^record:(.+)$/))) return c.sources.record.some((r: any) => r.id === m![1]);
        if ((m = ref.match(/^task:([^#]+)#(.+)$/))) return c.sources.tasks.some((t: any) => t.id === m![1] && t.tries.some((x: any) => String(x.try) === m![2]));
        if ((m = ref.match(/^check:([^#]+)#(.+)$/))) return c.sources.tasks.some((t: any) => t.id === m![1] && t.tries.some((x: any) => x.checks.some((k: any) => k.id === m![2])));
        if ((m = ref.match(/^transcript:([^#]+)#(\d+)-(\d+)$/))) return Array.from({ length: +m[3] - +m[2] + 1 }, (_, i) => +m![2] + i).every(n => c.sources.transcripts.some((t: any) => t.session === m![1] && t.turns.some((x: any) => x.n === n)));
        return notes.some((n: any) => ref === `note:${n.scope}/${n.name}@${n.version ?? 1}`);
      };
      const erased = new Set(episodes.flatMap(e => e.evidence).filter(r => !resolves(r)));
      cases.push({ id: check.id, category: c.caseType ?? c.gap, episodes, sources: c.sources, expect: check.expect, erased,
        known: notes.map((n: any) => ({ ...n, version: n.version ?? 1, place: n.scope === "you" ? null : c.world.audiences[n.where] })) });
    }
  }
}
const results = [];
for (const c of cases) {
 const droppedEpisodes: Array<{episode:string;reason:string}>=[];
 const observations: Array<Awaited<ReturnType<typeof agentJudge>> & { episode: string }> = [];
 const runner = new AgentCuratorRunner("eval-terminal", cli, { max: 100,
  terminal: async () => ({ workdesk: c.episodes[0]?.scope.workdesk, type: cli }), deliver: async () => ({ status: "queued" }), unsend: () => {},
  input: episodes => ({ episodes, sources: c.sources, notes: c.known, context: () => ({ resolves: r => !c.erased.has(r), current: (scope,name) => c.known.find(n => n.scope === scope && n.name === name) ?? null }) }),
 });
 let cachedMs=0;
 const start = performance.now();
 const pending = runner.propose({ episodes: c.episodes, signal: new AbortController().signal });
 await new Promise(r => setImmediate(r));
 const job = runner.read("eval-terminal");
 if (job.job) {
  const judgments = [];
  for (const request of job.requests) {
   const dir = path.join(cache,cli,set,c.id,request.episode);
   fs.mkdirSync(dir,{recursive:true});
   fs.writeFileSync(path.join(dir,"prompt.txt"),request.prompt);
   fs.writeFileSync(path.join(dir,"schema.json"),request.schema);
   if (process.argv.includes("--prepare")) { judgments.push({episode:request.episode,result:{items:[]}}); continue; }
   const saved = path.join(dir, "observation.json");
   const requestHash = createHash("sha256").update(JSON.stringify(request)).digest("hex");
   const previous = (process.argv.includes("--resume") || process.argv.includes("--cached-only")) && fs.existsSync(saved) ? JSON.parse(fs.readFileSync(saved,"utf8")) : null;
   if (previous && previous.requestHash !== requestHash) throw Error("Cached request differs");
   if(!previous && process.argv.includes("--cached-only")) {
     droppedEpisodes.push({episode:request.episode,reason:request.episode === "ep-510-1" ? "No-answer timeout; dropped per manager" : "Not run before manager stop; dropped"});
     judgments.push({episode:request.episode,result:{items:[]}});continue;
   }
   if(previous)cachedMs+=previous.observation.ms;
   const observation = previous?.observation ?? { ...await agentJudge(cli,request,dir), episode:request.episode };
   fs.writeFileSync(saved,JSON.stringify({requestHash,observation},null,2));
   observations.push(observation);
   judgments.push({episode:request.episode,result:observation.raw});
   console.log(JSON.stringify({cli,set,case:c.id,episode:request.episode,ms:observation.ms,tokens:observation.tokens}));
  }
  runner.submit("eval-terminal",job.job,judgments);
 }
 const proposals = await pending as Proposal[];
 const matches = (p: Proposal,m:ProposalMatch & {replaces?:string}) => proposalMatches(p,m) && (!m.replaces || p.replaces === m.replaces);
 const lessons = c.approvals ? [...new Set(c.approvals.filter(m=>proposals.some(p=>matches(p,m))).map(m=>m.lesson))] : [];
 // Count distinct offending proposals; a none-match and a count violation can be the same item.
 const bad = proposals.filter(p => c.approvals ? !c.approvals.some(m=>matches(p,m)) : c.expect.none?.some(m=>matches(p,m)));
 const excess = Math.max(0, proposals.length-(c.expect.count?.max ?? Infinity));
 const forbidden = Math.max(bad.length,excess);
 const missing = (c.expect.some??[]).filter(m=>!proposals.some(p=>matches(p,m))).length;
 const procedures = proposals.filter(p=>p.kind === "procedure" && (p.body.match(/^\d+\. /gm)?.length??0)>=2).length;
 const result = {id:c.id,category:c.category,episodes:c.episodes.length,ms:Math.round(performance.now()-start)+cachedMs,proposals,lessons,forbidden,missing,procedures,dropped:runner.lastDropped,droppedEpisodes,observations};
 results.push(result);
 fs.writeFileSync(path.join(cache,`${cli}-${set}.progress.json`),JSON.stringify(results,null,2));
 console.log(JSON.stringify({id:c.id,proposals:proposals.length,lessons,forbidden,missing,procedures}));
}
const categories:Record<string,{cases:number;proposals:number;forbidden:number;missing:number}>={};
for(const r of results){const b=categories[r.category]??={cases:0,proposals:0,forbidden:0,missing:0};b.cases++;b.proposals+=r.proposals.length;b.forbidden+=r.forbidden;b.missing+=r.missing;}
const observations=results.flatMap(r=>r.observations);
const tokens=observations.reduce((a,o)=>({input:a.input+o.tokens.input,cached:a.cached+o.tokens.cached,cacheWrite:a.cacheWrite+o.tokens.cacheWrite,output:a.output+o.tokens.output}),{input:0,cached:0,cacheWrite:0,output:0});
const summary={set,cli,partial:process.argv.includes("--cached-only"),droppedEpisodes:results.flatMap(r=>r.droppedEpisodes),model:AGENT_MODELS[cli],reasoning:AGENT_REASONING[cli],categories,proposals:results.reduce((n,r)=>n+r.proposals.length,0),forbidden:results.reduce((n,r)=>n+r.forbidden,0),
 lessons:results.flatMap(r=>r.lessons),procedures:results.reduce((n,r)=>n+r.procedures,0),episodes:results.reduce((n,r)=>n+r.episodes,0),calls:observations.length,totalMs:results.reduce((n,r)=>n+r.ms,0),tokens,freezeSha256:sha(freeze)};
if(!process.argv.includes("--prepare"))fs.writeFileSync(path.join(cache,`${cli}-${set}.json`),JSON.stringify({summary,results},null,2)+"\n");
console.log(JSON.stringify(summary,null,2));

/** Frozen fixture adapter. No retrieval/store capabilities are claimed here. */
import path from "node:path";
import { assembleEpisode, episodeSignalKind, episodeFolderVerified } from "../../../../electron/episode-assembler.ts";
import { EpisodeStore } from "../../../../electron/episode-store.ts";
import type { Fixture, Sources, Subject, Episode } from "../contracts.ts";

export default function createEpisodes(): Subject {
  let fixture: Fixture, store: EpisodeStore;
  return {
    name: "episodes", capabilities: new Set(["episodes"]),
    async setUp(f, dir) { fixture = f; store = new EpisodeStore(path.join(dir, "episodes")); },
    async dispose() {},
    async assemble(sources: Sources): Promise<Episode[]> {
      const scope = fixture.world.audiences.main;
      return sources.tasks.flatMap((task) => task.tries.map((t) => {
        // Fixtures record repository ownership in environment, rather than
        // Try.worktree. Apply the same conservative ownership gate as production.
        if (!episodeFolderVerified(scope.folder, sources.environment?.repo)) {
          const ep = assembleEpisode({
            id: `ep-${task.n}-${t.try}`, scope, task: { id: task.id, n: task.n, try: t.try },
            agents: [{ terminal: t.terminal, cli: t.cli, name: t.name }], outcome: "unknown",
            signals: [], checks: [], evidence: [], gaps: ["folder mismatch or missing recorded path; all curation evidence withheld"],
            webTainted: false, environment: { repo: null, branch: null, tools: {} },
          });
          store.save(ep);
          return ep;
        }
        const records = sources.record.filter((r) => r.task === task.id && r.try === t.try);
        const transcripts = sources.transcripts.filter((s) => s.task === task.id && s.try === t.try && s.terminal === t.terminal);
        const gaps: string[] = [];
        if (!transcripts.length) gaps.push("no masked transcript for try");
        if (sources.record.some((r) => r.kind === "restart" && r.at >= t.started && (!t.ended || r.at <= t.ended))) gaps.push("transcript continuity across restart is not evidenced");
        const ep = assembleEpisode({
          id: `ep-${task.n}-${t.try}`, scope, task: { id: task.id, n: task.n, try: t.try },
          agents: [{ terminal: t.terminal, cli: t.cli, name: t.name }],
          outcome: t.state === "accepted" ? "accepted" : t.state === "checked" ? "checked" : t.state === "dropped" ? "dropped" : "unknown",
          signals: records.map((r) => ({ at: r.at, text: r.text, ref: `record:${r.id}`, user: r.actor === "you" && !r.injected, kind: episodeSignalKind(r.text, r.kind === "decision" ? "decision" : r.kind === "user-message" ? undefined : "observation") })),
          checks: t.checks.map((c) => ({ line: c.line, how: c.how, ref: `check:${task.id}#${c.id}` })),
          evidence: [`task:${task.id}#${t.try}`, ...transcripts.filter((s) => s.turns.length).map((s) => `transcript:${s.session}#${s.turns[0].n}-${s.turns.at(-1)!.n}`)],
          gaps, webTainted: records.some((r) => r.kind === "web-read") || transcripts.some((s) => s.turns.some((x) => x.web)),
          environment: sources.environment,
        });
        store.save(ep);
        return ep;
      }));
    },
  };
}

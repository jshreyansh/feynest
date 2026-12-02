/** Frozen fixture adapter. No retrieval/store capabilities are claimed here. */
import path from "node:path";
import { assembleEpisode } from "../../../../electron/episode-assembler.ts";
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
        const records = sources.record.filter((r) => r.task === task.id && r.try === t.try);
        const transcripts = sources.transcripts.filter((s) => s.task === task.id && s.try === t.try && s.terminal === t.terminal);
        const gaps: string[] = [];
        if (!transcripts.length) gaps.push("no masked transcript for try");
        if (sources.record.some((r) => r.kind === "restart" && r.at >= t.started && (!t.ended || r.at <= t.ended))) gaps.push("transcript continuity across restart is not evidenced");
        const ep = assembleEpisode({
          id: `ep-${task.n}-${t.try}`, scope, task: { id: task.id, n: task.n, try: t.try },
          agents: [{ terminal: t.terminal, cli: t.cli, name: t.name }],
          outcome: t.state === "accepted" ? "accepted" : t.state === "checked" ? "checked" : t.state === "dropped" ? "dropped" : "unknown",
          // Fixture messages predate CaptureIntent. This lexical bridge is
          // limited to the synthetic adapter; production uses capture intent.
          signals: records.map((r) => ({ at: r.at, text: r.text, ref: `record:${r.id}`, user: r.actor === "you" && !r.injected, kind: r.kind === "decision" || r.kind === "approval" ? "decision" : r.kind === "user-message" && /that's|that request|instead|wrong|don't|keep requests/i.test(r.text) ? "correction" : "evidence" })),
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

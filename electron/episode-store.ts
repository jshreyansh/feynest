import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Episode } from "../shared/episodes";
import { maskSecrets } from "../shared/secret-mask";

const segment = (s: string) => {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,180}$/.test(s)) throw new Error("Invalid episode path segment");
  return s;
};

/** Main-process local store. Atomic replacement allows late task reports to refresh gaps. */
export class EpisodeStore {
  constructor(private readonly root: string, private readonly allowed: (episode: Episode) => boolean = () => true) {}
  private dir(workdesk: string): string { return path.join(this.root, segment(workdesk)); }
  save(episode: Episode): void {
    if (!this.allowed(episode)) return;
    const dir = this.dir(episode.scope.workdesk);
    const file = path.join(dir, `${segment(episode.id)}.json`);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      // Mask individual strings, preserving JSON escapes and structure.
      const text = JSON.stringify(episode, (_key, value: unknown) => typeof value === "string" ? maskSecrets(value) : value, 2);
      const fd = fs.openSync(temp, "wx", 0o600);
      try { fs.writeFileSync(fd, `${text}\n`); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(temp, file);
    } finally { fs.rmSync(temp, { force: true }); }
  }
  list(workdesk: string): Episode[] {
    const dir = this.dir(workdesk);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter((n) => n.endsWith(".json")).sort().map((n) => {
      const ep = JSON.parse(fs.readFileSync(path.join(dir, n), "utf8")) as Episode;
      if (ep.scope.workdesk !== workdesk || `${segment(ep.id)}.json` !== n) throw new Error("Episode scope mismatch");
      return ep;
    }).filter(this.allowed);
  }
  purgeUnavailable(): void {
    if (!fs.existsSync(this.root)) return;
    for (const workdesk of fs.readdirSync(this.root)) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,180}$/.test(workdesk)) continue;
      const dir = this.dir(workdesk);
      if (!fs.lstatSync(dir).isDirectory()) continue;
      for (const name of fs.readdirSync(dir).filter(n => n.endsWith('.json'))) {
        const ep = JSON.parse(fs.readFileSync(path.join(dir,name),'utf8')) as Episode;
        if (ep.scope.workdesk !== workdesk || `${segment(ep.id)}.json` !== name) throw new Error('Episode scope mismatch');
        if (!this.allowed(ep)) this.remove(workdesk,ep.id);
      }
    }
  }
  remove(workdesk: string, id: string) { fs.rmSync(path.join(this.dir(workdesk), `${segment(id)}.json`), { force: true }); }
}

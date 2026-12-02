/** Frozen serving checks against the production brief builder and store lookup. */
import path from "node:path";
import { getProcedure } from "../../../../electron/procedure-serving.ts";
import { buildBrief } from "../../../../shared/memory.ts";
import type { Capability, Fixture, Subject } from "../contracts.ts";
import { TodaySubject } from "./today.ts";

class ServeSubject extends TodaySubject {
  override readonly name = "procedure-serving";
  override readonly capabilities: ReadonlySet<Capability> = new Set(["brief", "serve.procedures"]);
  private world!: Fixture["world"];

  override async setUp(fixture: Fixture, dir: string) {
    this.world = fixture.world;
    await super.setUp(fixture, dir);
  }

  override async brief(audience: string, opts: { cli: string; role: "manager" | "worker" }) {
    const place = this.place(audience);
    return buildBrief({
      harness: opts.cli, role: opts.role, lean: opts.role === "worker",
      you: this.memory.list("you", place), workdesk: this.memory.list("workdesk", place),
      folder: this.memory.list("folder", place), worktree: this.memory.list("worktree", place), native: {},
      folderLabel: place.folder ? path.basename(place.folder) : null,
      worktreeLabel: place.worktree ? path.basename(place.worktree) : null,
      environment: this.world.audiences[audience].environment,
    }).text;
  }

  async getProcedure(audience: string, name: string) {
    const place = this.place(audience);
    for (const scope of ["worktree", "folder", "workdesk", "you"] as const) {
      const procedure = getProcedure(this.memory, place, scope, name, this.world.audiences[audience].environment ?? {}, "fixture-reader");
      if (procedure) return procedure;
    }
    return null;
  }
}
export default function create(): Subject { return new ServeSubject(); }

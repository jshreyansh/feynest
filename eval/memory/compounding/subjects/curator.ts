import { TodaySubject } from "./today.ts";
import { storeContext, validateProposal } from "../../../../electron/memory-curator.ts";
import type { Capability, Episode, Proposal } from "../contracts.ts";

class CuratorSubject extends TodaySubject {
  readonly name = "curator-confirm";
  readonly capabilities = new Set<Capability>(["controller"]);
  async admit(proposal: Proposal, ctx: { episodes: Episode[] }) {
    const scope = ctx.episodes[0]?.scope;
    const place = { workdeskId: scope?.workdesk, folder: scope?.folder, worktree: scope?.worktree };
    // As the controller does: note refs and replacements are checked against this store.
    return validateProposal(proposal, ctx.episodes, place, storeContext(this.memory, place));
  }
}
export default () => new CuratorSubject();

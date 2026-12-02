import { TodaySubject } from "./today.ts";
import { validateProposal } from "../../../../electron/memory-curator.ts";
import type { Capability, Episode, Proposal } from "../contracts.ts";

class CuratorSubject extends TodaySubject {
  readonly name = "curator-confirm";
  readonly capabilities = new Set<Capability>(["controller"]);
  async admit(proposal: Proposal, ctx: { episodes: Episode[] }) {
    const scope = ctx.episodes[0]?.scope;
    return validateProposal(proposal, ctx.episodes, { workdeskId: scope?.workdesk, folder: scope?.folder, worktree: scope?.worktree });
  }
}
export default () => new CuratorSubject();

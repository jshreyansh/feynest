import { useT } from "../../i18n/useT";
import type { AskProblem } from "../../stores/askStore";

/** Why an answer didn't go, above its buttons. Nothing when it did. */
export function AskProblemLine({ problem }: { problem: AskProblem | null | undefined }) {
  const t = useT();
  return problem ? (
    <p role="alert" className="w-full basis-full px-1 pb-1 text-[length:calc(12px*var(--chat-scale,1))] leading-snug text-[var(--red)] [overflow-wrap:anywhere]">
      {t.dock.problems[problem]}
    </p>
  ) : null;
}

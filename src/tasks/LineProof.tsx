import { useT } from "../i18n/useT";
import type { Task } from "../types";
import { OUTDATED, type Proof } from "../../shared/task";
import { ProofThumb } from "./TaskFiles";

/** Why proof no longer stands, in the person's language. */
export const outdatedText = (t: ReturnType<typeof useT>, why: string): string => (why === OUTDATED.requirements ? t.tb.outdated.requirements : why === OUTDATED.gone ? t.tb.outdated.gone : t.tb.outdated.files);

/** The pictures, recordings and test runs behind a line, and that they no longer stand if so. */
export function ProofShown({ task, proof }: { task: Task; proof: Proof }) {
  const t = useT();
  const files = (proof.files ?? []).map((id) => task.files.find((f) => f.id === id)).filter((f) => f !== undefined);
  const at = proof.test ? new Date(proof.test.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
  return (
    <>
      {(files.length > 0 || proof.test) && (
        <span className="tc-tk-proof-shown">
          {files.map((f) => (
            <ProofThumb key={f.id} task={task} file={f} />
          ))}
          {proof.test && (
            <span className="tc-tk-proof-chip" data-passed={proof.test.passed} title={proof.test.command}>
              {proof.test.passed ? t.tb.testPassed(at) : t.tb.testFailed(at)}
            </span>
          )}
        </span>
      )}
      {proof.outdated && <span className="text-[var(--status-warn-ink)]">{outdatedText(t, proof.outdated)}</span>}
    </>
  );
}

/** What a line rests on: who vouches for it, and what shows it. One it couldn't check reads the same size. */
export function LineProof({ task, proof }: { task: Task; proof: Proof }) {
  const t = useT();
  return (
    <span className="tc-tk-proof" data-outdated={!!proof.outdated || undefined}>
      <span className="tc-tk-proof-words">
        <span className="tc-tk-src" data-src={proof.src}>
          {proof.src === "no" ? t.tb.couldntCheck : t.tb.sources[proof.src]}
        </span>{" "}
        {/* "Not checked" under "Couldn't check" would say it twice. */}
        {!(proof.src === "no" && proof.text === "Not checked") && <span className="text-[var(--text-metadata)]">{proof.text}</span>}
      </span>
      <ProofShown task={task} proof={proof} />
    </span>
  );
}

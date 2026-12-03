import type { MemoryChange } from "../../../../electron/memory-store.ts";
import type { Capability, StoreOp, StoreOpResult, StoreState, Subject } from "../contracts.ts";
import { TodaySubject } from "./today.ts";

class SimulatedCrash extends Error {}

function changed(result: MemoryChange): StoreOpResult {
  return result.ok
    ? { ok: true, status: result.status }
    : { ok: false, error: result.detail ?? result.reason, conflict: result.reason === "conflict" };
}

/** Runs the frozen store checks against the same versioned store as the app. */
class StoreV2Subject extends TodaySubject {
  override readonly name = "store-v2";
  override readonly capabilities: ReadonlySet<Capability> = new Set([
    ...superCapabilities,
    "notes.procedure", "notes.lifecycle", "store.history", "store.ledger", "store.cas", "store.journal",
  ]);
  private crashAfterWrite = false;

  protected override open() {
    this.crashAfterWrite = false;
    return super.open({
      afterJournalStep: (step) => {
        if (this.crashAfterWrite && step === 1) {
          this.crashAfterWrite = false;
          throw new SimulatedCrash("Interrupted after the first journal file write");
        }
      },
    });
  }

  override async store(op: StoreOp): Promise<StoreOpResult> {
    try {
      switch (op.op) {
        case "write":
          return this.write(op, op.draft.expectedVersion);
        case "admit":
          return changed(this.memory.admit(op.scope, this.place(op.where), op.name));
        case "reject":
          return changed(this.memory.reject(op.scope, this.place(op.where), op.name));
        case "forget":
          return changed(this.memory.erase(op.scope, this.place(op.where), op.name));
        case "crash-next":
          this.crashAfterWrite = true;
          return { ok: true };
        case "restart":
          return super.store(op);
      }
    } catch (error) {
      if (!(error instanceof SimulatedCrash)) throw error;
      return { ok: false, error: error.message };
    }
  }

  override async storeState(): Promise<StoreState> {
    // The frozen contract predates guessed replacements (T-55): it sees them as superseded, marked inferred.
    const ledger = this.memory.readLedger().map((e) =>
      e.type === "superseded_inferred" ? { ...e, type: "superseded" as const, detail: { ...e.detail, inferred: true } } : { ...e, type: e.type });
    return { ...await super.storeState(), ledger };
  }
}

const superCapabilities = new TodaySubject().capabilities;

export default function create(): Subject {
  return new StoreV2Subject();
}

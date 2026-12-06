import {
  checkInstructions,
  writeInstructions,
  type InstructionFileResult,
  type InstructionSection,
  type SectionStatus,
} from "../../shared/agent-instructions.ts";

const AXIOM_SECTION = `
## Axiom Orchestration Toolkit

Axiom is a Lead-driven orchestration toolkit. You (the Lead) make strategic
decisions at decision points; Axiom handles operational management.
\`result.json\` is the only completion evidence.

Why this design (vs. other coding-agent products):
- **SWF decider pattern, specialized for LLM deciders.** Axiom is the AWS SWF / Cadence / Temporal decider pattern. \`axiom watch\` is \`PollForDecisionTask\`; the Lead is the decider; \`lead_terminal_id\` enforces single-decider semantics.
- **Parallel-first, not bolted on.** \`dispatch\` + worktree + \`merge\` are first-class. Lead sequences nodes manually and passes context explicitly via \`--context-ref\`. Other products treat parallelism as open research; Axiom makes it the default.
- **Typed result contract.** Workers publish a schema-validated \`result.json\` (\`outcome: completed | stuck | error\`, optional \`stuck_reason: needs_clarification | needs_credentials | needs_context | blocked_technical\`). Other products return free-text final messages and require downstream parsing.
- **Lead intervention points.** \`axiom reset --feedback\` lets the Lead actually intervene at decision points instead of being block-and-join. A stale or wrong run is one \`reset\` away.

Core rules:
- Root cause first. Fix the implementation problem before changing tests.
- Do not hack tests, fixtures, or mocks to force a green result.
- Do not add silent fallbacks or swallowed errors.
- An assignment run is only complete when \`result.json\` exists and passes schema validation.

Workflow patterns:
1. Do the task directly when it is simple, local, or clearly faster without workflow overhead.
2. Use Axiom for ambiguous, risky, parallel, or multi-step work:
   \`\`\`
   axiom init --intent "<task>" --repo .
   axiom dispatch --workbench W --dispatch <id> --role <role> --intent "<desc>" --repo .
   axiom watch --workbench W --repo .
   # → DecisionPoint returned, decide next step
   axiom complete --workbench W --repo .
   \`\`\`
3. Use a direct isolated worker when only a separate worker is needed:
   \`axiom spawn --task "<specific task>" --repo . [--worktree .]\`

Agent launch rule:
- When dispatching Claude/Codex through Feynest CLI, start a fresh agent terminal with \`feyn terminal create --prompt "..."\`
- Do not use \`feyn terminal input\` for task dispatch; it is not a supported automation path

Workflow control:
- After dispatching, always call \`axiom watch\`. It returns at decision points.
1. Watch until decision point: \`axiom watch --workbench <workbenchId> --repo .\`
2. Inspect structured state: \`axiom status --workbench <workbenchId> --repo .\`
3. Reset a dispatch for rework: \`axiom reset --workbench W --dispatch N --feedback "..." --repo .\`
4. Approve a dispatch's output: \`axiom approve --workbench W --dispatch N --repo .\`
5. Merge parallel branches: \`axiom merge --workbench W --dispatches A,B --repo .\`
6. View event log: \`axiom ledger --workbench <workbenchId> --repo .\`
7. Clean up: \`axiom cleanup --workbench <workbenchId> --repo .\`

Telemetry polling:
1. Treat \`axiom watch\` as the main polling loop; do not infer progress from terminal prose alone.
2. Before deciding wait / retry / takeover, query:
   - \`feyn telemetry get --workbench <workbenchId> --repo .\`
   - \`feyn telemetry get --terminal <terminalId>\`
   - \`feyn telemetry events --terminal <terminalId> --limit 20\`
3. Trust \`derived_status\` and \`task_status\` as the primary decision signals.

\`result.json\` must contain (slim, schema_version \`axiom/result/v0.1\`):
- \`schema_version\`, \`workbench_id\`, \`assignment_id\`, \`run_id\` (passthrough IDs)
- \`outcome\` (completed/stuck/error — Axiom routes on this)
- \`report_file\` (path to a \`report.md\` written alongside \`result.json\`)

All human-readable content (summary, outputs, evidence, reflection) lives in
\`report.md\`. Axiom rejects any extra fields in \`result.json\`. Write \`report.md\`
first, then publish \`result.json\` atomically as the final artifact of the run.

When NOT to use: simple fixes, high-certainty tasks, or work that is faster to do directly in the current agent.
`;

/** Axiom's section of a project's AGENTS.md (see shared/agent-instructions.ts). */
export const AXIOM_INSTRUCTIONS: InstructionSection = {
  heading: "Axiom Orchestration Toolkit",
  formerHeadings: ["Axiom Sub-Agent Tool", "Hydra Orchestration Toolkit", "Hydra Sub-Agent Tool"],
  text: AXIOM_SECTION,
};

export type InitInstructionResult = InstructionFileResult;
export type AxiomInjectStatus = SectionStatus;

/** Read-only check: are Axiom instructions present, current and in the shared layout? */
export function checkAxiomInstructionsStatus(targetDir: string): AxiomInjectStatus {
  return checkInstructions(targetDir, [AXIOM_INSTRUCTIONS]).status;
}

export function syncAxiomInstructions(targetDir: string): InitInstructionResult[] {
  return writeInstructions(targetDir, [AXIOM_INSTRUCTIONS]);
}

export async function init(targetDir = process.cwd()): Promise<InitInstructionResult[]> {
  const results = syncAxiomInstructions(targetDir);
  for (const result of results) {
    console.log(formatInitLog(result));
  }
  return results;
}

function formatInitLog(result: InitInstructionResult): string {
  if (result.fileName === "AGENTS.md") {
    switch (result.status) {
      case "created":
        return "Created AGENTS.md with axiom instructions";
      case "appended":
        return "Appended axiom instructions to AGENTS.md";
      case "updated":
        return "Updated axiom instructions in AGENTS.md";
      case "unchanged":
        return "AGENTS.md already contains current axiom instructions";
    }
  }
  switch (result.status) {
    case "created":
      return "Created CLAUDE.md, importing AGENTS.md";
    case "appended":
      return "Added an AGENTS.md import to CLAUDE.md";
    case "updated":
      return "Moved axiom instructions out of CLAUDE.md, which now imports AGENTS.md";
    case "unchanged":
      return "CLAUDE.md already imports AGENTS.md";
  }
}

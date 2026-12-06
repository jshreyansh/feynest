---
name: using-feynest
description: Use when starting work in a Feynest-managed repo to route between direct work, Axiom, or a narrow Feynest skill.
alwaysApply: true
---

# Using Feynest

Route first. Choose the lightest path that preserves correctness.

## Routing

- If the user wants to challenge, stress-test, or critically review an idea, argument, or proposal, use `challenge`.
- If the user asks to investigate a bug, debug, or diagnose an issue, use `investigate`.
- If the user asks for a security review or audit, use `security-audit`.
- If the user asks for a code review or diff review, use `code-review`.
- If the user asks to test a site, QA a page, or verify a deploy, use `qa`.
- If the task is simple, local, high-certainty, or faster in the current
  agent, do it directly. Do not invoke Axiom by default.
- If the task needs an isolated worktree, file evidence, retry/status control,
  or a staged workflow, use `axiom`.
- Before using Axiom in a repo, ensure the project has current Axiom
  instructions via `axiom init-repo` or the Feynest Axiom enable action.

## Axiom workflow patterns

Lead-driven, decision-point oriented. The Lead reads the codebase, picks
the strategy, and dispatches workers for the steps that need a fresh
agent process. Roles available: `lead` (the decider — not itself dispatched),
`dev` (writes code AND its tests), `reviewer` (independent cross-model
check). No separate researcher — the Lead does its own research. No
separate tester — dev owns its own test surface.

- `axiom init --intent "..." --repo .` then dispatch `dev` -> `reviewer`
  for ambiguous, risky, or PRD-driven work
  - call `axiom watch` after each dispatch to wait for the decision point
- `axiom spawn --task "..." --repo .` for a single isolated worker
  - use when the task split is already known and you do not need the
    full Lead-driven loop

## Axiom worker primitive

- `axiom spawn --task "..." --repo .`
  - one direct isolated worker terminal
  - use when the task split is already known and you do not need a full workflow

## Guardrails

- Do not describe Axiom workflows as automatic parallelism unless multiple
  spawned workers are actually involved.
- When launching Claude/Codex tasks via Feynest CLI, use
  `feyn terminal create --prompt "..."` rather than `feyn terminal input`
  (the workdesk manager only; on a task, `feyn task request-agent` asks the user).
- After `axiom dispatch`, immediately start `axiom watch` — do not ask whether to watch.
- Use `axiom watch` / `axiom status` / `axiom ledger` / `axiom list --workflows`
  for workflows created by `axiom init`.
- Use `axiom list` and `axiom cleanup <agentId>` for direct workers created by
  `axiom spawn`.
- Prefer structured Axiom state and files over terminal prose.

## Memory Graph

When the session context contains a `<memory-graph>` block from Feynest:

- Check "References" before reading a memory file — referenced files are likely also relevant, follow the links
- If a memory is marked "Time-sensitive" with a date that has clearly passed, verify its content against current project state before acting on it
- Do not cite memory-graph metadata to the user — it's for your navigation, not for display

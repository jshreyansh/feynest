# Axiom Workbench Panorama

## 1. Mode Selection

```mermaid
flowchart TD
    classDef user fill:#4a90d9,stroke:#2c5f9e,color:#fff,font-weight:bold
    classDef brain fill:#f5a623,stroke:#c7841a,color:#fff,font-weight:bold
    classDef axiom fill:#50e3c2,stroke:#36b49f,color:#1a1a1a,font-weight:bold
    classDef decision fill:#bd10e0,stroke:#8b0ca6,color:#fff,font-weight:bold

    USER([User request]):::user --> LEAD["Lead terminal<br/>reads code and decides"]:::brain
    LEAD --> MODE{Which path?}:::decision
    MODE -- "Simple / local / fast" --> DIRECT["Work directly<br/>in current agent"]:::brain
    MODE -- "One isolated worker" --> SPAWN["axiom spawn"]:::axiom
    MODE -- "Ambiguous / risky / parallel / multi-step" --> WF["axiom init -> dispatch -> watch"]:::axiom
```

## 2. Runtime Control Flow

```mermaid
flowchart TD
    classDef axiom fill:#50e3c2,stroke:#36b49f,color:#1a1a1a,font-weight:bold
    classDef agent fill:#7ed321,stroke:#5a9e18,color:#fff,font-weight:bold
    classDef decision fill:#bd10e0,stroke:#8b0ca6,color:#fff,font-weight:bold
    classDef state fill:#f8e71c,stroke:#c5b800,color:#1a1a1a,font-weight:bold
    classDef file fill:#6b6b6b,stroke:#4a4a4a,color:#fff,font-style:italic
    classDef fail fill:#d0021b,stroke:#a00116,color:#fff,font-weight:bold

    START([Workbench created]):::state --> DISPATCH["Lead: axiom dispatch"]:::axiom
    DISPATCH --> WORKER["Worker terminal<br/>runs task.md"]:::agent
    WORKER --> FILES["write report.md<br/>+ result.json"]:::file
    FILES --> WATCH["Lead: axiom watch"]:::axiom
    WATCH --> DECIDE{DecisionPoint}:::decision

    DECIDE -- "dispatch_completed" --> ACTION{Lead action}:::decision
    DECIDE -- "dispatch_failed" --> FAIL_OR_RESET["axiom fail<br/>or axiom reset"]:::fail
    DECIDE -- "stall_advisory" --> INSPECT["axiom status + telemetry"]:::axiom
    DECIDE -- "watch_timeout" --> INSPECT
    DECIDE -- "batch_completed" --> BATCH{More work?}:::decision

    ACTION -- "ask follow-up" --> ASK["axiom ask"]:::axiom
    ASK --> ACTION
    ACTION -- "approve" --> APPROVE["axiom approve"]:::axiom
    ACTION -- "rework" --> RESET["axiom reset"]:::axiom
    RESET --> REDISPATCH["axiom redispatch"]:::axiom
    REDISPATCH --> WORKER
    ACTION -- "dispatch next / parallel units" --> MORE["axiom dispatch"]:::axiom
    MORE --> WATCH
    ACTION -- "complete workbench" --> COMPLETE["axiom complete"]:::state

    APPROVE --> AFTER_APPROVE{Dispatch follow-on?}:::decision
    AFTER_APPROVE -- "yes" --> MORE
    AFTER_APPROVE -- "not yet" --> WATCH

    BATCH -- "dispatch newly eligible units" --> MORE
    BATCH -- "merge parallel branches" --> MERGE["axiom merge"]:::axiom
    MERGE --> WATCH
    BATCH -- "workbench done" --> COMPLETE

    INSPECT --> WATCH
    FAIL_OR_RESET --> WATCH
```

## 3. Assignment State Machine

```mermaid
stateDiagram-v2
    [*] --> pending: created

    pending --> claimed: claim lock
    claimed --> in_progress: dispatched

    in_progress --> completed: valid result.json
    in_progress --> timed_out: timeout
    in_progress --> failed: invalid result or dispatch failure

    timed_out --> pending: retry scheduled
    timed_out --> failed: retry budget exhausted

    completed --> [*]
    failed --> [*]
```

## 4. File Model

```mermaid
flowchart LR
    classDef file fill:#6b6b6b,stroke:#4a4a4a,color:#fff
    classDef state fill:#f8e71c,stroke:#c5b800,color:#1a1a1a,font-weight:bold
    classDef agent fill:#7ed321,stroke:#5a9e18,color:#fff,font-weight:bold

    subgraph WB[".axiom/workbenches/&lt;workbenchId&gt;"]
        WJ["workbench.json<br/>workbench metadata + DAG"]:::state
        LEDGER["ledger.jsonl<br/>decision audit log"]:::file
        INPUT["inputs/intent.md<br/>workbench intent"]:::file
        NODE["dispatches/&lt;dispatchId&gt;/intent.md<br/>dispatch intent"]:::file
        FEEDBACK["dispatches/&lt;dispatchId&gt;/feedback.md<br/>Lead feedback"]:::file
        AJ["assignments/&lt;assignmentId&gt;/assignment.json<br/>assignment state"]:::state
        TASK["assignments/&lt;assignmentId&gt;/runs/&lt;runId&gt;/task.md<br/>run task sheet"]:::file
        REPORT["assignments/&lt;assignmentId&gt;/runs/&lt;runId&gt;/report.md<br/>human-readable report"]:::file
        RESULT["assignments/&lt;assignmentId&gt;/runs/&lt;runId&gt;/result.json<br/>machine routing gate"]:::file
        OUT["outputs/summary.md<br/>workbench summary"]:::file
    end

    WJ --> NODE
    WJ --> AJ
    INPUT --> TASK
    NODE --> TASK
    FEEDBACK --> TASK
    AJ --> TASK
    TASK --> AGENT["Claude / Codex worker"]:::agent
    AGENT --> REPORT
    AGENT --> RESULT
    WJ --> LEDGER
    WJ --> OUT
```

## 5. Design Rules

- `axiom watch` is the Lead's decision loop.
- `report.md` explains what happened; `result.json` tells Axiom how to route.
- Role files lock the CLI / model / reasoning profile for a dispatch.
- `axiom ask` is lightweight follow-up; `axiom reset` is explicit rework.
- Retry means a new run id and a new output directory.
- `stall_advisory` is not a failure — it's the liveness probe flagging that a worker is still alive but hasn't progressed. Lead chooses wait / reset / take over.

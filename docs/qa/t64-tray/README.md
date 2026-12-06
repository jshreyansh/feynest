# T-64 composer, task, question and job tray

## Evidence collected

All eight attachments are listed with original paths and recording metadata in [attachments.json](attachments.json). Recordings were inspected through full-duration sampled contact sheets in `/Users/openclaw/Library/Caches/feynest-manager/rec/` (including both sheets for recording 1 and detail crops for recordings 5–6); both original screenshots were viewed directly. This is visual inspection of sampled frames, not frame-by-frame video playback.

| Attachment | Visible failure |
| --- | --- |
| Dec 2, 10:59:06 PM recording (61.42 s) | Several task accordions compete for height; task parts truncate beside agent chips; approval and jobs compete with the composer. |
| Dec 3, 1:04:45 AM recording (10.39 s) | Long question/options scroll separately; the question and Submit alternately disappear at the composer edge. |
| Dec 3, 12:38:20 AM recording (14.18 s) | Tasks, stacked question previews and long options consume the same small tray; Next is intermittently obscured. |
| Dec 3, 12:41:02 AM recording (22.96 s) | Multiple expanded tasks and background shell/worker rows crowd each other; report text is reduced to a line. |
| Dec 3, 10:03:17 AM recording (7.16 s) | In a session pane, the question's top and option details disappear while scrolling; the input masks its footer. |
| Dec 3, 10:07:32 AM recording (4.11 s) | Answer receipts duplicate the review and both truncate long freeform answers; Send is below the composer. |
| Dec 2, 2:03:41 PM screenshot | Jobs and stacked previews leave only the question and first choice above the input. |
| Dec 2, 2:04:16 PM screenshot | Three receipts repeat the same answers in review; review labels/answers truncate and the last row/footer disappear. |

## Root causes and changes

Confirmed in source before editing:

- `tc-composer-sheets` had a `35vh`/320px ceiling, with an additional floating-manager cap of 25% of its height. Questions still owned a separate `34vh` scroller. Composer/card negative margins tucked action rows under the input.
- Questions rendered receipt chips, upcoming overlapping cards and a separate review, with single-line truncation on review labels and answers.
- Open task parts used `7px minmax(0,1fr) auto` columns with single-line text; long agent chips took the space needed by the actual part. Report/request text was also a single truncated line. Narrow job actions shared a row with the title.

The composer now measures its chat host and input with ResizeObserver, allows up to 58% of that host, and reserves 140px beyond the input for chat chrome/conversation. Its sheets end above the input and own vertical scrolling for tasks, question choices, approval words and job output. Resizing the host or growing the composer recomputes the limit.

Questions use one card with compact step navigation. Review displays each full question and answer once, wrapped over multiple lines; Change remains explicit and secrets remain masked. Freeform answers use textareas (Enter adds a line, Cmd/Ctrl+Enter sends). Expanded part names and request/report text wrap; in narrow chats agent details move below each part, and narrow job actions move below the title.

Screenshot review caught an additional problem: a wrapped sticky task header occupied too much of a short chat and covered the request/job being read. Headers now scroll with their tasks below 480px; the final fixture also covers the combined 320×430 case.

### T-35 comparison and attribution

Compared `/Users/openclaw/tacit`'s uncommitted changes before implementation. Ported its missing queued-agent `after` relation from `taskTrayModel.ts`, the queue chip/title rendering from `TaskTray.tsx`, the corresponding test, and only the new English/Chinese tray dictionary entry. Preserved rounded clipping with `overflow: clip` in the composer; unlike `hidden`, it does not add a competing scroll container. Main's ManagerMark/chat-history/task-page/navigation/backend changes remain untouched and unported by this bounded part.

## Verification

- `pnpm exec tsx --test tests/task-tray-model.test.ts tests/chat-stack.test.ts tests/job-bar-model.test.ts`: 32 passed.
- `pnpm typecheck`: passed, including English/Chinese dictionary types.
- `git diff --check`: passed.
- `node tests/tray-e2e/run.mjs`: passed on 4 Dec 2026. Six layouts: 430×760 dock, 900×760 full, 430×430 float, 320×760 narrow, 320×430 narrow float, 430×560 session; dark and light themes. No overlapping input, zero nested vertical content scrollers, wrapped complete answers, masked secrets, keyboard Tab to Send. Approval, question-send, job Stop and Tile callbacks each reached six times. No renderer errors. The isolated app and server closed on exit.
- Earlier final-rerun attempt on 3 Dec timed out waiting for the second question while a page navigation occurred. It closed through `finally`; no pass is claimed for that attempt. The 4 Dec rerun completed all assertions.

Geometry/callback results: [checks.json](evidence/checks.json). Screenshots inspected against the original symptoms include [dock question](evidence/dock-dark-question.png), [full review](evidence/full-dark-review.png), [narrow jobs](evidence/narrow-light-jobs.png), [session approval](evidence/session-light-approval.png), [short narrow review](evidence/narrow-float-light-review.png) and [short narrow approval](evidence/narrow-float-light-approval.png). Long content still requires normal scrolling inside the shared tray; the screenshots deliberately include top/bottom scroll positions. Actions sit above the composer when scrolled into view.

The fixture uses production ComposerBox, TaskTray, JobBar, TaskAsks and QuestionForm components/CSS, with local in-memory task/transcript state and bridge callbacks captured by the fixture. It does not launch the full app or contact real agents, and is not evidence of backend delivery. Runtime files stay under ignored `.feynest/tray-e2e/`; screenshots and geometry/callback checks go to `evidence/`.

Memory integration, browser Cmd+A and final full-app assembly belong to the other T-64 parts. This part does not verify those or authorize a release. The full application/backend delivery and the full bounded suite were not run by this worker. The installed app, user's dev app on 9339, main checkout and frozen evaluation data were left alone. No push or publication.

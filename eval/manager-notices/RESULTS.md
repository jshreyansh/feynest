# T-41 end to end: results

Run 4 Dec 2026 from `compounding-memory` (b15bd2e6 plus this script):

```
env -u FEYNEST_PORT_FILE -u FEYNEST_SOCKET -u FEYNEST_TERMINAL_ID -u FEYNEST_TERMINAL_TOKEN \
  -u CLAUDECODE node eval/manager-notices/e2e.mjs
```

Everything was under
`~/Library/Caches/feynest-cm-e2e/manager-notices/run-2026-12-04T09-21-01-946Z/`:
its own HOME (`.feynest-dev`), user data, git repository, vite port and CDP
port. The script never touched the dev app on 9339, `/Applications/Feynest.app`
or the main checkout. It is the only heavy process it runs.

## What ran

- **Real:** the Electron app from this checkout and its main process, plus:
  - in the renderer, the manager role and wires;
  - `TaskStore`, `TaskRunner` and `ManagerNotices`, with
    `manager-notices.json` in the isolated `.feynest-dev`;
  - `ApiServer` and its HTTP task routes;
  - `ChatEngine` and the Claude stream-json driver.
- **The two terminals:** both are Claude terminals saved as chats, with no PTY.
  The first holds the workdesk manager role.
- **The worker's actions:** `tasks/…/hand-over`, `tasks/…/finish` and
  `send-to-connected` go over HTTP as each terminal, with the
  `X-Feynest-Terminal` credential Feynest gave that terminal at launch. These are
  the same routes the MCP bridge's tools call.
- **Stubbed:** only the `claude` binary. `fake-claude.mjs` is placed at
  `<HOME>/.local/bin/claude`, where Claude Code installs, first on PATH. It
  answers `--version` and the stream-json protocol, and logs every user
  message it receives. An isolated HOME can't sign Claude in, and a paid
  model isn't needed to exercise delivery.

## Results: 5/5 pass

| Check | Result |
|---|---|
| The manager runs as a chat with no PTY | PASS: `ptyId` is null for both terminals; both chats are running |
| (3) Worker `send_to_connected` reaches the chat manager | PASS: `{"ok":true,"delivered":[{…,"ok":true}]}`, no "isn't running"; the manager's chat received the message once |
| (1) Exactly one `[Feynest]` line, which runs as a turn | PASS: it arrived 4.0 s after the finish, which is the coalescing window. Text: `[Feynest] A task you handed out: T-1 “E2E: write the release note” is Done: Claude 2 finished it. get_task T-1 for the report.` The chat was idle (not queued). The snapshot has 1 `user_message`, followed by a `turn_ended` |
| (2) A second identical change gives no duplicate | PASS: a second finish was refused (409). A report on the Done task was accepted and saved. After 12 s there was still 1 notice. The outbox has 1 sent key, `…/e2e-write-the-release-note-9ecf\|done\|2026-12-04T09:21:30.658Z`, and nothing pending |
| (4) A notice pending at quit is delivered once after a restart | PASS: the manager's chat was stopped and T-2 was handed out and finished, so the outbox held T-2's `done` notice. After a restart it reached the new chat process once (fake pid 71753 = that chat). The app log has `[manager-notices] told Claude 1 …\|done\|…`. T-1 was still told only once, and nothing is pending |

Everything the manager's chat received:

```
09:21:30  [From Claude 2 (terminal …-2), over a wire on the canvas] E2E: hello from the worker along the wire
09:21:34  [Feynest] A task you handed out: T-1 “E2E: write the release note” is Done: Claude 2 finished it. …
09:22:04  [Feynest] A task you handed out: T-2 “E2E: update the changelog” is Done: Claude 2 finished it. …   (after restart)
```

## Not covered here

- **A real Claude model in the chat.** The question is whether Claude Code
  `-p` runs a message sent mid-turn as its own next turn. The fake does that
  by design.
- **Queued while busy.** The notice in (1) arrived while the manager was
  idle. Queued-while-busy is covered by `tests/api-server-chat-delivery.test.ts`.
- **Other kinds of notice.** Here, "finished for the user to check", "asked
  the user" and "stuck" are tested only in unit tests
  (`tests/manager-notices.test.ts`). This run exercised `done` on the same
  path.

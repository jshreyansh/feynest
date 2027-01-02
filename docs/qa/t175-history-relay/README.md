# T-175: desktop history and relay handoff

Parts 1 and 2. Mobile UI integration and independent clean-environment QA are separate parts; `mobile/app/` is untouched.

Desktop counts valid, scoped session entries before slicing. It excludes sessions already represented as live rows or hidden by the user. The single workdesk-wide Show more control sits after the folder list; each click reloads the loaded prefix plus 100 rows, avoiding offset drift when files change. Refreshes retain the loaded depth. Internal `.worktrees` history remains grouped under its parent even after the worktree disappears. Claude path encoding, Kimi working-directory mapping, and OpenCode's former 500-row cutoff are covered.

## Phone protocol

Check for `history_pagination` in hello.features. All commands/events below use the existing sealed relay. Requests are scoped to registered workdesks and resolve opaque keys on the Mac; phones never supply filesystem paths.

| Command | Response |
| --- | --- |
| `list_past_sessions {workdeskId, offset?:0, limit?:40}` | `past_sessions {workdeskId, entries:MobilePastSession[], offset, total, hasMore}` |
| `open_past_session {workdeskId, sessionKey, before?, limit?:40}` | `past_session {workdeskId, sessionKey, messages, nextBefore, hasMore}` |
| `continue_past_session {workdeskId, sessionKey}` | `agent_spawned {workdeskId, thread}` plus workdesk refresh |
| `load_older_messages {terminalId, before, limit?:40}` | `older_messages {terminalId, messages, nextBefore, hasMore}` |

List pages are capped at 100 entries. Message pages are capped at 100 messages and byte-budgeted. `before` is an exclusive, zero-based message index, **not** a message ID. Initial `open_chat` sends a `thread` with `nextBefore` and `hasMore`; use `nextBefore` on each subsequent load. Prepend older messages; stop when `hasMore` is false. An oversized page advances only over messages actually delivered, so trimming never skips history.

`MobilePastSession` includes sessionKey, sessionId, agent, title, folderId, folderName, startedAt, lastActivityAt, canContinue. Kimi and removed worktrees are readable; continuing Kimi is unsupported, and removed worktrees have canContinue=false. Continuing while the desktop window is closed returns an actionable refusal. Existing live sessions are excluded from past lists; stashed sessions remain reachable. Continue uses the bound sign-in account and creates new terminals without sticky Full access.

Listing, reading, and loading older messages require `view`; continuing requires `drive`. Existing pairing and Face ID rules remain in force.

Disk-backed Claude/Codex/OpenCode histories are read transiently instead of installing an unbounded live cache. Their disk prefix is joined to the current live turn so provider flush timing cannot replace an unflushed prompt. Providers without a readable disk history (ACP-only history) retain their existing live transcript fallback.

## Verification

Run renderer and Electron typechecks, then:

```sh
node --import tsx --test --test-concurrency=2 \
  tests/session-index-pagination.test.ts tests/past-sessions-pagination.test.ts \
  tests/chat-list-model.test.ts tests/history-section-model.test.ts \
  tests/opencode-session.test.ts tests/mobile-bridge.test.ts \
  tests/mobile-thread.test.ts tests/chat-engine.test.ts \
  tests/session-history-events.test.ts tests/mobile-relay.test.ts \
  tests/mobile-relay-client.test.ts tests/host-grants.test.ts \
  tests/featherweight-t2b-windowless-mobile.test.ts
```

Fixtures exercise unrelated/empty/corrupt files, symlink aliases, removed worktrees, Kimi mapping, history behind 510 newer unrelated OpenCode sessions, stale requests, double clicks, changing indexes, loaded-depth preservation, 301-message backward traversal, byte-budget cursor correctness, duplicate saved folder paths, workdesk scope, grant enforcement, and disk history beyond live-memory eviction.

These are automated checks using existing installed dependencies. The mobile UI, a live paired-device session, the full clean-environment suite, and merge to main remain for Parts 3 and 4.

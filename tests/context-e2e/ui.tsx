import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { UsageMeter } from "../../src/toolbar/chat/LongRunning";
import { EMPTY_TRANSCRIPT, reduceChat } from "../../shared/chat-transcript";
import "../../src/index.css";
const terminalId = new URLSearchParams(location.search).get("chat") ?? "qa";
function Fixture() {
  const [state, setState] = useState(EMPTY_TRANSCRIPT);
  useEffect(() => {
    const off = window.feynest.chat.onEvent(({ event }) => setState((t) => reduceChat(t, event)));
    void window.feynest.chat.start({ terminalId, agent: "claude", cwd: "/private/tmp", sessionId: null }).then(async () => {
      const snapshot = await window.feynest.chat.snapshot(terminalId);
      setState(snapshot.events.reduce(reduceChat, EMPTY_TRANSCRIPT));
    });
    return off;
  }, []);
  return <main style={{ padding: 24, maxWidth: 750, margin: "auto" }}>
    <h1>Context reduction</h1>
    <div style={{ position: "fixed", bottom: 24, left: 24, right: 24, display: "flex", justifyContent: "flex-end" }}><UsageMeter transcript={state} agent="claude" terminalId={terminalId} /></div>
    <button onClick={() => void window.feynest.chat.send(terminalId, "fixture task")}>Run fixture task</button>
    <output data-testid="context">{state.contextStale ? "unknown" : state.context?.used ?? "unknown"}</output>
    <output data-testid="compaction">{state.compaction?.status ?? "none"}</output>
  </main>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);

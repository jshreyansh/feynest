import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import type { RemoteHost } from "../../shared/host-protocol";
import type { MobileThread, MobileThreadMessage } from "../../shared/mobile-protocol";
import { toolVerb } from "../components/transcriptModel";
import { Button, EmptyState, TextArea } from "../components/ui/parts";
import { useT } from "../i18n/useT";
import { openWebLink, webLinkAt } from "../toolbar/chat/chatLinks";
import { markdownClassName, renderChatMarkdown } from "../utils/markdownClass";
import { asksIn, canThere, type RemoteChat } from "./remoteModel";
import { RemoteAsks } from "./RemoteAsks";
import { useRemoteStore } from "./remoteStore";

/** Web links open as anywhere else; a path or a jump link means something only on its own host, so it goes nowhere here. */
function onLink(e: MouseEvent) {
  if (!(e.target as Element).closest("a[href]")) return;
  e.preventDefault();
  const url = webLinkAt(e.target);
  if (url) openWebLink(url);
}

export function RemoteMarkdown({ text }: { text: string }) {
  const html = useMemo(() => renderChatMarkdown(text), [text]);
  // Sanitized by renderChatMarkdown.
  return <div className={`${markdownClassName} tc-chat-md`} style={{ fontSize: "var(--text-md)", lineHeight: 1.65 }} onClick={onLink} dangerouslySetInnerHTML={{ __html: html }} />;
}

export function RemoteThread({ host, thread, chat }: { host: RemoteHost; thread: MobileThread | null; chat: RemoteChat }) {
  const t = useT();
  const workdesk = host.workdesks.find((w) => w.workdeskId === chat.ref.workdeskId);
  const asks = workdesk ? asksIn(host, workdesk, chat.ref.entityId) : [];
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const may = canThere(host, "drive");
  const scroller = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useEffect(() => {
    const el = scroller.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [chat.messages, asks.length]);

  const send = async () => {
    const text = draft.trim();
    if (!text || !may || sending) return;
    setSending(true);
    const ok = await useRemoteStore.getState().act({ type: "send", terminalId: chat.ref.entityId, text, via: "typed" });
    setSending(false);
    // What didn't go stays to send again.
    if (ok) setDraft((d) => (d.trim() === text ? "" : d));
  };

  if (thread && !thread.chat) {
    return (
      <EmptyState
        className="flex-1"
        description={t.rh.terminalAgent(host.name)}
        action={
          thread.canChat ? (
            <Button size="sm" disabled={!may} onClick={() => void useRemoteStore.getState().act({ type: "start_chat", terminalId: thread.terminalId }).then((ok) => ok && useRemoteStore.getState().refresh())}>
              {t.rh.openInChat}
            </Button>
          ) : undefined
        }
      />
    );
  }
  return (
    <>
      <div
        ref={scroller}
        className="min-h-0 flex-1 overflow-y-auto px-5 py-4"
        onScroll={(e) => {
          const el = e.currentTarget;
          atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        }}
      >
        {chat.messages.length === 0 && <EmptyState>{chat.loaded ? t.rh.noMessages : host.state === "online" ? t.rh.loading : ""}</EmptyState>}
        <div className="mx-auto flex max-w-[720px] flex-col gap-4">
          {chat.messages.map((m) => (
            <Message key={m.id} message={m} />
          ))}
          {chat.running && <span className="tc-meta" role="status">{t.rh.working}</span>}
        </div>
      </div>
      <RemoteAsks host={host} asks={asks} />
      <div className="flex shrink-0 items-end gap-2 border-t border-[var(--divider)] px-4 py-3">
        <TextArea
          rows={2}
          className="min-w-0 flex-1"
          value={draft}
          disabled={!may}
          maxLength={20_000}
          placeholder={t.rh.message(thread?.name ?? host.name)}
          aria-label={t.rh.message(thread?.name ?? host.name)}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") return;
            e.stopPropagation();
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
        />
        {chat.running && (
          <Button size="sm" disabled={!may} onClick={() => void useRemoteStore.getState().act({ type: "interrupt", terminalId: chat.ref.entityId })}>
            {t.rh.stop}
          </Button>
        )}
        <Button size="sm" tone="primary" disabled={!may || sending || !draft.trim()} onClick={() => void send()}>
          {t.rh.send}
        </Button>
      </div>
    </>
  );
}

const Message = memo(function Message({ message }: { message: MobileThreadMessage }) {
  const t = useT();
  if (message.role === "note") {
    const text = message.kind === "compacted" ? t.rh.compacted : message.kind === "briefing" ? null : message.text;
    return text ? <p className="tc-meta text-center">{text}</p> : null;
  }
  if (message.role === "user") {
    if (message.answersAsk) return null;
    return (
      <div
        className="max-w-[86%] self-end whitespace-pre-wrap break-words border border-[var(--divider)] bg-[var(--surface-hover)] px-3.5 py-2.5 text-[var(--text-primary)]"
        style={{ fontSize: "var(--text-md)", borderRadius: "16px 16px 6px 16px", cornerShape: "squircle", lineHeight: 1.65 } as CSSProperties}
      >
        {message.text}
      </div>
    );
  }
  // Steps in a row are one line: what they were, not each one's output.
  const blocks: ({ key: string; text: string } | { key: string; steps: string[]; failed: boolean })[] = [];
  for (const part of message.parts) {
    if (part.type === "text") {
      if (part.text.trim()) blocks.push({ key: part.key, text: part.text });
    } else if (part.type === "tool") {
      const last = blocks[blocks.length - 1];
      const step = toolVerb(part.name);
      if (last && "steps" in last) {
        last.steps.push(step);
        last.failed ||= part.status === "error";
      } else blocks.push({ key: part.key, steps: [step], failed: part.status === "error" });
    }
  }
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {blocks.map((b) =>
        "text" in b ? (
          <RemoteMarkdown key={b.key} text={b.text} />
        ) : (
          <span key={b.key} className={`tc-meta truncate ${b.failed ? "text-[var(--status-err-ink)]" : ""}`} title={b.steps.join(", ")}>
            {t.rh.step(b.steps[0], b.steps.length)}
          </span>
        ),
      )}
      {message.outcome === "interrupted" && <span className="tc-meta">{t.rh.stopped}</span>}
      {message.outcome === "error" && <span className="text-[length:var(--text-sm)] text-[var(--status-err-ink)]">{message.error || t.rh.failed}</span>}
    </div>
  );
});

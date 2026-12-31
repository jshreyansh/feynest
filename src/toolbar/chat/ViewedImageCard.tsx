import { createContext, useContext, useEffect, useState } from "react";
import { useT } from "../../i18n/useT";
import type { ViewedImage } from "../../../shared/viewed-image";
import { quickLookViewedImage, viewedImage, viewedImageUrl } from "../../actions/managerChatMode";
import { useNotificationStore } from "../../stores/notificationStore";
import { AttachmentViewer } from "./Attachments";

/**
 * A picture an agent looked at (T-80): Codex's ViewImage, a Read of a .png,
 * shown as the picture rather than its path, as other agent apps do. Cards
 * are inline, so several views in a row sit side by side. Clicking one opens
 * it larger; a picture that's gone says so, with its path. The file comes
 * from main by the tool call's id, never by a path the page names.
 */

/** The chat a thread belongs to: what main looks the tool call up in. Null in a read-only past session. */
export const ChatIdContext = createContext<string | null>(null);

export function useChatId(): string | null {
  return useContext(ChatIdContext);
}

function baseName(file: string): string {
  return file.split(/[\\/]/).filter(Boolean).pop() ?? file;
}

function MissingTile({ path }: { path: string }) {
  const t = useT();
  return (
    <div
      className="flex w-[260px] max-w-full items-start gap-2 tc-sq-card border border-dashed border-[var(--border)] px-2.5 py-2"
      title={`${path}\n${t.chat_viewed_image_missing_hint}`}
      data-viewed-image="missing"
    >
      <svg className="mt-0.5 shrink-0 text-[var(--text-muted)]" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
        <path d="M2.5 11l3.2-3.2 2.3 2.3M9.5 8.5l1.5-1.5 2.5 2.5" />
        <path d="M2 2l12 12" />
      </svg>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-[12px] text-[var(--text-secondary)]">{t.chat_viewed_image_missing}</span>
        <span className="tc-mono line-clamp-2 break-all text-[11px] text-[var(--text-muted)]">{path}</span>
      </span>
    </div>
  );
}

/**
 * `fallback` is the plain tool row, for a call main no longer holds (the
 * chat's oldest events are let go): its path still shows, without claiming
 * the file is gone.
 */
export function ViewedImageCard({
  toolCallId,
  path,
  running,
  fallback,
  thumbUrl,
}: {
  toolCallId: string;
  path: string;
  running: boolean;
  fallback: React.ReactNode;
  thumbUrl?: string;
}) {
  const t = useT();
  const chatId = useChatId();
  const [info, setInfo] = useState<ViewedImage | null | undefined>(undefined);
  const [broken, setBroken] = useState(false);
  const [viewing, setViewing] = useState(false);
  useEffect(() => {
    if (!chatId) {
      setInfo(null);
      return;
    }
    let cancelled = false;
    setBroken(false);
    viewedImage(chatId, toolCallId)
      .then((found) => !cancelled && setInfo(found))
      .catch(() => !cancelled && setInfo(null));
    return () => {
      cancelled = true;
    };
    // Asked again once the call ends: the file may only be there then.
  }, [chatId, toolCallId, path, running]);

  if (info === null) return <>{fallback}</>;
  const name = baseName(path);
  const missing = info !== undefined && (!info || info.status === "missing" || broken);
  let body: React.ReactNode;
  if (info === undefined) {
    body = <div className="h-[96px] w-[128px] tc-sq-card border border-[var(--border)] bg-[color-mix(in_srgb,var(--text-muted)_8%,transparent)]" aria-hidden="true" />;
  } else if (missing || !info || info.status !== "ok") {
    body = <MissingTile path={path} />;
  } else {
    const id = info.id;
    const fullUrl = viewedImageUrl(id);
    const infoThumbUrl = "thumbUrl" in info && typeof (info as { thumbUrl?: unknown }).thumbUrl === "string" ? (info as { thumbUrl: string }).thumbUrl : undefined;
    const inlineUrl = thumbUrl ?? infoThumbUrl ?? fullUrl;
    const source = { url: fullUrl, quickLook: () => quickLookViewedImage(id) };
    body = (
      <>
        <button
          type="button"
          className="group block overflow-hidden tc-sq-card border border-[var(--border)] bg-[color-mix(in_srgb,var(--text-muted)_8%,transparent)] hover:border-[var(--text-muted)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--cyan)]"
          onClick={() => (info.drawable ? setViewing(true) : void source.quickLook().catch(notifyError))}
          title={path}
          aria-label={t.chat_viewed_image_open(name)}
          data-viewed-image="ok"
        >
          {info.drawable ? (
            <img
              src={inlineUrl}
              alt={name}
              loading="lazy"
              decoding="async"
              className="block h-[96px] w-auto min-w-[24px] max-w-[280px] object-contain"
              onError={() => setBroken(true)}
              draggable={false}
            />
          ) : (
            <span className="flex h-[96px] w-[128px] items-center justify-center tc-mono text-[11px] text-[var(--text-muted)]">{/\.([A-Za-z0-9]+)$/.exec(name)?.[1]?.toUpperCase() ?? ""}</span>
          )}
        </button>
        {viewing && <AttachmentViewer source={source} name={path} kind="image" onClose={() => setViewing(false)} />}
      </>
    );
  }
  // items-start: the frame is the picture's own width, not stretched to a longer file name's.
  return (
    <div className="mb-1.5 mr-3 mt-0.5 inline-flex w-fit max-w-full flex-col items-start gap-1 self-start align-top">
      {body}
      {!missing && <span className="tc-mono flex max-w-[220px] items-center gap-1.5 truncate text-[11px] text-[var(--text-muted)]" title={path}>
        {running && <span className="tc-live-pip inline-block h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: "var(--cyan)" }} aria-hidden="true" />}
        <span className="truncate">{name}</span>
      </span>}
    </div>
  );
}

const notifyError = (error: unknown) => useNotificationStore.getState().notify("warn", error instanceof Error ? error.message : String(error));

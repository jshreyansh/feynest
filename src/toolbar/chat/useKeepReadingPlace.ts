import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useSubagentInspector } from "./subagentInspectorStore";

/** Narrower than this, the inspector is a sheet over the end of the thread rather than a column beside it. */
export const SPLIT_MIN_WIDTH = 760;

interface Place {
  /** The first message in sight and where its top was, or null when the thread was at its end. */
  message: { el: Element; top: number } | null;
}

function placeOf(viewport: HTMLElement): Place {
  if (viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 24) return { message: null };
  const { top } = viewport.getBoundingClientRect();
  for (const el of viewport.querySelectorAll("[data-msg-id]")) {
    const box = el.getBoundingClientRect();
    if (box.bottom > top + 1) return { message: { el, top: box.top } };
  }
  return { message: null };
}

function putBack(viewport: HTMLElement, place: Place): void {
  if (!place.message) viewport.scrollTop = viewport.scrollHeight;
  else if (place.message.el.isConnected) viewport.scrollTop += place.message.el.getBoundingClientRect().top - place.message.top;
}

/**
 * The inspector beside a thread makes it narrower, and its lines wrap anew.
 * What you were reading stays where it was. Returns whether the inspector is
 * a sheet here.
 */
export function useKeepReadingPlace(split: RefObject<HTMLElement | null>, viewport: RefObject<HTMLElement | null>, chat: string, open: boolean): boolean {
  const [sheet, setSheet] = useState(true);
  const place = useRef<Place | null>(null);
  useLayoutEffect(() => {
    const el = split.current;
    if (!el) return;
    const measure = () => setSheet(el.clientWidth < SPLIT_MIN_WIDTH);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [split]);
  // The store tells its listeners before React draws, so this still sees the thread as it was.
  useEffect(
    () =>
      useSubagentInspector.subscribe((now, was) => {
        if (chat in now.chats !== chat in was.chats && viewport.current) place.current = placeOf(viewport.current);
      }),
    [chat, viewport],
  );
  useLayoutEffect(() => {
    const was = place.current;
    const el = viewport.current;
    place.current = null;
    if (!was || !el) return;
    putBack(el, was);
    // Messages out of sight are measured a frame later.
    const frame = requestAnimationFrame(() => putBack(el, was));
    return () => cancelAnimationFrame(frame);
  }, [open, viewport]);
  return sheet;
}

import { useEffect, useRef, useState, type FocusEvent, type RefObject } from "react";

/** Only keyboard focus retains a transient rail after the pointer leaves. */
export function useNavigationPreview(nav: RefObject<HTMLElement | null>) {
  const [hovered, setHovered] = useState(false);
  const [keyboardFocused, setKeyboardFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const modality = useRef<"keyboard" | "pointer" | null>(null);
  useEffect(() => {
    const pointer = () => {
      modality.current = "pointer";
      // A click on an already focused tab does not emit another focus event.
      setKeyboardFocused(false);
    };
    const keyboard = () => {
      modality.current = "keyboard";
      if (nav.current?.contains(document.activeElement)) {
        setKeyboardFocused(true);
        setDismissed(false);
      }
    };
    document.addEventListener("pointerdown", pointer, true);
    document.addEventListener("keydown", keyboard, true);
    return () => {
      document.removeEventListener("pointerdown", pointer, true);
      document.removeEventListener("keydown", keyboard, true);
    };
  }, [nav]);
  return {
    visible: !dismissed && (hovered || keyboardFocused),
    dismiss: () => setDismissed(true),
    reset: () => { setHovered(false); setKeyboardFocused(false); setDismissed(true); },
    events: {
      onMouseEnter: () => { setHovered(true); setDismissed(false); },
      onMouseLeave: () => setHovered(false),
      onFocus: (event: FocusEvent<HTMLElement>) => {
        const keyboard = modality.current === "keyboard" || (modality.current === null && event.target.matches(":focus-visible"));
        setKeyboardFocused(keyboard);
        setDismissed(false);
      },
      onBlur: (event: FocusEvent<HTMLElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setKeyboardFocused(false);
          setDismissed(false);
        }
      },
    },
  };
}

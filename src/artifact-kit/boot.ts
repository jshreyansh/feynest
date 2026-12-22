/**
 * Feynest Artifact Craft Kit v1 - boot.js
 * Served offline at `/__feynest/kit/v1/boot.js` under the artifact's own origin.
 *
 * Responsibilities:
 *  1. Sync `?theme=dark|light` to `document.documentElement.dataset.theme` and `color-scheme`.
 *  2. Buffer uncaught runtime errors, unhandled rejections, and `console.error` calls for `check_artifact`.
 *  3. Expose a clean state discovery and activation protocol (`#fx-states`, `[data-fx-state]`, `#state=<id>`).
 *  4. Mark `document.documentElement.dataset.ready = "1"` once DOM, fonts, and images settle.
 */

export interface FeynestBootError {
  kind: "error" | "unhandledrejection" | "console.error";
  message: string;
  source?: string;
  line?: number;
}

export interface FeynestStateEntry {
  id: string;
  label?: string;
  activate?: () => void;
}

declare global {
  interface Window {
    __feynestBootVersion?: string;
    __feynestErrors?: FeynestBootError[];
    __feynestStates?: Array<string | FeynestStateEntry>;
    __feynestSetTheme?: (theme: "dark" | "light") => void;
    __feynestListStates?: () => string[];
    __feynestGoState?: (id: string) => boolean;
  }
}

(function initFeynestBoot() {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (window.__feynestBootVersion) return;
  window.__feynestBootVersion = "1";

  const MAX_ERRORS = 50;
  const errors: FeynestBootError[] = Array.isArray(window.__feynestErrors) ? window.__feynestErrors : [];
  window.__feynestErrors = errors;

  const pushError = (entry: FeynestBootError) => {
    if (errors.length < MAX_ERRORS) errors.push(entry);
  };

  window.addEventListener("error", (event) => {
    pushError({
      kind: "error",
      message: event.message || (event.error instanceof Error ? event.error.message : "Script error"),
      source: event.filename || undefined,
      line: typeof event.lineno === "number" && event.lineno > 0 ? event.lineno : undefined,
    });
  });

  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    pushError({
      kind: "unhandledrejection",
      message: reason instanceof Error ? reason.message : String(reason ?? "Unhandled rejection"),
    });
  });

  const origConsoleError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    const message = args
      .map((arg) => {
        if (arg instanceof Error) return arg.message;
        if (typeof arg === "string") return arg;
        try {
          return JSON.stringify(arg);
        } catch {
          return String(arg);
        }
      })
      .join(" ")
      .slice(0, 500);
    pushError({ kind: "console.error", message });
    origConsoleError(...args);
  };

  // 1. Theme sync (?theme=dark|light)
  const applyTheme = (raw: string | null | undefined) => {
    const theme: "dark" | "light" = raw === "light" ? "light" : "dark";
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
    try {
      window.dispatchEvent(new CustomEvent("feynest:theme", { detail: { theme } }));
    } catch {
      // Ignore listener errors here; captured by global error handler.
    }
  };

  window.__feynestSetTheme = (theme) => applyTheme(theme);

  try {
    const params = new URLSearchParams(window.location.search);
    const paramTheme = params.get("theme");
    if (paramTheme === "light" || paramTheme === "dark") {
      applyTheme(paramTheme);
    } else if (!document.documentElement.dataset.theme) {
      applyTheme("dark");
    }
  } catch {
    // Ignore malformed URLs.
  }

  // 2. State discovery & activation (#fx-states, window.__feynestStates, [data-fx-state])
  const readRegisteredStates = (): FeynestStateEntry[] => {
    const out: FeynestStateEntry[] = [];
    const seen = new Set<string>();
    const add = (entry: string | FeynestStateEntry | null | undefined) => {
      if (!entry) return;
      if (typeof entry === "string") {
        const id = entry.trim();
        if (id && !seen.has(id)) {
          seen.add(id);
          out.push({ id });
        }
        return;
      }
      if (typeof entry.id === "string" && entry.id.trim() && !seen.has(entry.id.trim())) {
        const id = entry.id.trim();
        seen.add(id);
        out.push({ ...entry, id });
      }
    };

    if (Array.isArray(window.__feynestStates)) {
      for (const s of window.__feynestStates) add(s);
    }

    const scriptEl = document.getElementById("fx-states");
    if (scriptEl?.textContent) {
      try {
        const parsed = JSON.parse(scriptEl.textContent);
        if (Array.isArray(parsed)) {
          for (const s of parsed) add(s);
        }
      } catch {
        // Malformed JSON ignored safely.
      }
    }

    document.querySelectorAll<HTMLElement>("[data-fx-state]").forEach((el) => {
      const id = el.getAttribute("data-fx-state");
      if (id) add(id);
    });

    return out;
  };

  window.__feynestListStates = () => readRegisteredStates().map((s) => s.id);

  window.__feynestGoState = (id: string): boolean => {
    const clean = typeof id === "string" ? id.trim() : "";
    if (!clean) return false;
    const entries = readRegisteredStates();
    const match = entries.find((e) => e.id === clean);
    let handled = false;
    if (match?.activate) {
      match.activate();
      handled = true;
    } else {
      const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(clean) : clean.replace(/"/g, '\\"');
      const target =
        document.querySelector<HTMLElement>(`[data-fx-state="${escaped}"]`) ||
        document.querySelector<HTMLElement>(`[role="tab"][data-state="${escaped}"]`) ||
        document.querySelector<HTMLElement>(`[data-a="go"][data-v="${escaped}"]`);
      if (target) {
        target.click();
        handled = true;
      }
    }
    const nextHash = `#state=${encodeURIComponent(clean)}`;
    if (window.location.hash !== nextHash) {
      try {
        window.history.replaceState(null, "", nextHash);
      } catch {
        window.location.hash = nextHash;
      }
    }
    try {
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    } catch {
      window.dispatchEvent(new Event("hashchange"));
    }
    try {
      window.dispatchEvent(new CustomEvent("feynest:state", { detail: { id: clean } }));
    } catch {
      // Ignore.
    }
    return handled;
  };

  const applyInitialHashState = () => {
    const hash = window.location.hash || "";
    const match = hash.match(/(?:^#|&)state=([^&]+)/);
    if (!match) return;
    try {
      const stateId = decodeURIComponent(match[1]);
      if (stateId) window.__feynestGoState?.(stateId);
    } catch {
      // Ignore invalid encoding.
    }
  };

  // 3. Ready signal once DOM, fonts, and images settle
  const markReadyWhenSettled = () => {
    const finalize = () => {
      if (!document.documentElement.dataset.ready) {
        document.documentElement.dataset.ready = "1";
      }
    };
    const fontsReady = document.fonts?.ready ? document.fonts.ready.catch(() => {}) : Promise.resolve();
    const imgs = Array.from(document.images || []).filter((img) => !img.complete);
    const imagesReady = Promise.all(
      imgs.map(
        (img) =>
          new Promise<void>((resolve) => {
            img.addEventListener("load", () => resolve(), { once: true });
            img.addEventListener("error", () => resolve(), { once: true });
          }),
      ),
    );
    const ceiling = new Promise<void>((resolve) => setTimeout(resolve, 2000));
    Promise.race([Promise.all([fontsReady, imagesReady]), ceiling]).then(() => {
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => finalize());
      } else {
        finalize();
      }
    });
  };

  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      () => {
        applyInitialHashState();
        markReadyWhenSettled();
      },
      { once: true },
    );
  } else {
    applyInitialHashState();
    markReadyWhenSettled();
  }
})();

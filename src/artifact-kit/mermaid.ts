/**
 * Feynest Artifact Craft Kit v1 - mermaid.js
 * Offline Mermaid diagram renderer with Quiet Surface dark/light theme presets.
 */
import mermaid from "mermaid";

let seq = 0;

export function feynestMermaidTheme(theme: "dark" | "light") {
  const dark = theme !== "light";
  return {
    theme: "base" as const,
    themeVariables: dark
      ? {
          darkMode: true,
          background: "#1a1918",
          primaryColor: "#222120",
          primaryBorderColor: "#43423f",
          primaryTextColor: "#e4e2df",
          secondaryColor: "#2a2928",
          tertiaryColor: "#141312",
          lineColor: "#949189",
          fontFamily: '"Geist Sans", -apple-system, BlinkMacSystemFont, sans-serif',
          fontSize: "14px",
        }
      : {
          darkMode: false,
          background: "#f5f4f0",
          primaryColor: "#ffffff",
          primaryBorderColor: "#c9c5bf",
          primaryTextColor: "#1c1917",
          secondaryColor: "#eae8e4",
          tertiaryColor: "#e2e0dc",
          lineColor: "#66615b",
          fontFamily: '"Geist Sans", -apple-system, BlinkMacSystemFont, sans-serif',
          fontSize: "14px",
        },
  };
}

export async function renderDiagram(
  container: HTMLElement,
  definition: string,
  opts: { theme?: "dark" | "light" } = {},
): Promise<string> {
  const activeTheme = (): "dark" | "light" =>
    opts.theme ?? (document.documentElement.dataset.theme === "light" ? "light" : "dark");

  const draw = async (theme: "dark" | "light") => {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      ...feynestMermaidTheme(theme),
    });
    const id = `fx-mmd-${++seq}`;
    const { svg } = await mermaid.render(id, definition);
    container.innerHTML = svg;
    return svg;
  };

  const svg = await draw(activeTheme());
  if (!opts.theme) {
    window.addEventListener("feynest:theme", (event) => {
      const next = (event as CustomEvent<{ theme?: "dark" | "light" }>).detail?.theme;
      if (next === "dark" || next === "light") {
        void draw(next);
      }
    });
  }
  return svg;
}

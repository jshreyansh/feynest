/**
 * Feynest Artifact Craft Kit v1 - charts.js
 * Offline Vega-Lite renderer with Quiet Surface dark/light theme presets.
 */
import * as vega from "vega";
import * as vegaLite from "vega-lite";

export function feynestChartConfig(theme: "dark" | "light"): Record<string, unknown> {
  const dark = theme !== "light";
  const text = dark ? "#e4e2df" : "#1c1917";
  const muted = dark ? "#a09d97" : "#57534e";
  const grid = dark ? "rgba(255,255,255,0.08)" : "rgba(28,25,23,0.08)";
  const axis = dark ? "rgba(255,255,255,0.16)" : "rgba(28,25,23,0.16)";
  const palette = dark
    ? ["#93b4e6", "#6cc4b0", "#d4a24e", "#e87272", "#b8a3e6", "#8fc7a1"]
    : ["#2f5ea6", "#0d9488", "#b45309", "#c23b3b", "#6d4fc2", "#167a44"];

  return {
    background: "transparent",
    font: '"Geist Sans", -apple-system, BlinkMacSystemFont, sans-serif',
    view: { stroke: "transparent" },
    title: {
      color: text,
      subtitleColor: muted,
      fontSize: 15,
      fontWeight: 600,
      anchor: "start",
      offset: 12,
    },
    axis: {
      domainColor: axis,
      gridColor: grid,
      tickColor: axis,
      labelColor: muted,
      titleColor: text,
      labelFontSize: 12,
      titleFontSize: 12,
      titleFontWeight: 500,
      labelPadding: 6,
      titlePadding: 10,
    },
    legend: {
      labelColor: muted,
      titleColor: text,
      labelFontSize: 12,
      titleFontSize: 12,
    },
    range: {
      category: palette,
    },
    mark: {
      color: palette[0],
    },
  };
}

export async function renderChart(
  container: HTMLElement,
  spec: Record<string, unknown>,
  opts: { theme?: "dark" | "light" } = {},
): Promise<{ view: vega.View; svg: string }> {
  const activeTheme = (): "dark" | "light" =>
    opts.theme ?? (document.documentElement.dataset.theme === "light" ? "light" : "dark");

  const draw = async (theme: "dark" | "light") => {
    const merged = {
      ...spec,
      config: {
        ...feynestChartConfig(theme),
        ...(spec.config && typeof spec.config === "object" ? (spec.config as Record<string, unknown>) : {}),
      },
    };
    const compiled = vegaLite.compile(merged as unknown as vegaLite.TopLevelSpec).spec;
    const view = new vega.View(vega.parse(compiled), { renderer: "svg" });
    await view.initialize(container).runAsync();
    const svg = await view.toSVG();
    return { view, svg };
  };

  let current = await draw(activeTheme());
  if (!opts.theme) {
    window.addEventListener("feynest:theme", (event) => {
      const next = (event as CustomEvent<{ theme?: "dark" | "light" }>).detail?.theme;
      if (next === "dark" || next === "light") {
        current.view.finalize();
        void draw(next).then((res) => {
          current = res;
        });
      }
    });
  }
  return current;
}

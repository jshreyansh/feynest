import { compile, type TopLevelSpec } from "vega-lite";
import { View, parse, loader as vegaLoader } from "vega";
import { el, entryBase, fetchText, fileUrl, root, run } from "./common";

/**
 * `chart.json` (or `*.vl.json`): a Vega-Lite spec. Its data URLs are the
 * artifact's own files, read relative to the spec; the theme follows the app
 * unless the spec sets its own config.
 */
run(async (cfg) => {
  const spec = JSON.parse(await fetchText(fileUrl(cfg, cfg.entry))) as TopLevelSpec & { config?: object };
  const dark = cfg.theme === "dark";
  const fg = dark ? "#e4e2df" : "#1d1c1a";
  const grid = dark ? "#333231" : "#e6e2da";
  const muted = dark ? "#918e89" : "#6b6862";
  const theme = {
    background: "transparent",
    font: "-apple-system, BlinkMacSystemFont, Inter, sans-serif",
    title: { color: fg, fontSize: 15, fontWeight: 600, anchor: "start", offset: 14 },
    axis: { labelColor: muted, titleColor: muted, gridColor: grid, domainColor: grid, tickColor: grid, labelFontSize: 11, titleFontSize: 11, titleFontWeight: 500 },
    legend: { labelColor: muted, titleColor: muted, labelFontSize: 11 },
    view: { stroke: "transparent" },
    range: { category: ["#e0b75b", "#6fb3c9", "#9bc47a", "#d9826b", "#a993d6", "#c4c0b8", "#e3a7c0", "#7d9bd1"] },
    mark: { color: "#e0b75b" },
  };
  const responsive = { autosize: { type: "fit", contains: "padding" }, width: "container", height: "container" };
  const merged = { ...responsive, ...spec, config: { ...theme, ...(spec.config ?? {}) } } as TopLevelSpec;
  const vg = compile(merged).spec;
  const base = fileUrl(cfg, entryBase(cfg)).replace(/\/?$/, "/");
  const host = el("div", "fv-chart");
  const page = el("main", "fv-chart-page");
  page.append(host);
  root().replaceChildren(page);
  const view = new View(parse(vg), { loader: vegaLoader({ baseURL: base }), renderer: "svg", container: host, hover: true });
  await view.runAsync();
  new ResizeObserver(() => {
    view.width(host.clientWidth).height(host.clientHeight).runAsync();
  }).observe(host);
});

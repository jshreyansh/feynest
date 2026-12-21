import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useT } from "../../i18n/useT";
import { CHROME_GAP, CHROME_INSET } from "../../stores/canvasStore";
import { nodeOfKey, tabKey, useWorkdeskViewStore, type OpenNode } from "../../stores/workdeskViewStore";
import { TITLE_STRIP_CSS } from "../../toolbar/titleStripHeight";
import { captureBrowser } from "../browserSnapshots";
import { GridEngine, type Dropped } from "./gridEngine";
import { provideGrid, useGridMotion } from "./gridMotion";
import { PanelBox } from "./PanelBox";
import { leavesOf, panelsOf, splitsOf, withoutLeaf, type PanelTree } from "./panelTree";
import "./gridPanels.css";

export const OVERVIEW = "overview";

export interface GridBox {
  key: string;
  name: string;
  icon: ReactNode;
  content: ReactNode;
}

/** How long sending a browser back to its tab waits for its picture. */
const PICTURE_WAIT_MS = 120;

async function takePicture(key: string): Promise<void> {
  if (!key.startsWith("browser:")) return;
  const picture = await captureBrowser(nodeOfKey(key).id);
  if (picture) useGridMotion.getState().setPicture(key, picture);
}

/**
 * The grid itself (T-111): the main pane with the tabs, the panels pulled
 * out of it, and the gaps between them, to the right of the manager's chat.
 * What's in each box comes from WorkdeskView; the engine moves them.
 */
export function GridArea({ tree, open, boxes, nav, inset, vertical, left, shift, nextTab, onParked, onMain, onKeyDown, label, children }: {
  /** The layout, without panels whose node is gone. */
  tree: PanelTree;
  /** What the main pane shows: a tab's key, or the overview. */
  open: string;
  boxes: GridBox[];
  nav: ReactNode;
  inset: { left: number; top: number };
  vertical: boolean;
  left: number;
  shift: string | undefined;
  /** The tab to show when this one leaves the main pane. */
  nextTab: (key: string) => OpenNode | null;
  /** Put back from a panel: its contents are to be kept, out of sight. */
  onParked: (key: string) => void;
  onMain: (el: HTMLElement | null) => void;
  onKeyDown: (e: KeyboardEvent) => void;
  label: string;
  children?: ReactNode;
}) {
  const t = useT();
  const area = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLElement | null>(null);
  const navBox = useRef<HTMLDivElement>(null);
  const latest = useRef({ tree, open, nextTab, onParked });
  latest.current = { tree, open, nextTab, onParked };
  /** What the carried box was: the open tab, or a file that had no tab yet. */
  const lifted = useRef<{ wasOpen: boolean; newFile: string | null }>({ wasOpen: false, newFile: null });

  const [engine] = useState(() => {
    const view = () => useWorkdeskViewStore.getState();
    const made: GridEngine = new GridEngine(CHROME_GAP, {
      onLift: (key) => {
        const wasOpen = latest.current.open === key;
        const node = nodeOfKey(key);
        const newFile = node.kind === "file" && !view().fileTabs.includes(node.id) ? node.id : null;
        lifted.current = { wasOpen, newFile };
        // Its box has to be there when the next frame moves it.
        flushSync(() => {
          if (newFile) useWorkdeskViewStore.setState((s) => ({ fileTabs: [...s.fileTabs, newFile] }));
          useGridMotion.getState().setPhase(key, "carried");
          if (wasOpen) view().setOpenNode(latest.current.nextTab(key));
        });
      },
      onDrop: ({ key, tree: next, cancelled }: Dropped) => {
        const { wasOpen, newFile } = lifted.current;
        const wasPanel = leavesOf(latest.current.tree).includes(key);
        if (next) {
          made.settle(key);
          view().unhideTab(nodeOfKey(key));
          view().setPanels(next);
          view().focusPanel(key);
        } else if (wasPanel && cancelled) {
          made.settle(key);
        } else if (wasPanel) {
          putBack(key);
        } else if (wasOpen) {
          made.settle(key);
          view().setOpenNode(nodeOfKey(key));
        } else if (newFile && cancelled) {
          useGridMotion.getState().setPhase(key, null);
          view().closeFile(newFile);
        } else {
          made.sendHome(key);
        }
      },
      onTree: (next) => view().setPanels(next),
      homeOf: (key) => {
        const root = area.current;
        if (!root) return null;
        const named = (attribute: string) => root.querySelector<HTMLElement>(`[${attribute}="${CSS.escape(key)}"]`);
        return named("data-tab-key") ?? named("data-drag-key") ?? root.querySelector<HTMLElement>("[data-overview]");
      },
    });
    const putBack = (key: string) => {
      made.sendHome(key);
      latest.current.onParked(key);
      view().setPanels(withoutLeaf(view().panels, key));
    };
    return Object.assign(made, { putBack });
  });

  useLayoutEffect(() => {
    engine.setArea(area.current);
    engine.setFrame([main.current!, navBox.current!]);
    provideGrid({
      press: (e, key, source) => {
        if (e.button === 0) void takePicture(key);
        engine.press(e, key, source);
      },
      minimise: (key) => {
        // A browser goes as its picture; everything else goes as itself, at once.
        if (!key.startsWith("browser:")) return engine.putBack(key);
        void Promise.race([takePicture(key), new Promise((done) => window.setTimeout(done, PICTURE_WAIT_MS))]).then(() => {
          if (panelsOf(useWorkdeskViewStore.getState().panels).includes(key)) engine.putBack(key);
        });
      },
    });
    return () => {
      provideGrid(null);
      engine.dispose();
    };
  }, [engine]);

  // Told after every render that changes what's where; it does nothing when nothing moved.
  useLayoutEffect(() => {
    engine.update({ tree, open, inset: { left: inset.left, top: inset.top } });
  }, [engine, tree, open, inset.left, inset.top, boxes]);

  const setMain = useCallback((el: HTMLElement | null) => {
    main.current = el;
    onMain(el);
  }, [onMain]);
  const windowed = open.startsWith("browser:");
  const panels = panelsOf(tree);
  return (
    <div
      ref={area}
      data-workdesk-grid=""
      data-tabs={vertical ? "vertical" : "horizontal"}
      className="tc-wd-area tc-view-in fixed z-[var(--z-grid)]"
      style={{ left, right: CHROME_INSET, transition: shift, top: `calc(${TITLE_STRIP_CSS} + ${CHROME_INSET}px)`, bottom: CHROME_INSET }}
      onKeyDown={onKeyDown}
    >
      <section
        ref={setMain}
        data-wd-main=""
        // A browser tab is a window onto the tile laid under it: the pane
        // paints only its tabs, and lets clicks through to the page.
        data-window={windowed || undefined}
        className="tc-pane tc-wd-main"
        aria-label={label}
        onPointerDownCapture={() => useWorkdeskViewStore.getState().focusPanel(null)}
      />
      <div ref={(el) => engine.setSlot(el)} className="tc-wd-slot" aria-hidden="true" />
      {boxes.map((box) => (
        <PanelBox
          key={box.key}
          id={box.key}
          role={panels.includes(box.key) ? "panel" : box.key === open ? "main" : "parked"}
          name={box.name}
          icon={box.icon}
          browser={box.key.startsWith("browser:")}
          engine={engine}
        >
          {box.content}
        </PanelBox>
      ))}
      <div ref={navBox} className="tc-wd-nav">{nav}</div>
      {splitsOf(tree).map((split) => (
        <div
          key={split.key}
          ref={(el) => engine.setDivider(split.key, el)}
          className="tc-wd-divider"
          data-dir={split.dir}
          role="separator"
          tabIndex={0}
          aria-label={t.panel_resize}
          aria-orientation={split.dir === "row" ? "vertical" : "horizontal"}
          onPointerDown={(e) => engine.startDivider(e.nativeEvent, split.key, e.currentTarget)}
          onDoubleClick={() => engine.evenOut(split.key)}
          onKeyDown={(e) => {
            const by = ({ ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 } as const)[e.key as "ArrowLeft"];
            if (!by) return;
            e.preventDefault();
            engine.nudge(split.key, by);
          }}
        />
      ))}
      {children}
    </div>
  );
}

/**
 * The boxes to draw, in an order that never changes for one that stays: React
 * moving a box among its neighbours would reset its scrolling.
 */
export function useSteadyOrder(keys: readonly string[]): string[] {
  const order = useRef<string[]>([]);
  const next = [...order.current.filter((key) => keys.includes(key)), ...keys.filter((key) => !order.current.includes(key))];
  useEffect(() => {
    order.current = next;
  });
  return next;
}

export const keyOf = (node: OpenNode): string => tabKey(node);

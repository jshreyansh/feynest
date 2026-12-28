import { useEffect, useRef } from "react";
import { orbitAt, orbitStill, type OrbitFrame } from "./agentOrbitModel";

const ORBIT_FPS = 20;

/**
 * The agent's icon with Feynest's tiles orbiting it while the agent works
 * (agentOrbitModel). The tiles pass behind the icon and in front of it, so
 * each frame moves every tile into the layer it belongs in. Drawn straight
 * onto the SVG; React doesn't re-render for it. Only styles change while it
 * runs: the chat's scroll follower measures the whole chat again on any other
 * change inside it. `still` (or reduced motion) holds the tiles evenly around
 * the icon.
 */
export function AgentOrbit({ icon, still = false }: { icon: string | null; still?: boolean }) {
  const back = useRef<SVGGElement>(null);
  const front = useRef<SVGGElement>(null);
  const image = useRef<SVGGElement>(null);
  useEffect(() => {
    // Each tile is in both layers, and each frame shows it in one.
    const rects = [0, 1, 2].map(() =>
      [back.current, front.current].map((layer) => {
        const r = document.createElementNS("http://www.w3.org/2000/svg", "rect");
        for (const [name, value] of Object.entries({ x: "-0.5", y: "-0.5", width: "1", height: "1", rx: "0.3", fill: "currentColor" })) r.setAttribute(name, value);
        layer?.appendChild(r);
        return r;
      }),
    );
    const draw = (f: OrbitFrame) => {
      f.tiles.forEach((s, i) => {
        const [behind, before] = rects[i];
        const rect = s.front ? before : behind;
        (s.front ? behind : before).style.visibility = "hidden";
        rect.style.visibility = "visible";
        rect.style.transform = `translate(${s.x.toFixed(2)}px, ${s.y.toFixed(2)}px) rotate(${s.rotate.toFixed(1)}deg) scale(${s.size.toFixed(2)})`;
        rect.style.fillOpacity = s.light.toFixed(2);
      });
      if (image.current) image.current.style.transform = `translate(12px, 12px) scale(${f.icon.toFixed(3)}) translate(-12px, -12px)`;
    };
    const reduce = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const remove = () => rects.flat().forEach((r) => r.remove());
    if (still || reduce) {
      draw(orbitStill());
      return remove;
    }
    // ORBIT_FPS frames a second, and none while the orbit is off screen. A
    // requestAnimationFrame loop at the display's rate (up to 120 Hz) made
    // Chromium draw a new frame on every refresh for as long as an agent
    // worked (see loop-frame-rate in index.css).
    const start = performance.now();
    let frame = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let visible = true;
    const tick = (now: number) => {
      frame = 0;
      draw(orbitAt((now - start) / 1000));
      schedule();
    };
    const schedule = () => {
      if (!visible || timer !== undefined || frame) return;
      timer = setTimeout(() => {
        timer = undefined;
        if (visible) frame = requestAnimationFrame(tick);
      }, 1000 / ORBIT_FPS);
    };
    const host = (back.current ?? front.current)?.ownerSVGElement;
    const seen = host && typeof IntersectionObserver === "function"
      ? new IntersectionObserver((entries) => {
          visible = entries.some((e) => e.isIntersecting);
          schedule();
        })
      : null;
    if (host && seen) seen.observe(host);
    frame = requestAnimationFrame(tick);
    return () => {
      seen?.disconnect();
      if (timer !== undefined) clearTimeout(timer);
      cancelAnimationFrame(frame);
      remove();
    };
  }, [still]);
  return (
    // 24px around a 13px icon: the icon stays where the plain header has it.
    <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true" className="-my-[5px] -ml-[5.5px] -mr-[3.5px] shrink-0 overflow-visible" style={{ color: "var(--text-primary)", contain: "size layout" }}>
      <g ref={back} />
      <g ref={image}>{icon && <image href={icon} x="5.5" y="5.5" width="13" height="13" preserveAspectRatio="xMidYMid meet" />}</g>
      <g ref={front} />
    </svg>
  );
}

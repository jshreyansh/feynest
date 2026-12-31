/**
 * Pebbles v7: Quiet Monochrome Duotone icon art (approved 27 Dec 2026,
 * design artifact "Feynest Icons · Pebbles" v16). Static SVG markup on a
 * 20×20 grid using semantic CSS tokens (--pb-ink, --pb-mid, --pb-soft) and
 * true-transparency <mask> cutouts in PEBBLE_DEFS (ids prefixed pb-).
 * Class names are prefixed pb- so app CSS cannot reach into them.
 * Motion is in pebbles.css.
 */

const GEAR_OUTER = (() => {
  const cx = 10;
  const cy = 10;
  const ro = 8.1;
  const ri = 5.95;
  const n = 8;
  const st = (Math.PI * 2) / n;
  const pts: string[] = [];
  for (let k = 0; k < n; k++) {
    const a = k * st - Math.PI / 2;
    for (const [f, r] of [
      [-0.29, ri],
      [-0.17, ro],
      [0.17, ro],
      [0.29, ri],
    ] as const) {
      pts.push(
        `${(cx + r * Math.cos(a + f * st)).toFixed(2)} ${(cy + r * Math.sin(a + f * st)).toFixed(2)}`,
      );
    }
  }
  return `M${pts.join("L")}Z`;
})();

function arcSeg(cx: number, cy: number, r: number, a0Deg: number, a1Deg: number): string {
  const rad = (d: number) => (d * Math.PI) / 180;
  const x0 = cx + r * Math.cos(rad(a0Deg));
  const y0 = cy + r * Math.sin(rad(a0Deg));
  const x1 = cx + r * Math.cos(rad(a1Deg));
  const y1 = cy + r * Math.sin(rad(a1Deg));
  return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

export const PEBBLE_DEFS = [
  `<mask id="pb-m7-sidebar" maskUnits="userSpaceOnUse" x="0" y="0" width="20" height="20"><rect width="20" height="20" fill="white"/><rect x="8.1" y="4.6" width="8.5" height="10.8" rx="1.4" fill="black"/><path d="M3.7 7.1h2.6M3.7 10.0h2.6M3.7 12.9h1.9" stroke="black" stroke-width="1.35" stroke-linecap="round"/></mask>`,
  `<mask id="pb-m7-tasks" maskUnits="userSpaceOnUse" x="0" y="0" width="20" height="20"><rect width="20" height="20" fill="white"/><path d="M4.7 7.1l1.4 1.4 2.4-2.6M4.7 12.7l1.4 1.4 2.4-2.6" stroke="black" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/><path d="M10.4 7.2h5.2M10.4 12.8h5.2" stroke="black" stroke-width="1.65" stroke-linecap="round" fill="none"/></mask>`,
  `<mask id="pb-m7-memory" maskUnits="userSpaceOnUse" x="0" y="0" width="20" height="20"><rect width="20" height="20" fill="white"/><rect x="9.35" y="1.6" width="1.3" height="16.8" fill="black"/><path d="M5.1 7.4c1.35.05 2.3.7 2.55 1.85M4.4 12.4c1.35-.65 2.55-.35 3.25.85M14.9 7.4c-1.35.05-2.3.7-2.55 1.85M15.6 12.4c-1.35-.65-2.55-.35-3.25.85" stroke="black" stroke-width="1.35" stroke-linecap="round" fill="none"/></mask>`,
  `<mask id="pb-m7-palette" maskUnits="userSpaceOnUse" x="0" y="0" width="20" height="20"><rect width="20" height="20" fill="white"/><circle cx="5.4" cy="10.5" r="1.35" fill="black"/><circle cx="7.2" cy="6.1" r="1.35" fill="black"/><circle cx="11.6" cy="5.6" r="1.35" fill="black"/><circle cx="14.7" cy="8.5" r="1.35" fill="black"/></mask>`,
  `<mask id="pb-m7-win" maskUnits="userSpaceOnUse" x="0" y="0" width="20" height="20"><rect width="20" height="20" fill="white"/><circle cx="4.1" cy="4.4" r=".72" fill="black"/><circle cx="6.2" cy="4.4" r=".72" fill="black"/><circle cx="8.3" cy="4.4" r=".72" fill="black"/><rect x="2.8" y="6.3" width="14.4" height="9.9" rx="1.2" fill="black"/></mask>`,
  `<mask id="pb-m7-note" maskUnits="userSpaceOnUse" x="0" y="0" width="20" height="20"><rect width="20" height="20" fill="white"/><path d="M5.6 6.8h8.6M5.6 10.1h6.1" stroke="black" stroke-width="1.55" stroke-linecap="round"/></mask>`,
  `<mask id="pb-m7-cv-mid" maskUnits="userSpaceOnUse" x="0" y="0" width="20" height="20"><rect width="20" height="20" fill="white"/><rect x="1.2" y="7.8" width="12.1" height="9.6" rx="2.3" fill="black"/></mask>`,
  `<mask id="pb-m7-cv-back" maskUnits="userSpaceOnUse" x="0" y="0" width="20" height="20"><rect width="20" height="20" fill="white"/><rect x="3.9" y="5.0" width="12.1" height="9.6" rx="2.3" fill="black"/><rect x="1.2" y="7.8" width="12.1" height="9.6" rx="2.3" fill="black"/></mask>`,
  `<mask id="pb-m7-changes-doc" maskUnits="userSpaceOnUse" x="0" y="0" width="20" height="20"><rect width="20" height="20" fill="white"/><path d="M6.0 6.8v6.2M6.0 11.4c0-2.1 3.7-1.9 3.7-3.6" stroke="black" stroke-width="1.3" stroke-linecap="round" fill="none"/><circle cx="6.0" cy="6.6" r="1.45" fill="black"/><circle cx="6.0" cy="13.4" r="1.45" fill="black"/><circle cx="9.7" cy="7.6" r="1.45" fill="black"/><circle cx="15.0" cy="7.5" r="4.0" fill="black"/><circle cx="15.0" cy="14.3" r="4.0" fill="black"/></mask>`,
  `<mask id="pb-m7-chg-plus" maskUnits="userSpaceOnUse" x="0" y="0" width="20" height="20"><rect width="20" height="20" fill="white"/><path d="M15.0 5.9v3.2M13.4 7.5h3.2" stroke="black" stroke-width="1.4" stroke-linecap="round"/></mask>`,
  `<mask id="pb-m7-chg-minus" maskUnits="userSpaceOnUse" x="0" y="0" width="20" height="20"><rect width="20" height="20" fill="white"/><path d="M13.4 14.3h3.2" stroke="black" stroke-width="1.4" stroke-linecap="round"/></mask>`,
  `<mask id="pb-m7-task-add" maskUnits="userSpaceOnUse" x="0" y="0" width="20" height="20"><rect width="20" height="20" fill="white"/><path d="M4.4 7.0l1.3 1.3 2.2-2.4M4.4 12.2l1.3 1.3 2.2-2.4" stroke="black" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/><path d="M9.8 7.0h4.9M9.8 12.2h2.4" stroke="black" stroke-width="1.55" stroke-linecap="round" fill="none"/><circle cx="14.8" cy="14.8" r="4.2" fill="black"/></mask>`,
  `<mask id="pb-m7-task-plus" maskUnits="userSpaceOnUse" x="0" y="0" width="20" height="20"><rect width="20" height="20" fill="white"/><path d="M14.8 12.9v3.8M12.9 14.8h3.8" stroke="black" stroke-width="1.55" stroke-linecap="round"/></mask>`,
  `<mask id="pb-m7-clock-solid" maskUnits="userSpaceOnUse" x="0" y="0" width="20" height="20"><rect width="20" height="20" fill="white"/><path d="M10 5.7V10l2.9 2.0" stroke="black" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" fill="none"/></mask>`,
  `<mask id="pb-m7-fi-pdf-line" maskUnits="userSpaceOnUse" x="0" y="0" width="20" height="20"><rect width="20" height="20" fill="white"/><path d="M6.7 12.2h6.6" stroke="black" stroke-width="1.4" stroke-linecap="round"/></mask>`,
  `<mask id="pb-m7-away" maskUnits="userSpaceOnUse" x="0" y="0" width="20" height="20"><rect width="20" height="20" fill="white"/><path d="M10 13.8V9.2M7.7 11.3L10 9.0l2.3 2.3" stroke="black" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" fill="none"/></mask>`,
  `<mask id="pb-m7-away-back" maskUnits="userSpaceOnUse" x="0" y="0" width="20" height="20"><rect width="20" height="20" fill="white"/><rect x="4.5" y="9.8" width="10.6" height="6.6" rx="1.4" fill="black"/><circle cx="5.4" cy="12.6" r="4.0" fill="black"/><circle cx="9.6" cy="9.5" r="4.9" fill="black"/><circle cx="14.5" cy="12.8" r="3.8" fill="black"/></mask>`,
].join("");

export const PEBBLE_ART = {
  /* ── Rail & Views (Quiet Monochrome Duotone) ── */
  navigator:
    `<g class="pb-p pb-n-side">` +
      `<rect x="1.8" y="3.0" width="16.4" height="14.0" rx="2.9" fill="var(--pb-ink)" mask="url(#pb-m7-sidebar)"/>` +
      `<rect x="9.1" y="5.6" width="6.5" height="8.8" rx="1.0" fill="var(--pb-mid)" fill-opacity=".22"/>` +
    `</g>`,

  manager:
    `<rect class="pb-p pb-mg-base" x="4.5" y="15.0" width="11" height="2.35" rx="1.18" fill="var(--pb-mid)"/>` +
    `<g class="pb-p pb-mg-crown">` +
      `<path d="M4.3 13.7L2.6 7.0c-.15-.55.4-.98.9-.7l3.3 2.3L10 4.3l3.2 4.3 3.3-2.3c.5-.28 1.05.15.9.7l-1.7 6.7a1.1 1.1 0 0 1-1.06.82H5.36a1.1 1.1 0 0 1-1.06-.82z" fill="var(--pb-ink)"/>` +
      `<circle cx="2.5" cy="6.6" r="1.25" fill="var(--pb-ink)"/>` +
      `<circle cx="10" cy="3.9" r="1.45" fill="var(--pb-ink)"/>` +
      `<circle cx="17.5" cy="6.6" r="1.25" fill="var(--pb-ink)"/>` +
    `</g>`,

  tasks:
    `<g class="pb-p pb-t-board"><rect x="2.2" y="2.2" width="15.6" height="15.6" rx="3.2" fill="var(--pb-ink)" mask="url(#pb-m7-tasks)"/></g>`,

  memory:
    `<g class="pb-p pb-m-brain"><path d="M10 2.9a2.8 2.8 0 0 0-4.6 1.3 3.1 3.1 0 0 0-3.0 3.7 3.2 3.2 0 0 0 .3 5.2 2.9 2.9 0 0 0 3.7 3.3 2.5 2.5 0 0 0 3.6.7 2.5 2.5 0 0 0 3.6-.7 2.9 2.9 0 0 0 3.7-3.3 3.2 3.2 0 0 0 .3-5.2 3.1 3.1 0 0 0-3.0-3.7A2.8 2.8 0 0 0 10 2.9z" fill="var(--pb-ink)" mask="url(#pb-m7-memory)"/></g>`,

  artifacts:
    `<g class="pb-p pb-ar-palette">` +
      `<path d="M10.1 2.2C5.4 2.2 1.8 5.7 1.8 10.1c0 4.5 3.6 7.7 8.3 7.7 1.55 0 2.55-.85 2.55-2.05 0-.6-.25-1.1-.55-1.5-.3-.4-.1-1.05.5-1.05h1.95c2.05 0 3.65-1.6 3.65-3.65 0-4.2-3.55-7.35-8.2-7.35z" fill="var(--pb-ink)" mask="url(#pb-m7-palette)"/>` +
      `<circle cx="14.7" cy="8.5" r="1.2" fill="var(--pb-mid)"/>` +
    `</g>`,

  usage:
    `<g fill="none" stroke-width="3.0" stroke-linecap="butt">` +
      `<path d="${arcSeg(10, 14.8, 7.1, 180, 212)}" stroke="var(--pb-ink)"/>` +
      `<path d="${arcSeg(10, 14.8, 7.1, 217, 250)}" stroke="var(--pb-ink)"/>` +
      `<path d="${arcSeg(10, 14.8, 7.1, 255, 286)}" stroke="var(--pb-ink)"/>` +
      `<path d="${arcSeg(10, 14.8, 7.1, 291, 323)}" stroke="var(--pb-mid)"/>` +
      `<path d="${arcSeg(10, 14.8, 7.1, 328, 360)}" stroke="var(--pb-mid)"/>` +
    `</g>` +
    `<g class="pb-p pb-u-needle"><path d="M10 14.8L13.1 10.1" stroke="var(--pb-ink)" stroke-width="1.75" stroke-linecap="round"/></g>` +
    `<circle cx="10" cy="14.8" r="1.75" fill="var(--pb-ink)"/>`,

  allnodes:
    `<g class="pb-p pb-an">` +
      `<rect class="pb-p pb-an-1" x="2.2" y="2.2" width="6.9" height="6.9" rx="1.8" fill="var(--pb-ink)"/>` +
      `<rect class="pb-p pb-an-2" x="10.9" y="2.2" width="6.9" height="6.9" rx="1.8" fill="var(--pb-ink)"/>` +
      `<rect class="pb-p pb-an-3" x="2.2" y="10.9" width="6.9" height="6.9" rx="1.8" fill="var(--pb-ink)"/>` +
      `<rect class="pb-p pb-an-4" x="10.9" y="10.9" width="6.9" height="6.9" rx="1.8" fill="var(--pb-mid)"/>` +
    `</g>`,

  browser:
    `<circle cx="10" cy="10" r="7.8" fill="var(--pb-mid)" fill-opacity=".22" stroke="var(--pb-ink)" stroke-width="1.55"/>` +
    `<g class="pb-p pb-br-mer" fill="none" stroke="var(--pb-ink)" stroke-width="1.35">` +
      `<ellipse cx="10" cy="10" rx="3.45" ry="7.8"/>` +
      `<path d="M2.4 10h15.2M3.6 6.2c3.8 1.2 9.0 1.2 12.8 0M3.6 13.8c3.8-1.2 9.0-1.2 12.8 0"/>` +
    `</g>`,

  task:
    `<g class="pb-p pb-tk-card">` +
      `<rect x="2.0" y="2.2" width="15.0" height="15.0" rx="3.1" fill="var(--pb-ink)" mask="url(#pb-m7-task-add)"/>` +
    `</g>` +
    `<g class="pb-p pb-tk-plus">` +
      `<circle cx="14.8" cy="14.8" r="3.4" fill="var(--pb-ink)" mask="url(#pb-m7-task-plus)"/>` +
    `</g>`,

  note:
    `<g class="pb-p pb-no-body">` +
      `<path d="M4.8 2.2h10.4a2.4 2.4 0 0 1 2.4 2.4v8.4l-4.6 4.8H4.8a2.4 2.4 0 0 1-2.4-2.4V4.6a2.4 2.4 0 0 1 2.4-2.4z" fill="var(--pb-ink)" mask="url(#pb-m7-note)"/>` +
      `<path class="pb-p pb-no-fold" d="M17.6 13.0h-3.1a1.5 1.5 0 0 0-1.5 1.5v3.3z" fill="var(--pb-mid)"/>` +
    `</g>`,

  terminal:
    `<rect x="1.6" y="2.5" width="16.8" height="15" rx="2.6" fill="var(--pb-ink)" mask="url(#pb-m7-win)"/>` +
    `<path d="M5.6 8.9l2.7 2.25-2.7 2.25" fill="none" stroke="var(--pb-ink)" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<rect class="pb-p pb-te-cursor" x="9.8" y="12.5" width="3.9" height="1.5" rx=".65" fill="var(--pb-ink)"/>`,

  hub:
    `<path d="M10 9.8L4.4 5.4M10 9.8l5.6-4.4M10 9.8v6.3" stroke="var(--pb-ink)" stroke-width="1.65" stroke-linecap="round"/>` +
    `<g class="pb-p pb-hb-n1"><circle cx="4.4" cy="5.4" r="2.45" fill="var(--pb-mid)"/></g>` +
    `<g class="pb-p pb-hb-n2"><circle cx="15.6" cy="5.4" r="2.45" fill="var(--pb-mid)"/></g>` +
    `<g class="pb-p pb-hb-n3"><circle cx="10" cy="16.1" r="2.45" fill="var(--pb-mid)"/></g>` +
    `<circle cx="10" cy="9.8" r="2.35" fill="var(--pb-ink)"/>`,

  canvas:
    `<g class="pb-p pb-cv-back"><rect x="7.0" y="2.6" width="11.2" height="8.5" rx="1.9" fill="var(--pb-soft)" mask="url(#pb-m7-cv-back)"/></g>` +
    `<g class="pb-p pb-cv-mid"><rect x="4.4" y="5.5" width="11.2" height="8.5" rx="1.9" fill="var(--pb-mid)" mask="url(#pb-m7-cv-mid)"/></g>` +
    `<g class="pb-p pb-cv-front"><rect x="1.8" y="8.4" width="11.2" height="8.5" rx="1.9" fill="var(--pb-ink)"/></g>`,

  grid:
    `<rect x="1.6" y="2.5" width="16.8" height="15" rx="2.6" fill="var(--pb-ink)" mask="url(#pb-m7-win)"/>` +
    `<g fill="var(--pb-mid)">` +
      `<rect x="3.4" y="7.0" width="6.1" height="4.0" rx="1.0"/>` +
      `<rect x="10.5" y="7.0" width="6.1" height="4.0" rx="1.0"/>` +
      `<rect x="3.4" y="11.8" width="6.1" height="4.0" rx="1.0"/>` +
      `<rect x="10.5" y="11.8" width="6.1" height="4.0" rx="1.0"/>` +
    `</g>` +
    `<rect class="pb-p pb-gd-active" x="3.4" y="7.0" width="6.1" height="4.0" rx="1.0" fill="var(--pb-ink)"/>`,

  settings:
    `<g class="pb-p pb-st-gear"><path fill-rule="evenodd" d="${GEAR_OUTER} M12.75 10 A2.75 2.75 0 1 0 7.25 10 A2.75 2.75 0 1 0 12.75 10 Z" fill="var(--pb-ink)"/></g>`,

  away:
    `<g class="pb-p pb-aw-puff" mask="url(#pb-m7-away-back)"><circle cx="14.4" cy="7.9" r="2.9" fill="var(--pb-mid)"/></g>` +
    `<g class="pb-p pb-aw-cloud" fill="var(--pb-ink)" mask="url(#pb-m7-away)">` +
      `<rect x="5.2" y="10.2" width="9.4" height="5.8" rx="1"/>` +
      `<circle cx="5.4" cy="12.6" r="3.4"/>` +
      `<circle cx="9.6" cy="9.5" r="4.3"/>` +
      `<circle cx="14.5" cy="12.8" r="3.2"/>` +
    `</g>`,

  /* ── Folder Strip ── */
  files:
    `<path d="M1.8 5.2a1.8 1.8 0 0 1 1.8-1.8h3.7c.48 0 .92.2 1.25.52l1.2 1.18h6.65a1.8 1.8 0 0 1 1.8 1.8v1.2H1.8z" fill="var(--pb-mid)"/>` +
    `<g class="pb-p pb-f-front"><path d="M1.8 7.9a1.6 1.6 0 0 1 1.6-1.6h13.2a1.6 1.6 0 0 1 1.6 1.6v7.3a1.8 1.8 0 0 1-1.8 1.8H3.6a1.8 1.8 0 0 1-1.8-1.8z" fill="var(--pb-ink)"/></g>`,

  changes:
    `<g class="pb-p pb-c-page"><path d="M4.0 2.2h6.8l3.2 3.2v10.4a1.8 1.8 0 0 1-1.8 1.8H4.0a1.8 1.8 0 0 1-1.8-1.8V4.0a1.8 1.8 0 0 1 1.8-1.8z" fill="var(--pb-ink)" mask="url(#pb-m7-changes-doc)"/></g>` +
    `<g class="pb-p pb-c-plus"><circle cx="15.0" cy="7.5" r="3.1" fill="var(--pb-ink)" mask="url(#pb-m7-chg-plus)"/></g>` +
    `<g class="pb-p pb-c-minus"><circle cx="15.0" cy="14.3" r="3.1" fill="var(--pb-ink)" mask="url(#pb-m7-chg-minus)"/></g>`,

  actions:
    `<g class="pb-p pb-a-btn"><rect x="2.2" y="2.2" width="15.6" height="15.6" rx="4.1" fill="var(--pb-mid)"/></g>` +
    `<path class="pb-p pb-a-play" d="M8.1 6.4v7.2a.68.68 0 0 0 1.04.58l5.5-3.6a.68.68 0 0 0 0-1.16l-5.5-3.6a.68.68 0 0 0-1.04.58z" fill="var(--pb-ink)"/>`,

  history:
    `<g class="pb-p pb-h-clock"><circle cx="10" cy="10" r="7.8" fill="var(--pb-ink)" mask="url(#pb-m7-clock-solid)"/><circle cx="10" cy="10" r="1.2" fill="var(--pb-mid)"/></g>`,

  /* ── Canvas Drawing Tools (11 · Crisp Line monochrome, still) ── */
  tl_select:
    `<path d="M5.2 3.1v11.7l3.1-2.9 2.1 4.4 1.5-.7-2.1-4.3 4.1-.4z" fill="none" stroke="var(--pb-ink)" stroke-width="1.6" stroke-linejoin="round"/>`,
  tl_hand:
    `<path d="M6.4 11.4V5.6a1.1 1.1 0 0 1 2.2 0v4.4V4.2a1.1 1.1 0 0 1 2.2 0v5.8V5.0a1.1 1.1 0 0 1 2.2 0v5.2V6.6a1.1 1.1 0 0 1 2.2 0v5.8a4.5 4.5 0 0 1-4.5 4.5h-.9a4.5 4.5 0 0 1-3.6-1.9L4.2 12a1.15 1.15 0 0 1 1.85-1.35z" fill="none" stroke="var(--pb-ink)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`,
  tl_text:
    `<path d="M4.2 5.4V3.8h11.6v1.6M10 3.8v12.4M7.4 16.2h5.2" fill="none" stroke="var(--pb-ink)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`,
  tl_sticky:
    `<path d="M4.4 2.8h11.2a1.6 1.6 0 0 1 1.6 1.6v8.2l-4.6 4.6H4.4a1.6 1.6 0 0 1-1.6-1.6V4.4a1.6 1.6 0 0 1 1.6-1.6z" fill="none" stroke="var(--pb-ink)" stroke-width="1.55" stroke-linejoin="round"/><path d="M12.6 17.2v-3.4a1.2 1.2 0 0 1 1.2-1.2h3.4" fill="none" stroke="var(--pb-mid)" stroke-width="1.55"/>`,
  tl_section:
    `<rect x="2.6" y="5.4" width="14.8" height="11.8" rx="2.4" fill="none" stroke="var(--pb-ink)" stroke-width="1.5" stroke-dasharray="2.6 2.1"/><rect x="2.6" y="2.2" width="7.2" height="2.0" rx="1" fill="var(--pb-ink)"/>`,
  tl_rect:
    `<rect x="2.8" y="3.8" width="14.4" height="12.4" rx="2.6" fill="none" stroke="var(--pb-ink)" stroke-width="1.65"/>`,
  tl_ellipse:
    `<ellipse cx="10" cy="10" rx="7.4" ry="6.2" fill="none" stroke="var(--pb-ink)" stroke-width="1.65"/>`,
  tl_diamond:
    `<path d="M10 2.6L17.4 10 10 17.4 2.6 10z" fill="none" stroke="var(--pb-ink)" stroke-width="1.65" stroke-linejoin="round"/>`,
  tl_arrow:
    `<path d="M4.0 16.0C5.8 10.6 9.0 7.4 14.5 5.4M11.1 4.4l4.4.8-1.4 4.2" fill="none" stroke="var(--pb-ink)" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>`,
  tl_pen:
    `<path d="M13.8 3.1l3.1 3.1-8.4 8.4-4.1 1.0 1.0-4.1z" fill="none" stroke="var(--pb-ink)" stroke-width="1.55" stroke-linejoin="round"/><path d="M11.9 5.0l3.1 3.1" stroke="var(--pb-mid)" stroke-width="1.5"/>`,
  tl_file:
    `<path d="M5.4 2.6h6.2l4.0 4.0v9.2a1.6 1.6 0 0 1-1.6 1.6H5.4a1.6 1.6 0 0 1-1.6-1.6V4.2a1.6 1.6 0 0 1 1.6-1.6z" fill="none" stroke="var(--pb-ink)" stroke-width="1.55" stroke-linejoin="round"/><path d="M11.6 2.6v4.0h4.0M6.8 10.8h6.4M6.8 13.6h4.2" fill="none" stroke="var(--pb-mid)" stroke-width="1.45" stroke-linecap="round"/>`,

  /* ── Finder / Files Pane (11 · Outlined 16px pages + solid internal marks) ── */
  fi_folder:
    `<path d="M2.2 5.4a1.6 1.6 0 0 1 1.6-1.6h3.5l1.4 1.5h7.5a1.6 1.6 0 0 1 1.6 1.6v8.0a1.6 1.6 0 0 1-1.6 1.6H3.8a1.6 1.6 0 0 1-1.6-1.6z" fill="var(--pb-mid)" fill-opacity=".28" stroke="var(--pb-ink)" stroke-width="1.45" stroke-linejoin="round"/>`,
  fi_folder_open:
    `<path d="M2.2 5.4a1.6 1.6 0 0 1 1.6-1.6h3.5l1.4 1.5h7.5a1.6 1.6 0 0 1 1.6 1.6v2.1H2.2z" fill="var(--pb-mid)" fill-opacity=".28" stroke="var(--pb-ink)" stroke-width="1.4" stroke-linejoin="round"/><path d="M3.1 9.0h14.4l-1.4 6.1a1.5 1.5 0 0 1-1.46 1.2H3.8a1.5 1.5 0 0 1-1.5-1.5z" fill="var(--pb-ink)" fill-opacity=".18" stroke="var(--pb-ink)" stroke-width="1.4" stroke-linejoin="round"/>`,
  fi_file:
    `<path d="M5.2 2.4h6.3l4.1 4.1v9.5a1.6 1.6 0 0 1-1.6 1.6H5.2a1.6 1.6 0 0 1-1.6-1.6V4a1.6 1.6 0 0 1 1.6-1.6z" fill="var(--pb-mid)" fill-opacity=".14" stroke="var(--pb-ink)" stroke-width="1.4" stroke-linejoin="round"/><path d="M11.5 2.4v4.1h4.1M6.6 10.2h6.6M6.6 13.0h4.4" fill="none" stroke="var(--pb-mid)" stroke-width="1.35" stroke-linecap="round"/>`,
  fi_code:
    `<path d="M5.2 2.4h6.3l4.1 4.1v9.5a1.6 1.6 0 0 1-1.6 1.6H5.2a1.6 1.6 0 0 1-1.6-1.6V4a1.6 1.6 0 0 1 1.6-1.6z" fill="var(--pb-mid)" fill-opacity=".14" stroke="var(--pb-mid)" stroke-width="1.35" stroke-linejoin="round"/><path d="M8.0 9.6L5.9 11.9l2.1 2.3M12.0 9.6l2.1 2.3-2.1 2.3M10.6 9.3l-1.2 5.2" fill="none" stroke="var(--pb-ink)" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/>`,
  fi_json:
    `<path d="M5.2 2.4h6.3l4.1 4.1v9.5a1.6 1.6 0 0 1-1.6 1.6H5.2a1.6 1.6 0 0 1-1.6-1.6V4a1.6 1.6 0 0 1 1.6-1.6z" fill="var(--pb-mid)" fill-opacity=".14" stroke="var(--pb-mid)" stroke-width="1.35" stroke-linejoin="round"/><path d="M8.4 9.1c-.9 0-1.3.4-1.3 1.2v.6c0 .5-.3.9-.9.9.6 0 .9.4.9.9v.6c0 .8.4 1.2 1.3 1.2M11.6 9.1c.9 0 1.3.4 1.3 1.2v.6c0 .5.3.9.9.9-.6 0-.9.4-.9.9v.6c0 .8-.4 1.2-1.3 1.2" fill="none" stroke="var(--pb-ink)" stroke-width="1.4" stroke-linecap="round"/>`,
  fi_md:
    `<path d="M5.2 2.4h6.3l4.1 4.1v9.5a1.6 1.6 0 0 1-1.6 1.6H5.2a1.6 1.6 0 0 1-1.6-1.6V4a1.6 1.6 0 0 1 1.6-1.6z" fill="var(--pb-mid)" fill-opacity=".14" stroke="var(--pb-mid)" stroke-width="1.35" stroke-linejoin="round"/><path d="M6.2 14.1V9.8l2.0 2.2 2.0-2.2v4.3M13.4 9.8v4.1m-1.3-1.3 1.3 1.4 1.3-1.4" fill="none" stroke="var(--pb-ink)" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>`,
  fi_image:
    `<path d="M5.2 2.4h6.3l4.1 4.1v9.5a1.6 1.6 0 0 1-1.6 1.6H5.2a1.6 1.6 0 0 1-1.6-1.6V4a1.6 1.6 0 0 1 1.6-1.6z" fill="var(--pb-mid)" fill-opacity=".14" stroke="var(--pb-mid)" stroke-width="1.35" stroke-linejoin="round"/><circle cx="7.6" cy="9.9" r="1.15" fill="var(--pb-ink)"/><path d="M5.4 15.1l2.9-3.0 1.9 1.8 1.5-1.5 2.5 2.7z" fill="var(--pb-ink)"/>`,
  fi_pdf:
    `<path d="M5.2 2.4h6.3l4.1 4.1v9.5a1.6 1.6 0 0 1-1.6 1.6H5.2a1.6 1.6 0 0 1-1.6-1.6V4a1.6 1.6 0 0 1 1.6-1.6z" fill="var(--pb-mid)" fill-opacity=".14" stroke="var(--pb-mid)" stroke-width="1.35" stroke-linejoin="round"/><rect x="4.6" y="9.8" width="10.8" height="4.8" rx="1.2" fill="var(--pb-ink)" mask="url(#pb-m7-fi-pdf-line)"/>`,
  fi_video:
    `<path d="M5.2 2.4h6.3l4.1 4.1v9.5a1.6 1.6 0 0 1-1.6 1.6H5.2a1.6 1.6 0 0 1-1.6-1.6V4a1.6 1.6 0 0 1 1.6-1.6z" fill="var(--pb-mid)" fill-opacity=".14" stroke="var(--pb-mid)" stroke-width="1.35" stroke-linejoin="round"/><path d="M8.3 9.5v4.9l4.1-2.45z" fill="var(--pb-ink)"/>`,
  fi_audio:
    `<path d="M5.2 2.4h6.3l4.1 4.1v9.5a1.6 1.6 0 0 1-1.6 1.6H5.2a1.6 1.6 0 0 1-1.6-1.6V4a1.6 1.6 0 0 1 1.6-1.6z" fill="var(--pb-mid)" fill-opacity=".14" stroke="var(--pb-mid)" stroke-width="1.35" stroke-linejoin="round"/><path d="M9.1 14.0V9.5l4.0-.9v4.1" fill="none" stroke="var(--pb-ink)" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/><circle cx="7.9" cy="14.2" r="1.4" fill="var(--pb-ink)"/><circle cx="11.9" cy="13.2" r="1.35" fill="var(--pb-ink)"/>`,
  fi_archive:
    `<path d="M5.2 2.4h6.3l4.1 4.1v9.5a1.6 1.6 0 0 1-1.6 1.6H5.2a1.6 1.6 0 0 1-1.6-1.6V4a1.6 1.6 0 0 1 1.6-1.6z" fill="var(--pb-mid)" fill-opacity=".14" stroke="var(--pb-mid)" stroke-width="1.35" stroke-linejoin="round"/><path d="M9.6 4.0v1.2M9.6 6.6v1.2M9.6 9.2v1.2" stroke="var(--pb-ink)" stroke-width="1.5" stroke-linecap="round"/><rect x="8.3" y="11.4" width="2.6" height="3.6" rx=".8" fill="var(--pb-ink)"/>`,
} as const;

export type PebbleName = keyof typeof PEBBLE_ART;

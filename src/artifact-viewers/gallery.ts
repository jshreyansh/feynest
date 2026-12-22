import { el, fileUrl, root, run } from "./common";
import { isImagePath, isVideoPath } from "../../shared/artifacts";

/**
 * A folder entry (`media/`): its pictures and videos as a grid; a click
 * opens one large, arrows move between them, Escape closes.
 */
run(async (cfg) => {
  const v = /^\.versions\/(\d+)\/$/.exec(cfg.root)?.[1];
  const res = await fetch(`/__feynest/files.json${v ? `?v=${v}` : ""}`);
  if (!res.ok) throw new Error("The artifact's files couldn't be listed");
  const prefix = cfg.entry.replace(/\/?$/, "/");
  const all = (await res.json()) as Array<{ path: string; size: number }>;
  // The entry may be one picture or video rather than a folder of them.
  const items = all.filter((f) => (prefix === "/" || f.path === cfg.entry || f.path.startsWith(prefix)) && (isImagePath(f.path) || isVideoPath(f.path)));
  if (!items.length) throw new Error(`No pictures or videos in ${cfg.entry}`);

  const grid = el("main", "fv-gallery");
  const tiles = items.map((item, i) => {
    const fig = el("figure", "fv-gitem");
    const url = fileUrl(cfg, item.path);
    if (isVideoPath(item.path)) {
      const video = el("video");
      video.src = `${url}#t=0.1`;
      video.muted = true;
      video.preload = "metadata";
      video.playsInline = true;
      fig.append(video, el("span", "fv-play", "▶"));
    } else {
      const img = el("img");
      img.src = url;
      img.loading = "lazy";
      img.alt = item.path.split("/").pop() ?? "";
      fig.append(img);
    }
    fig.onclick = () => open(i);
    grid.append(fig);
    return fig;
  });
  root().replaceChildren(grid);

  let lightbox: HTMLElement | null = null;
  let at = 0;
  const close = () => {
    lightbox?.remove();
    lightbox = null;
  };
  const open = (i: number) => {
    at = (i + items.length) % items.length;
    close();
    lightbox = el("div", "fv-lightbox");
    const item = items[at];
    const url = fileUrl(cfg, item.path);
    let media: HTMLElement;
    if (isVideoPath(item.path)) {
      const video = el("video");
      video.src = url;
      video.controls = true;
      video.autoplay = true;
      video.playsInline = true;
      media = video;
    } else {
      const img = el("img");
      img.src = url;
      media = img;
    }
    const caption = el("div", "fv-caption", `${item.path.split("/").pop()} · ${at + 1} of ${items.length}`);
    lightbox.append(media, caption);
    lightbox.onclick = (e) => {
      if (e.target === lightbox) close();
    };
    document.body.append(lightbox);
  };
  window.addEventListener("keydown", (e) => {
    if (!lightbox) return;
    if (e.key === "Escape") close();
    else if (e.key === "ArrowRight") open(at + 1);
    else if (e.key === "ArrowLeft") open(at - 1);
  });
  // Wait for the first pictures, so a capture isn't of empty boxes.
  await Promise.all(
    tiles.slice(0, 12).map(
      (t) =>
        new Promise<void>((resolve) => {
          const m = t.querySelector("img, video") as HTMLImageElement | HTMLVideoElement | null;
          if (!m) return resolve();
          const done = () => resolve();
          if (m instanceof HTMLImageElement && m.complete) return resolve();
          m.addEventListener(m instanceof HTMLImageElement ? "load" : "loadeddata", done, { once: true });
          m.addEventListener("error", done, { once: true });
          setTimeout(done, 4000);
        }),
    ),
  );
});

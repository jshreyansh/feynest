import { el, entryBase, fileUrl, root, run } from "./common";

/** A video entry: the player, with `poster.jpg` or `poster.png` beside it if there is one. */
run(async (cfg) => {
  const video = el("video", "fv-video");
  video.src = fileUrl(cfg, cfg.entry);
  video.controls = true;
  video.playsInline = true;
  video.preload = "metadata";
  for (const name of ["poster.jpg", "poster.png", "poster.webp"]) {
    const url = fileUrl(cfg, entryBase(cfg) + name);
    const head = await fetch(url, { method: "HEAD" }).catch(() => null);
    if (head?.ok) {
      video.poster = url;
      break;
    }
  }
  const page = el("main", "fv-video-page");
  page.append(video);
  root().replaceChildren(page);
  await new Promise<void>((resolve) => {
    video.addEventListener("loadeddata", () => resolve(), { once: true });
    video.addEventListener("error", () => resolve(), { once: true });
    setTimeout(resolve, 4000);
  });
});

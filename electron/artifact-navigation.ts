import type { WebContents } from "electron";
import { parseArtifactUrl } from "./artifacts";

/** Keep artifact navigation inside its origin; never delegate it to an external browser. */
export function guardArtifactContents(contents: WebContents): void {
  const stayHome = (event: { preventDefault(): void }, url: string) => {
    const owner = contents.isDestroyed() ? null : parseArtifactUrl(contents.getURL())?.key;
    const target = parseArtifactUrl(url);
    if (target && (!owner || target.key === owner)) return;
    event.preventDefault();
  };
  contents.on("will-navigate", stayHome);
  contents.on("will-redirect", stayHome);
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
}

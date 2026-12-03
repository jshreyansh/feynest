type SelectAllInputLike = Pick<
  Electron.Input,
  "type" | "key" | "meta" | "control" | "alt" | "shift"
>;

type SelectAllContents = Pick<
  Electron.WebContents,
  "id" | "getType" | "hostWebContents" | "selectAll" | "send"
>;

/** The menu accelerator also fires inside guests, outside the host DOM. */
export function routeSelectAll(
  host: SelectAllContents,
  focused: SelectAllContents | null,
): "browser" | "host" | "ignored" {
  if (focused && focused.id !== host.id) {
    if (focused.getType() !== "webview" || focused.hostWebContents?.id !== host.id) {
      return "ignored";
    }
    focused.selectAll();
    return "browser";
  }

  // Keep the renderer's input/contenteditable and xterm selection semantics.
  host.send("menu:select-all");
  return "host";
}

export function isSelectAllShortcutInput(
  input: SelectAllInputLike,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (input.type !== "keyDown") {
    return false;
  }

  if (input.alt || input.shift) {
    return false;
  }

  if (input.key.toLowerCase() !== "a") {
    return false;
  }

  if (platform === "darwin") {
    return input.meta && !input.control;
  }

  return input.control && !input.meta;
}

/** Guest key events never reach the host renderer's contextual handler. */
export function handleGuestSelectAll(
  event: { preventDefault(): void },
  input: SelectAllInputLike,
  guest: Pick<Electron.WebContents, "selectAll">,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!isSelectAllShortcutInput(input, platform)) return false;
  event.preventDefault();
  guest.selectAll();
  return true;
}

import { ipcRenderer } from "electron";
import { performContextualSelectAll } from "../../src/utils/contextualSelectAll";
ipcRenderer.on("menu:select-all", () => {
  performContextualSelectAll(document.activeElement, () => {
    document.documentElement.dataset.terminalSelected = "yes";
    return true;
  });
});
// A menu click is separate from a synthesized keyboard chord.
window.addEventListener("qa:menu-select-all", () => { void ipcRenderer.invoke("qa:menu-select-all"); });

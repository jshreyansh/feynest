import test from "node:test";
import assert from "node:assert/strict";

const STORAGE_KEY = "feynest-preferences";

function installLocalStorage(initialValue?: string) {
  const backingStore = new Map<string, string>();
  if (initialValue !== undefined) {
    backingStore.set(STORAGE_KEY, initialValue);
  }

  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem(key: string) {
        return backingStore.get(key) ?? null;
      },
      setItem(key: string, value: string) {
        backingStore.set(key, value);
      },
      removeItem(key: string) {
        backingStore.delete(key);
      },
      clear() {
        backingStore.clear();
      },
    },
  });
}

async function loadPreferencesStoreModule(tag: string) {
  return import(`../src/stores/preferencesStore.ts?${tag}`);
}

test("preferences defaults", async () => {
  installLocalStorage();

  const { usePreferencesStore } = await loadPreferencesStoreModule("default-off");

  assert.equal(usePreferencesStore.getState().terminalRenderer, "webgl");
  assert.equal(usePreferencesStore.getState().completionGlowEnabled, false);
  assert.equal(usePreferencesStore.getState().canvasBackgroundImage, null);
  assert.deepEqual(usePreferencesStore.getState().wallpaperLook, { dim: 30, blur: 0, fadeStrength: 60, fadeHeight: 35, showGrid: true });
});

test("preferences drop the removed canvas opacity on load, and keep the wallpaper's look", async () => {
  installLocalStorage(JSON.stringify({ canvasOpacity: 24, wallpaperLook: { dim: 55, blur: 6, fadeStrength: 0, fadeHeight: 40, showGrid: false } }));

  const { usePreferencesStore } = await loadPreferencesStoreModule("wallpaper-look");

  assert.equal("canvasOpacity" in usePreferencesStore.getState(), false);
  assert.deepEqual(usePreferencesStore.getState().wallpaperLook, { dim: 55, blur: 6, fadeStrength: 0, fadeHeight: 40, showGrid: false });
  usePreferencesStore.getState().setWallpaperLook({ dim: 500 });
  assert.equal(usePreferencesStore.getState().wallpaperLook.dim, 90);
});

test("preferences drop the removed animation-blur setting on load", async () => {
  installLocalStorage(JSON.stringify({ animationBlur: 1.5 }));

  const { usePreferencesStore } = await loadPreferencesStoreModule("blur-removed");

  assert.equal("animationBlur" in usePreferencesStore.getState(), false);
});

test("preferences stores and retrieves cliCommands", async () => {
  installLocalStorage();

  const { usePreferencesStore } = await loadPreferencesStoreModule("cli-commands");
  const store = usePreferencesStore.getState();

  assert.deepEqual(store.cliCommands, {});

  store.setCli("claude", { command: "/usr/local/bin/claude", args: [] });
  assert.deepEqual(usePreferencesStore.getState().cliCommands, {
    claude: { command: "/usr/local/bin/claude", args: [] },
  });

  const raw = JSON.parse(localStorage.getItem("feynest-preferences")!);
  assert.deepEqual(raw.cliCommands, {
    claude: { command: "/usr/local/bin/claude", args: [] },
  });

  store.setCli("claude", null);
  assert.deepEqual(usePreferencesStore.getState().cliCommands, {});
});

test("preferences persist terminal renderer mode and default to webgl for unknown values", async () => {
  installLocalStorage(
    JSON.stringify({
      terminalRenderer: "mystery-backend",
    }),
  );

  const { usePreferencesStore } = await loadPreferencesStoreModule(
    "terminal-renderer",
  );
  const store = usePreferencesStore.getState();

  assert.equal(store.terminalRenderer, "webgl");

  store.setTerminalRenderer("webgl");
  assert.equal(usePreferencesStore.getState().terminalRenderer, "webgl");

  const raw = JSON.parse(localStorage.getItem("feynest-preferences")!);
  assert.equal(raw.terminalRenderer, "webgl");
});

test("preferences ignore removed smart render settings while preserving supported values", async () => {
  installLocalStorage(JSON.stringify({
    smartRenderEnabled: false,
    terminalFontSize: 15,
  }));

  const { usePreferencesStore } = await loadPreferencesStoreModule("smart-render-removed");
  const store = usePreferencesStore.getState();

  assert.equal("smartRenderEnabled" in store, false);
  assert.equal(store.terminalFontSize, 15);

  store.setTerminalFontSize(16);

  const raw = JSON.parse(localStorage.getItem("feynest-preferences")!);
  assert.equal("smartRenderEnabled" in raw, false);
  assert.equal(raw.terminalFontSize, 16);
});

test("preferences default terminal size defaults to null (fresh install)", async () => {
  installLocalStorage();
  const { usePreferencesStore } = await loadPreferencesStoreModule(
    "default-terminal-size-fresh",
  );
  assert.equal(usePreferencesStore.getState().defaultTerminalSize, null);
});

test("preferences persist and sanitize defaultTerminalSize", async () => {
  installLocalStorage();
  const { usePreferencesStore } = await loadPreferencesStoreModule(
    "default-terminal-size-set",
  );
  const store = usePreferencesStore.getState();

  // Normal value — writes through.
  store.setDefaultTerminalSize({ w: 820, h: 560 });
  assert.deepEqual(
    usePreferencesStore.getState().defaultTerminalSize,
    { w: 820, h: 560 },
  );
  const persistedA = JSON.parse(localStorage.getItem("feynest-preferences")!);
  assert.deepEqual(persistedA.defaultTerminalSize, { w: 820, h: 560 });

  // Fractional values get rounded by the sanitizer.
  store.setDefaultTerminalSize({ w: 640.4, h: 480.9 });
  assert.deepEqual(
    usePreferencesStore.getState().defaultTerminalSize,
    { w: 640, h: 481 },
  );

  // Implausible values are rejected → stored as null so the caller falls
  // back to the panel-aware computed default instead of a broken size.
  store.setDefaultTerminalSize({ w: 10, h: 10 });
  assert.equal(usePreferencesStore.getState().defaultTerminalSize, null);

  // Explicit null resets.
  store.setDefaultTerminalSize({ w: 900, h: 600 });
  store.setDefaultTerminalSize(null);
  assert.equal(usePreferencesStore.getState().defaultTerminalSize, null);
});

test("preferences ignore corrupt defaultTerminalSize on load", async () => {
  installLocalStorage(
    JSON.stringify({
      defaultTerminalSize: { w: "huge", h: null },
    }),
  );
  const { usePreferencesStore } = await loadPreferencesStoreModule(
    "default-terminal-size-corrupt",
  );
  assert.equal(usePreferencesStore.getState().defaultTerminalSize, null);
});

test("preferences persist completed terminal edge glow toggle", async () => {
  installLocalStorage();

  const { usePreferencesStore } = await loadPreferencesStoreModule(
    "completion-glow-toggle",
  );
  const store = usePreferencesStore.getState();

  assert.equal(store.completionGlowEnabled, false);

  store.setCompletionGlowEnabled(true);
  assert.equal(usePreferencesStore.getState().completionGlowEnabled, true);

  const raw = JSON.parse(localStorage.getItem("feynest-preferences")!);
  assert.equal(raw.completionGlowEnabled, true);
});

test("preferences persist and sanitize worktree compact columns", async () => {
  installLocalStorage(
    JSON.stringify({
      worktreeCompactColumns: 12,
    }),
  );

  const { usePreferencesStore } = await loadPreferencesStoreModule(
    "worktree-compact-columns",
  );
  const store = usePreferencesStore.getState();

  assert.equal(store.worktreeCompactColumns, 6);

  store.setWorktreeCompactColumns(2.4);
  assert.equal(usePreferencesStore.getState().worktreeCompactColumns, 2);

  const raw = JSON.parse(localStorage.getItem("feynest-preferences")!);
  assert.equal(raw.worktreeCompactColumns, 2);
});

test("Don't ask here for agent instructions is kept per project, across a restart", async () => {
  installLocalStorage();
  const { usePreferencesStore } = await loadPreferencesStoreModule("instructions-declined");
  usePreferencesStore.getState().declineInstructions("/work/notes");
  usePreferencesStore.getState().declineInstructions("/work/notes");
  assert.deepEqual(usePreferencesStore.getState().instructionsDeclined, ["/work/notes"]);

  const saved = localStorage.getItem(STORAGE_KEY)!;
  installLocalStorage(saved);
  const reloaded = await loadPreferencesStoreModule("instructions-declined-reload");
  assert.deepEqual(reloaded.usePreferencesStore.getState().instructionsDeclined, ["/work/notes"]);

  installLocalStorage(JSON.stringify({ instructionsDeclined: ["/a", 7, "", "/a", null] }));
  const corrupt = await loadPreferencesStoreModule("instructions-declined-corrupt");
  assert.deepEqual(corrupt.usePreferencesStore.getState().instructionsDeclined, ["/a"]);
});

test("agents compact themselves at 250k by default; Off and a chosen size are kept, anything else isn't", async () => {
  installLocalStorage();
  const { usePreferencesStore } = await loadPreferencesStoreModule("auto-compact-default");
  assert.equal(usePreferencesStore.getState().agentAutoCompactAt, 250_000);
  usePreferencesStore.getState().setAgentAutoCompactAt(null);
  assert.equal(JSON.parse(localStorage.getItem("feynest-preferences")!).agentAutoCompactAt, null);
  usePreferencesStore.getState().setAgentAutoCompactAt(123);
  assert.equal(usePreferencesStore.getState().agentAutoCompactAt, null);

  installLocalStorage(JSON.stringify({ agentAutoCompactAt: null }));
  const off = await loadPreferencesStoreModule("auto-compact-off");
  assert.equal(off.usePreferencesStore.getState().agentAutoCompactAt, null);
  installLocalStorage(JSON.stringify({ agentAutoCompactAt: 400_000 }));
  const chosen = await loadPreferencesStoreModule("auto-compact-chosen");
  assert.equal(chosen.usePreferencesStore.getState().agentAutoCompactAt, 400_000);
  installLocalStorage(JSON.stringify({ agentAutoCompactAt: 5 }));
  const bad = await loadPreferencesStoreModule("auto-compact-bad");
  assert.equal(bad.usePreferencesStore.getState().agentAutoCompactAt, 250_000);
});


test("manager appearance persists independently from canvas and drops removed visibility settings", async () => {
  installLocalStorage(JSON.stringify({
    canvasBackgroundImage: "tc-attachment://local/canvas.png",
    wallpaperLook: { dim: 55 },
    managerWallpaperLook: { blur: 9, fadeHeight: 500, showGrid: true },
    managerSurfaceOpacity: -1,
    managerTextOpacity: 900,
  }));
  const { usePreferencesStore } = await loadPreferencesStoreModule("manager-appearance");
  const store = usePreferencesStore.getState();
  assert.equal(store.managerWallpaperLook.blur, 9);
  assert.equal(store.managerWallpaperLook.fadeHeight, 100);
  assert.equal(store.managerWallpaperLook.showGrid, false);
  store.setManagerBackgroundImage("tc-attachment://local/manager.png");
  store.setManagerWallpaperLook({ dim: 20, blur: 8, fadeStrength: 70, fadeHeight: 60 });
  const saved = JSON.parse(localStorage.getItem(STORAGE_KEY)!);
  assert.equal("managerSurfaceOpacity" in saved, false);
  assert.equal("managerTextOpacity" in saved, false);
  assert.equal(saved.canvasBackgroundImage, "tc-attachment://local/canvas.png");
  assert.equal(saved.wallpaperLook.dim, 55);
  assert.equal(saved.managerBackgroundImage, "tc-attachment://local/manager.png");
  assert.equal(saved.managerWallpaperLook.blur, 8);
  store.setManagerBackgroundImage("https://example.com/unselected.png");
  assert.equal(usePreferencesStore.getState().managerBackgroundImage, saved.managerBackgroundImage);
  store.setManagerBackgroundImage(null);
  assert.equal(JSON.parse(localStorage.getItem(STORAGE_KEY)!).managerBackgroundImage, null);
});

test("Codex permission default is unset for new users and explicit choices persist (T-94)", async () => {
  installLocalStorage();
  const { usePreferencesStore } = await loadPreferencesStoreModule("codex-default-t94");
  assert.equal(usePreferencesStore.getState().codexFullAccess, null);
  usePreferencesStore.getState().setCodexFullAccess(true);
  assert.equal(JSON.parse(localStorage.getItem(STORAGE_KEY)!).codexFullAccess, true);
  const reloaded = await loadPreferencesStoreModule("codex-reloaded-t94");
  assert.equal(reloaded.usePreferencesStore.getState().codexFullAccess, true);
  reloaded.usePreferencesStore.getState().setCodexFullAccess(false);
  assert.equal(JSON.parse(localStorage.getItem(STORAGE_KEY)!).codexFullAccess, false);
});

test("Antigravity permission default is unset for new users and explicit choices persist (T-95)", async () => {
  installLocalStorage();
  const { usePreferencesStore } = await loadPreferencesStoreModule("agy-default-t95");
  assert.equal(usePreferencesStore.getState().antigravityFullAccess, null);
  usePreferencesStore.getState().setAntigravityFullAccess(true);
  assert.equal(JSON.parse(localStorage.getItem(STORAGE_KEY)!).antigravityFullAccess, true);
  const reloaded = await loadPreferencesStoreModule("agy-reloaded-t95");
  assert.equal(reloaded.usePreferencesStore.getState().antigravityFullAccess, true);
  reloaded.usePreferencesStore.getState().setAntigravityFullAccess(false);
  assert.equal(JSON.parse(localStorage.getItem(STORAGE_KEY)!).antigravityFullAccess, false);
});

test("T-97: agentPrefs migrates legacy codexFullAccess/antigravityFullAccess and persists generic agents", async () => {
  installLocalStorage();
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ codexFullAccess: true, antigravityFullAccess: false }),
  );
  const loaded = await loadPreferencesStoreModule("agent-prefs-migrate-t97");
  assert.equal(loaded.usePreferencesStore.getState().agentPrefs.codex?.fullAccess, true);
  assert.equal(loaded.usePreferencesStore.getState().agentPrefs.antigravity?.fullAccess, false);
  assert.equal(loaded.resolveAgentFullAccess(loaded.usePreferencesStore.getState(), "codex"), true);
  assert.equal(loaded.resolveAgentFullAccess(loaded.usePreferencesStore.getState(), "antigravity"), false);
  assert.equal(loaded.resolveAgentFullAccess(loaded.usePreferencesStore.getState(), "opencode"), null);

  loaded.usePreferencesStore.getState().setAgentFullAccess("opencode", true);
  assert.equal(loaded.resolveAgentFullAccess(loaded.usePreferencesStore.getState(), "opencode"), true);
  const saved = JSON.parse(localStorage.getItem(STORAGE_KEY)!);
  assert.equal(saved.agentPrefs.opencode.fullAccess, true);

  const reloaded = await loadPreferencesStoreModule("agent-prefs-reloaded-t97");
  assert.equal(reloaded.resolveAgentFullAccess(reloaded.usePreferencesStore.getState(), "opencode"), true);
  assert.equal(reloaded.resolveAgentFullAccess(reloaded.usePreferencesStore.getState(), "codex"), true);
});

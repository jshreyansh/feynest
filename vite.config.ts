import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import electron from "vite-plugin-electron";
import renderer from "vite-plugin-electron-renderer";
import fs from "fs";
import path from "path";
import {
  build as esbuild,
  context as esbuildCtx,
  transform as esbuildTransform,
  type Plugin as EsbuildPlugin,
} from "esbuild";
import { ensureCliLauncher } from "./electron/cli-launchers";
import { buildConnector } from "./feynest-bridge/native/build.mjs";
import { buildWorkerDaemonHelper } from "./electron/worker-daemon/native/build.mjs";
import { copyKitFonts, generateKitTokensCss } from "./src/artifact-kit/generate-tokens";

/**
 * `entry` is the app's own preload; `guest` is the observer injected into pages
 * loaded in browser nodes. They are built the same way but are emphatically not
 * the same thing — the guest runs inside pages the user is logged into and
 * exposes no bridge at all (electron/browser-observer-preload.ts).
 */
function buildPreload(entry: string, outfile: string, extraExternal: string[] = []): Plugin {
  const opts = {
    entryPoints: [entry],
    outfile,
    format: "cjs" as const,
    platform: "node" as const,
    bundle: true,
    external: ["electron", ...extraExternal],
  };
  return {
    name: `build-preload:${path.basename(outfile)}`,
    async buildStart() {
      if (this.meta.watchMode) {
        const ctx = await esbuildCtx(opts);
        await ctx.watch();
      } else {
        await esbuild({ ...opts, minify: true, target: "node20" });
      }
    },
  };
}

/** esbuild plugin: after write, create the platform-appropriate CLI launcher. */
function cliSymlinkPlugin(outfile: string): EsbuildPlugin {
  const jsPath = path.resolve(outfile);
  return {
    name: "cli-symlink",
    setup(build) {
      build.onEnd(() => {
        ensureCliLauncher(jsPath);
      });
    },
  };
}

/**
 * Drop CLI launchers whose target no longer exists.
 *
 * `cliSymlinkPlugin` only ever adds one, and `dist-cli` is never cleaned, so a
 * CLI that gets renamed or removed leaves its launcher behind pointing at
 * nothing. That is invisible until packaging: electron-builder copies
 * `dist-cli` into the bundle and `codesign` walks it, and a dangling symlink
 * fails the whole signed build with an ENOENT naming a path that has not
 * existed for weeks — which is exactly how the `termcanvas` launcher failed the
 * first notarized build after the rename.
 *
 * A dangling symlink in a build output is always wrong, so this prunes rather
 * than special-casing any particular name.
 */
function pruneStaleCliLaunchers(): Plugin {
  return {
    name: "prune-stale-cli-launchers",
    buildStart() {
      for (const dir of ["dist-cli", "dist-cli/agent-shims"]) {
        let entries: string[];
        try {
          entries = fs.readdirSync(dir);
        } catch {
          continue; // Nothing built yet; the CLI plugins create it.
        }
        for (const name of entries) {
          const target = path.join(dir, name);
          try {
            if (!fs.lstatSync(target).isSymbolicLink()) continue;
            // existsSync follows the link, so false here means it dangles.
            if (fs.existsSync(target)) continue;
            fs.unlinkSync(target);
            console.log(`[prune-stale-cli-launchers] removed ${target}`);
          } catch {
            // A launcher that cannot be inspected or removed is left alone;
            // failing the build over cleanup would be worse than the mess.
          }
        }
      }
    },
  };
}

function buildCli(): Plugin {
  const outfile = "dist-cli/feyn.js";
  const opts = {
    entryPoints: ["cli/feynest.ts"],
    outfile,
    format: "esm" as const,
    platform: "node" as const,
    bundle: true,
    banner: { js: "#!/usr/bin/env node" },
    plugins: [cliSymlinkPlugin(outfile)],
  };
  return {
    name: "build-cli",
    async buildStart() {
      if (this.meta.watchMode) {
        const ctx = await esbuildCtx(opts);
        await ctx.watch();
      } else {
        await esbuild({ ...opts, minify: true, target: "node20" });
      }
    },
  };
}

/** What Feynest's git hooks run to look for secrets (electron/secret-shield). .mjs, so an older Node reads it as a module. */
function buildGitShield(): Plugin {
  const opts = {
    entryPoints: ["cli/git-shield.ts"],
    outfile: "dist-cli/git-shield.mjs",
    format: "esm" as const,
    platform: "node" as const,
    bundle: true,
  };
  return {
    name: "build-git-shield",
    async buildStart() {
      if (this.meta.watchMode) {
        const ctx = await esbuildCtx(opts);
        await ctx.watch();
      } else {
        await esbuild({ ...opts, minify: true, target: "node20" });
      }
    },
  };
}

/**
 * Axiom's built-in roles (dev, reviewer, qa, designer, janitor, lead) are
 * Markdown files its loader reads at run time, from `roles/builtin` next to
 * the bundle (axiom/src/roles/loader.ts). Bundling doesn't carry them, so
 * they are copied; the app ships dist-cli whole, and its main process reads
 * the same copy (AXIOM_BUILTIN_ROLES_DIR in electron/main.ts). Without
 * this, a packaged Axiom knew no roles at all (0.40.0).
 */
function copyAxiomRoles(): void {
  const from = "axiom/src/roles/builtin";
  const to = "dist-cli/roles/builtin";
  fs.rmSync(to, { recursive: true, force: true });
  fs.mkdirSync(to, { recursive: true });
  for (const name of fs.readdirSync(from)) {
    if (name.endsWith(".md")) fs.copyFileSync(path.join(from, name), path.join(to, name));
  }
}

function buildAxiom(): Plugin {
  const outfile = "dist-cli/axiom.js";
  const opts = {
    entryPoints: ["axiom/src/cli.ts"],
    outfile,
    format: "esm" as const,
    platform: "node" as const,
    bundle: true,
    banner: { js: "#!/usr/bin/env node" },
    plugins: [cliSymlinkPlugin(outfile)],
  };
  return {
    name: "build-axiom",
    async buildStart() {
      copyAxiomRoles();
      if (this.meta.watchMode) {
        const ctx = await esbuildCtx(opts);
        await ctx.watch();
      } else {
        await esbuild({ ...opts, minify: true, target: "node20" });
      }
    },
  };
}

function buildBrowse(): Plugin {
  const outfile = "dist-cli/browse.js";
  const opts = {
    entryPoints: ["browse/src/cli.ts"],
    outfile,
    format: "esm" as const,
    platform: "node" as const,
    bundle: true,
    banner: { js: "#!/usr/bin/env node" },
    external: ["playwright"],
    plugins: [cliSymlinkPlugin(outfile)],
  };
  return {
    name: "build-browse",
    async buildStart() {
      if (this.meta.watchMode) {
        const ctx = await esbuildCtx(opts);
        await ctx.watch();
      } else {
        await esbuild({ ...opts, minify: true, target: "node20" });
      }
    },
  };
}

/**
 * The feynest-bridge MCP server. It has its own `pnpm build` in
 * feynest-bridge/build.ts, but nothing invoked it from the root build, so a
 * clean checkout packaged an app whose bridge binary didn't exist — and
 * main.ts's getFeynestBridgeCliPath() fails soft, leaving every Claude
 * terminal with no feynest-bridge tools and no error. Building it here, in
 * the same place as the CLIs, means `pnpm build` alone is enough for
 * electron-builder to find everything it copies.
 *
 * No cliSymlinkPlugin: this is never on PATH, it's spawned by absolute path.
 * Nothing external either — see the note in feynest-bridge/build.ts.
 */
function buildFeynestBridge(): Plugin {
  const opts = {
    entryPoints: ["feynest-bridge/src/cli.ts"],
    outfile: "feynest-bridge/dist/feynest-bridge.js",
    format: "esm" as const,
    platform: "node" as const,
    bundle: true,
    target: "node20",
    banner: { js: "#!/usr/bin/env node" },
  };
  return {
    name: "build-feynest-bridge",
    async buildStart() {
      // The native connector agents run in its place (feynest-bridge/native/feynest-mcp.c).
      buildConnector("feynest-bridge/dist/feynest-mcp");
      if (this.meta.watchMode) {
        const ctx = await esbuildCtx(opts);
        await ctx.watch();
      } else {
        await esbuild({ ...opts, minify: true });
      }
    },
  };
}

function buildAgentShims(): Plugin {
  const shimNames = ["codex", "claude", "opencode", "agy"] as const;
  const buildOptions = shimNames.map((name) => {
    const outfile = `dist-cli/agent-shims/${name}.js`;
    return {
      entryPoints: [`cli/agent-shims/${name}.ts`],
      outfile,
      format: "esm" as const,
      platform: "node" as const,
      bundle: true,
      banner: { js: "#!/usr/bin/env node" },
      plugins: [cliSymlinkPlugin(outfile)],
    };
  });

  return {
    name: "build-agent-shims",
    async buildStart() {
      fs.mkdirSync("dist-cli/agent-shims", { recursive: true });
      // dist-cli is never cleaned, so a shim dropped from the list (gemini,
      // retired in T-91) would stay on PATH in every terminal and in the
      // packaged app. Remove what is no longer built, with its launcher.
      const keep = new Set<string>(shimNames);
      for (const entry of fs.readdirSync("dist-cli/agent-shims")) {
        const name = entry.replace(/\.(js|cmd)$/, "");
        if (keep.has(name)) continue;
        fs.rmSync(path.join("dist-cli/agent-shims", entry), { force: true });
        console.log(`[build-agent-shims] removed dist-cli/agent-shims/${entry}`);
      }
      if (this.meta.watchMode) {
        for (const opts of buildOptions) {
          const ctx = await esbuildCtx(opts);
          await ctx.watch();
        }
      } else {
        await Promise.all(buildOptions.map((opts) => esbuild({ ...opts, minify: true, target: "node20" })));
      }
    },
  };
}

/**
 * The artifacts' built-in viewers (docs/architecture/artifacts.md, piece 10):
 * Markdown, slides, Vega-Lite charts, Mermaid, 3D, gallery and video, each
 * its own browser bundle in dist-electron/artifact-viewers/, split so shared
 * code and each library load only when an artifact's page asks for them.
 * Served by main under feynest-artifact://<key>/__feynest/viewers/, never
 * from a CDN, and never loaded by the app's own window.
 */
function buildArtifactViewers(): Plugin {
  const dir = "src/artifact-viewers";
  const opts = {
    entryPoints: ["markdown", "slides", "chart", "mermaid", "model", "gallery", "video", "board"].map((v) => `${dir}/${v}.ts`).concat(`${dir}/viewer.css`),
    outdir: "dist-electron/artifact-viewers",
    format: "esm" as const,
    platform: "browser" as const,
    target: "chrome130",
    bundle: true,
    splitting: true,
    minify: true,
    legalComments: "linked" as const,
    chunkNames: "chunks/[name]-[hash]",
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "warning" as const,
  };
  const kitOutDir = "dist-electron/artifact-kit/v1";
  const kitBootOpts = {
    entryPoints: ["src/artifact-kit/boot.ts"],
    outfile: `${kitOutDir}/boot.js`,
    format: "iife" as const,
    platform: "browser" as const,
    target: "chrome130",
    bundle: true,
    minify: true,
    legalComments: "linked" as const,
    logLevel: "warning" as const,
  };
  const kitEsmOpts = {
    entryPoints: ["preact", "icons", "charts", "mermaid", "feynest-ui"].map((m) => `src/artifact-kit/${m}.ts`),
    outdir: kitOutDir,
    format: "esm" as const,
    platform: "browser" as const,
    target: "chrome130",
    bundle: true,
    splitting: true,
    minify: true,
    legalComments: "linked" as const,
    chunkNames: "chunks/[name]-[hash]",
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "warning" as const,
  };
  const emitStaticKitAssets = () => {
    fs.mkdirSync(kitOutDir, { recursive: true });
    const tokensCss = generateKitTokensCss(path.resolve("docs/design-system/tokens.json"));
    fs.writeFileSync(path.join(kitOutDir, "tokens.css"), tokensCss, "utf8");
    fs.copyFileSync(path.resolve("src/artifact-kit/base.css"), path.join(kitOutDir, "base.css"));
    copyKitFonts(path.resolve("."), path.join(kitOutDir, "fonts"));
  };
  return {
    name: "build-artifact-viewers",
    async buildStart() {
      emitStaticKitAssets();
      if (this.meta.watchMode) {
        const [ctx, bootCtx, esmCtx] = await Promise.all([
          esbuildCtx(opts),
          esbuildCtx(kitBootOpts),
          esbuildCtx(kitEsmOpts),
        ]);
        await Promise.all([ctx.watch(), bootCtx.watch(), esmCtx.watch()]);
      } else {
        await Promise.all([esbuild(opts), esbuild(kitBootOpts), esbuild(kitEsmOpts)]);
      }
    },
  };
}

function cleanDistElectron(): Plugin {
  let cleaned = false;
  return {
    name: "clean-dist-electron",
    buildStart() {
      if (cleaned) return;
      cleaned = true;
      fs.rmSync("dist-electron", { recursive: true, force: true });
    },
  };
}

function buildWorkerDaemonNative(): Plugin {
  return {
    name: "build-worker-daemon-native",
    buildStart() {
      // Native universal macOS worker daemon helper (zero Electron RunAsNode dependency).
      buildWorkerDaemonHelper("dist-electron/feynest-worker-daemon");
    },
  };
}

const MINIFIED_LEADING_IMPORT_RE =
  /^import(?:(["'][^"'\r\n]+["'])|([^"';\r\n]+?)from(["'][^"'\r\n]+["']));?/;

/**
 * Restores a single space and newline on esbuild-minified leading static
 * `import` statements (`import"./chunk.js";` -> `import "./chunk.js";\n`) so
 * static-import scanners (`eval/perf/weight-bench.mjs` `resolveStaticJsImports`
 * and `scripts/check-package-size.cjs`) continue tracing every chunk and
 * external dependency accurately while keeping the entire chunk body minified.
 */
function formatLeadingStaticImports(code: string): string {
  let offset = 0;
  const formatted: string[] = [];
  while (offset < code.length) {
    const match = MINIFIED_LEADING_IMPORT_RE.exec(code.slice(offset));
    if (!match) break;
    offset += match[0].length;
    if (match[1]) {
      formatted.push(`import ${match[1]};\n`);
    } else {
      const clause = match[2].replace(/\*as\b/g, "* as").trim();
      formatted.push(`import ${clause} from ${match[3]};\n`);
    }
  }
  if (formatted.length === 0) return code;
  return `${formatted.join("")}${code.slice(offset)}`;
}

/**
 * Vite disables `minifyWhitespace` on `build.lib` ES-module outputs (`isEsLibBuild`)
 * to preserve pure annotations for downstream bundlers. Electron's main process
 * is an application entry, not a published library, so running an esbuild
 * minify pass in production builds shrinks `dist-electron/main-*.js` by ~1.5 MB
 * (~32%) while preserving readable leading static `import` lines.
 */
function minifyElectronEsmChunks(): Plugin {
  return {
    name: "minify-electron-esm-chunks",
    apply: "build",
    async generateBundle(_options, bundle) {
      if (this.meta.watchMode) return;
      for (const item of Object.values(bundle)) {
        if (item.type !== "chunk" || !item.fileName.endsWith(".js")) continue;
        const result = await esbuildTransform(item.code, {
          loader: "js",
          format: "esm",
          target: "node20",
          minify: true,
        });
        item.code = formatLeadingStaticImports(result.code);
      }
    },
  };
}

export default defineConfig(({ command }) => {
  const isBuild = command === "build";
  return {
  plugins: [
    react(),
    tailwindcss(),
    cleanDistElectron(),
    buildPreload("electron/preload.ts", "dist-electron/preload.cjs"),
    buildPreload("electron/memory-search/worker.ts", "dist-electron/memory-worker.cjs"),
    buildPreload("electron/worker-daemon/server.ts", "dist-electron/worker-daemon.cjs", ["node-pty"]),
    buildWorkerDaemonNative(),
    buildPreload(
      "electron/browser-observer-preload.ts",
      "dist-electron/browser-observer-preload.cjs",
    ),
    // Before the CLI builds, so a launcher they are about to recreate is not
    // removed and then rebuilt in the same run.
    pruneStaleCliLaunchers(),
    buildCli(),
    buildGitShield(),
    buildAxiom(),
    buildBrowse(),
    buildFeynestBridge(),
    buildAgentShims(),
    buildArtifactViewers(),
    electron([
      {
        entry: "electron/main.ts",
        vite: {
          define: {
            "process.env.VITE_SUPABASE_URL": JSON.stringify(
              process.env.VITE_SUPABASE_URL ?? "",
            ),
            "process.env.VITE_SUPABASE_ANON_KEY": JSON.stringify(
              process.env.VITE_SUPABASE_ANON_KEY ?? "",
            ),
          },
          plugins: [
            {
              name: "stub-optional-canvas",
              resolveId(id) {
                if (id === "canvas") return "\0virtual:optional-canvas";
                return null;
              },
              load(id) {
                if (id === "\0virtual:optional-canvas") return "export default undefined;";
                return null;
              },
            },
            ...(isBuild ? [minifyElectronEsmChunks()] : []),
          ],
          resolve: {
            alias: {
              // Bundle pptxgenjs's Node entry into dist-electron so PPTX export works in packaged apps.
              pptxgenjs: path.resolve(__dirname, "node_modules/pptxgenjs/dist/pptxgen.cjs.js"),
            },
          },
          build: {
            outDir: "dist-electron",
            ...(isBuild ? { minify: "esbuild" as const } : {}),
            rollupOptions: {
              external: ["node-pty", "adm-zip", "@anthropic-ai/sdk", "ws"],
            },
          },
        },
      },
    ]),
    renderer(),
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
  },
  // Pre-bundling @wterm/* would move the modules into .vite/deps, breaking
  // the `new URL("../wasm/...", import.meta.url)` lookup the ghostty core
  // uses to find its WASM blob. Keep them as-is so the relative URL stays
  // valid against node_modules.
  optimizeDeps: {
    exclude: ["@wterm/core", "@wterm/dom", "@wterm/ghostty", "@wterm/react"],
  },
  base: "./",
  // Axiom writes worktrees, dispatch state, and result.json under
  // .axiom/ + .worktrees/ at runtime. The dev server's chokidar
  // watcher would otherwise see those writes, decide a "source file"
  // changed, and trigger a full renderer reload (visible as a
  // Cmd+R-style flash whenever a child Claude is dispatched). The
  // .gitignore covers git but not Vite — explicit ignore here.
  server: {
    watch: {
      ignored: [
        "**/.axiom/**",
        "**/.worktrees/**",
        "**/.axiom-result-*.md",
        "**/.axiom-task-*.md",
      ],
    },
  },
  build: {
    outDir: "dist",
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, "index.html"),
        notch: path.resolve(__dirname, "notch.html"),
      },
    },
  },
  };
});

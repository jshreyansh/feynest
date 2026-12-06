import { build } from "esbuild";
import { buildConnector } from "./native/build.mjs";

await build({
  entryPoints: ["src/cli.ts"],
  bundle: true,
  platform: "node",
  target: "node20",
  format: "esm",
  outfile: "dist/feynest-bridge.js",
  banner: { js: "#!/usr/bin/env node" },
  // Nothing is external on purpose. In dev this file resolves its imports
  // through feynest-bridge/node_modules, but the packaged app copies only
  // this one file into Contents/Resources/feynest-bridge (see
  // electron-builder.yml), where no node_modules exists — an external import
  // would throw on startup, and main.ts's buildClaudeFeynestBridgeArgs
  // would then hand every Claude terminal an MCP server that dies
  // immediately, silently costing them every feynest-bridge tool.
  // Self-contained is the only shape that behaves the same in both.
});

// The native connector agents run in the script's place (native/feynest-mcp.c).
buildConnector("dist/feynest-mcp");

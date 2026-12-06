import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createFeynestBridgeServer } from "./mcp-server.ts";

async function main() {
  const server = createFeynestBridgeServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("[feynest-bridge] fatal error:", err);
  process.exit(1);
});

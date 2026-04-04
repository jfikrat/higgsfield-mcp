import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { registerAccountTools } from "./tools/account.js";
import { registerImageTools } from "./tools/image.js";
import { registerVideoTools } from "./tools/video.js";

const server = new McpServer({
  name: "higgsfield",
  version: "1.0.0",
});

registerAccountTools(server);
registerImageTools(server);
registerVideoTools(server);

const transport = new StdioServerTransport();
await server.connect(transport);

console.error("Higgsfield MCP started (13 tools registered with higgsfield_* names)");

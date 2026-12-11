#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { KlienCairn } from "../mcp/client.js";
import { buatServerMcp } from "../mcp/server.js";

const token = process.env.CAIRN_TOKEN;
if (!token) {
  console.error("cairn-mcp: CAIRN_TOKEN wajib diisi (token peran agent)");
  process.exit(1);
}
const klien = new KlienCairn({
  url: process.env.CAIRN_URL ?? "http://127.0.0.1:7420",
  token,
  pelaku: process.env.CAIRN_ACTOR ?? "claude-code",
});
await buatServerMcp(klien).connect(new StdioServerTransport());

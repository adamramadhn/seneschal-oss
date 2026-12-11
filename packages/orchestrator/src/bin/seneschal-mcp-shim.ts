#!/usr/bin/env node
import { ambilArgumen, jalankanShim, KELUAR } from "../jembatan/shim.js";

// Server MCP stdio untuk sesi: meneruskan JSON-RPC ke socket jembatan daemon. Tak tepercaya;
// penegakan ada di server jembatan.
const a = ambilArgumen(process.argv.slice(2), process.env);
if (!a) {
  process.stderr.write(`${JSON.stringify({ shim: "PAKAI" })}\n`);
  process.exitCode = KELUAR.PAKAI;
} else {
  process.exitCode = await jalankanShim({
    ...a,
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
  });
  process.stdin.destroy();
}

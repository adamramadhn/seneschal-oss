#!/usr/bin/env node
import { serve } from "@hono/node-server";
import { buatApp } from "../http/app.js";
import { bacaKonfig } from "../http/config.js";
import { Ledger } from "../service/ledger.js";

const { dbPath, host, port, token, wajibVersiKeputusan, idempotencyHari, bodyMaksKb } = bacaKonfig(
  process.env,
);

const ledger = Ledger.buka(dbPath, { wajibVersiKeputusan });

/** Pembersihan Idempotency-Key kedaluwarsa: saat start, lalu tiap 6 jam (bukan per permintaan). */
const JEDA_BERSIH_MS = 6 * 60 * 60 * 1000;
function bersihkan(): void {
  try {
    const n = ledger.core.bersihkanIdempotency(idempotencyHari * 24 * 60 * 60 * 1000);
    if (n > 0) console.log(`cairn: ${n} entri idempotency > ${idempotencyHari} hari dihapus`);
  } catch (e) {
    console.error("cairn: pembersihan idempotency gagal", e);
  }
}
if (idempotencyHari > 0) {
  bersihkan();
  setInterval(bersihkan, JEDA_BERSIH_MS).unref();
}
const app = buatApp({ ledger, token, bodyMaksByte: bodyMaksKb * 1024 });
const server = serve({ fetch: app.fetch, hostname: host, port }, (info) => {
  console.log(`cairn: ledger ${dbPath} melayani http://${host}:${info.port}`);
});

for (const sinyal of ["SIGINT", "SIGTERM"] as const) {
  process.on(sinyal, () => {
    server.close(() => {
      ledger.tutup();
      process.exit(0);
    });
  });
}

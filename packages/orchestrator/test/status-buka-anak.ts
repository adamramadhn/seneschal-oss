// Proses anak tes lintas proses (#80 W1): tunggu penghalang waktu, buka StatusDaemon, cetak hasil JSON.
import { StatusDaemon } from "../src/daemon/status.js";

const [dir, penghalang] = process.argv.slice(2) as [string, string];
const sel = new Int32Array(new SharedArrayBuffer(4));
while (Date.now() < Number(penghalang)) Atomics.wait(sel, 0, 0, 1);
try {
  const s = StatusDaemon.buka(dir);
  s.catatPr(`T-${process.pid}`, "o/r", 1);
  process.stdout.write(`${JSON.stringify({ ok: true, baru: s.dibuatBaru })}\n`);
  s.tutup();
} catch (e) {
  const g = e as { kode?: string; message?: string };
  process.stdout.write(`${JSON.stringify({ ok: false, kode: g.kode, pesan: g.message })}\n`);
}

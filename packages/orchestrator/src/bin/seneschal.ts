#!/usr/bin/env node
import { writeSync } from "node:fs";
import { jalankanCli } from "../cli.js";

// Sinyal pertama (SIGINT/SIGTERM/SIGHUP) → batalkan giliran: grup proses claude dihentikan dengan
// anggun lalu CLI keluar dengan kode galat tetap. Sinyal kedua → SIGKILL grup seketika (sinkron),
// lalu keluar: jangan ada cucu yang tertinggal. Kontrak keluaran tetap: stdout selalu berakhir dengan
// SATU baris JSON berkode galat, juga pada jalur sinyal kedua (ditulis sinkron sebelum keluar; tanpa
// field stream karena giliran tak sempat dibaca).
const batal = new AbortController();
const paksa = new AbortController();
let jumlah = 0;
for (const sinyal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(sinyal, () => {
    if (jumlah++ === 0) return batal.abort();
    paksa.abort(); // pendengar `abort` berjalan sinkron: SIGKILL sudah terkirim di sini
    try {
      writeSync(
        1,
        `${JSON.stringify({ status: "gagal", kode_galat: "DIBATALKAN", paksa: true })}\n`,
      );
    } catch {
      // stdout tertutup: kode keluar tetap memberi tahu pemanggil.
    }
    process.exit(1);
  });
}

const argv = process.argv.slice(2);
process.exitCode = await jalankanCli(argv, {
  env: process.env,
  keluar: (t) => process.stdout.write(t),
  galat: (t) => process.stderr.write(t),
  sinyal: batal.signal,
  sinyalPaksa: paksa.signal,
});
// Daemon (review #107 W1): keluar EKSPLISIT sesudah henti. Handle yang tersisa (timer, socket, langkah yang
// tak selesai dalam anggaran) tak boleh membuat proses hidup tanpa/dengan kunci instans sampai SIGKILL;
// kunci instans (fcntl) dilepas kernel saat proses keluar. SIGTERM/SIGINT/SIGHUP pertama = henti.
if (argv[0] === "daemon") process.exit(process.exitCode);

/**
 * Proses pekerja untuk uji serialisasi lintas proses. Mensimulasikan "push" ke repo yang sama:
 * baca penghitung, tunggu, tulis penghitung + 1. Tanpa kunci, update akan hilang.
 * argv: <dbPath> <repo> <nama> <iterasi> <fileLog> <filePenghitung>
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { Ledger } from "../../src/service/ledger.js";
import { denganKunciRepo } from "../../src/service/locks.js";

const [dbPath, repo, nama, iterasi, fileLog, filePenghitung] = process.argv.slice(2) as string[];
const l = Ledger.buka(dbPath as string);
const ctx = { peran: "system" as const, pelaku: nama as string };
const tidur = (ms: number) => new Promise((r) => setTimeout(r, ms));

for (let i = 0; i < Number(iterasi); i++) {
  await denganKunciRepo(
    l,
    ctx,
    repo as string,
    nama as string,
    async () => {
      appendFileSync(fileLog as string, `${nama} mulai ${Date.now()}\n`);
      const n = Number(readFileSync(filePenghitung as string, "utf8"));
      await tidur(80);
      writeFileSync(filePenghitung as string, String(n + 1));
      appendFileSync(fileLog as string, `${nama} selesai ${Date.now()}\n`);
    },
    { intervalMs: 10, batasMs: 20_000 },
  );
}
l.tutup();

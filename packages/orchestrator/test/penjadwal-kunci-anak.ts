// Proses anak tes U2 (M5a3-4): tunggu penghalang waktu, lalu `catatMulai` N kali pada direktori yang sama.
import { PenghitungHarian } from "../src/penjadwal/harian.js";

const [dir, penghalang, n] = process.argv.slice(2) as [string, string, string];
const sel = new Int32Array(new SharedArrayBuffer(4));
while (Date.now() < Number(penghalang)) Atomics.wait(sel, 0, 0, 1);
const p = new PenghitungHarian(dir, 1000);
let ok = 0;
for (let i = 0; i < Number(n); i++) if (p.catatMulai().boleh) ok++;
process.stdout.write(`${ok}\n`);

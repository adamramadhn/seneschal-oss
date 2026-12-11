// Fixture tes regresi RSS proxy egress (dijalankan sebagai proses anak dengan --max-old-space-size=256):
// beberapa body jahat sekaligus ke 4 slot dengan batas bawaan; cetak puncak RSS (VmHWM, MiB) + status.
import { readFileSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [egress, dir] = process.argv.slice(2);
const E = await import(pathToFileURL(egress).href);
const bersama = { byte: 0, besar: 0 };
const slot = ["p1", "p2", "rev", "plan"];
const jalur = [];
for (const s of slot) {
  const p = join(dir, `${s}.sock`);
  E.siapkanSoket(p);
  const srv = E.aturServer(
    http.createServer(
      E.buatHandler({
        token: "sk-ant-oat01-rss-uji-000000000000",
        slot: s,
        bersama,
        hulu: { socketPath: join(dir, "tiada.sock") },
      }),
    ),
  );
  await new Promise((ok) => srv.listen(p, ok));
  jalur.push(p);
}
// A: satu objek ±3.9 MiB dengan ±145k kunci (±290k nilai/kunci, lolos pemindai) → parse+validasi+serialisasi.
const kunciA = Array.from(
  { length: 145_000 },
  (_, i) => `"k${String(i).padStart(21, "0")}":0`,
).join(",");
const A = Buffer.from(`{"model":"m","max_tokens":1,"messages":[],"metadata":{${kunciA}}}`);
// B: ±3.9 MiB dengan ±1 juta nilai (pemindai menolak sebelum parse).
const B = Buffer.from(
  `{"model":"m","max_tokens":1,"messages":[${Array(980_000).fill("0").join(",")}]}`,
);
const kirim = (p, body) =>
  new Promise((ok) => {
    const r = http.request(
      {
        socketPath: p,
        method: "POST",
        path: "/v1/messages?beta=true",
        headers: { "content-type": "application/json", "content-length": body.length },
      },
      (res) => {
        res.resume();
        res.on("end", () => ok(res.statusCode));
      },
    );
    r.on("error", () => ok(0));
    r.end(body);
  });
const status = await Promise.all([
  ...jalur.map((p) => kirim(p, A)),
  ...jalur.map((p) => kirim(p, A)),
  ...jalur.map((p) => kirim(p, B)),
]);
const hwm =
  Number(/VmHWM:\s+(\d+)/.exec(readFileSync("/proc/self/status", "utf8"))?.[1] ?? 0) / 1024;
process.stdout.write(
  `${JSON.stringify({ hwmMiB: Math.round(hwm), status, ukuranA: A.length, ukuranB: B.length, bersama })}\n`,
);
process.exit(0);

// Fixture tes W1 (proses anak, --max-old-space-size=256): banjir koneksi dengan header setengah jadi ke
// slot p1 (server produksi buatServer); cetak puncak RSS (MiB) dan apakah slot p2 tetap dilayani.
import { readFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [egress, dir, jumlahArg] = process.argv.slice(2);
const E = await import(pathToFileURL(egress).href);
const jumlah = Number(jumlahArg ?? 3000);
const bersama = { byte: 0, besar: 0 };
const jalur = {};
for (const s of ["p1", "p2"]) {
  const p = join(dir, `${s}.sock`);
  E.siapkanSoket(p);
  const srv = E.buatServer(
    E.buatHandler({
      token: "sk-ant-oat01-banjir-0000000000000",
      slot: s,
      bersama,
      hulu: { socketPath: join(dir, "tiada.sock") },
    }),
  );
  await new Promise((ok) => srv.listen(p, ok));
  jalur[s] = p;
}
const header = `POST /v1/messages?beta=true HTTP/1.1\r\nHost: localhost\r\nx-isi: ${"a".repeat(15 * 1024)}`;
const soket = [];
await Promise.all(
  Array.from(
    { length: jumlah },
    () =>
      new Promise((ok) => {
        const s = net.connect(jalur.p1, () => {
          s.write(header);
          ok();
        });
        s.on("error", ok);
        s.on("close", ok);
        soket.push(s);
      }),
  ),
);
await new Promise((ok) => setTimeout(ok, 1500));
const p2 = await new Promise((ok) => {
  const r = http.request(
    { socketPath: jalur.p2, method: "GET", path: "/api/claude_code/policy_limits" },
    (res) => {
      res.resume();
      ok(res.statusCode);
    },
  );
  r.on("error", (e) => ok(e.code));
  r.end();
});
const hwm =
  Number(/VmHWM:\s+(\d+)/.exec(readFileSync("/proc/self/status", "utf8"))?.[1] ?? 0) / 1024;
const terbuka = soket.filter((s) => !s.destroyed).length;
process.stdout.write(`${JSON.stringify({ hwmMiB: Math.round(hwm), p2, terbuka, jumlah })}\n`);
process.exit(0);

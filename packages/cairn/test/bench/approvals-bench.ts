/**
 * Bench GET /ledger/approvals (in-memory, 200 task). Jalankan:
 *   npx tsx test/bench/approvals-bench.ts [jumlah...]
 */
import { buatApp } from "../../src/http/app.js";
import { Ledger } from "../../src/service/ledger.js";
import { isiAcak } from "./data-acak.js";

const TOKEN = {
  owner: "o".repeat(40),
  system: "s".repeat(40),
  agent: "a".repeat(40),
};
const jumlah = process.argv.slice(2).map(Number);
for (const n of jumlah.length ? jumlah : [1000, 5000]) {
  const l = Ledger.buka(":memory:");
  isiAcak(l, { nTask: 200, nApproval: n, benih: 42 });
  const app = buatApp({ ledger: l, token: TOKEN });
  const ms: number[] = [];
  let ukuran = 0;
  for (let i = 0; i < 3; i++) {
    const t0 = performance.now();
    const res = await app.request("/ledger/approvals", {
      headers: { authorization: `Bearer ${TOKEN.agent}` },
    });
    ukuran = (await res.json()).length;
    ms.push(performance.now() - t0);
  }
  ms.sort((a, b) => a - b);
  const t1 = performance.now();
  for (let i = 1; i <= 200; i++) l.approvals.get(`APR-${Math.ceil((i * n) / 200)}`);
  const get = (performance.now() - t1) / 200;
  console.log(
    `approval=${n} hasil=${ukuran} GET /ledger/approvals median=${ms[1]?.toFixed(1)} ms (min ${ms[0]?.toFixed(1)}, maks ${ms[2]?.toFixed(1)}); get(id) rata2=${get.toFixed(2)} ms`,
  );
  l.tutup();
}

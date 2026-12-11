/**
 * Bench penyaring galat terhadap input adversarial (ReDoS). Jalankan:
 *   npx tsx test/bench/saring-bench.ts [ukuranByte] [modulPenyaring]
 * Ukuran 1999 menguji regex tanpa efek pemotongan (batas 2000 karakter).
 */
import { buatApp } from "../../src/http/app.js";
import { Ledger } from "../../src/service/ledger.js";

const N = Number(process.argv[2] ?? 32 * 1024);
const { saringTeks } = (await import(process.argv[3] ?? "../../src/http/saring.js")) as {
  saringTeks: (s: string) => string;
};
const ulang = (s: string, akhir = "") => s.repeat(Math.ceil(N / s.length)).slice(0, N) + akhir;

const INPUT: [string, string][] = [
  ['"a:"', ulang("a:")],
  ['"1."', ulang("1.")],
  ['"::a"', ulang("::a")],
  ['"a.a.…:"', ulang("a.", ":")],
  ['"1.1.…:"', ulang("1.", ":")],
  ['"a:a@"', ulang("a:a@")],
  ['"[:"', `[${ulang(":")}`],
  ['"\\n"', ulang("\n")],
  ['"/a"', `/${ulang("a")}`],
  ['"a::"', ulang("a::")],
  ['"%a"', ulang("1::1%a")],
  ['"\\\\a"', ulang("\\\\a")],
  ['"a-"', ulang("a-")],
  ['"x:1"', ulang("x:1")],
  ['"ENOTFOUND "', ulang("ENOTFOUND ")],
  ['"a.internal "', ulang("a.")],
  ['"0:"', ulang("0:")],
  ['"/."', ulang("/.")],
];

for (const [nama, s] of INPUT) {
  saringTeks(s.slice(0, 100));
  const t0 = performance.now();
  saringTeks(s);
  console.log(`${nama.padEnd(14)} ${(performance.now() - t0).toFixed(1).padStart(8)} ms`);
}

const RO = "r".repeat(40);
const app = buatApp({
  ledger: Ledger.buka(":memory:"),
  token: { owner: "o".repeat(40), system: "s".repeat(40), agent: "a".repeat(40), readonly: RO },
});
await app.request("/ledger/tasks/T-1", { headers: { authorization: `Bearer ${RO}` } });
for (const [nama, path] of [
  ["GET /ledger/tasks/<14KB 1.1.>", `/ledger/tasks/${"1.1.".repeat(3500)}`],
  ["GET /ledger/<14KB a:>", `/ledger/${"a:".repeat(7000)}`],
] as const) {
  const t0 = performance.now();
  const r = await app.request(path, { headers: { authorization: `Bearer ${RO}` } });
  const teks = await r.text();
  console.log(
    `${nama.padEnd(30)} ${r.status} ${(performance.now() - t0).toFixed(1).padStart(8)} ms, ${teks.length} B`,
  );
}

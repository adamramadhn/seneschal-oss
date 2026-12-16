import { describe, expect, test } from "vitest";
import { MAKS_DEPENDS_ON, MAKS_MASALAH } from "../src/domain/skema.js";
import { buatApp } from "../src/http/app.js";
import { saringNilai, saringTeks } from "../src/http/saring.js";
import { Ledger } from "../src/service/ledger.js";
import { AGENT, majukan } from "./helpers.js";

const ulang = (s: string, n: number, akhir = "") =>
  s.repeat(Math.ceil(n / s.length)).slice(0, n) + akhir;

/** Waktu terbaik dari 3 kali jalan (mengurangi derau CI). */
function ms(fn: () => unknown): number {
  let terbaik = Number.POSITIVE_INFINITY;
  for (let i = 0; i < 3; i++) {
    const t0 = performance.now();
    fn();
    terbaik = Math.min(terbaik, performance.now() - t0);
  }
  return terbaik;
}

describe("penyaring: kredensial melampaui batas pola", () => {
  test.each([
    [`admin:${"T".repeat(300)}@db.example.com`, ["TTTT", "example.com", "admin"]],
    [`${"x".repeat(70)}:s3cret@db.internal:5432`, ["s3cret", "xxxx", "internal"]],
    [`u:${"p".repeat(300)}@${"h".repeat(260)}.example.com`, ["pppp", "hhhh"]],
    [`admin:p"w@db.example.com`, ['p"w', "example.com"]],
    [`u:p@${"a".repeat(250)}.db.internal:5432`, ["aaaa", "internal", "5432", "db"]],
  ])("%s disensor seluruh token", (kred, bocor) => {
    const hasil = saringTeks(`gagal ${kred} lalu berhenti`);
    expect(hasil).toBe("gagal [kredensial]@[host] lalu berhenti");
    for (const b of bocor) expect(hasil).not.toContain(b);
  });

  test("sandi berisi / (base64), dengan dan tanpa port", () => {
    expect(saringTeks("connect admin:pa/ss+w0rd@db.example.com:5432 gagal")).toBe(
      "connect [kredensial]@[host] gagal",
    );
    expect(saringTeks("connect admin:pa/ss+w0rd@db.example.com gagal")).toBe(
      "connect [kredensial]@[host] gagal",
    );
    expect(saringTeks("u:ab/cd==@db/x")).toBe("[kredensial]@[host]/x");
    expect(saringTeks("postgres:s3cr3t@db/x")).toBe("[kredensial]@[host]/x");
  });

  test("pesan domain wajib tetap utuh", () => {
    for (const s of [
      "catatan_wajib digantikan versi_basi bukan_waiting versi_wajib",
      "approval APR-12 berstatus decided, bukan waiting",
      "PRJ-1 T-1 PND-3 task:T-1 blocking_for: task:T-12 repo adamramadhn/seneschal-oss o/r",
      "2026-12-04T00:00:00.000Z oleh pemilik@contoh.id rute /ledger/approvals/APR-1",
      "depends_on maksimal 100 task",
      "pada 12:30:45, baris:1, setuju/tolak, std::io::Error",
      "a.b@c.id x:y z@w",
    ]) {
      expect(saringTeks(s), s).toBe(s);
    }
  });

  const ADVERSARIAL: [string, string][] = [
    ["a:a/", "a:a/"],
    ["a/:", "a/:"],
    [":@", ":@"],
    ["a:@a", "a:@a"],
    ["a:/@", "a:/@"],
    ["x:" + "@", "x:@"],
  ];
  test.each(
    ADVERSARIAL.flatMap(([nama, unit]) =>
      [1990, 32 * 1024].map((n) => [`${nama} ×${n}`, ulang(unit, n)] as const),
    ),
  )("%s < 20 ms", (_nama, s) => {
    saringTeks(s.slice(0, 64));
    expect(ms(() => saringTeks(s))).toBeLessThan(20);
  });

  test("token panjang tanpa spasi berpola x:y@ < 20 ms", () => {
    const s = `${"a:".repeat(995)}b@c`;
    expect(ms(() => saringTeks(s))).toBeLessThan(20);
    expect(saringTeks(s)).toBe("[kredensial]@[host]");
  });
});

describe("saringNilai: kedalaman & pelaku", () => {
  test("objek lebih dalam dari 8 diganti penanda, bukan nilai mentah", () => {
    let v: unknown = { rahasia: "user:pw@db.internal:5432" };
    for (let i = 0; i < 12; i++) v = { lapis: v };
    const json = JSON.stringify(saringNilai(v));
    expect(json).toContain("[terlalu dalam]");
    expect(json).not.toContain("pw@");
    expect(json).not.toContain("db.internal");
    expect(saringNilai({ a: { b: [1, "teks"] } })).toEqual({ a: { b: [1, "teks"] } });
  });

  test("pelaku ber-TLD internal tidak diloloskan", () => {
    expect(saringNilai({ diputuskan_oleh: "owner:pemilik@contoh.id" })).toEqual({
      diputuskan_oleh: "owner:pemilik@contoh.id",
    });
    for (const v of [
      "owner:pemilik@db.internal",
      "agent:x@nas.lan",
      "owner:a@b.svc.cluster.local",
    ]) {
      const hasil = saringNilai({ diputuskan_oleh: v }) as { diputuskan_oleh: string };
      expect(hasil.diputuskan_oleh, v).toBe("[kredensial]@[host]");
    }
  });
});

describe("validasi: issue dibatasi", () => {
  const TOKEN = { owner: "o".repeat(40), system: "s".repeat(40), agent: "a".repeat(40) };
  const kirim = (app: ReturnType<typeof buatApp>, path: string, body: unknown) =>
    app.request(path, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN.agent}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  test("200 ribu depends_on invalid: 422 cepat dan kecil", async () => {
    const l = Ledger.buka(":memory:");
    // Body ±1,7 MB melampaui batas body bawaan (64 KiB → 413); yang diuji di sini jalur validasi.
    const app = buatApp({ ledger: l, token: TOKEN, bodyMaksByte: 8 * 1024 * 1024 });
    const p = l.projects.create(AGENT, { nama: "K", tujuan: "x", repo: "o/r" });
    const deps = Array.from({ length: 200_000 }, (_, i) => `x${i}`);
    const t0 = performance.now();
    const r = await kirim(app, "/ledger/tasks", { project: p.id, judul: "T", depends_on: deps });
    const teks = await r.text();
    const lama = performance.now() - t0;
    expect(r.status).toBe(422);
    expect(teks.length).toBeLessThan(2000);
    expect(lama).toBeLessThan(1000);
    const { error } = JSON.parse(teks);
    expect(error.detail.masalah).toEqual([
      { path: "depends_on", pesan: `depends_on maksimal ${MAKS_DEPENDS_ON} task` },
    ]);
    expect(error.detail.masalah_total).toBe(1);
  });

  test("banyak issue: hanya N pertama dikirim + total", async () => {
    const l = Ledger.buka(":memory:");
    const app = buatApp({ ledger: l, token: TOKEN });
    const p = l.projects.create(AGENT, { nama: "K", tujuan: "x", repo: "o/r" });
    const deps = Array.from({ length: MAKS_DEPENDS_ON }, (_, i) => `x${i}`);
    const r = await kirim(app, "/ledger/tasks", { project: p.id, judul: "T", depends_on: deps });
    expect(r.status).toBe(422);
    const { error } = await r.json();
    expect(error.detail.masalah).toHaveLength(MAKS_MASALAH);
    expect(error.detail.masalah_total).toBe(MAKS_DEPENDS_ON);
    expect(error.detail.masalah[0]).toEqual({
      path: "depends_on.0",
      pesan: "format ID task: T-<n>",
    });
  });

  test("depends_on tepat di batas dan enqueue melebihi batas", async () => {
    const l = Ledger.buka(":memory:");
    const app = buatApp({ ledger: l, token: TOKEN });
    const p = l.projects.create(AGENT, { nama: "K", tujuan: "x", repo: "o/r" });
    const a = l.tasks.create(AGENT, { project: p.id, judul: "A" });
    const ok = await kirim(app, "/ledger/tasks", {
      project: p.id,
      judul: "B",
      depends_on: Array(MAKS_DEPENDS_ON).fill(a.id),
    });
    expect(ok.status).toBe(201);
    const r = await kirim(app, "/ledger/queue", {
      task: a.id,
      branch: "feat/a",
      base: "main",
      depends_on: Array(MAKS_DEPENDS_ON + 1).fill(a.id),
    });
    expect(r.status).toBe(422);
    expect((await r.json()).error.detail.masalah_total).toBe(1);
  });
});

describe("depends_on: batas TOTAL per task dan replay idempoten", () => {
  const TOKEN = { owner: "o".repeat(40), system: "s".repeat(40), agent: "a".repeat(40) };
  const kirimQ = (app: ReturnType<typeof buatApp>, path: string, body: unknown) =>
    app.request(path, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN.agent}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  test("create 100 + enqueue 100 lain ditolak 422; replay penuh hasil GET tetap 201", async () => {
    const l = Ledger.buka(":memory:");
    const app = buatApp({ ledger: l, token: TOKEN });
    const p = l.projects.create(AGENT, { nama: "K", tujuan: "x", repo: "o/r" });
    const dep = (n: number) =>
      Array.from(
        { length: n },
        (_, i) => l.tasks.create(AGENT, { project: p.id, judul: `d${i}` }).id,
      );
    const awal = dep(MAKS_DEPENDS_ON);
    const lain = dep(MAKS_DEPENDS_ON);
    const t = l.tasks.create(AGENT, { project: p.id, judul: "T", depends_on: awal });
    majukan(l, t.id, "review");
    const lewat = (id: string) => ({ task: id, branch: "feat/t", base: "main" });

    const lebih = await kirimQ(app, "/ledger/queue", { ...lewat(t.id), depends_on: lain });
    expect(lebih.status).toBe(422);
    expect(l.tasks.deps(t.id)).toHaveLength(MAKS_DEPENDS_ON);

    const ok = await kirimQ(app, "/ledger/queue", { ...lewat(t.id), depends_on: awal });
    expect(ok.status).toBe(201);
    const penuh = (await ok.json()).depends_on as string[];
    expect(penuh).toHaveLength(MAKS_DEPENDS_ON);
    const ulang = await kirimQ(app, "/ledger/queue", { ...lewat(t.id), depends_on: penuh });
    expect(ulang.status).toBe(201);
    expect(l.tasks.deps(t.id)).toHaveLength(MAKS_DEPENDS_ON);
  });

  test("gabungan tepat di batas lolos, satu lebih ditolak dan tx dibatalkan", () => {
    const l = Ledger.buka(":memory:");
    const p = l.projects.create(AGENT, { nama: "K", tujuan: "x", repo: "o/r" });
    const dep = (n: number) =>
      Array.from(
        { length: n },
        (_, i) => l.tasks.create(AGENT, { project: p.id, judul: `d${i}` }).id,
      );
    const d = dep(MAKS_DEPENDS_ON + 1);
    const t = l.tasks.create(AGENT, { project: p.id, judul: "T", depends_on: d.slice(0, 60) });
    expect(l.tasks.tambahDeps(AGENT, t.id, d.slice(40, 100))).toHaveLength(40);
    expect(l.tasks.deps(t.id)).toHaveLength(MAKS_DEPENDS_ON);
    expect(() => l.tasks.tambahDeps(AGENT, t.id, [d[100] as string])).toThrow(/maksimal 100/);
    expect(l.tasks.deps(t.id)).toHaveLength(MAKS_DEPENDS_ON);
  });
});

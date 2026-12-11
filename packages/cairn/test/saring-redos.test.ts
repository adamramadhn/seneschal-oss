import { describe, expect, test } from "vitest";
import { buatApp } from "../src/http/app.js";
import { bacaKonfig } from "../src/http/config.js";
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

describe("penyaring: tahan ReDoS", () => {
  // Sebelum perbaikan: 0,4–3,4 dtk per input 32 KB, hingga 12 ms per input 2 KB.
  // 1990 karakter menguji regex itu sendiri (di bawah batas potong 2000); 32 KB menguji pemotongan.
  const ADVERSARIAL: [string, string, string?][] = [
    ["a:", "a:"],
    ["1.", "1."],
    ["::a", "::a"],
    ["a.a.…:", "a.", ":"],
    ["1.1.…:", "1.", ":"],
    ["a:a@", "a:a@"],
    ["[:::", `[${":".repeat(1000)}`],
    ["\\n", "\n"],
    ["a::", "a::"],
    ["1::1%a", "1::1%a"],
    ["a-", "a-"],
    ["x:1", "x:1"],
    ["0:", "0:"],
    ["/.", "/."],
    ["\\\\a", "\\\\a"],
    ["ENOTFOUND ", "ENOTFOUND "],
    ["a.a. (spasi)", "a.a. "],
    ["[0:", "[0:"],
    ["a.", "a.", ".internal"],
  ];
  test.each(
    ADVERSARIAL.flatMap(([nama, unit, akhir]) =>
      [1990, 32 * 1024].map((n) => [`${nama} ×${n}`, ulang(unit, n, akhir)] as const),
    ),
  )("%s < 20 ms", (_nama, s) => {
    saringTeks(s.slice(0, 64));
    expect(ms(() => saringTeks(s))).toBeLessThan(20);
  });

  test("teks dipotong sebelum disaring; token terpotong dibuang", () => {
    const panjang = `${"kata ".repeat(399)}user:rahasia-sangat-panjang@db.example.com:5432`;
    const hasil = saringTeks(panjang);
    expect(hasil.endsWith("…[terpotong]")).toBe(true);
    expect(hasil.length).toBeLessThanOrEqual(2000 + 20);
    expect(hasil).not.toContain("user:");
    expect(hasil).not.toContain("rahasia");
    expect(saringTeks("x".repeat(5000))).toBe("…[terpotong]");
  });

  test("GET id 14 KB lewat token readonly: 404 cepat tanpa menggemakan id", async () => {
    const RO = "r".repeat(40);
    const app = buatApp({
      ledger: Ledger.buka(":memory:"),
      token: { owner: "o".repeat(40), system: "s".repeat(40), agent: "a".repeat(40), readonly: RO },
    });
    const minta = (path: string) =>
      app.request(path, { headers: { authorization: `Bearer ${RO}` } });
    // Pemanasan: request pertama ikut menanggung JIT/inisialisasi app, bukan regresi ReDoS.
    await minta("/ledger/tasks/T-0");
    for (const path of [
      `/ledger/tasks/${"1.1.".repeat(3500)}`,
      `/ledger/approvals/${"a:".repeat(7000)}`,
      `/ledger/projects/${"::a".repeat(4700)}/digest`,
    ]) {
      // Waktu terbaik dari 3 request (pola ms(), versi async) untuk meredam derau CI;
      // regresi ReDoS tetap terdeteksi karena memakan 0,4–3,4 dtk pada setiap percobaan.
      let terbaik = Number.POSITIVE_INFINITY;
      for (let i = 0; i < 3; i++) {
        const t0 = performance.now();
        const r = await minta(path);
        const teks = await r.text();
        terbaik = Math.min(terbaik, performance.now() - t0);
        expect(r.status).toBe(404);
        expect(teks.length).toBeLessThan(300);
        expect(JSON.parse(teks).error.pesan).toMatch(
          /tidak ditemukan \(id lebih dari 64 karakter\)/,
        );
      }
      expect(terbaik, path.slice(0, 30)).toBeLessThan(50);
    }
    const r = await app.request("/ledger/tasks/T-99", {
      headers: { authorization: `Bearer ${RO}` },
    });
    expect((await r.json()).error.pesan).toBe("task T-99 tidak ditemukan");
  });
});

describe("penyaring: kredensial berawalan peran", () => {
  test.each([
    "owner:s3cret@db.example.com",
    "system:Rahasia!@#@prod.example.com",
    "readonly:p%40ss@db.example.com",
    "agent:tok@cairn.internal",
    "owner:pemilik@contoh.id",
  ])("teks bebas %s disensor", (s) => {
    const hasil = saringTeks(`gagal ${s} x`);
    expect(hasil).toMatch(/^gagal \[kredensial\]@\[host\]/);
    for (const bocor of ["s3cret", "Rahasia", "p%40ss", "tok@", "example.com", "internal"]) {
      expect(hasil).not.toContain(bocor);
    }
  });

  test("pelaku utuh hanya di kunci pelaku dengan bentuk peran:email valid", () => {
    expect(
      saringNilai({
        aturan: "bukan_waiting",
        diputuskan_oleh: "owner:pemilik@contoh.id",
        resolved_oleh: "agent",
        catatan: "owner:pemilik@contoh.id",
      }),
    ).toEqual({
      aturan: "bukan_waiting",
      diputuskan_oleh: "owner:pemilik@contoh.id",
      resolved_oleh: "agent",
      catatan: "[kredensial]@[host]",
    });
    expect(saringNilai({ diputuskan_oleh: "owner:pw@db.internal:5432" })).toEqual({
      diputuskan_oleh: "[kredensial]@[host]",
    });
    for (const internal of ["owner:x@home.arpa", "owner:x@corp.lan", "owner:x@svc.local"]) {
      expect(saringNilai({ diputuskan_oleh: internal })).toEqual({
        diputuskan_oleh: "[kredensial]@[host]",
      });
    }
    expect(saringNilai({ diputuskan_oleh: "owner:pw@10.0.0.5" })).toEqual({
      diputuskan_oleh: "[kredensial]@[host]",
    });
    expect(saringNilai([{ diputuskan_oleh: "hermes" }])).toEqual([{ diputuskan_oleh: "hermes" }]);
  });

  test("HTTP 409 setelah diputuskan: pesan & diputuskan_oleh utuh", async () => {
    const l = Ledger.buka(":memory:");
    const token = { owner: "o".repeat(40), system: "s".repeat(40), agent: "a".repeat(40) };
    const app = buatApp({ ledger: l, token });
    const p = l.projects.create(AGENT, { nama: "K", tujuan: "x", repo: "o/r" });
    const t = l.tasks.create(AGENT, { project: p.id, judul: "T" });
    majukan(l, t.id, "review");
    const a = l.approvals.create(AGENT, { task: t.id, jenis: "sensitif", kartu: "x" });
    const putuskan = () =>
      app.request(`/ledger/approvals/${a.id}/decide`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token.owner}`,
          "content-type": "application/json",
          "x-cairn-actor": "owner:pemilik@contoh.id",
        },
        body: JSON.stringify({ keputusan: "setuju" }),
      });
    expect((await putuskan()).status).toBe(200);
    const r = await putuskan();
    expect(r.status).toBe(409);
    const { error } = await r.json();
    expect(error.pesan).toBe(`approval ${a.id} berstatus decided, bukan waiting`);
    expect(error.detail).toMatchObject({
      aturan: "bukan_waiting",
      status: "decided",
      keputusan: "setuju",
      diputuskan_oleh: "owner:pemilik@contoh.id",
    });
  });
});

describe("penyaring: host tanpa port, UNC, dotfile", () => {
  test.each([
    ["getaddrinfo ENOTFOUND cairn.internal", "getaddrinfo ENOTFOUND [host]", ["cairn"]],
    ["getaddrinfo ENOTFOUND db", "getaddrinfo ENOTFOUND [host]", ["db"]],
    [
      "getaddrinfo EAI_AGAIN redis, coba lagi",
      "getaddrinfo EAI_AGAIN [host], coba lagi",
      ["redis"],
    ],
    ["connect ECONNREFUSED 127.0.0.1:7420", "connect ECONNREFUSED [host]", ["127"]],
    ["ke db.svc.cluster.local gagal", "ke [host] gagal", ["db.svc", "cluster"]],
    ["host cairn.internal.", "host [host].", ["cairn"]],
    ["nas.lan dan x.home.arpa", "[host] dan [host]", ["nas", "home"]],
    ["buka \\\\server\\share\\x.db", "buka [path]", ["server", "share"]],
    ["baca /.env gagal", "baca [path] gagal", [".env"]],
    ["baca /.git/config", "baca [path]", [".git"]],
  ])("%s", (kotor, bersih, bocor) => {
    expect(saringTeks(kotor)).toBe(bersih);
    for (const b of bocor) expect(saringTeks(kotor)).not.toContain(b);
  });

  test("bukan alamat: a::b, dead::beef, contoh domain, rute, ID", () => {
    for (const s of [
      "a::b",
      "dead::beef",
      "Foo::bar() dan std::io::Error",
      "situs contoh.id dan example.com",
      "rute GET /ledger/tasks/T-1 tidak ada",
      "APR-1 PRJ-2 T-3 PND-4 task:T-1 repo o/r 2026-12-04T00:00:00.000Z a.b@c.id",
      "ETIMEDOUT",
    ]) {
      expect(saringTeks(s), s).toBe(s);
    }
  });
});

describe("konfigurasi & pembersihan idempotency", () => {
  const env = {
    CAIRN_TOKEN_OWNER: "o".repeat(40),
    CAIRN_TOKEN_SYSTEM: "s".repeat(40),
    CAIRN_TOKEN_AGENT: "a".repeat(40),
  };
  const hari = (v?: string) =>
    bacaKonfig(v === undefined ? env : { ...env, CAIRN_IDEMPOTENCY_HARI: v }).idempotencyHari;

  test("CAIRN_IDEMPOTENCY_HARI: desimal biasa 0..3650", () => {
    expect(hari()).toBe(30);
    expect(hari(" ")).toBe(30);
    expect(hari("3650")).toBe(3650);
    expect(hari("7")).toBe(7);
    expect(hari("0.25")).toBe(0.25);
    for (const v of ["1e9", "0x1e", "3651", "Infinity", "NaN", "-0", "+5", "1.", ".5", "1_0"]) {
      expect(() => hari(v), v).toThrow(/desimal 0\.\.3650/);
    }
  });

  test("bersihkanIdempotency: batch tidak valid ditolak, umur raksasa tidak RangeError", () => {
    const l = Ledger.buka(":memory:");
    for (const b of [0, -1, 1.5, Number.NaN]) {
      expect(() => l.core.bersihkanIdempotency(86_400_000, b), String(b)).toThrow(/batch/);
    }
    expect(l.core.bersihkanIdempotency(1e9 * 86_400_000)).toBe(0);
    expect(l.core.bersihkanIdempotency(Number.POSITIVE_INFINITY)).toBe(0);
  });
});

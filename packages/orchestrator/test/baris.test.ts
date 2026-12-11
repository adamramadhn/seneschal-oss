import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PemotongBaris as PemotongTs } from "../src/index.js";

/** Susulan #102: semua tes pemotong (termasuk akumulator linear) juga untuk salinan di shim mandiri. */
const PemotongCjs = (
  createRequire(import.meta.url)(
    join(import.meta.dirname, "../../../deploy/lib/seneschal-mcp-shim.cjs"),
  ) as { PemotongBaris: typeof PemotongTs }
).PemotongBaris;

const b = (s: string) => Buffer.from(s);
const teks = (x: Buffer[]) => x.map((y) => y.toString());

describe.each([
  ["src (TypeScript)", PemotongTs],
  ["deploy mandiri (seneschal-mcp-shim.cjs)", PemotongCjs],
] as const)("PemotongBaris %s", (_n, PemotongBaris) => {
  it("memotong banyak baris, sisa tanpa newline menunggu potongan berikutnya", () => {
    const p = new PemotongBaris(100);
    expect(teks(p.masuk(b("a\nbb\nc")).baris)).toEqual(["a", "bb"]);
    expect(teks(p.masuk(b("cc\n\nd\n")).baris)).toEqual(["ccc", "", "d"]);
  });

  it("baris terbelah di banyak potongan disatukan", () => {
    const p = new PemotongBaris(100);
    expect(p.masuk(b('{"a":')).baris).toEqual([]);
    expect(p.masuk(b("1,")).baris).toEqual([]);
    expect(teks(p.masuk(b('"b":2}\nx')).baris)).toEqual(['{"a":1,"b":2}']);
  });

  it("byte-per-byte 200 ribu byte tetap linear (tak kuadratik) dan menghasilkan satu baris", () => {
    const p = new PemotongBaris(1_000_000);
    const t0 = Date.now();
    for (let i = 0; i < 200_000; i++) p.masuk(b("x"));
    const { baris } = p.masuk(b("\n"));
    expect(baris).toHaveLength(1);
    expect(baris[0]?.length).toBe(200_000);
    expect(Date.now() - t0).toBeLessThan(1500);
  });

  it("melewati batas → raksasa; baris sebelumnya tetap dikembalikan; tepat di batas lolos", () => {
    const p = new PemotongBaris(5);
    const r = p.masuk(b("ok\n123456\nlain\n"));
    expect(r.raksasa).toBe(true);
    expect(teks(r.baris)).toEqual(["ok"]);
    const q = new PemotongBaris(5);
    expect(q.masuk(b("12345\n")).raksasa).toBe(false);
    const sisa = new PemotongBaris(5);
    expect(sisa.masuk(b("123")).raksasa).toBe(false);
    expect(sisa.masuk(b("456")).raksasa).toBe(true); // sisa tanpa newline pun dibatasi
  });

  it("65 000 potongan 1 byte: satu buffer akumulasi, kapasitas ≤ maks+1 (≤ 2×maks), bukan 65 000 objek", () => {
    const maks = 65_536;
    const p = new PemotongBaris(maks);
    const satu = b("x");
    for (let i = 0; i < 65_000; i++) expect(p.masuk(satu).raksasa).toBe(false);
    expect(p.kapasitas).toBeLessThanOrEqual(maks + 1);
    expect(p.kapasitas).toBeLessThanOrEqual(2 * maks);
    const { baris } = p.masuk(b("\n"));
    expect(baris).toHaveLength(1);
    expect(baris[0]?.length).toBe(65_000);
  });

  it("kapasitas digandakan bertahap dan tak pernah melewati maks+1, banyak pemotong sekaligus", () => {
    const semua = Array.from({ length: 256 }, () => new PemotongBaris(65_536));
    const kecil = b("0123456789");
    for (const p of semua) for (let i = 0; i < 100; i++) p.masuk(kecil); // 1000 byte tiap pemotong
    const total = semua.reduce((n, p) => n + p.kapasitas, 0);
    expect(total).toBeLessThan(256 * 2048); // ≈ 2× data, bukan 230×
    const p = new PemotongBaris(100);
    const kapasitas: number[] = [];
    for (let i = 0; i < 100; i++) {
      p.masuk(b("x"));
      kapasitas.push(p.kapasitas);
    }
    expect(Math.max(...kapasitas)).toBeLessThanOrEqual(101);
    expect(new Set(kapasitas).size).toBeLessThan(10); // tumbuh bertahap, bukan tiap byte
  });

  it("baris lintas potongan adalah salinan mandiri: pemakaian ulang buffer tak mengubahnya", () => {
    const p = new PemotongBaris(100);
    p.masuk(b("abc"));
    const r1 = p.masuk(b("def\nXYZ"));
    expect(teks(r1.baris)).toEqual(["abcdef"]);
    const r2 = p.masuk(b("123\n"));
    expect(teks(r2.baris)).toEqual(["XYZ123"]);
    expect(teks(r1.baris)).toEqual(["abcdef"]); // tak ikut berubah
  });

  it("tepat maks lintas potongan lolos, maks+1 gagal; setelah raksasa tetap raksasa", () => {
    const p = new PemotongBaris(5);
    p.masuk(b("12"));
    expect(teks(p.masuk(b("345\n")).baris)).toEqual(["12345"]);
    p.masuk(b("12"));
    expect(p.masuk(b("3456")).raksasa).toBe(true);
    expect(p.masuk(b("a\n")).raksasa).toBe(true);
  });
});

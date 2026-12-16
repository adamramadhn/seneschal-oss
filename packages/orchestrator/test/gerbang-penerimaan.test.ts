import { describe, expect, it } from "vitest";
import {
  type EntriDiff,
  evaluasiPenerimaan,
  type FaktaDiff,
  penandaKriteria,
} from "../src/index.js";

const e = (path: string, barisTambah: string[], o: Partial<EntriDiff> = {}): EntriDiff => ({
  path,
  status: "A",
  modeLama: "000000",
  modeBaru: "100644",
  tambah: barisTambah.length,
  hapus: 0,
  barisTambah,
  byteBerubah: barisTambah.join("").length,
  aneh: [],
  ...o,
});
const f = (...entri: EntriDiff[]): FaktaDiff => ({
  mergeBase: "a".repeat(40),
  head: "b".repeat(40),
  entri,
});
const TES = "packages/orchestrator/test/x.test.ts";

describe("evaluasiPenerimaan (§5.1 butir 7)", () => {
  it("setiap kriteria dinamai KP-i di baris tes yang ditambahkan → lolos", () => {
    const d = f(
      e("src/a.ts", ["export const a = 1;"]),
      e(TES, [
        'it("KP-1: batas body", () => {});',
        '  it("KP-2 dan KP-3 di satu baris", () => {});',
      ]),
      e("src/b.spec.ts", ['test("KP-3 (lagi)")']),
    );
    expect(evaluasiPenerimaan(d, ["a", "b", "c"])).toEqual({ lolos: true });
    expect(penandaKriteria(2)).toBe("KP-2");
  });

  it("kriteria tak dinamai → PENERIMAAN_TAK_DINAMAI dengan daftar yang hilang", () => {
    const d = f(e(TES, ['it("KP-1")', 'it("KP-10")', 'it("XKP-2")', 'it("KP-3x")', "KP-02"]));
    expect(evaluasiPenerimaan(d, ["a", "b", "c", "d"])).toEqual({
      lolos: false,
      kode: "PENERIMAAN_TAK_DINAMAI",
      hilang: [2, 3, 4],
    });
  });

  it("tanpa berkas tes sama sekali → PENERIMAAN_TES_TIDAK_ADA", () => {
    const d = f(e("src/a.ts", ["// KP-1"]), e("docs/a.md", ["KP-1"]));
    expect(evaluasiPenerimaan(d, ["a"])).toEqual({
      lolos: false,
      kode: "PENERIMAAN_TES_TIDAK_ADA",
      hilang: [1],
    });
  });

  it("penanda di entri aneh, berkas tes yang dihapus, atau path tes beda huruf tak dihitung", () => {
    for (const x of [
      e(TES, ['it("KP-1")'], { aneh: ["MODE_BERUBAH"] }),
      e(TES, ['it("KP-1")'], { status: "D" }),
      e("packages/orchestrator/TEST/x.ts", ['it("KP-1")']),
    ]) {
      expect(evaluasiPenerimaan(f(x), ["a"])).toMatchObject({ lolos: false, hilang: [1] });
    }
  });

  it.each([
    ["kosong", []],
    ["bukan larik", "a"],
    ["null", null],
    ["lebih dari 50", Array.from({ length: 51 }, () => "a")],
    ["butir kosong", ["a", " "]],
    ["butir bukan teks", ["a", 5]],
  ])("kriteria %s → PENERIMAAN_KRITERIA_TIDAK_ADA", (_n, k) => {
    expect(evaluasiPenerimaan(f(e(TES, ["KP-1"])), k)).toEqual({
      lolos: false,
      kode: "PENERIMAAN_KRITERIA_TIDAK_ADA",
    });
  });

  it("fakta rusak → FAKTA_TIDAK_VALID; getter melempar tak lolos keluar", () => {
    expect(evaluasiPenerimaan({ entri: "x" } as never, ["a"])).toMatchObject({
      kode: "FAKTA_TIDAK_VALID",
    });
    expect(evaluasiPenerimaan(f({ ...e(TES, []), tambah: -1 }), ["a"])).toMatchObject({
      kode: "FAKTA_TIDAK_VALID",
    });
    expect(evaluasiPenerimaan(f(e(TES, [5 as never])), ["a"])).toMatchObject({
      kode: "FAKTA_TIDAK_VALID",
    });
    const jahat = Object.defineProperty(f(), "entri", {
      get() {
        throw new Error("x");
      },
    });
    expect(evaluasiPenerimaan(jahat, ["a"])).toMatchObject({ kode: "FAKTA_TIDAK_VALID" });
  });
});

describe("evaluasiPenerimaan: penyaring #77 S1/S2", () => {
  it.each([
    ["komentar //", "  // KP-1"],
    ["komentar blok", "/* KP-1 */"],
    ["komentar bintang", " * KP-1"],
    ["it.skip", 'it.skip("KP-1", () => {});'],
    ["test.todo", 'test.todo("KP-1")'],
    ["xit", 'xit("KP-1", () => {})'],
    ["describe.skipIf", 'describe.skipIf(true)("KP-1", () => {})'],
    ["it . skip berspasi", 'it .skip("KP-1")'],
    ["it.concurrent.skip (#84 S2)", 'it.concurrent.skip("KP-1", () => {})'],
    ["test . concurrent . todo (#84 S2)", 'test . concurrent . todo("KP-1")'],
    ["opsi { skip: true } (#84 S2)", 'it("KP-1", { skip: true }, () => {})'],
  ])("penanda di %s tak dihitung", (_n, baris) => {
    expect(evaluasiPenerimaan(f(e(TES, [baris])), ["a"])).toMatchObject({
      lolos: false,
      kode: "PENERIMAAN_TAK_DINAMAI",
    });
  });

  it.each([
    ["docs/x.test.md"],
    ["packages/orchestrator/test/fixtures/a.test.ts"],
    ["test/__fixtures__/a.ts"],
    ["src/__snapshots__/a.test.ts.snap"],
    ["src/__mocks__/a.test.ts"],
    ["test/data.json"],
    ["test/catatan.txt"],
  ])("berkas %s bukan tes kode → tak dihitung", (path) => {
    expect(evaluasiPenerimaan(f(e(path, ['it("KP-1")'])), ["a"])).toEqual({
      lolos: false,
      kode: "PENERIMAAN_TES_TIDAK_ADA",
      hilang: [1],
    });
  });

  it.each([
    ["src/a.test.tsx"],
    ["test/a.test.mjs"],
    ["packages/x/test/b.spec.cts"],
    ["src/__tests__/c.test.js"],
  ])("tes kode %s dihitung (pola bawaan vitest)", (path) => {
    expect(evaluasiPenerimaan(f(e(path, ['it("KP-1", () => {})'])), ["a"])).toEqual({
      lolos: true,
    });
  });

  it.each([["src/__tests__/c.js"], ["test/a.mjs"], ["test/README.md"], ["docs/catatan.test.md"]])(
    "PoC #77: %s tak dijalankan CI → tak dihitung",
    (path) => {
      expect(evaluasiPenerimaan(f(e(path, ['it("KP-1", () => {})'])), ["a"])).toMatchObject({
        lolos: false,
      });
    },
  );

  it("seneschal: hanya packages/*/test/**/*.test.ts (include vitest tiap paket)", () => {
    const R = "adamramadhn/seneschal-oss";
    const nilai = (path: string) => evaluasiPenerimaan(f(e(path, ['it("KP-1")'])), ["a"], R);
    expect(nilai("packages/orchestrator/test/a.test.ts")).toEqual({ lolos: true });
    expect(nilai("packages/cairn/test/sub/b.test.ts")).toEqual({ lolos: true });
    for (const p of [
      "src/a.test.ts",
      "packages/orchestrator/src/a.test.ts",
      "packages/orchestrator/test/a.test.tsx",
      "packages/orchestrator/test/fixtures/a.test.ts",
    ])
      expect(nilai(p)).toMatchObject({ lolos: false });
  });

  it.each([
    ["KP-1.5", false],
    ["KP-1-x", false],
    ["\u00e9KP-1", false],
    ["\u0627KP-1", false],
    ["KP-1\u00e9", false],
    ["\u200bKP-1", false],
    ["KP-1\u200d", false],
    ["KP-1\u0301", false],
    ["\u0301KP-1", false],
    ["KP-1.\u0665", false],
    ['it("KP-1. akhir kalimat")', true],
    ['it("(KP-1)")', true],
    ['it("KP-1:x")', true],
    ['it.concurrent("KP-1", () => {})', true],
    ['it("KP-1", { skip: false }, () => {})', true],
  ])("batas penanda %s → dihitung %s", (baris, dihitung) => {
    const h = evaluasiPenerimaan(f(e(TES, [JSON.parse(`"${baris.replace(/"/g, '\\"')}"`)])), ["a"]);
    expect(h.lolos).toBe(dihitung);
  });
});

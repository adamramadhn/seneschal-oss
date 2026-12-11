import { execFile } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  ambilKunciBerkas,
  denganKunciBerkas,
  KendaliJeda,
  KUNCI_TULIS_HARIAN,
  KUNCI_TULIS_JEDA,
  PenghitungHarian,
} from "../src/index.js";
import { dirSementara, hapusDirSementara } from "./sementara.js";

const dir = () => dirSementara("seneschal-kunci-");

afterAll(hapusDirSementara);

describe("ambilKunciBerkas / denganKunciBerkas (U2, M5a3-4)", () => {
  it("eksklusif di proses yang sama; berkas 0600 tanpa -journal; lepas idempoten", () => {
    const d = dir();
    const a = ambilKunciBerkas(d, ".x.lock");
    expect(statSync(join(d, ".x.lock")).mode & 0o777).toBe(0o600);
    expect(() => ambilKunciBerkas(d, ".x.lock")).toThrow(
      expect.objectContaining({ kode: "KUNCI_SIBUK" }),
    );
    expect(existsSync(join(d, ".x.lock-journal"))).toBe(false);
    a.lepas();
    a.lepas();
    expect(denganKunciBerkas(d, ".x.lock", () => 7)).toBe(7);
    expect(() =>
      denganKunciBerkas(d, ".x.lock", () => {
        throw new Error("isi");
      }),
    ).toThrow("isi");
    // Kunci dilepas walau fn melempar.
    ambilKunciBerkas(d, ".x.lock").lepas();
  });

  it.each([
    ["nama tanpa .lock", ".x", {}],
    ["nama dengan /", "a/b.lock", {}],
    ["tungguMs negatif", ".x.lock", { tungguMs: -1 }],
    ["tungguMs > 60 dtk", ".x.lock", { tungguMs: 60_001 }],
  ] as [string, string, object][])("%s → KUNCI_TIDAK_VALID", (_, nama, o) => {
    expect(() => ambilKunciBerkas(dir(), nama, o)).toThrow(
      expect.objectContaining({ kode: "KUNCI_TIDAK_VALID" }),
    );
  });
});

describe("penulis tunggal jeda.json / harian.json (U2)", () => {
  it("kunci dipegang pihak lain → jeda/catatMulai/reset gagal-tertutup, periksa = RUSAK; lepas → normal", () => {
    const d = dir();
    const jeda = new KendaliJeda(d);
    const harian = new PenghitungHarian(d, 5);
    harian.reset();
    const kj = ambilKunciBerkas(d, KUNCI_TULIS_JEDA);
    const kh = ambilKunciBerkas(d, KUNCI_TULIS_HARIAN);
    try {
      expect(() => jeda.lanjut()).toThrow(expect.objectContaining({ kode: "TULIS_STATUS_GAGAL" }));
      expect(jeda.baca()).toMatchObject({ terjeda: true, sebab: "BELUM_ADA" });
      expect(() => harian.catatMulai()).toThrow(
        expect.objectContaining({ kode: "TULIS_STATUS_GAGAL" }),
      );
      expect(() => harian.reset()).toThrow(expect.objectContaining({ kode: "TULIS_STATUS_GAGAL" }));
      expect(harian.periksa()).toEqual({ boleh: false, alasan: "BATAS_HARIAN_RUSAK" });
      // intip tak menulis → tanpa kunci.
      expect(harian.intip()).toEqual({ boleh: true, sisa: 5 });
    } finally {
      kj.lepas();
      kh.lepas();
    }
    jeda.lanjut();
    expect(jeda.baca()).toEqual({ terjeda: false });
    expect(harian.catatMulai()).toEqual({ boleh: true, sisa: 4 });
  }, 20_000);

  it("dua PROSES catatMulai bersamaan → tak ada pembaruan yang hilang", async () => {
    const d = dir();
    new PenghitungHarian(d, 1000).reset();
    const anak = join(import.meta.dirname, "penjadwal-kunci-anak.ts");
    const penghalang = Date.now() + 2500;
    const N = 40;
    const hasil = await Promise.all(
      [0, 1, 2].map(
        () =>
          new Promise<number>((ok, gagal) =>
            execFile(
              process.execPath,
              ["--import", "tsx", anak, d, String(penghalang), String(N)],
              (e, out) => (e ? gagal(e) : ok(Number(out.trim()))),
            ),
          ),
      ),
    );
    expect(hasil).toEqual([N, N, N]);
    expect(JSON.parse(readFileSync(join(d, "harian.json"), "utf8"))).toMatchObject({
      sesi: 3 * N,
      disegel: false,
    });
  }, 30_000);
});

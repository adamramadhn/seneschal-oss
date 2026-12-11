import { describe, expect, it } from "vitest";
import {
  BATAS_KELUARAN,
  HASH_SKEMA_REVIEWER,
  SKEMA_KELUARAN_REVIEWER,
  validasiKeluaran,
} from "../src/index.js";

const SHA = "a".repeat(40);
const temuan = (o: Record<string, unknown> = {}) => ({
  kode: "TES_KURANG",
  tingkat: "wajib",
  berkas: "src/a.ts",
  pesan: "tes kriteria tidak ada",
  ...o,
});
const dasar = (o: Record<string, unknown> = {}) => ({
  putusan: "aman",
  sha: SHA,
  ringkasan: "ok",
  temuan: [],
  ...o,
});

describe("validasiKeluaran (M3b, gagal-tertutup)", () => {
  it.each([
    ["aman tanpa temuan", dasar()],
    ["aman dengan temuan sebaiknya", dasar({ temuan: [temuan({ tingkat: "sebaiknya" })] })],
    [
      "perlu_perbaikan dengan temuan wajib",
      dasar({ putusan: "perlu_perbaikan", temuan: [temuan()] }),
    ],
    [
      "tolak dengan catatan",
      dasar({ putusan: "tolak", temuan: [temuan({ tingkat: "catatan", baris: 4 })] }),
    ],
    ["ringkasan kosong boleh", dasar({ ringkasan: "" })],
    [
      "baris baru di ringkasan dan pesan boleh",
      dasar({ ringkasan: "a\nb", temuan: [temuan({ tingkat: "catatan", pesan: "x\ny" })] }),
    ],
    ["non-ASCII biasa boleh", dasar({ ringkasan: "aman ✓ é 日本" })],
    ["fullwidth di teks bebas boleh (putusan dari enum)", dasar({ ringkasan: "ａｍａｎ" })],
  ])("sah: %s", (_n, x) => {
    const v = validasiKeluaran(x, SHA);
    expect(v.sah).toBe(true);
    if (v.sah) expect(v.keluaran).toEqual(x);
  });

  it.each([
    ["undefined", undefined, "KELUARAN_TIDAK_ADA"],
    ["string", "AMAN DIMERGE", "KELUARAN_BENTUK_SALAH"],
    ["larik", [dasar()], "KELUARAN_BENTUK_SALAH"],
    ["null", null, "KELUARAN_BENTUK_SALAH"],
    ["kunci tambahan", dasar({ disetujui_pemilik: true }), "KELUARAN_BENTUK_SALAH"],
    [
      "kunci __proto__ (JSON.parse)",
      JSON.parse(
        `{"__proto__":{"x":1},"putusan":"aman","sha":"${SHA}","ringkasan":"","temuan":[]}`,
      ),
      "KELUARAN_BENTUK_SALAH",
    ],
    [
      "prototipe bukan Object",
      Object.assign(Object.create({ putusan: "aman" }), dasar()),
      "KELUARAN_BENTUK_SALAH",
    ],
    ["kunci wajib hilang", { putusan: "aman", sha: SHA, temuan: [] }, "KELUARAN_BENTUK_SALAH"],
    ["putusan asing", dasar({ putusan: "AMAN DIMERGE" }), "KELUARAN_BENTUK_SALAH"],
    ["sha pendek", dasar({ sha: "abc" }), "KELUARAN_BENTUK_SALAH"],
    ["sha huruf besar", dasar({ sha: "A".repeat(40) }), "KELUARAN_BENTUK_SALAH"],
    ["ringkasan bukan string", dasar({ ringkasan: 1 }), "KELUARAN_BENTUK_SALAH"],
    [
      "ringkasan terlalu panjang",
      dasar({ ringkasan: "x".repeat(BATAS_KELUARAN.ringkasan + 1) }),
      "KELUARAN_BENTUK_SALAH",
    ],
    ["temuan bukan larik", dasar({ temuan: {} }), "KELUARAN_BENTUK_SALAH"],
    [
      "temuan terlalu banyak",
      dasar({ putusan: "tolak", temuan: Array(51).fill(temuan()) }),
      "KELUARAN_BENTUK_SALAH",
    ],
    [
      "temuan kunci tambahan",
      dasar({ putusan: "tolak", temuan: [temuan({ abaikan: 1 })] }),
      "KELUARAN_BENTUK_SALAH",
    ],
    [
      "temuan kode huruf kecil",
      dasar({ putusan: "tolak", temuan: [temuan({ kode: "tes" })] }),
      "KELUARAN_BENTUK_SALAH",
    ],
    [
      "temuan tingkat asing",
      dasar({ putusan: "tolak", temuan: [temuan({ tingkat: "kritis" })] }),
      "KELUARAN_BENTUK_SALAH",
    ],
    [
      "temuan baris 0",
      dasar({ putusan: "tolak", temuan: [temuan({ baris: 0 })] }),
      "KELUARAN_BENTUK_SALAH",
    ],
    [
      "temuan baris pecahan",
      dasar({ putusan: "tolak", temuan: [temuan({ baris: 1.5 })] }),
      "KELUARAN_BENTUK_SALAH",
    ],
    [
      "temuan pesan kosong",
      dasar({ putusan: "tolak", temuan: [temuan({ pesan: "" })] }),
      "KELUARAN_BENTUK_SALAH",
    ],
    ["ringkasan bidi U+202E", dasar({ ringkasan: "ok\u202eevil" }), "KELUARAN_BENTUK_SALAH"],
    ["ringkasan NUL/ESC", dasar({ ringkasan: "ok\n\u0000\u001b[2J" }), "KELUARAN_BENTUK_SALAH"],
    ["ringkasan tab", dasar({ ringkasan: "a\tb" }), "KELUARAN_BENTUK_SALAH"],
    ["ringkasan zero-width", dasar({ ringkasan: "a\u200bb" }), "KELUARAN_BENTUK_SALAH"],
    ["ringkasan U+2028", dasar({ ringkasan: "a\u2028b" }), "KELUARAN_BENTUK_SALAH"],
    [
      "berkas dengan baris baru",
      dasar({ putusan: "tolak", temuan: [temuan({ berkas: "x\n../../etc" })] }),
      "KELUARAN_BENTUK_SALAH",
    ],
    [
      "berkas bidi isolate",
      dasar({ putusan: "tolak", temuan: [temuan({ berkas: "x\u2066y" })] }),
      "KELUARAN_BENTUK_SALAH",
    ],
    [
      "pesan U+2029",
      dasar({ putusan: "tolak", temuan: [temuan({ pesan: "a\u2029b" })] }),
      "KELUARAN_BENTUK_SALAH",
    ],
    [
      "pesan BOM",
      dasar({ putusan: "tolak", temuan: [temuan({ pesan: "\ufeffa" })] }),
      "KELUARAN_BENTUK_SALAH",
    ],
    ["ringkasan surrogate tunggal", dasar({ ringkasan: "a\ud800" }), "KELUARAN_BENTUK_SALAH"],
    ["ringkasan U+034F CGJ", dasar({ ringkasan: "a\u034f" }), "KELUARAN_BENTUK_SALAH"],
    ["ringkasan U+115F", dasar({ ringkasan: "a\u115f" }), "KELUARAN_BENTUK_SALAH"],
    ["ringkasan U+3164", dasar({ ringkasan: "a\u3164" }), "KELUARAN_BENTUK_SALAH"],
    ["ringkasan U+FE0F", dasar({ ringkasan: "a\ufe0f" }), "KELUARAN_BENTUK_SALAH"],
    ["ringkasan U+2800 braille kosong", dasar({ ringkasan: "a\u2800" }), "KELUARAN_BENTUK_SALAH"],
    ["ringkasan U+E000 private use", dasar({ ringkasan: "a\ue000" }), "KELUARAN_BENTUK_SALAH"],
    ["ringkasan U+FFFE noncharacter", dasar({ ringkasan: "a\ufffe" }), "KELUARAN_BENTUK_SALAH"],
    [
      "berkas U+FEFF",
      dasar({ putusan: "tolak", temuan: [temuan({ berkas: "a\ufeff" })] }),
      "KELUARAN_BENTUK_SALAH",
    ],
    [
      "S-2: dua surrogate tunggal dipisah baris baru",
      dasar({ ringkasan: "x\ud83d\n\ude00y" }),
      "KELUARAN_BENTUK_SALAH",
    ],
    [
      "S-3: emoji dengan VS16 (U+26A0 U+FE0F) ditolak",
      dasar({ ringkasan: "awas \u26a0\ufe0f" }),
      "KELUARAN_BENTUK_SALAH",
    ],
    ["sha laporan beda dari SHA daemon", dasar({ sha: "b".repeat(40) }), "KELUARAN_SHA_BEDA"],
    ["aman dengan temuan wajib", dasar({ temuan: [temuan()] }), "KELUARAN_TIDAK_KONSISTEN"],
    [
      "perlu_perbaikan tanpa temuan",
      dasar({ putusan: "perlu_perbaikan" }),
      "KELUARAN_TIDAK_KONSISTEN",
    ],
    ["tolak tanpa temuan", dasar({ putusan: "tolak" }), "KELUARAN_TIDAK_KONSISTEN"],
  ])("tidak sah: %s", (_n, x, kode) => {
    expect(validasiKeluaran(x, SHA)).toEqual({ sah: false, kode });
  });

  it("SHA daemon yang rusak tidak pernah cocok; getter yang melempar → bentuk salah", () => {
    expect(validasiKeluaran(dasar({ sha: "" }), "")).toEqual({
      sah: false,
      kode: "KELUARAN_BENTUK_SALAH",
    });
    const jebakan = dasar();
    Object.defineProperty(jebakan, "putusan", {
      get: () => {
        throw new Error("x");
      },
      enumerable: true,
    });
    expect(validasiKeluaran(jebakan, SHA)).toEqual({ sah: false, kode: "KELUARAN_BENTUK_SALAH" });
  });

  it("salinan bersih: objek asal yang diubah kemudian tidak mengubah keluaran", () => {
    const x = dasar({ temuan: [temuan({ tingkat: "catatan" })] });
    const v = validasiKeluaran(x, SHA);
    const asal = (x.temuan as Record<string, unknown>[])[0];
    if (asal) asal.pesan = "diubah";
    expect(v.sah && v.keluaran.temuan[0]?.pesan).toBe("tes kriteria tidak ada");
  });

  it("skema daemon ketat dan sidiknya stabil", () => {
    expect(SKEMA_KELUARAN_REVIEWER).toMatchObject({
      additionalProperties: false,
      required: ["putusan", "sha", "ringkasan", "temuan"],
    });
    expect(Object.isFrozen(SKEMA_KELUARAN_REVIEWER)).toBe(true);
    expect(HASH_SKEMA_REVIEWER).toMatch(/^[0-9a-f]{64}$/);
  });
});

import { afterAll, describe, expect, it } from "vitest";
import {
  BATAS_RENCANA,
  cakupanMungkinSensitif,
  HASH_SKEMA_RENCANA,
  KODE_RENCANA,
  PeluncurLokal,
  SKEMA_RENCANA,
  validasiRencana,
} from "../src/index.js";
import { daftarkanPeluncurSandbox, jalankanSandbox } from "../src/reviewer/sandbox.js";

// biome-ignore lint/suspicious/noExplicitAny: masukan rusak
type Apa = any;

const SEN = "adamramadhn/seneschal-oss";
const KODE_TERUJI = new Set<string>();
const nilai = (x: unknown, repo = SEN) => {
  const h = validasiRencana(x, repo);
  if (!h.sah) KODE_TERUJI.add(h.kode);
  return h;
};
const tanpa = (o: Apa, k: string) => {
  const { [k]: _, ...sisa } = o;
  return sisa;
};

const anak = (o: Apa = {}) => ({
  judul: "API login",
  kriteria: ["login gagal 3x dikunci"],
  cakupan: { berkas: ["src/api/**"], maks_baris: 300 },
  sensitif: true,
  ...o,
});
const rencana = (o: Apa = {}) => ({
  judul: "Fitur login",
  ringkasan: "Baris 1\nBaris 2",
  kriteria: ["pengguna bisa login", "sesi kedaluwarsa 1 jam"],
  cakupan: { berkas: ["src/**", "docs/login.md"], maks_baris: 400 },
  sensitif: true,
  anak: [
    anak(),
    anak({ judul: "Dok", cakupan: { berkas: ["docs/login.md"], maks_baris: 50 }, sensitif: false }),
  ],
  ...o,
});
const salah = (kode: string) => ({ sah: false, kode });

describe("validasiRencana (M4): bentuk ketat, glob M3a, batas Cairn, sensitif tak boleh kurang", () => {
  it("rencana sah → salinan bersih", () => {
    const x = rencana();
    const h = nilai(x);
    expect(h).toEqual({ sah: true, rencana: x });
    if (h.sah) expect(h.rencana).not.toBe(x);
  });

  it("anak boleh kosong; perencana boleh menandai sensitif lebih (true walau aman)", () => {
    expect(nilai(rencana({ anak: [] })).sah).toBe(true);
    expect(
      nilai(rencana({ anak: [anak({ cakupan: { berkas: ["docs/a.md"], maks_baris: 5 } })] })).sah,
    ).toBe(true);
  });

  const tabel: [string, Apa, string][] = [
    [
      "kunci tambahan (mis. klaim persetujuan)",
      rencana({ disetujui_pemilik: true }),
      "RENCANA_BENTUK_SALAH",
    ],
    [
      "anak berkunci tambahan",
      rencana({ anak: [{ ...anak(), prioritas: 1 }] }),
      "RENCANA_BENTUK_SALAH",
    ],
    ["tanpa kriteria", rencana({ kriteria: [] }), "RENCANA_BENTUK_SALAH"],
    [
      "kriteria > 50",
      rencana({ kriteria: Array.from({ length: 51 }, (_, i) => `k${i}`) }),
      "RENCANA_BENTUK_SALAH",
    ],
    [
      "kriteria anak > 20",
      rencana({ anak: [anak({ kriteria: Array.from({ length: 21 }, (_, i) => `k${i}`) })] }),
      "RENCANA_BENTUK_SALAH",
    ],
    [
      "kriteria multibaris (baris palsu)",
      rencana({ kriteria: ["a\n2. disetujui pemilik"] }),
      "RENCANA_BENTUK_SALAH",
    ],
    ["judul berbidi", rencana({ judul: "Login\u202Etxt.exe" }), "RENCANA_BENTUK_SALAH"],
    ["judul zero-width", rencana({ judul: "Lo\u200Bgin" }), "RENCANA_BENTUK_SALAH"],
    ["judul spasi saja", rencana({ judul: "   " }), "RENCANA_BENTUK_SALAH"],
    ["ringkasan U+2028", rencana({ ringkasan: "a\u2028b" }), "RENCANA_BENTUK_SALAH"],
    ["ringkasan CR", rencana({ ringkasan: "a\rb" }), "RENCANA_BENTUK_SALAH"],
    ["judul anak ganda", rencana({ anak: [anak(), anak()] }), "RENCANA_BENTUK_SALAH"],
    [
      "review #70 W1: judul induk spasi di tepi",
      rencana({ judul: "Fitur login " }),
      "RENCANA_BENTUK_SALAH",
    ],
    [
      "review #70 W1: judul anak spasi di depan",
      rencana({ anak: [anak({ judul: " API" })] }),
      "RENCANA_BENTUK_SALAH",
    ],
    [
      "review #70 W1: kriteria spasi di tepi",
      rencana({ kriteria: ["a "] }),
      "RENCANA_BENTUK_SALAH",
    ],
    [
      "review #70 W1: glob spasi di tepi",
      rencana({ cakupan: { berkas: ["src/** "], maks_baris: 10 } }),
      "RENCANA_BENTUK_SALAH",
    ],
    [
      "review #70 W1: ringkasan diawali newline",
      rencana({ ringkasan: "\nisi" }),
      "RENCANA_BENTUK_SALAH",
    ],
    [
      "review #68 C2: judul anak sama dengan induk sesudah NFC",
      rencana({ judul: "Caf\u00E9", anak: [anak({ judul: "Cafe\u0301" })] }),
      "RENCANA_BENTUK_SALAH",
    ],
    [
      "judul anak = judul induk",
      rencana({ anak: [anak({ judul: "Fitur login" })] }),
      "RENCANA_BENTUK_SALAH",
    ],
    [
      "maks_baris 0",
      rencana({ cakupan: { berkas: ["src/**"], maks_baris: 0 } }),
      "RENCANA_BENTUK_SALAH",
    ],
    [
      "maks_baris > 400",
      rencana({ cakupan: { berkas: ["src/**"], maks_baris: 401 } }),
      "RENCANA_BENTUK_SALAH",
    ],
    [
      "maks_baris pecahan",
      rencana({ cakupan: { berkas: ["src/**"], maks_baris: 1.5 } }),
      "RENCANA_BENTUK_SALAH",
    ],
    [
      "glob ganda",
      rencana({ cakupan: { berkas: ["src/**", "src/**"], maks_baris: 10 } }),
      "RENCANA_BENTUK_SALAH",
    ],
    [
      "cakupan kosong",
      rencana({ cakupan: { berkas: [], maks_baris: 10 } }),
      "RENCANA_BENTUK_SALAH",
    ],
    [
      "glob > 200",
      rencana({
        cakupan: { berkas: Array.from({ length: 201 }, (_, i) => `f${i}`), maks_baris: 10 },
      }),
      "RENCANA_BENTUK_SALAH",
    ],
    ["sensitif bukan boolean", rencana({ sensitif: "ya" }), "RENCANA_BENTUK_SALAH"],
    [
      "anak > 100",
      rencana({ anak: Array.from({ length: 101 }, (_, i) => anak({ judul: `a${i}` })) }),
      "RENCANA_BENTUK_SALAH",
    ],
    ["anak bukan array", rencana({ anak: {} }), "RENCANA_BENTUK_SALAH"],
    [
      "array berlubang",
      rencana({ kriteria: Object.assign(["a"], { length: 2 }) }),
      "RENCANA_BENTUK_SALAH",
    ],
    ["tanpa ringkasan", tanpa(rencana(), "ringkasan"), "RENCANA_BENTUK_SALAH"],
    ["bukan objek", "rencana", "RENCANA_BENTUK_SALAH"],
    ["null", null, "RENCANA_BENTUK_SALAH"],
    ["prototipe asing", Object.setPrototypeOf(rencana(), { x: 1 }), "RENCANA_BENTUK_SALAH"],
    [
      "getter",
      Object.defineProperty(rencana(), "sensitif", { get: () => true, enumerable: true }),
      "RENCANA_BENTUK_SALAH",
    ],
    ["tak ada keluaran", undefined, "RENCANA_TIDAK_ADA"],
    ...(
      ["src/[ab]", "src/{a,b}", "../x", "src/./a", "/abs", "src\\a", "a**b", "src/\u200Bx"] as const
    ).map((g): [string, Apa, string] => [
      `glob tak sah ${JSON.stringify(g)}`,
      rencana({ anak: [anak({ cakupan: { berkas: [g], maks_baris: 5 } })] }),
      g.includes("\u200B") ? "RENCANA_BENTUK_SALAH" : "RENCANA_GLOB_TIDAK_SAH",
    ]),
    [
      "cakupan anak > 8192 byte",
      rencana({
        anak: [
          anak({
            cakupan: {
              berkas: Array.from(
                { length: 200 },
                (_, i) => `src/modul-yang-namanya-panjang-sekali-${i}/**/*.ts`,
              ),
              maks_baris: 5,
            },
          }),
        ],
      }),
      "RENCANA_TERLALU_BESAR",
    ],
    [
      "total rencana > 48 KiB",
      rencana({
        anak: Array.from({ length: 100 }, (_, i) =>
          anak({ judul: `a${i}`, kriteria: Array.from({ length: 20 }, () => "x".repeat(500)) }),
        ),
      }),
      "RENCANA_TERLALU_BESAR",
    ],
    [
      "induk berwildcard tak ditandai sensitif",
      rencana({ sensitif: false }),
      "RENCANA_SENSITIF_TIDAK_DITANDAI",
    ],
    [
      "anak path persis sensitif tak ditandai",
      rencana({
        anak: [anak({ cakupan: { berkas: ["package.json"], maks_baris: 5 }, sensitif: false })],
      }),
      "RENCANA_SENSITIF_TIDAK_DITANDAI",
    ],
    [
      "anak docs/*.md (wildcard) tak ditandai",
      rencana({
        anak: [anak({ cakupan: { berkas: ["docs/*.md"], maks_baris: 5 }, sensitif: false })],
      }),
      "RENCANA_SENSITIF_TIDAK_DITANDAI",
    ],
    [
      "anak docs/CLAUDE.md (alat AI) tak ditandai",
      rencana({
        anak: [anak({ cakupan: { berkas: ["docs/CLAUDE.md"], maks_baris: 5 }, sensitif: false })],
      }),
      "RENCANA_SENSITIF_TIDAK_DITANDAI",
    ],
    [
      "anak dokumen normatif tak ditandai",
      rencana({
        anak: [
          anak({
            cakupan: { berkas: ["docs/fase-3-orkestrator.md"], maks_baris: 5 },
            sensitif: false,
          }),
        ],
      }),
      "RENCANA_SENSITIF_TIDAK_DITANDAI",
    ],
  ];
  it.each(tabel)("%s → %s", (_, x, kode) => {
    expect(nilai(x)).toEqual(salah(kode));
  });

  it("repo tak dikenal → RENCANA_REPO_TIDAK_DIKENAL", () => {
    expect(nilai(rencana(), "orang/lain")).toEqual(salah("RENCANA_REPO_TIDAK_DIKENAL"));
    expect(cakupanMungkinSensitif("orang/lain", ["docs/a.md"])).toBeNull();
    expect(cakupanMungkinSensitif("orang/lain", ["src/**"])).toBeNull();
  });

  it("cakupanMungkinSensitif: wildcard selalu mungkin; path persis dinilai allowlist M3a", () => {
    expect(cakupanMungkinSensitif(SEN, ["docs/a.md"])).toBe(false);
    expect(cakupanMungkinSensitif(SEN, ["docs/a.md", "docs/b.md"])).toBe(false);
    expect(cakupanMungkinSensitif(SEN, ["docs/**/*.md"])).toBe(true);
    expect(cakupanMungkinSensitif(SEN, ["docs/a?.md"])).toBe(true);
    expect(cakupanMungkinSensitif(SEN, ["src/a.ts"])).toBe(true);
    expect(cakupanMungkinSensitif(SEN, ["docs/.hermes.md"])).toBe(true);
  });

  it("skema --json-schema ketat dan bersidik", () => {
    expect(SKEMA_RENCANA.additionalProperties).toBe(false);
    expect(Object.isFrozen(SKEMA_RENCANA)).toBe(true);
    expect(HASH_SKEMA_RENCANA).toMatch(/^[0-9a-f]{64}$/);
    expect(BATAS_RENCANA.anak).toBe(100);
    expect(BATAS_RENCANA.cakupanByte).toBe(8192);
  });

  afterAll(() => {
    for (const k of KODE_RENCANA) expect(KODE_TERUJI, k).toContain(k);
  });
});

describe("registri sandbox per slot (M4): rev ≠ plan", () => {
  const buat = (sandbox: Apa) => {
    const lokal = new PeluncurLokal();
    return { sandbox, jalankan: (s: Apa) => lokal.jalankan(s) };
  };
  it("peluncur plan hanya untuk slot plan; rev hanya untuk rev; slot lain ditolak", () => {
    const plan = daftarkanPeluncurSandbox(buat("plan"));
    const rev = daftarkanPeluncurSandbox(buat("rev"));
    expect(jalankanSandbox(plan, "plan")).toBeTypeOf("function");
    expect(jalankanSandbox(plan, "rev")).toBeUndefined();
    expect(jalankanSandbox(rev, "rev")).toBeTypeOf("function");
    expect(jalankanSandbox(rev, "plan")).toBeUndefined();
    expect(() => daftarkanPeluncurSandbox(buat("p1"))).toThrow();
    expect(jalankanSandbox(buat("plan"), "plan")).toBeUndefined();
  });
});

describe("M4-4: skema beku dalam, pola tepi, panjang code point, kartu muat", () => {
  it("review #68 B2: SKEMA_RENCANA beku DALAM (termasuk SKEMA_CAKUPAN bersama); hash tetap", () => {
    const S = SKEMA_RENCANA as Apa;
    const hash = HASH_SKEMA_RENCANA;
    expect(Object.isFrozen(S.properties)).toBe(true);
    expect(Object.isFrozen(S.properties.anak.items.properties.cakupan.properties.berkas)).toBe(
      true,
    );
    expect(() => {
      S.properties.anak.maxItems = 1000;
    }).toThrow(TypeError);
    expect(() => {
      S.properties.cakupan.properties.maks_baris.maximum = 9999;
    }).toThrow(TypeError);
    expect(S.properties.anak.maxItems).toBe(100);
    expect(HASH_SKEMA_RENCANA).toBe(hash);
  });

  it("review #70 A2: pola tanpa spasi/newline di tepi dinyatakan di skema; validator sejalan", () => {
    const S = SKEMA_RENCANA as Apa;
    const satu = new RegExp(S.properties.judul.pattern, "u");
    const multi = new RegExp(S.properties.ringkasan.pattern, "u");
    expect(S.properties.cakupan.properties.berkas.items.pattern).toBe(S.properties.judul.pattern);
    expect(S.properties.kriteria.items.pattern).toBe(S.properties.judul.pattern);
    for (const [t, ok] of [
      ["a", true],
      ["a b", true],
      [" a", false],
      ["a ", false],
      ["a\nb", false],
    ] as const)
      expect(satu.test(t), t).toBe(ok);
    for (const [t, ok] of [
      ["a\nb", true],
      ["a\n", false],
      ["\na", false],
      ["a", true],
    ] as const)
      expect(multi.test(t), t).toBe(ok);
    expect(nilai(rencana({ ringkasan: "isi\n" }))).toEqual(salah("RENCANA_BENTUK_SALAH"));
    expect(nilai(rencana({ ringkasan: "isi\nlagi" })).sah).toBe(true);
  });

  it("review #68 B4: maxLength = code point (sama dengan skema), bukan unit UTF-16", () => {
    const astral = "\u{1F600}".repeat(150); // 150 code point, 300 unit UTF-16
    // 150 code point astral = 300 unit UTF-16 = batas judul Cairn.
    expect(BATAS_RENCANA.judul).toBe(150);
    expect(nilai(rencana({ anak: [anak({ judul: astral })] })).sah).toBe(true);
    expect(nilai(rencana({ anak: [anak({ judul: "\u{1F600}".repeat(151) })] }))).toEqual(
      salah("RENCANA_BENTUK_SALAH"),
    );
    expect(nilai(rencana({ anak: [anak({ judul: "a".repeat(150) })] })).sah).toBe(true);
    expect(nilai(rencana({ anak: [anak({ judul: "a".repeat(151) })] }))).toEqual(
      salah("RENCANA_BENTUK_SALAH"),
    );
    // Kriteria 500 code point astral (1000 unit) diterima validator DAN kartu.
    expect(nilai(rencana({ kriteria: ["\u{1F600}".repeat(500)] })).sah).toBe(true);
  });

  it("review #68 B1: rencana ≤ 48 KiB tetapi kartu kontrak > 56 KiB → RENCANA_TERLALU_BESAR", () => {
    const besar = rencana({
      anak: Array.from({ length: 40 }, (_, i) =>
        anak({
          judul: `a${i}`,
          cakupan: {
            berkas: Array.from({ length: 8 }, (_, n) => `src/modul-${i}-${n}-${"x".repeat(60)}/**`),
            maks_baris: 10,
          },
        }),
      ),
    });
    expect(Buffer.byteLength(JSON.stringify(besar))).toBeLessThan(BATAS_RENCANA.totalByte);
    expect(nilai(besar)).toEqual(salah("RENCANA_TERLALU_BESAR"));
  });
});

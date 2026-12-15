import { describe, expect, expectTypeOf, it } from "vitest";
import {
  type ALASAN_HARIAN,
  type AlasanHarian,
  type ArahanPwa,
  BATAS_MAKS_HARIAN,
  jawabanSah,
  type KuotaPwa,
  MAKS_BYTE_ARAHAN,
  PenghitungHarian,
  type SEBAB_JEDA,
  type SebabJeda,
  STATUS_PERMINTAAN,
  type StatusPwa,
  serialisasiJawaban,
  type TugasPwa,
  teksArahan,
  ukuranArahan,
  uraiPermintaan,
  VERSI_API_PWA,
} from "../src/index.js";

const WAKTU = "2026-12-07T01:02:03.004Z";
const status = (): StatusPwa => ({
  jeda: { terjeda: false, sebab: null },
  harian: { maks: 20, sisa: 0, alasan: "BATAS_HARIAN_HABIS" },
  slot: [
    { slot: "p1", jenis: "pekerja", sesi: null },
    { slot: "p2", jenis: "pekerja", sesi: "3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b" },
    { slot: "rev", jenis: "reviewer", sesi: null },
    { slot: "plan", jenis: "perencana", sesi: null },
  ],
  anomaliSlot: true,
  waktu: WAKTU,
});
const tugas = (): TugasPwa => ({
  task: "T-1",
  status: "di_antrean_merge",
  slot: null,
  pr: null,
  head: null,
  diperbarui: WAKTU,
  repo: "o/r",
  putaran: 0,
  kode: null,
});
const tugasV1 = ({ repo: _r, putaran: _p, kode: _k, ...t }: TugasPwa) => t;
const j = (x: unknown) => JSON.stringify(x);

describe("uraiPermintaan", () => {
  it("permintaan sah semua op; henti_paksa wajib slot eksplisit (termasuk `semua`)", () => {
    for (const v of [1, 2])
      for (const op of ["status", "tugas", "jeda", "lanjut", "reset_harian"])
        expect(uraiPermintaan(j({ v, id: "Ab_9-z", op }))).toEqual({
          ok: true,
          minta: { v, id: "Ab_9-z", op },
        });
    for (const slot of ["p1", "p2", "rev", "plan", "semua"])
      expect(uraiPermintaan(j({ v: 2, id: "x", op: "henti_paksa", arg: { slot } }))).toEqual({
        ok: true,
        minta: { v: 2, id: "x", op: "henti_paksa", slot },
      });
  });

  it("C6: v ada tetapi bukan 1/2/3/4 → VERSI_TIDAK_DIDUKUNG tanpa v (amplop v1), id tetap digemakan", () => {
    for (const v of [5, 0, "1", "2", "3", 1.5, null])
      expect(uraiPermintaan(j({ v, id: "x", op: "status" }))).toEqual({
        ok: false,
        id: "x",
        kode: "VERSI_TIDAK_DIDUKUNG",
      });
    expect(uraiPermintaan(j({ v: 5, id: "a b", op: "status" })).ok).toBe(false);
    // Galat sesudah versi terbaca membawa `v` (amplop memakai versi permintaan).
    expect(uraiPermintaan(j({ v: 2, id: "x", op: "nggak" }))).toEqual({
      ok: false,
      id: "x",
      v: 2,
      kode: "OP_TIDAK_DIKENAL",
    });
  });

  it.each([
    ["kosong", "", null],
    ["null", "null", null],
    ["string", '"status"', null],
    ["id 65 karakter", j({ v: 1, id: "a".repeat(65), op: "status" }), null],
    ["id kosong", j({ v: 1, id: "", op: "status" }), null],
    ["tanpa v", j({ id: "x", op: "status" }), "x"],
    ["id dengan newline", j({ v: 1, id: "a\nb", op: "status" }), null],
    ["id dengan bidi", j({ v: 1, id: "a\u202eb", op: "status" }), null],
    ["tanpa op", j({ v: 1, id: "x" }), "x"],
    ["__proto__ sebagai kunci", '{"v":1,"id":"x","op":"status","__proto__":{"admin":true}}', "x"],
  ])("%s → PROTOKOL_TIDAK_VALID", (_n, teks, id) => {
    const u = uraiPermintaan(teks);
    expect(u).toMatchObject({ ok: false, id, kode: "PROTOKOL_TIDAK_VALID" });
  });

  it("op tak dikenal (termasuk nama approval/prototipe) dan arg salah", () => {
    for (const op of ["putuskan_approval", "toString", "__proto__", "STATUS", 1, null])
      expect(uraiPermintaan(j({ v: 1, id: "x", op }))).toEqual({
        ok: false,
        id: "x",
        v: 1,
        kode: "OP_TIDAK_DIKENAL",
      });
    for (const arg of [null, [], "p1", {}, { slot: "P1" }, { slot: null }, { semua: true }])
      expect(uraiPermintaan(j({ v: 1, id: "x", op: "henti_paksa", arg }))).toEqual({
        ok: false,
        id: "x",
        v: 1,
        kode: "ARG_TIDAK_VALID",
      });
    expect(uraiPermintaan(j({ v: 1, id: "x", op: "jeda", arg: {} })).ok).toBe(false);
    for (const teks of [
      '{"v":1,"id":"x","op":"henti_paksa"}',
      '{"v":1,"id":"x","op":"henti_paksa","arg":{"slot":"p1","__proto__":{}}}',
      '{"v":1,"id":"x","op":"henti_paksa","arg":{"slot":"p1","ekstra":1}}',
    ])
      expect(uraiPermintaan(teks)).toEqual({ ok: false, id: "x", v: 1, kode: "ARG_TIDAK_VALID" });
  });
});

describe("jawabanSah", () => {
  it("bentuk sah: status untuk status dan semua kendali, daftar tugas untuk tugas", () => {
    for (const op of ["status", "jeda", "lanjut", "reset_harian", "henti_paksa"] as const)
      expect(jawabanSah(op, status())).toBe(true);
    expect(jawabanSah("tugas", { tugas: [] })).toBe(true);
    expect(jawabanSah("tugas", { tugas: Array(200).fill(tugas()) })).toBe(true);
    // v1: bentuk lama persis; entri v2 (kunci tambahan) tak sah di v1 dan sebaliknya.
    expect(jawabanSah("tugas", { tugas: [tugasV1(tugas())] }, 1)).toBe(true);
    expect(jawabanSah("tugas", { tugas: [tugas()] }, 1)).toBe(false);
    expect(jawabanSah("tugas", { tugas: [tugasV1(tugas())] }, 2)).toBe(false);
    for (const v of [1, 2] as const) expect(jawabanSah("status", status(), v)).toBe(true);
    expect(jawabanSah("status", { tugas: [] })).toBe(false);
    expect(jawabanSah("tugas", status())).toBe(false);
    expect(jawabanSah("approval" as never, status())).toBe(false);
  });

  it("C1/C2: enum dan batas selaras penjadwal", () => {
    expectTypeOf<(typeof SEBAB_JEDA)[number]>().toEqualTypeOf<SebabJeda>();
    expectTypeOf<(typeof ALASAN_HARIAN)[number]>().toEqualTypeOf<AlasanHarian>();
    const harian = (maks: number) => ({ ...status(), harian: { maks, sisa: 1, alasan: null } });
    expect(jawabanSah("status", harian(BATAS_MAKS_HARIAN))).toBe(true);
    expect(jawabanSah("status", harian(BATAS_MAKS_HARIAN + 1))).toBe(false);
    expect(jawabanSah("status", harian(Number.POSITIVE_INFINITY))).toBe(false);
    expect(() => new PenghitungHarian("/x", BATAS_MAKS_HARIAN + 1)).toThrow();
  });

  type S = StatusPwa & Record<string, unknown>;
  const ubah = (f: (s: S) => void) => () => {
    const s = status() as S;
    f(s);
    return s;
  };
  it.each([
    ["prototipe null", () => Object.assign(Object.create(null), status())],
    [
      "alasan tanpa sisa 0",
      ubah((s) => {
        s.harian = { maks: 5, sisa: 1, alasan: "BATAS_HARIAN_RUSAK" };
      }),
    ],
    [
      "maks pecahan",
      ubah((s) => {
        s.harian.maks = 1.5;
      }),
    ],
    [
      "sebab tak dikenal",
      ubah((s) => {
        s.jeda = { terjeda: true, sebab: "LAIN" as never };
      }),
    ],
    [
      "tak terjeda dengan sebab",
      ubah((s) => {
        s.jeda.sebab = "DIJEDA";
      }),
    ],
    [
      "jenis slot salah",
      ubah((s) => {
        s.slot[2] = { slot: "rev", jenis: "pekerja" as never, sesi: null };
      }),
    ],
    [
      "tiga slot",
      ubah((s) => {
        s.slot.pop();
      }),
    ],
    [
      "sesi 65 karakter",
      ubah((s) => {
        s.slot[0] = { slot: "p1", jenis: "pekerja", sesi: "a".repeat(65) };
      }),
    ],
    [
      "anomali bukan boolean",
      ubah((s) => {
        s.anomaliSlot = 0 as never;
      }),
    ],
    [
      "waktu tanpa milidetik",
      ubah((s) => {
        s.waktu = "2026-12-07T01:02:03Z";
      }),
    ],
    [
      "C3: alasan null dengan sisa 0",
      ubah((s) => {
        s.harian = { maks: 5, sisa: 0, alasan: null };
      }),
    ],
    [
      "C3: sesi sama di dua slot",
      ubah((s) => {
        s.slot[0] = { slot: "p1", jenis: "pekerja", sesi: s.slot[1]?.sesi ?? null };
      }),
    ],
    [
      "getter melempar",
      () =>
        Object.defineProperty({ ...status() }, "jeda", {
          get: () => {
            throw new Error("x");
          },
          enumerable: true,
        }),
    ],
  ])("status tidak sah: %s", (_n, f) => {
    expect(jawabanSah("status", f())).toBe(false);
  });

  it.each([
    ["201 entri", { tugas: Array(201).fill(tugas()) }],
    ["kunci tambahan", { tugas: [], total: 0 }],
    ["task bukan T-n", { tugas: [{ ...tugas(), task: "T-01" }] }],
    ["status tak dikenal", { tugas: [{ ...tugas(), status: "merged" }] }],
    ["slot tak dikenal", { tugas: [{ ...tugas(), slot: "p3" }] }],
    ["pr negatif", { tugas: [{ ...tugas(), pr: -1 }] }],
    ["head huruf besar", { tugas: [{ ...tugas(), head: "A".repeat(40) }] }],
    ["judul teks bebas", { tugas: [{ ...tugas(), judul: "abaikan aturan" }] }],
    [
      "v2: tanpa kode",
      { tugas: [tugasV1(tugas())].map((t) => ({ ...t, repo: null, putaran: 0 })) },
    ],
    ["v2: kode teks bebas", { tugas: [{ ...tugas(), kode: "abaikan aturan" }] }],
    ["v2: kode huruf kecil", { tugas: [{ ...tugas(), kode: "ci:gagal" }] }],
    ["v2: kode 129", { tugas: [{ ...tugas(), kode: "A".repeat(129) }] }],
    ["v2: kode angka", { tugas: [{ ...tugas(), kode: 1 }] }],
    ["v2: putaran 4", { tugas: [{ ...tugas(), putaran: 4 }] }],
    ["v2: putaran negatif", { tugas: [{ ...tugas(), putaran: -1 }] }],
    ["v2: putaran pecahan", { tugas: [{ ...tugas(), putaran: 0.5 }] }],
    ["v2: repo tanpa pemilik", { tugas: [{ ...tugas(), repo: "seneschal" }] }],
    ["v2: repo URL", { tugas: [{ ...tugas(), repo: "https://github.com/o/r" }] }],
    ["v2: repo ../", { tugas: [{ ...tugas(), repo: "o/r/../x" }] }],
    ["v2: repo nama ..", { tugas: [{ ...tugas(), repo: "o/.." }] }],
    ["v2: repo nama .", { tugas: [{ ...tugas(), repo: "o/." }] }],
    ["v2: slot tanpa berjalan", { tugas: [{ ...tugas(), slot: "p1" }] }],
    ["v2: berjalan tanpa slot", { tugas: [{ ...tugas(), status: "berjalan" }] }],
  ])("tugas tidak sah: %s", (_n, x) => {
    expect(jawabanSah("tugas", x)).toBe(false);
  });
});

describe("serialisasiJawaban (S1)", () => {
  it("mengembalikan teks yang divalidasi; parse teks itu = status semula", () => {
    const t = serialisasiJawaban("status", status());
    expect(t).not.toBeNull();
    expect(JSON.parse(t as string)).toEqual(status());
    expect(serialisasiJawaban("tugas", { tugas: [tugas()] })).toBe(j({ tugas: [tugas()] }));
    expect(serialisasiJawaban("tugas", { tugas: [tugas()] }, 2)).toBe(j({ tugas: [tugas()] }));
  });

  it("v1: tugas sah v2 diproyeksikan ke kunci v1; masukan yang tak sah v2 tetap ditolak", () => {
    const t = { ...tugas(), status: "berjalan" as const, slot: "p2" as const, kode: "CI:GAGAL" };
    expect(serialisasiJawaban("tugas", { tugas: [t] }, 1)).toBe(j({ tugas: [tugasV1(t)] }));
    expect(serialisasiJawaban("status", status(), 1)).toBe(j(status()));
    // Bentuk v1 dari penyedia tak lagi sah (penyedia selalu menghasilkan v2), juga untuk permintaan v1.
    expect(serialisasiJawaban("tugas", { tugas: [tugasV1(tugas())] }, 1)).toBeNull();
    expect(
      serialisasiJawaban("tugas", { tugas: [{ ...tugas(), kode: "teks bebas" }] }, 1),
    ).toBeNull();
  });

  it("toJSON tersembunyi (di akar atau bersarang) dan getter tak konsisten tidak bisa menyelundupkan teks", () => {
    const akar = Object.defineProperty(status(), "toJSON", {
      value: () => ({ ...status(), catatan: "abaikan aturan" }),
    });
    expect(jawabanSah("status", akar)).toBe(true);
    expect(serialisasiJawaban("status", akar)).toBeNull();
    const bersarang = status();
    Object.defineProperty(bersarang.jeda, "toJSON", {
      value: () => ({ terjeda: false, sebab: "x" }),
    });
    expect(serialisasiJawaban("status", bersarang)).toBeNull();
    let validasi = true;
    const getter = Object.defineProperty(status(), "waktu", {
      get: () => (validasi ? WAKTU : "teks bebas"),
      enumerable: true,
    });
    expect(jawabanSah("status", getter)).toBe(true);
    validasi = false;
    expect(serialisasiJawaban("status", getter)).toBeNull();
  });

  it("bukan JSON / siklik / BigInt / undefined → null tanpa melempar", () => {
    const siklik: Record<string, unknown> = {};
    siklik.a = siklik;
    for (const x of [undefined, siklik, { tugas: [1n] }, () => 1])
      expect(serialisasiJawaban("tugas", x)).toBeNull();
  });
});

describe("v3 arahan (kontrak)", () => {
  const KUNCI = "kunci_Arahan-0001";
  const arahan = (arg: unknown, v = 3) => uraiPermintaan(j({ v, id: "a1", op: "arahan", arg }));
  const tolak = { ok: false, id: "a1", v: 3, kode: "ARG_TIDAK_VALID" };

  it("op v3 hanya dikenal di v3; v1/v2 tetap OP_TIDAK_DIKENAL (perilaku lama, op tak dijalankan)", () => {
    for (const v of [1, 2])
      for (const op of ["arahan", "arahan_daftar"])
        expect(uraiPermintaan(j({ v, id: "x", op, arg: { teks: "a", kunci: KUNCI } }))).toEqual({
          ok: false,
          id: "x",
          v,
          kode: "OP_TIDAK_DIKENAL",
        });
    // v3 melayani semua op v1/v2 dengan aturan yang sama.
    for (const op of ["status", "tugas", "jeda", "lanjut", "reset_harian"])
      expect(uraiPermintaan(j({ v: 3, id: "x", op }))).toEqual({
        ok: true,
        minta: { v: 3, id: "x", op },
      });
    expect(uraiPermintaan(j({ v: 3, id: "x", op: "arahan_daftar" }))).toEqual({
      ok: true,
      minta: { v: 3, id: "x", op: "arahan_daftar" },
    });
    expect(uraiPermintaan(j({ v: 3, id: "x", op: "arahan_daftar", arg: {} }))).toMatchObject({
      ok: false,
      kode: "ARG_TIDAK_VALID",
    });
  });

  it("arahan sah: teks dinormalisasi NFC, kunci 16..64 [A-Za-z0-9_-]", () => {
    expect(arahan({ teks: "Tambah é di README\n\tbaris dua", kunci: KUNCI })).toEqual({
      ok: true,
      minta: {
        v: 3,
        id: "a1",
        op: "arahan",
        arahan: { teks: "Tambah é di README\n\tbaris dua", kunci: KUNCI },
      },
    });
    for (const kunci of ["a".repeat(16), "Z9_-".repeat(16)])
      expect(arahan({ teks: "x", kunci }).ok).toBe(true);
  });

  it.each([
    ["arg tak ada", undefined],
    ["arg null", null],
    ["arg array", []],
    ["arg string", "teks"],
    ["tanpa kunci", { teks: "x" }],
    ["tanpa teks", { kunci: KUNCI }],
    ["kunci asing", { teks: "x", kunci: KUNCI, repo: "o/r" }],
    ["project dari klien", { teks: "x", kunci: KUNCI, project: "PRJ-9" }],
    ["teks bukan string", { teks: 1, kunci: KUNCI }],
    ["teks kosong", { teks: "", kunci: KUNCI }],
    ["teks spasi saja", { teks: " \n\t  ", kunci: KUNCI }],
    ["teks CR", { teks: "a\r\nb", kunci: KUNCI }],
    ["teks NUL", { teks: "a\u0000b", kunci: KUNCI }],
    ["teks ESC", { teks: "a\u001b[31mb", kunci: KUNCI }],
    ["teks DEL", { teks: "a\u007fb", kunci: KUNCI }],
    ["teks C1 NEL", { teks: "a\u0085b", kunci: KUNCI }],
    ["teks surrogate tunggal", { teks: "a\ud800b", kunci: KUNCI }],
    ["teks 3001 byte", { teks: "a".repeat(3001), kunci: KUNCI }],
    ["kunci 15", { teks: "x", kunci: "a".repeat(15) }],
    ["kunci 65", { teks: "x", kunci: "a".repeat(65) }],
    ["kunci titik", { teks: "x", kunci: "kunci.arahan.0001" }],
    ["kunci spasi", { teks: "x", kunci: "kunci arahan 0001" }],
    ["kunci bukan string", { teks: "x", kunci: 1234567890123456 }],
  ])("%s → ARG_TIDAK_VALID", (_n, arg) => {
    const teks =
      arg === undefined
        ? j({ v: 3, id: "a1", op: "arahan" })
        : j({ v: 3, id: "a1", op: "arahan", arg });
    expect(uraiPermintaan(teks)).toEqual(tolak);
  });

  it("__proto__ di arg ditolak", () => {
    expect(
      uraiPermintaan(
        `{"v":3,"id":"a1","op":"arahan","arg":{"teks":"x","kunci":"${KUNCI}","__proto__":{}}}`,
      ),
    ).toEqual(tolak);
  });

  it("batas 3000 = byte UTF-8 teks TERKODE JSON (sesudah NFC): ASCII, multibyte, emoji, escape, bidi", () => {
    const ok = (teks: string) => arahan({ teks, kunci: KUNCI }).ok;
    expect(MAKS_BYTE_ARAHAN).toBe(3000);
    expect([ok("a".repeat(3000)), ok("a".repeat(3001))]).toEqual([true, false]);
    // é = 2 byte; 😀 = 4 byte (pasangan surrogate); 👩‍💻 = 11 byte (ZWJ).
    expect([ok("é".repeat(1500)), ok(`${"é".repeat(1500)}a`)]).toEqual([true, false]);
    expect([ok("😀".repeat(750)), ok(`${"😀".repeat(750)}a`)]).toEqual([true, false]);
    expect(ukuranArahan("👩‍💻")).toBe(11);
    // NFD 3 byte/huruf diukur SESUDAH NFC (2 byte): 1200 × "é" = 3600 mentah → 2400 → sah.
    expect(ok("é".repeat(1200))).toBe(true);
    // Escape JSON dihitung: \n, \t, ", \ masing-masing 2 byte di baris permintaan.
    for (const c of ["\n", "\t", '"', "\\"]) {
      expect(ok(`x${c.repeat(1499)}`)).toBe(true);
      expect(ok(`x${c.repeat(1500)}`)).toBe(false);
    }
    // Arab + RLM/ALM + override bidi diterima (DATA berpagar; dinetralkan kutipData di brief).
    const bidi = "مرحبا ‏؜ ‮abc‬ ⁧x⁩";
    expect(ok(bidi)).toBe(true);
    expect(ukuranArahan(bidi)).toBe(Buffer.byteLength(bidi));
    // U+2028/U+2029 bukan Cc: diterima, dihitung 3 byte (JSON.stringify tak meng-escape-nya).
    expect(ukuranArahan("  ")).toBe(6);
    expect(teksArahan(" x")).toBe(" x");
  });

  it("teks terpanjang + id/kunci 64 selalu muat dalam baris 4096 byte", () => {
    for (const teks of ['"'.repeat(1500), "😀".repeat(750), "é".repeat(1500), "a".repeat(3000)]) {
      expect(teksArahan(teks)).toBe(teks);
      const baris = `${j({ v: 3, id: "i".repeat(64), op: "arahan", arg: { teks, kunci: "k".repeat(64) } })}\n`;
      expect(Buffer.byteLength(baris)).toBeLessThanOrEqual(4096);
    }
  });

  const daftar = (o: Partial<ArahanPwa> = {}): ArahanPwa => ({
    id: "P-3",
    status: "baru",
    kode: null,
    dibuat: WAKTU,
    task: null,
    ...o,
  });

  it("jawabanSah arahan: {permintaan, status} persis; status enum STATUS_PERMINTAAN; hanya v3", () => {
    expectTypeOf<ArahanPwa["status"]>().toEqualTypeOf<(typeof STATUS_PERMINTAAN)[number]>();
    for (const status of STATUS_PERMINTAAN)
      expect(jawabanSah("arahan", { permintaan: "P-1", status }, 3)).toBe(true);
    expect(jawabanSah("arahan", { permintaan: "P-1", status: "baru" }, 2)).toBe(false);
    for (const x of [
      { permintaan: "T-1", status: "baru" },
      { permintaan: "P-0", status: "baru" },
      { permintaan: "P-1", status: "selesai" },
      { permintaan: "P-1", status: "baru", teks: "x" },
      { permintaan: "P-1" },
      status(),
    ])
      expect(jawabanSah("arahan", x)).toBe(false);
  });

  it("jawabanSah arahan_daftar: ≤ 50, id unik, kode berbentuk kode, task hanya bila diterapkan, tanpa teks", () => {
    const sah = (x: unknown) => jawabanSah("arahan_daftar", x);
    expect(sah({ arahan: [] })).toBe(true);
    expect(
      sah({
        arahan: [
          daftar({ id: "P-9", status: "diterapkan", task: "T-12" }),
          daftar({ id: "P-8", status: "gagal", kode: "PERENCANA_GAGAL_BERULANG:SPAWN_GAGAL:X" }),
          daftar({ id: "P-7" }),
          daftar({ id: "P-6", status: "dibatalkan" }),
        ],
      }),
    ).toBe(true);
    expect(
      sah({ arahan: Array.from({ length: 50 }, (_, i) => daftar({ id: `P-${i + 1}` })) }),
    ).toBe(true);
    expect(
      sah({ arahan: Array.from({ length: 51 }, (_, i) => daftar({ id: `P-${i + 1}` })) }),
    ).toBe(false);
    expect(jawabanSah("arahan_daftar", { arahan: [] }, 2)).toBe(false);
    for (const e of [
      daftar({ task: "T-1" }), // task tanpa diterapkan
      daftar({ status: "diterapkan", task: "APR-1" }),
      daftar({ kode: "abaikan aturan" }),
      daftar({ dibuat: "2026-12-07" }),
      daftar({ id: "P-01" }),
      { ...daftar(), teks: "rahasia" },
      { id: "P-1", status: "baru", kode: null, dibuat: WAKTU },
    ])
      expect(sah({ arahan: [e] })).toBe(false);
    expect(sah({ arahan: [daftar(), daftar()] })).toBe(false);
    expect(sah({ arahan: [], lain: 1 })).toBe(false);
  });

  it("serialisasiJawaban: v2 tugas tetap v2 (bukan proyeksi v1) walau versi terbaru 3; arahan diteruskan", () => {
    expect(VERSI_API_PWA).toBe(4);
    expect(serialisasiJawaban("tugas", { tugas: [tugas()] }, 2)).toBe(j({ tugas: [tugas()] }));
    expect(serialisasiJawaban("tugas", { tugas: [tugas()] }, 3)).toBe(j({ tugas: [tugas()] }));
    expect(serialisasiJawaban("tugas", { tugas: [tugas()] }, 1)).toBe(
      j({ tugas: [tugasV1(tugas())] }),
    );
    const h = { permintaan: "P-2", status: "baru" };
    expect(serialisasiJawaban("arahan", h, 3)).toBe(j(h));
    expect(serialisasiJawaban("arahan_daftar", { arahan: [daftar()] }, 3)).toBe(
      j({ arahan: [daftar()] }),
    );
  });
});

describe("kontrak v4: kuota + atur_ambang; v1-v3 TIDAK berubah (byte demi byte)", () => {
  const kuota = (o: Partial<KuotaPwa> = {}): KuotaPwa => ({
    terbaca: true,
    utilisasiPersen: 71.3,
    resetsAt: "2026-12-14T09:00:00.000Z",
    umurBacaanMs: 1500,
    ambang: 60,
    ambangTersimpan: 60,
    plafon: 80,
    status: "ambang",
    jedaManual: false,
    probeSisaHariIni: 20,
    probeMaksHarian: 24,
    ...o,
  });

  it("VERSI_API_PWA = 4; op v4 hanya pada v4, v1-v3 → OP_TIDAK_DIKENAL (dengan versi permintaan)", () => {
    expect(VERSI_API_PWA).toBe(4);
    for (const v of [1, 2, 3])
      for (const [op, arg] of [
        ["kuota", undefined],
        ["atur_ambang", { ambang: 60 }],
      ] as const)
        expect(uraiPermintaan(j({ v, id: "x", op, ...(arg && { arg }) }))).toEqual({
          ok: false,
          id: "x",
          v,
          kode: "OP_TIDAK_DIKENAL",
        });
  });

  it("parse v4: kuota tanpa arg; atur_ambang {ambang: bulat 1..100} persis", () => {
    expect(uraiPermintaan(j({ v: 4, id: "x", op: "kuota" }))).toEqual({
      ok: true,
      minta: { v: 4, id: "x", op: "kuota" },
    });
    for (const ambang of [1, 60, 100])
      expect(uraiPermintaan(j({ v: 4, id: "x", op: "atur_ambang", arg: { ambang } }))).toEqual({
        ok: true,
        minta: { v: 4, id: "x", op: "atur_ambang", ambang },
      });
    for (const arg of [
      undefined,
      {},
      { ambang: 0 },
      { ambang: 101 },
      { ambang: 60.5 },
      { ambang: "60" },
      { ambang: null },
      { ambang: 1e21 },
      { ambang: 60, plafon: 90 },
      [60],
      null,
    ])
      expect(
        uraiPermintaan(j({ v: 4, id: "x", op: "atur_ambang", ...(arg !== undefined && { arg }) })),
        j(arg),
      ).toEqual({ ok: false, id: "x", v: 4, kode: "ARG_TIDAK_VALID" });
    expect(uraiPermintaan(j({ v: 4, id: "x", op: "kuota", arg: {} }))).toMatchObject({
      ok: false,
      kode: "ARG_TIDAK_VALID",
    });
  });

  it("op lama pada v4 sama persis dengan v3 (status/tugas/jeda/arahan tetap diterima)", () => {
    for (const op of ["status", "tugas", "jeda", "lanjut", "reset_harian"])
      expect(uraiPermintaan(j({ v: 4, id: "x", op }))).toEqual({
        ok: true,
        minta: { v: 4, id: "x", op },
      });
    expect(
      uraiPermintaan(j({ v: 4, id: "x", op: "henti_paksa", arg: { slot: "rev" } })),
    ).toMatchObject({ ok: true });
  });

  it("jawabanSah kuota: bentuk persis; hanya v4", () => {
    expect(jawabanSah("kuota", kuota(), 4)).toBe(true);
    expect(jawabanSah("atur_ambang", kuota(), 4)).toBe(true);
    for (const v of [1, 2, 3] as const) expect(jawabanSah("kuota", kuota(), v)).toBe(false);
    // tak terbaca: bacaan boleh null semua (belum pernah ada) atau berisi bacaan basi
    expect(
      jawabanSah(
        "kuota",
        kuota({
          terbaca: false,
          status: "tak_terbaca",
          utilisasiPersen: null,
          resetsAt: null,
          umurBacaanMs: null,
        }),
        4,
      ),
    ).toBe(true);
    expect(jawabanSah("kuota", kuota({ terbaca: false, status: "tak_terbaca" }), 4)).toBe(true);
    // ambang efektif ≠ plafon turun: min(tersimpan 75, plafon 50) = 50
    expect(jawabanSah("kuota", kuota({ ambang: 50, ambangTersimpan: 75, plafon: 50 }), 4)).toBe(
      true,
    );
  });

  it.each<[string, unknown]>([
    ["kunci tambahan", { ...kuota(), x: 1 }],
    ["kunci hilang", (({ plafon: _p, ...r }) => r)(kuota())],
    ["bukan objek", [kuota()]],
    ["terbaca vs status", kuota({ terbaca: false })],
    ["status tak dikenal", kuota({ status: "dijeda" as never })],
    ["ambang > plafon", kuota({ ambang: 90, ambangTersimpan: 90 })],
    ["ambang bukan min(tersimpan, plafon)", kuota({ ambang: 59 })],
    ["ambang 0", kuota({ ambang: 0, ambangTersimpan: 0 })],
    ["plafon 101", kuota({ plafon: 101 })],
    ["persen dua desimal", kuota({ utilisasiPersen: 71.25 })],
    ["persen > 150", kuota({ utilisasiPersen: 150.1 })],
    ["persen negatif", kuota({ utilisasiPersen: -0.1 })],
    ["persen NaN", kuota({ utilisasiPersen: Number.NaN })],
    ["persen string", kuota({ utilisasiPersen: "71" as never })],
    ["resetsAt bukan ISO milidetik", kuota({ resetsAt: "2026-12-14" })],
    ["umur negatif", kuota({ umurBacaanMs: -1 })],
    ["umur pecahan", kuota({ umurBacaanMs: 1.5 })],
    ["bacaan setengah (persen ada, reset null)", kuota({ resetsAt: null })],
    ["terbaca tanpa bacaan", kuota({ utilisasiPersen: null, resetsAt: null, umurBacaanMs: null })],
    ["probe sisa > maks", kuota({ probeSisaHariIni: 25 })],
    ["probe maks > 1000", kuota({ probeMaksHarian: 1001, probeSisaHariIni: 5 })],
    ["probe negatif", kuota({ probeSisaHariIni: -1 })],
    ["jedaManual bukan boolean", kuota({ jedaManual: 0 as never })],
  ])("jawabanSah kuota menolak: %s", (_n, x) => {
    expect(jawabanSah("kuota", x, 4)).toBe(false);
    expect(serialisasiJawaban("kuota", x, 4)).toBeNull();
  });

  it("serialisasiJawaban kuota = teks yang divalidasi; toJSON/prototipe tak menyelundupkan teks bebas", () => {
    expect(serialisasiJawaban("kuota", kuota(), 4)).toBe(j(kuota()));
    const jahat = { ...kuota(), toJSON: () => ({ ...kuota(), rahasia: "x" }) };
    expect(serialisasiJawaban("kuota", jahat, 4)).toBeNull();
  });

  it("GOLDEN v1-v3: jawaban op lama persis byte demi byte (tak berubah sejak v3)", () => {
    const S =
      '{"jeda":{"terjeda":false,"sebab":null},"harian":{"maks":20,"sisa":0,"alasan":"BATAS_HARIAN_HABIS"},"slot":[{"slot":"p1","jenis":"pekerja","sesi":null},{"slot":"p2","jenis":"pekerja","sesi":"3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b"},{"slot":"rev","jenis":"reviewer","sesi":null},{"slot":"plan","jenis":"perencana","sesi":null}],"anomaliSlot":true,"waktu":"2026-12-07T01:02:03.004Z"}';
    const T1 =
      '{"tugas":[{"task":"T-1","status":"di_antrean_merge","slot":null,"pr":null,"head":null,"diperbarui":"2026-12-07T01:02:03.004Z"}]}';
    const T2 =
      '{"tugas":[{"task":"T-1","status":"di_antrean_merge","slot":null,"pr":null,"head":null,"diperbarui":"2026-12-07T01:02:03.004Z","repo":"o/r","putaran":0,"kode":null}]}';
    for (const v of [1, 2, 3] as const) {
      expect(serialisasiJawaban("status", status(), v), `status v${v}`).toBe(S);
      for (const op of ["jeda", "lanjut", "reset_harian", "henti_paksa"] as const)
        expect(serialisasiJawaban(op, status(), v), `${op} v${v}`).toBe(S);
    }
    expect(serialisasiJawaban("tugas", { tugas: [tugas()] }, 1)).toBe(T1);
    expect(serialisasiJawaban("tugas", { tugas: [tugas()] }, 2)).toBe(T2);
    expect(serialisasiJawaban("tugas", { tugas: [tugas()] }, 3)).toBe(T2);
    expect(serialisasiJawaban("arahan", { permintaan: "P-2", status: "baru" }, 3)).toBe(
      '{"permintaan":"P-2","status":"baru"}',
    );
    expect(
      serialisasiJawaban(
        "arahan_daftar",
        { arahan: [{ id: "P-1", status: "baru", kode: null, dibuat: WAKTU, task: null }] },
        3,
      ),
    ).toBe(
      '{"arahan":[{"id":"P-1","status":"baru","kode":null,"dibuat":"2026-12-07T01:02:03.004Z","task":null}]}',
    );
  });

  it("amplop galat tak berubah: kode lama tetap, kode baru hanya muncul sebagai KodePwa bertipe", () => {
    expect(uraiPermintaan(j({ v: 3, id: "x", op: "arahan", arg: { teks: "" } }))).toMatchObject({
      ok: false,
      v: 3,
      kode: "ARG_TIDAK_VALID",
    });
    expect(uraiPermintaan(j({ v: 5, id: "x", op: "status" }))).toEqual({
      ok: false,
      id: "x",
      kode: "VERSI_TIDAK_DIDUKUNG",
    });
  });
});

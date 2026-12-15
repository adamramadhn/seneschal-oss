import { describe, expect, it } from "vitest";
import {
  AGING_MS,
  AMBANG_BAWAAN,
  gerbangSumberDaya,
  type HasilGerbang,
  type HasilHarian,
  type JenisSlot,
  LABEL_ANTREAN_LEBIH,
  MAKS_ANTREAN,
  MAKS_PRIORITAS,
  type MasukanPenjadwal,
  parseNamaUnit,
  parsePsi,
  putuskan,
  rekonstruksiSlot,
  type Slot,
  type SumberSumberDaya,
  TabelSlot,
  type TaskSiap,
} from "../src/index.js";

const kode = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    return (e as { kode?: string }).kode;
  }
};

const psi = (a10: number, a60: number, ekstra = "") =>
  `some avg10=${a10.toFixed(2)} avg60=${a60.toFixed(2)} avg300=1.00 total=123${ekstra}\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n`;
const GB = 1024 ** 3;

function fixture(o: {
  cpu?: string | Error;
  mem?: string | Error;
  disk?: Record<string, { bebasByte: number; totalByte: number } | Error>;
}): SumberSumberDaya {
  const ambil = <T>(v: T | Error): T => {
    if (v instanceof Error) throw v;
    return v;
  };
  return {
    bacaPsi: async (j) => ambil((j === "cpu" ? o.cpu : o.mem) ?? psi(1, 1)),
    ruangKosong: async (p) => ambil(o.disk?.[p] ?? { bebasByte: 50 * GB, totalByte: 100 * GB }),
  };
}
const K = { dirSpool: "/spool", dirStatus: "/status" };

describe("parsePsi", () => {
  it.each([
    ["normal", psi(3.21, 2.98), { avg10: 3.21, avg60: 2.98 }],
    ["field tak dikenal diabaikan", psi(5, 6, " baru=9 xyz"), { avg10: 5, avg60: 6 }],
    [
      "urutan field berbeda",
      "some total=1 avg60=7.5 avg10=8.5 avg300=0\n",
      { avg10: 8.5, avg60: 7.5 },
    ],
    ["kosong", "", undefined],
    ["tanpa baris some", "full avg10=1.00 avg60=1.00\n", undefined],
    ["avg10 hilang", "some avg60=1.00\n", undefined],
    ["bukan angka", "some avg10=abc avg60=1.00\n", undefined],
    ["negatif", "some avg10=-1.00 avg60=1.00\n", undefined],
    ["di atas 100", "some avg10=101.00 avg60=1.00\n", undefined],
    ["NaN", "some avg10=nan avg60=1.00\n", undefined],
  ])("%s", (_n, teks, harapan) => {
    expect(parsePsi(teks)).toEqual(harapan);
  });
});

describe("gerbang sumber daya", () => {
  it("normal → boleh", async () => {
    expect(await gerbangSumberDaya(fixture({}), K)).toEqual({ boleh: true });
  });

  it.each([
    ["cpu avg10 tinggi", { cpu: psi(95, 1) }, ["PSI_CPU_TINGGI"]],
    ["cpu avg60 tinggi", { cpu: psi(1, 60) }, ["PSI_CPU_TINGGI"]],
    ["mem avg10 tinggi", { mem: psi(40, 1) }, ["PSI_MEM_TINGGI"]],
    ["mem avg60 tinggi", { mem: psi(1, 20) }, ["PSI_MEM_TINGGI"]],
    [
      "cpu dan mem tinggi",
      { cpu: psi(95, 1), mem: psi(40, 1) },
      ["PSI_CPU_TINGGI", "PSI_MEM_TINGGI"],
    ],
    ["cpu rusak", { cpu: "sampah" }, ["PSI_TAK_TERBACA"]],
    ["mem hilang", { mem: new Error("ENOENT") }, ["PSI_TAK_TERBACA"]],
    ["keduanya hilang", { cpu: new Error("x"), mem: new Error("x") }, ["PSI_TAK_TERBACA"]],
    [
      "spool penuh (byte)",
      { disk: { "/spool": { bebasByte: GB, totalByte: 100 * GB } } },
      ["DISK_PENUH"],
    ],
    [
      "status penuh (persen)",
      { disk: { "/status": { bebasByte: 5 * GB, totalByte: 100 * GB } } },
      ["DISK_PENUH"],
    ],
    ["statfs gagal", { disk: { "/spool": new Error("ENOENT") } }, ["DISK_TAK_TERBACA"]],
    [
      "statfs ngawur",
      { disk: { "/status": { bebasByte: Number.NaN, totalByte: 1 } } },
      ["DISK_TAK_TERBACA"],
    ],
    [
      "bebas lebih besar dari total",
      { disk: { "/status": { bebasByte: 200 * GB, totalByte: 100 * GB } } },
      ["DISK_TAK_TERBACA"],
    ],
    ["total nol", { disk: { "/status": { bebasByte: 0, totalByte: 0 } } }, ["DISK_TAK_TERBACA"]],
    [
      "semua bermasalah, urutan tetap",
      {
        cpu: psi(95, 1),
        mem: new Error("x"),
        disk: {
          "/spool": { bebasByte: 0, totalByte: 100 * GB },
          "/status": new Error("x"),
        },
      },
      ["PSI_TAK_TERBACA", "PSI_CPU_TINGGI", "DISK_PENUH", "DISK_TAK_TERBACA"],
    ],
  ])("%s → tunda", async (_n, o, alasan) => {
    expect(await gerbangSumberDaya(fixture(o as never), K)).toEqual({ boleh: false, alasan });
  });

  it("tepat di ambang masih boleh; ambang bisa dikonfigurasi", async () => {
    const a = AMBANG_BAWAAN;
    expect(
      (await gerbangSumberDaya(fixture({ cpu: psi(a.cpuAvg10Maks, a.cpuAvg60Maks) }), K)).boleh,
    ).toBe(true);
    const ketat = { ...K, ambang: { cpuAvg10Maks: 10 } };
    expect((await gerbangSumberDaya(fixture({ cpu: psi(20, 1) }), ketat)).boleh).toBe(false);
  });

  it("konfigurasi tidak valid dilempar, bukan dilonggarkan", async () => {
    for (const k of [
      { ...K, ambang: { cpuAvg10Maks: Number.NaN } },
      { ...K, ambang: { ruangMinByte: -1 } },
      { ...K, ambang: { cpuAvg10Maks: 101 } },
      { ...K, ambang: { memAvg60Maks: -0.1 } },
      { ...K, ambang: { ruangMinPersen: 150 } },
      { ...K, ambang: { cpuAvg10Maks: undefined } },
      { ...K, dirSpool: "relatif" },
    ]) {
      await expect(gerbangSumberDaya(fixture({}), k)).rejects.toMatchObject({
        kode: "KONFIG_TIDAK_VALID",
      });
    }
  });
});

describe("slot", () => {
  it("parseNamaUnit", () => {
    expect(parseNamaUnit("seneschal-sesi-p1@T-7.service")).toEqual({ slot: "p1", id: "T-7" });
    expect(parseNamaUnit("seneschal-sesi-rev@T-7.a1b2.service")).toEqual({
      slot: "rev",
      id: "T-7.a1b2",
    });
    for (const n of [
      "seneschal-sesi-p3@x.service",
      "seneschal-sesi-p1@.service",
      "seneschal-sesi-p1@a b.service",
      "seneschal-sesi-p1@../x.service",
      "seneschal-sesi-p1@x.timer",
      "xseneschal-sesi-p1@x.service",
    ]) {
      expect(parseNamaUnit(n)).toBeUndefined();
    }
  });

  it("2 pekerja + 1 reviewer + 1 perencana; penuh → undefined", () => {
    const t = new TabelSlot();
    expect(t.alokasiJenis("pekerja", "a")).toBe("p1");
    expect(t.alokasiJenis("pekerja", "b")).toBe("p2");
    expect(t.alokasiJenis("pekerja", "c")).toBeUndefined();
    expect(t.alokasiJenis("reviewer", "r1")).toBe("rev");
    expect(t.alokasiJenis("reviewer", "r2")).toBeUndefined();
    expect(t.alokasiJenis("perencana", "pl")).toBe("plan");
    expect(t.kosong()).toEqual({ pekerja: 0, reviewer: 0, perencana: 0 });
  });

  it("alokasi ganda idempoten; slot terisi id lain → galat; lepas idempoten", () => {
    const t = new TabelSlot();
    expect(t.alokasi("p1", "a")).toBe(true);
    expect(t.alokasi("p1", "a")).toBe(false);
    expect(t.alokasiJenis("pekerja", "a")).toBe("p1"); // tidak mengambil p2
    expect(t.kosong().pekerja).toBe(1);
    expect(kode(() => t.alokasi("p1", "b"))).toBe("SLOT_TERISI");
    expect(kode(() => t.alokasi("p2", "../x"))).toBe("KONFIG_TIDAK_VALID");
    expect(t.lepas("p1", "b")).toBe(false); // bukan pemegang
    expect(t.pemegang("p1")).toBe("a");
    expect(t.lepas("p1", "a")).toBe(true);
    expect(t.lepas("p1", "a")).toBe(false);
    expect(t.kosong().pekerja).toBe(2);
  });

  it("satu id hanya boleh memegang satu slot; slot/jenis tak dikenal ditolak", () => {
    const t = new TabelSlot();
    t.alokasi("p1", "A");
    expect(kode(() => t.alokasi("rev", "A"))).toBe("ID_GANDA");
    expect(kode(() => t.alokasi("p2", "A"))).toBe("ID_GANDA");
    expect(kode(() => t.alokasiJenis("reviewer", "A"))).toBe("ID_GANDA");
    expect(t.alokasiJenis("pekerja", "A")).toBe("p1");
    for (const slot of ["p3", "constructor", "__proto__", "", undefined]) {
      expect(kode(() => t.alokasi(slot as never, "B"))).toBe("KONFIG_TIDAK_VALID");
    }
    for (const jenis of ["admin", "constructor", "__proto__", undefined]) {
      expect(kode(() => t.alokasiJenis(jenis as never, "B"))).toBe("KONFIG_TIDAK_VALID");
    }
    expect(kode(() => t.alokasi("p2", 5 as never))).toBe("KONFIG_TIDAK_VALID");
    expect(t.kosong()).toEqual({ pekerja: 1, reviewer: 1, perencana: 1 }); // tak tercemar
    expect(Object.keys(t.kosong()).sort()).toEqual(["perencana", "pekerja", "reviewer"].sort());
  });

  it("rekonstruksi dari daftar unit aktif", async () => {
    const { tabel, anomali } = await rekonstruksiSlot({
      daftarUnitAktif: async () => [
        "seneschal-sesi-p2@T-9.service",
        "seneschal-sesi-rev@T-3.service",
        "ssh.service",
        "seneschal.service",
      ],
    });
    expect(anomali).toBe(false);
    expect(tabel.pemegang("p2")).toBe("T-9");
    expect(tabel.pemegang("rev")).toBe("T-3");
    expect(tabel.pemegang("p1")).toBeUndefined();
    expect(tabel.kosong()).toEqual({ pekerja: 1, reviewer: 0, perencana: 1 });
  });

  it.each([
    ["dua unit satu slot", ["seneschal-sesi-p1@a.service", "seneschal-sesi-p1@b.service"]],
    ["nama tak terurai", ["seneschal-sesi-p9@a.service"]],
  ])("anomali: %s → anomali, slot tetap terisi", async (_n, unit) => {
    const { tabel, anomali } = await rekonstruksiSlot({ daftarUnitAktif: async () => unit });
    expect(anomali).toBe(true);
    expect(tabel.kosong().pekerja).toBeLessThanOrEqual(2);
    if (unit.length === 2) expect(tabel.pemegang("p1" as Slot)).toBe("a"); // urut tetap
  });

  it.each([
    ["string tunggal", "seneschal-sesi-p1@a.service"],
    ["null", null],
    ["objek", { length: 1, 0: "seneschal-sesi-p1@a.service" }],
    ["undefined", undefined],
  ])("sumber mengembalikan %s (bukan larik) → galat tetap", async (_n, nilai) => {
    await expect(
      rekonstruksiSlot({ daftarUnitAktif: async () => nilai as never }),
    ).rejects.toMatchObject({ kode: "UNIT_TAK_TERBACA" });
  });

  it("elemen bukan string → anomali; id di dua slot → anomali; unit kembar identik tidak", async () => {
    const hasil = async (unit: unknown[]) =>
      rekonstruksiSlot({ daftarUnitAktif: async () => unit as never });
    expect((await hasil(["seneschal-sesi-p1@a.service", 5])).anomali).toBe(true);
    expect((await hasil([null])).anomali).toBe(true);
    const ganda = await hasil(["seneschal-sesi-rev@A.service", "seneschal-sesi-p1@A.service"]);
    expect(ganda.anomali).toBe(true);
    expect(ganda.tabel.pemegang("p1")).toBe("A"); // urut tetap; slot kedua tidak diisi
    expect(ganda.tabel.pemegang("rev")).toBeUndefined();
    const kembar = await hasil(["seneschal-sesi-p1@a.service", "seneschal-sesi-p1@a.service"]);
    expect(kembar.anomali).toBe(false);
  });

  it("sumber unit gagal → galat tetap (pemanggil menunda)", async () => {
    await expect(
      rekonstruksiSlot({
        daftarUnitAktif: async () => {
          throw new Error("dbus");
        },
      }),
    ).rejects.toMatchObject({ kode: "UNIT_TAK_TERBACA" });
  });
});

describe("keputusan penjadwal", () => {
  const t = (id: string, jenis: JenisSlot, prioritas = 0, urutan = 0): TaskSiap => ({
    id,
    jenis,
    prioritas,
    urutan,
  });
  const dasar = (o: Partial<MasukanPenjadwal> = {}): MasukanPenjadwal => ({
    jeda: { terjeda: false },
    slotKosong: { pekerja: 2, reviewer: 1, perencana: 1 },
    anomaliSlot: false,
    sumberDaya: { boleh: true },
    harian: { boleh: true, sisa: 10 },
    antrean: [],
    maksMulai: 64,
    ...o,
  });
  const ringkas = (m: MasukanPenjadwal) =>
    putuskan(m).map((k) => (k.aksi === "mulai" ? `+${k.task}` : `-${k.task}:${k.alasan}`));

  it("FIFO per prioritas, lalu urutan, lalu id; tak bergantung urutan masukan", () => {
    const antrean = [
      t("T-4", "pekerja", 1, 1),
      t("T-3", "pekerja", 0, 5),
      t("T-2", "pekerja", 0, 2),
      t("T-1", "pekerja", 0, 2),
    ];
    const harapan = ["+T-1", "+T-2", "-T-3:SLOT_PENUH", "-T-4:SLOT_PENUH"];
    expect(ringkas(dasar({ antrean }))).toEqual(harapan);
    expect(ringkas(dasar({ antrean: [...antrean].reverse() }))).toEqual(harapan);
  });

  it("urutan masuk menentukan urutan (bukan id) pada prioritas sama", () => {
    const antrean = [
      t("T-1", "pekerja", 0, 9),
      t("T-2", "pekerja", 0, 3),
      t("T-3", "pekerja", 0, 6),
    ];
    const m = dasar({ antrean, slotKosong: { pekerja: 2, reviewer: 1, perencana: 1 } });
    expect(ringkas(m)).toEqual(["+T-2", "+T-3", "-T-1:SLOT_PENUH"]);
  });

  it("slot per jenis terpisah; reviewer tidak kelaparan oleh pekerja", () => {
    const antrean = [
      t("T-1", "pekerja"),
      t("T-2", "pekerja"),
      t("T-3", "pekerja"),
      t("T-9", "reviewer"),
    ];
    expect(
      ringkas(dasar({ antrean, slotKosong: { pekerja: 2, reviewer: 1, perencana: 1 } })),
    ).toEqual(["+T-9", "+T-1", "+T-2", "-T-3:SLOT_PENUH"]);
  });

  it("jatah harian terbatas: reviewer dilayani lebih dulu dari pekerja", () => {
    const antrean = [
      t("T-1", "pekerja"),
      t("T-2", "pekerja"),
      t("T-9", "reviewer"),
      t("P-1", "perencana"),
    ];
    const harian: HasilHarian = { boleh: true, sisa: 2 };
    expect(ringkas(dasar({ antrean, harian }))).toEqual([
      "+T-9",
      "+P-1",
      "-T-1:BATAS_HARIAN_HABIS",
      "-T-2:BATAS_HARIAN_HABIS",
    ]);
  });

  it("slot terisi sebagian", () => {
    const m = dasar({
      slotKosong: { pekerja: 1, reviewer: 0, perencana: 0 },
      antrean: [
        t("T-1", "pekerja"),
        t("T-2", "pekerja"),
        t("T-9", "reviewer"),
        t("P-1", "perencana"),
      ],
    });
    expect(ringkas(m)).toEqual(["-T-9:SLOT_PENUH", "-P-1:SLOT_PENUH", "+T-1", "-T-2:SLOT_PENUH"]);
  });

  const antreanDua = [t("T-1", "pekerja"), t("T-9", "reviewer")];
  it.each<[string, Partial<MasukanPenjadwal>, string]>([
    ["jeda", { jeda: { terjeda: true, sebab: "BELUM_ADA" } }, "DIJEDA"],
    [
      "gerbang tunda",
      { sumberDaya: { boleh: false, alasan: ["PSI_CPU_TINGGI", "DISK_PENUH"] } as HasilGerbang },
      "PSI_CPU_TINGGI",
    ],
    ["slot anomali", { anomaliSlot: true }, "SLOT_ANOMALI"],
    [
      "harian habis",
      { harian: { boleh: false, alasan: "BATAS_HARIAN_HABIS" } },
      "BATAS_HARIAN_HABIS",
    ],
    [
      "harian rusak",
      { harian: { boleh: false, alasan: "BATAS_HARIAN_RUSAK" } },
      "BATAS_HARIAN_RUSAK",
    ],
  ])("syarat global %s menunda semuanya", (_n, o, alasan) => {
    expect(ringkas(dasar({ antrean: antreanDua, ...o }))).toEqual([
      `-T-9:${alasan}`,
      `-T-1:${alasan}`,
    ]);
  });

  it("jeda mengalahkan alasan lain; id ganda dinilai sekali", () => {
    const m = dasar({
      jeda: { terjeda: true, sebab: "DIJEDA" },
      anomaliSlot: true,
      antrean: [t("T-1", "pekerja", 0, 1), t("T-1", "pekerja", 0, 2)],
    });
    expect(ringkas(m)).toEqual(["-T-1:DIJEDA", "-T-1:TASK_GANDA"]);
    expect(
      ringkas(dasar({ antrean: [t("T-1", "pekerja", 0, 2), t("T-1", "pekerja", 0, 1)] })),
    ).toEqual(["+T-1", "-T-1:TASK_GANDA"]);
  });

  it("antrean kosong → tanpa keputusan; masukan tidak diubah", () => {
    expect(putuskan(dasar())).toEqual([]);
    const antrean = [t("T-2", "pekerja"), t("T-1", "pekerja")];
    const salinan = structuredClone(antrean);
    putuskan(dasar({ antrean }));
    expect(antrean).toEqual(salinan);
  });

  describe("masukan tak sesuai tipe → tunda dengan kode tetap (tak pernah mulai)", () => {
    const lapang = dasar({ antrean: [t("T-1", "pekerja")] });
    const semuaTunda = (m: MasukanPenjadwal, alasan: string) =>
      expect(ringkas(m)).toEqual([`-T-1:${alasan}`]);
    const ubah = (o: Record<string, unknown>) =>
      ({ ...lapang, ...o }) as unknown as MasukanPenjadwal;

    it.each([["admin"], ["constructor"], ["__proto__"], ["toString"], [undefined], [5], [null]])(
      "jenis %s (slot lapang maupun nol) → MASUKAN_TIDAK_VALID",
      (jenis) => {
        const antrean = [{ id: "T-1", jenis, prioritas: 0, urutan: 0 }] as never;
        for (const slotKosong of [
          { pekerja: 2, reviewer: 1, perencana: 1 },
          { pekerja: 0, reviewer: 0, perencana: 0 },
        ]) {
          const k = putuskan(dasar({ antrean, slotKosong }));
          expect(k).toEqual([{ aksi: "tunda", task: "T-1", alasan: "MASUKAN_TIDAK_VALID" }]);
        }
      },
    );

    it.each([
      ["prioritas NaN", { id: "T-1", jenis: "pekerja", prioritas: Number.NaN, urutan: 0 }],
      ["prioritas Infinity", { id: "T-1", jenis: "pekerja", prioritas: Infinity, urutan: 0 }],
      ["urutan NaN", { id: "T-1", jenis: "pekerja", prioritas: 0, urutan: Number.NaN }],
      ["prioritas string", { id: "T-1", jenis: "pekerja", prioritas: "0", urutan: 0 }],
      ["id bukan string", { id: 7, jenis: "pekerja", prioritas: 0, urutan: 0 }],
    ])("%s → MASUKAN_TIDAK_VALID", (_n, entri) => {
      const k = putuskan(dasar({ antrean: [entri as never] }));
      expect(k).toHaveLength(1);
      expect(k[0]).toMatchObject({ aksi: "tunda", alasan: "MASUKAN_TIDAK_VALID" });
    });

    it("entri tak sah tidak mengganggu determinisme dan tidak menggeser yang sah", () => {
      const rusak = [
        { id: "T-12", jenis: "pekerja", prioritas: Number.NaN, urutan: 1 },
        { id: "T-11", jenis: "admin", prioritas: 0, urutan: 0 },
      ] as never[];
      const sah = [t("T-2", "pekerja", 0, 2), t("T-1", "pekerja", 0, 1), t("T-9", "reviewer")];
      const semua = [...rusak, ...sah];
      const harapan = [
        "+T-9",
        "+T-1",
        "+T-2",
        "-T-11:MASUKAN_TIDAK_VALID",
        "-T-12:MASUKAN_TIDAK_VALID",
      ];
      expect(ringkas(dasar({ antrean: semua }))).toEqual(harapan);
      expect(ringkas(dasar({ antrean: [...semua].reverse() }))).toEqual(harapan);
    });

    it("antrean bukan larik → tanpa keputusan", () => {
      expect(putuskan(ubah({ antrean: "T-1" }))).toEqual([]);
      expect(putuskan(ubah({ antrean: undefined }))).toEqual([]);
    });

    it.each([
      ["jeda kosong", { jeda: {} }],
      ["jeda terjeda string", { jeda: { terjeda: "false" } }],
      ["jeda undefined", { jeda: undefined }],
      ["jeda null", { jeda: null }],
    ])("%s → DIJEDA", (_n, o) => semuaTunda(ubah(o), "DIJEDA"));

    it.each([
      ["gerbang tunda tanpa alasan", { sumberDaya: { boleh: false, alasan: [] } }],
      ["gerbang alasan ngawur", { sumberDaya: { boleh: false, alasan: ["ngawur"] } }],
      ["gerbang alasan bukan larik", { sumberDaya: { boleh: false, alasan: "DISK_PENUH" } }],
      ["gerbang boleh string", { sumberDaya: { boleh: "ya" } }],
      ["gerbang undefined", { sumberDaya: undefined }],
      ["anomali bukan boolean", { anomaliSlot: "false" }],
      ["anomali undefined", { anomaliSlot: undefined }],
      ["harian sisa NaN", { harian: { boleh: true, sisa: Number.NaN } }],
      ["harian sisa negatif", { harian: { boleh: true, sisa: -1 } }],
      ["harian sisa pecahan", { harian: { boleh: true, sisa: 1.5 } }],
      ["harian sisa string", { harian: { boleh: true, sisa: "3" } }],
      ["harian sisa Infinity", { harian: { boleh: true, sisa: Infinity } }],
      ["harian boleh string", { harian: { boleh: "ya", sisa: 3 } }],
      ["harian alasan ngawur", { harian: { boleh: false, alasan: "x" } }],
      ["harian undefined", { harian: undefined }],
      ["slotKosong undefined", { slotKosong: undefined }],
      ["slotKosong kurang kunci", { slotKosong: { pekerja: 2, reviewer: 1 } }],
      ["slotKosong NaN", { slotKosong: { pekerja: Number.NaN, reviewer: 1, perencana: 1 } }],
      ["slotKosong negatif", { slotKosong: { pekerja: -1, reviewer: 1, perencana: 1 } }],
      ["slotKosong pecahan", { slotKosong: { pekerja: 1.5, reviewer: 1, perencana: 1 } }],
      ["slotKosong di atas KAPASITAS", { slotKosong: { pekerja: 3, reviewer: 1, perencana: 1 } }],
      ["slotKosong reviewer 2", { slotKosong: { pekerja: 2, reviewer: 2, perencana: 1 } }],
      ["slotKosong perencana 2", { slotKosong: { pekerja: 2, reviewer: 1, perencana: 2 } }],
      ["gerbang alasan bukan PSI/DISK", { sumberDaya: { boleh: false, alasan: ["DIJEDA"] } }],
      ["gerbang alasan harian", { sumberDaya: { boleh: false, alasan: ["BATAS_HARIAN_HABIS"] } }],
      ["harian alasan bukan harian", { harian: { boleh: false, alasan: "PSI_CPU_TINGGI" } }],
      ["harian alasan SLOT_PENUH", { harian: { boleh: false, alasan: "SLOT_PENUH" } }],
      ["maksMulai negatif", { maksMulai: -1 }],
      ["maksMulai pecahan", { maksMulai: 1.5 }],
      ["maksMulai raksasa", { maksMulai: 1e9 }],
      ["sekarangMs NaN", { sekarangMs: Number.NaN }],
      ["berjalan bukan larik", { berjalan: "T-1" }],
      ["berjalan berisi bukan string", { berjalan: [1] }],
    ])("%s → STATUS_TIDAK_VALID", (_n, o) => semuaTunda(ubah(o), "STATUS_TIDAK_VALID"));
  });
});

describe("keputusan penjadwal: pengerasan M5a2 (review #18/#19, U1)", () => {
  const dasar = (o: Record<string, unknown> = {}) =>
    ({
      jeda: { terjeda: false },
      slotKosong: { pekerja: 2, reviewer: 1, perencana: 1 },
      anomaliSlot: false,
      sumberDaya: { boleh: true },
      harian: { boleh: true, sisa: 10 },
      antrean: [],
      maksMulai: 64,
      ...o,
    }) as unknown as MasukanPenjadwal;
  const ringkas = (m: MasukanPenjadwal) =>
    putuskan(m).map((k) => (k.aksi === "mulai" ? `+${k.task}` : `-${k.task}:${k.alasan}`));
  const e = (id: unknown, jenis: unknown, o: Record<string, unknown> = {}) => ({
    id,
    jenis,
    prioritas: 0,
    urutan: 0,
    ...o,
  });

  it("id wajib T-n (pekerja/reviewer) atau P-n (perencana); tak sah → penanda #indeks", () => {
    const antrean = [
      e(undefined, "pekerja"),
      e("P-1", "pekerja"),
      e("T-1", "perencana"),
      e("../x", "reviewer"),
      e("T-01", "pekerja"),
      e("T-1234567890", "pekerja"),
      e("T-2", "pekerja"),
      e("P-3", "perencana"),
    ];
    expect(ringkas(dasar({ antrean }))).toEqual([
      "+P-3",
      "+T-2",
      "-#0:MASUKAN_TIDAK_VALID",
      "-#3:MASUKAN_TIDAK_VALID",
      "-#4:MASUKAN_TIDAK_VALID",
      "-#5:MASUKAN_TIDAK_VALID",
      "-P-1:MASUKAN_TIDAK_VALID",
      "-T-1:MASUKAN_TIDAK_VALID",
    ]);
    expect(JSON.stringify(putuskan(dasar({ antrean })))).not.toContain("undefined");
  });

  it("masukan null/getter melempar → tunda, tak pernah melempar", () => {
    const meledak = (kunci: string) =>
      Object.defineProperty(dasar({ antrean: [e("T-1", "pekerja")] }), kunci, {
        get() {
          throw new Error("x");
        },
      });
    for (const k of ["jeda", "sumberDaya", "anomaliSlot", "harian", "slotKosong", "maksMulai"]) {
      expect(ringkas(meledak(k))).toEqual(["-T-1:STATUS_TIDAK_VALID"]);
    }
    expect(putuskan(meledak("antrean"))).toEqual([]);
    expect(putuskan(null as never)).toEqual([]);
    expect(putuskan(undefined as never)).toEqual([]);
    const entriMeledak = Object.defineProperty({ ...e("T-2", "pekerja") }, "prioritas", {
      get() {
        throw new Error("x");
      },
    });
    expect(ringkas(dasar({ antrean: [entriMeledak, null, e("T-3", "pekerja")] }))).toEqual([
      "+T-3",
      "-#1:MASUKAN_TIDAK_VALID",
      "-T-2:MASUKAN_TIDAK_VALID",
    ]);
  });

  it("field entri dibaca sekali (getter berubah-ubah tak bisa lolos validasi lalu berganti)", () => {
    let n = 0;
    const licik = {
      get id() {
        return n++ === 0 ? "T-1" : "T-999";
      },
      jenis: "pekerja",
      prioritas: 0,
      urutan: 0,
    };
    expect(ringkas(dasar({ antrean: [licik] }))).toEqual(["+T-1"]);
    expect(n).toBe(1);
  });

  it("gerbang sumber daya melempar → STATUS_TIDAK_VALID", () => {
    const g = {
      get boleh() {
        throw new Error("x");
      },
    };
    expect(ringkas(dasar({ sumberDaya: g, antrean: [e("T-1", "pekerja")] }))).toEqual([
      "-T-1:STATUS_TIDAK_VALID",
    ]);
  });

  it("maks mulai per siklus (bawaan 1); sisanya BATAS_SIKLUS", () => {
    const antrean = [e("T-1", "pekerja"), e("T-2", "pekerja"), e("T-3", "reviewer")];
    expect(ringkas(dasar({ antrean, maksMulai: undefined }))).toEqual([
      "+T-3",
      "-T-1:BATAS_SIKLUS",
      "-T-2:BATAS_SIKLUS",
    ]);
    expect(ringkas(dasar({ antrean, maksMulai: 2 }))).toEqual([
      "+T-3",
      "+T-1",
      "-T-2:BATAS_SIKLUS",
    ]);
    expect(ringkas(dasar({ antrean, maksMulai: 0 }))).toEqual([
      "-T-3:BATAS_SIKLUS",
      "-T-1:BATAS_SIKLUS",
      "-T-2:BATAS_SIKLUS",
    ]);
  });

  it("task yang sedang berjalan dikeluarkan (SEDANG_BERJALAN), tak memakan slot", () => {
    const antrean = [e("T-1", "pekerja"), e("T-2", "pekerja"), e("T-3", "pekerja")];
    expect(
      ringkas(
        dasar({
          antrean,
          berjalan: ["T-1"],
          slotKosong: { pekerja: 1, reviewer: 1, perencana: 1 },
        }),
      ),
    ).toEqual(["-T-1:SEDANG_BERJALAN", "+T-2", "-T-3:SLOT_PENUH"]);
  });

  it("aging: prioritas rendah yang menunggu lama akhirnya didahulukan", () => {
    const jam = 10 * AGING_MS;
    const antrean = [
      e("T-1", "pekerja", { prioritas: 0, urutan: 2, masukMs: jam }),
      e("T-2", "pekerja", { prioritas: 3, urutan: 1, masukMs: jam - 4 * AGING_MS }),
    ];
    const m = (sekarangMs?: number) =>
      dasar({ antrean, sekarangMs, slotKosong: { pekerja: 1, reviewer: 1, perencana: 1 } });
    expect(ringkas(m())).toEqual(["+T-1", "-T-2:SLOT_PENUH"]); // tanpa jam: tanpa aging
    expect(ringkas(m(jam))).toEqual(["+T-2", "-T-1:SLOT_PENUH"]); // 3 - 4 < 0
    // masukMs di masa depan (jam mundur) tak memberi keuntungan.
    const masaDepan = [e("T-2", "pekerja", { prioritas: 1, masukMs: jam + AGING_MS * 100 })];
    expect(
      putuskan(
        dasar({
          antrean: [...antrean.slice(0, 1), ...masaDepan],
          sekarangMs: jam,
          slotKosong: { pekerja: 1, reviewer: 1, perencana: 1 },
        }),
      )[0],
    ).toMatchObject({ task: "T-1", aksi: "mulai" });
    expect(ringkas(dasar({ antrean: [e("T-1", "pekerja", { masukMs: 1.5 })] }))).toEqual([
      "-T-1:MASUKAN_TIDAK_VALID",
    ]);
  });
});

describe("rekonstruksi slot: getter melempar", () => {
  it("elemen/indeks larik melempar → UNIT_TAK_TERBACA", async () => {
    const unit: unknown[] = ["seneschal-sesi-p1@a.service"];
    Object.defineProperty(unit, 1, {
      get() {
        throw new Error("x");
      },
      enumerable: true,
    });
    await expect(
      rekonstruksiSlot({ daftarUnitAktif: async () => unit as never }),
    ).rejects.toMatchObject({ kode: "UNIT_TAK_TERBACA" });
    const proxy = new Proxy(["seneschal-sesi-p1@a.service"], {
      get(t, k) {
        if (k === "length") throw new Error("x");
        return Reflect.get(t, k);
      },
    });
    await expect(
      rekonstruksiSlot({ daftarUnitAktif: async () => proxy as never }),
    ).rejects.toMatchObject({ kode: "UNIT_TAK_TERBACA" });
  });
});

describe("keputusan penjadwal: susulan review #73", () => {
  const dasar = (o: Record<string, unknown> = {}) =>
    ({
      jeda: { terjeda: false },
      slotKosong: { pekerja: 2, reviewer: 1, perencana: 1 },
      anomaliSlot: false,
      sumberDaya: { boleh: true },
      harian: { boleh: true, sisa: 10 },
      antrean: [{ id: "T-1", jenis: "pekerja", prioritas: 0, urutan: 0 }],
      maksMulai: 64,
      ...o,
    }) as unknown as MasukanPenjadwal;
  const ringkas = (m: MasukanPenjadwal) =>
    putuskan(m).map((k) => (k.aksi === "mulai" ? `+${k.task}` : `-${k.task}:${k.alasan}`));

  it("S1: berjalan disalin sekali — Proxy yang memberi isi berbeda untuk indeks dan iterator tak bisa meloloskan T-1", () => {
    const asli = ["T-1"];
    const licik = new Proxy(asli, {
      get(t, k, r) {
        if (k === Symbol.iterator) {
          let n = 0;
          return function* () {
            n++;
            yield n === 1 ? "T-1" : "T-999";
          };
        }
        return Reflect.get(t, k, r);
      },
    });
    expect(ringkas(dasar({ berjalan: licik }))).toEqual(["-T-1:SEDANG_BERJALAN"]);
    // Larik berlubang = rusak.
    const lubang: unknown[] = [];
    lubang[2] = "T-1";
    expect(ringkas(dasar({ berjalan: lubang }))).toEqual(["-T-1:STATUS_TIDAK_VALID"]);
    // #91 S4: indeks memberi "T-1", iterator memberi 42. Validasi lewat indeks + pakai lewat iterator
    // (atau sebaliknya) akan lolos/berbeda; salinan tunggal lewat iterator → 42 bukan string → rusak.
    const ganda = new Proxy(["T-1"], {
      get(t, k, r) {
        if (k === Symbol.iterator)
          return function* () {
            yield 42;
          };
        return Reflect.get(t, k, r);
      },
    });
    expect(ringkas(dasar({ berjalan: ganda }))).toEqual(["-T-1:STATUS_TIDAK_VALID"]);
  });

  it("#91 S1: berjalan berlubang raksasa disalin paling banyak MAKS_ANTREAN + 1 (tak OOM)", () => {
    const raksasa = new Array(2 ** 32 - 1);
    const t0 = performance.now();
    expect(ringkas(dasar({ berjalan: raksasa }))).toEqual(["-T-1:STATUS_TIDAK_VALID"]);
    expect(performance.now() - t0).toBeLessThan(2000);
    let dibaca = 0;
    const hitung = new Proxy(
      Array.from({ length: MAKS_ANTREAN + 50 }, (_, i) => `T-${i + 2}`),
      {
        get(t, k, r) {
          if (typeof k === "string" && /^[0-9]+$/.test(k)) dibaca++;
          return Reflect.get(t, k, r);
        },
      },
    );
    expect(ringkas(dasar({ berjalan: hitung }))).toEqual(["-T-1:STATUS_TIDAK_VALID"]);
    expect(dibaca).toBe(MAKS_ANTREAN + 1);
    // Tepat MAKS_ANTREAN masih sah.
    const pas = Array.from({ length: MAKS_ANTREAN }, (_, i) => `T-${i + 2}`);
    expect(ringkas(dasar({ berjalan: pas }))).toEqual(["+T-1"]);
  });

  it("S2: maksMulai dibaca sekali", () => {
    let n = 0;
    const m = dasar();
    Object.defineProperty(m, "maksMulai", {
      get() {
        n++;
        return n === 1 ? 1 : 1e9;
      },
    });
    expect(ringkas(m)).toEqual(["+T-1"]);
    expect(n).toBe(1);
  });

  it("C1: antrean penuh lubang/null cepat (tanpa throw per entri); di atas MAKS_ANTREAN tak dibaca", () => {
    const besar = new Array(1 << 16);
    besar[5] = { id: "T-1", jenis: "pekerja", prioritas: 0, urutan: 0 };
    const t0 = performance.now();
    const k = putuskan(dasar({ antrean: besar }));
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(k.filter((x) => x.aksi === "mulai")).toEqual([
      { aksi: "mulai", task: "T-1", jenis: "pekerja" },
    ]);
    // #91 S2: 2^16 > MAKS_ANTREAN → MAKS_ANTREAN keputusan + satu keputusan gabungan.
    expect(k).toHaveLength(MAKS_ANTREAN + 1);
    let dibaca = 0;
    const jebakan = Array.from({ length: MAKS_ANTREAN + 2 }, (_, i) =>
      i < MAKS_ANTREAN
        ? null
        : Object.defineProperty({}, "id", {
            get() {
              dibaca++;
              return "T-1";
            },
          }),
    );
    const h = putuskan(dasar({ antrean: jebakan }));
    expect(dibaca).toBe(0);
    // #91 S2: entri sesudah MAKS_ANTREAN diwakili SATU keputusan berlabel tetap.
    expect(h).toHaveLength(MAKS_ANTREAN + 1);
    expect(h.at(-1)).toEqual({
      aksi: "tunda",
      task: LABEL_ANTREAN_LEBIH,
      alasan: "MASUKAN_TIDAK_VALID",
    });
  });

  it("#91 S2: antrean berlubang raksasa → biaya O(MAKS_ANTREAN), entri sah di depan tetap dinilai", () => {
    const raksasa = new Array(2 ** 32 - 1);
    raksasa[0] = { id: "T-1", jenis: "pekerja", prioritas: 0, urutan: 0 };
    raksasa[2 ** 31] = { id: "T-2", jenis: "pekerja", prioritas: 0, urutan: 0 };
    const t0 = performance.now();
    const k = putuskan(dasar({ antrean: raksasa }));
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(k).toHaveLength(MAKS_ANTREAN + 1);
    expect(k[0]).toEqual({ aksi: "mulai", task: "T-1", jenis: "pekerja" });
    expect(k.some((x) => x.task === "T-2")).toBe(false);
    expect(k.at(-1)?.task).toBe(LABEL_ANTREAN_LEBIH);
    // Tepat MAKS_ANTREAN: tanpa keputusan gabungan.
    expect(putuskan(dasar({ antrean: new Array(MAKS_ANTREAN) }))).toHaveLength(MAKS_ANTREAN);
  });

  it.each([
    ["prioritas pecahan", { prioritas: 0.5, urutan: 0 }],
    ["prioritas negatif", { prioritas: -1, urutan: 0 }],
    ["prioritas di atas batas", { prioritas: MAKS_PRIORITAS + 1, urutan: 0 }],
    ["urutan pecahan", { prioritas: 0, urutan: 1.5 }],
    ["urutan negatif", { prioritas: 0, urutan: -3 }],
  ])("C2: %s → MASUKAN_TIDAK_VALID", (_n, o) => {
    expect(ringkas(dasar({ antrean: [{ id: "T-1", jenis: "pekerja", ...o }] }))).toEqual([
      "-T-1:MASUKAN_TIDAK_VALID",
    ]);
  });
});

describe("putuskan: gerbang kuota mingguan (KUOTA_AMBANG / KUOTA_TAK_TERBACA)", () => {
  const t = (id: string, jenis: JenisSlot): TaskSiap => ({ id, jenis, prioritas: 0, urutan: 1 });
  const dasar = (o: Partial<MasukanPenjadwal> = {}): MasukanPenjadwal => ({
    jeda: { terjeda: false },
    slotKosong: { pekerja: 2, reviewer: 1, perencana: 1 },
    anomaliSlot: false,
    sumberDaya: { boleh: true },
    harian: { boleh: true, sisa: 10 },
    antrean: [t("T-1", "pekerja"), t("T-2", "reviewer"), t("P-3", "perencana")],
    maksMulai: 64,
    ...o,
  });
  const ringkas = (m: MasukanPenjadwal) =>
    putuskan(m).map((k) => (k.aksi === "mulai" ? `+${k.task}` : `-${k.task}:${k.alasan}`));

  it("tanpa `kuota` atau boleh:true → tak ada perubahan perilaku", () => {
    expect(ringkas(dasar({ maksMulai: 3 }))).toEqual(["+T-2", "+P-3", "+T-1"]);
    expect(ringkas(dasar({ maksMulai: 3, kuota: { boleh: true } }))).toEqual([
      "+T-2",
      "+P-3",
      "+T-1",
    ]);
  });

  it.each(["KUOTA_AMBANG", "KUOTA_TAK_TERBACA"] as const)(
    "%s menunda SEMUA jenis sesi baru (pekerja, reviewer, perencana)",
    (alasan) => {
      expect(ringkas(dasar({ kuota: { boleh: false, alasan } }))).toEqual([
        `-T-2:${alasan}`,
        `-P-3:${alasan}`,
        `-T-1:${alasan}`,
      ]);
    },
  );

  it("jeda manual lebih dulu (DIJEDA); kuota lebih dulu dari gerbang sumber daya dan batas harian", () => {
    const tahan = { boleh: false, alasan: "KUOTA_AMBANG" } as const;
    expect(ringkas(dasar({ jeda: { terjeda: true, sebab: "DIJEDA" }, kuota: tahan }))[0]).toBe(
      "-T-2:DIJEDA",
    );
    expect(
      ringkas(dasar({ kuota: tahan, sumberDaya: { boleh: false, alasan: ["DISK_PENUH"] } }))[0],
    ).toBe("-T-2:KUOTA_AMBANG");
    expect(
      ringkas(dasar({ kuota: tahan, harian: { boleh: false, alasan: "BATAS_HARIAN_HABIS" } }))[0],
    ).toBe("-T-2:KUOTA_AMBANG");
  });

  it("bentuk `kuota` rusak (boleh bukan true, alasan tak dikenal) → STATUS_TIDAK_VALID (gagal-tertutup)", () => {
    for (const kuota of [
      { boleh: false, alasan: "APA_SAJA" },
      { boleh: false },
      { boleh: "ya" },
      {},
      null,
    ])
      expect(ringkas(dasar({ kuota: kuota as never }))[0], JSON.stringify(kuota)).toBe(
        "-T-2:STATUS_TIDAK_VALID",
      );
  });

  it("kuota yang menahan tidak mengurangi sisa harian (fungsi murni: tak ada `mulai` untuk dicatat)", () => {
    const m = dasar({
      kuota: { boleh: false, alasan: "KUOTA_TAK_TERBACA" },
      harian: { boleh: true, sisa: 1 },
    });
    expect(putuskan(m).every((k) => k.aksi === "tunda")).toBe(true);
  });
});

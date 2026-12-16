import { describe, expect, it, vi } from "vitest";
import {
  BARIS_HENTI_PLAFON_MAKS,
  type BacaanKuota,
  GalatKuota,
  GerbangKuota,
  JEDA_PROBE_MIN_MS,
  jawabanSah,
  type OpsiGerbangKuota,
  PenghitungProbe,
  StatusDaemon,
  UMUR_MAKS_MS,
  UMUR_MULAI_MS,
  UMUR_SEGAR_MS,
} from "../src/index.js";
import { dirSementara, pasangBersih } from "./penjadwal-bantu.js";

pasangBersih();

const T0 = Date.UTC(2026, 11, 12, 3, 0, 0);
const RESET_S = T0 / 1000 + 3 * 86_400;
const MENIT = 60_000;
/** Umur bacaan yang tak lagi segar untuk memulai sesi (> `UMUR_MULAI_MS`, 5 menit). */
const BASI_MS = UMUR_MULAI_MS + 1000;

/** Dunia tiruan: jam, berkas bacaan (nilai/galat), probe, sesi berjalan, audit DB sungguhan (SQLite memori). */
function dunia(
  o: {
    plafon?: number;
    probeMaks?: number;
    berjalan?: number;
    /** Tafsiran ambang-dinaikkan (bawaan MATI, seperti root `SENESCHAL_LEPAS_BILA_AMBANG_DINAIKKAN=0`). */
    lepas?: boolean;
    slotBebas?: () => Promise<boolean>;
  } = {},
) {
  let t = T0;
  let bacaan: BacaanKuota | GalatKuota | null = null;
  const baca = { n: 0 };
  const probe = { n: 0, efek: undefined as undefined | (() => void) };
  const henti = { n: 0 };
  let berjalan = o.berjalan ?? 0;
  const catatan: Record<string, unknown>[] = [];
  const jam = () => t;
  const status = StatusDaemon.memori(jam);
  const anggaran = new PenghitungProbe(dirSementara(), o.probeMaks ?? 24, () => new Date(t));
  const buat = (ex: Partial<OpsiGerbangKuota> = {}) =>
    new GerbangKuota({
      baca: () => {
        baca.n++;
        if (bacaan === null) throw new GalatKuota("akses", "tak ada");
        if (bacaan instanceof GalatKuota) throw bacaan;
        return bacaan;
      },
      jam,
      plafon: o.plafon ?? 80,
      status,
      anggaran,
      probe: async () => {
        probe.n++;
        probe.efek?.();
      },
      jumlahBerjalan: async () => berjalan,
      hentikanSemua: async () => {
        henti.n++;
        const n = berjalan;
        berjalan = 0;
        return { dihentikan: n, gagal: 0 };
      },
      catat: (k) => void catatan.push(k),
      lepasBilaAmbangDinaikkan: o.lepas,
      ...(o.slotBebas && { slotProbeBebas: o.slotBebas }),
      ...ex,
    });
  const g = buat();
  /** Bacaan egress pada waktu `t - umurMs`. */
  const tulis = (persen: number, umurMs = 0, resetsAt = RESET_S): BacaanKuota =>
    (bacaan = { utilisasi: persen / 100, resetsAt, status: "allowed", dibaca: t - umurMs });
  return {
    g,
    /** Gerbang BARU di atas DB/anggaran/berkas yang sama = restart daemon (keadaan hanya dari DB). */
    buat,
    status,
    anggaran,
    baca,
    probe,
    henti,
    catatan,
    tulis,
    rusak: (jenis: "bentuk" | "akses" = "bentuk") => {
      bacaan = new GalatKuota(jenis, "x");
    },
    hilang: () => {
      bacaan = null;
    },
    maju: (ms: number) => {
      t += ms;
    },
    sekarang: () => t,
    setBerjalan: (n: number) => {
      berjalan = n;
    },
    audit: () => status.daftarAuditKuota(100).reverse(),
    kejadian: () =>
      status
        .daftarAuditKuota(100)
        .reverse()
        .map((a) => a.kejadian),
  };
}

describe("GerbangKuota: tak terbaca (3 gagal beruntun, > 5 menit, bentuk rusak) dan cache 60 dtk", () => {
  it("belum pernah ada bacaan → tak_terbaca; sesi baru ditahan KUOTA_TAK_TERBACA", async () => {
    const d = dunia();
    d.hilang();
    await d.g.pantau();
    expect(d.g.ringkasan()).toMatchObject({
      terbaca: false,
      status: "tak_terbaca",
      utilisasiPersen: null,
    });
    d.probe.efek = undefined; // probe tak menghasilkan bacaan baru
    expect(await d.g.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_TAK_TERBACA" });
  });

  it("cache 60 dtk: pantau berulang dalam 60 dtk membaca berkas sekali; sesudahnya membaca lagi", async () => {
    const d = dunia();
    d.tulis(10);
    await d.g.pantau();
    d.maju(30_000);
    await d.g.pantau();
    d.g.ringkasan();
    expect(d.baca.n).toBe(1);
    d.maju(UMUR_SEGAR_MS);
    await d.g.pantau();
    expect(d.baca.n).toBe(2);
  });

  it("3 percobaan beruntun gagal (akses) → tak_terbaca walau bacaan baik terakhir baru 3 menit; 1-2 gagal belum", async () => {
    const d = dunia();
    d.tulis(10);
    await d.g.pantau();
    d.rusak("akses");
    for (let i = 1; i <= 2; i++) {
      d.maju(UMUR_SEGAR_MS);
      await d.g.pantau();
      expect(d.g.ringkasan().status, `gagal ${i}`).toBe("normal");
    }
    d.maju(UMUR_SEGAR_MS);
    await d.g.pantau();
    expect(d.g.ringkasan()).toMatchObject({ terbaca: false, status: "tak_terbaca" });
    expect(d.kejadian()).toContain("tak_terbaca_masuk");
    expect(d.audit().find((a) => a.kejadian === "tak_terbaca_masuk")?.sebab).toBe("gagal_beruntun");
  });

  it("bacaan sah yang LEBIH BARU memulihkan; audit tak_terbaca_keluar", async () => {
    const d = dunia();
    d.tulis(10);
    await d.g.pantau();
    d.rusak("akses");
    for (let i = 0; i < 3; i++) {
      d.maju(UMUR_SEGAR_MS);
      await d.g.pantau();
    }
    expect(d.g.ringkasan().status).toBe("tak_terbaca");
    d.maju(UMUR_SEGAR_MS);
    d.tulis(12);
    await d.g.pantau();
    expect(d.g.ringkasan()).toMatchObject({ terbaca: true, status: "normal", utilisasiPersen: 12 });
    expect(d.kejadian().slice(-1)).toEqual(["tak_terbaca_keluar"]);
  });

  it("bacaan terakhir yang baik > 5 menit → tak_terbaca (tanpa galat baca); tepat 5 menit masih terbaca", async () => {
    const d = dunia();
    d.tulis(10);
    await d.g.pantau();
    d.maju(UMUR_MAKS_MS);
    expect(d.g.ringkasan().status).toBe("normal");
    d.maju(1);
    expect(d.g.ringkasan()).toMatchObject({ terbaca: false, status: "tak_terbaca" });
    await d.g.pantau();
    expect(d.audit().find((a) => a.kejadian === "tak_terbaca_masuk")?.sebab).toBe("basi");
  });

  it("isi/bentuk rusak → tak_terbaca SEGERA (tanpa menunggu 3 kali), walau bacaan baik terakhir baru", async () => {
    const d = dunia();
    d.tulis(10);
    await d.g.pantau();
    d.rusak("bentuk");
    d.maju(UMUR_SEGAR_MS);
    await d.g.pantau();
    expect(d.g.ringkasan()).toMatchObject({ terbaca: false, status: "tak_terbaca" });
    expect(d.audit().find((a) => a.kejadian === "tak_terbaca_masuk")?.sebab).toBe("bentuk");
  });

  it("berkas sah yang sama (tak lebih baru) tak menghapus hitungan gagal", async () => {
    const d = dunia();
    d.tulis(10);
    await d.g.pantau();
    const lama = d.tulis(10);
    d.rusak("akses");
    d.maju(UMUR_SEGAR_MS);
    await d.g.pantau();
    d.maju(UMUR_SEGAR_MS);
    await d.g.pantau();
    d.tulis(10, 3 * MENIT); // bacaan lama (dibaca = lama.dibaca - ...): bukan lebih baru
    void lama;
    d.maju(UMUR_SEGAR_MS);
    await d.g.pantau(); // valid tetapi tidak lebih baru: tidak mereset
    d.rusak("akses");
    d.maju(UMUR_SEGAR_MS);
    await d.g.pantau();
    expect(d.g.ringkasan().status).toBe("tak_terbaca");
  });
});

describe("GerbangKuota.gerbangMulai: bacaan ≤ 5 menit atau SATU probe; probe tanpa bacaan lebih baru = gagal", () => {
  it("bacaan segar di bawah ambang → boleh, tanpa probe", async () => {
    const d = dunia();
    d.tulis(20, 10_000);
    expect(await d.g.gerbangMulai()).toEqual({ boleh: true });
    expect(d.probe.n).toBe(0);
  });

  it("bacaan > 5 menit (tak segar) → baca ulang berkas dahulu; bila berkas sudah lebih baru tak ada probe", async () => {
    const d = dunia();
    d.tulis(20, BASI_MS);
    await d.g.pantau();
    d.tulis(21, 5_000); // egress menulis bacaan baru sejak cache
    expect(await d.g.gerbangMulai()).toEqual({ boleh: true });
    expect(d.probe.n).toBe(0);
  });

  it("bacaan > 5 menit dan berkas tak berubah → tepat SATU probe; probe memunculkan bacaan baru → boleh", async () => {
    const d = dunia();
    d.tulis(20, BASI_MS);
    d.probe.efek = () => void d.tulis(22, 1000);
    expect(await d.g.gerbangMulai()).toEqual({ boleh: true });
    expect(d.probe.n).toBe(1);
    expect(d.anggaran.sisa()).toBe(23);
  });

  it("probe tanpa bacaan lebih baru = percobaan gagal; 3 kali beruntun → tak_terbaca dan sesi ditahan", async () => {
    const d = dunia();
    d.tulis(20, BASI_MS);
    for (let i = 1; i <= 3; i++) {
      d.maju(JEDA_PROBE_MIN_MS); // melewati jarak minimum (di atas backoff 1, 2 menit)
      expect(await d.g.gerbangMulai(), `percobaan ${i}`).toEqual({
        boleh: false,
        sebab: "KUOTA_TAK_TERBACA",
      });
    }
    expect(d.probe.n).toBe(3);
    expect(d.g.ringkasan().status).toBe("tak_terbaca");
    // Pulih hanya dengan bacaan segar yang sah.
    d.maju(UMUR_SEGAR_MS);
    d.tulis(20, 1000);
    expect(await d.g.gerbangMulai()).toEqual({ boleh: true });
  });

  it("galat tulis anggaran probe (kunci/IO) tak membuat probe jalan: dilempar ke pemanggil (siklus menahan)", async () => {
    const d = dunia();
    d.tulis(20, BASI_MS);
    const g = new GerbangKuota({
      baca: () => {
        throw new GalatKuota("akses", "x");
      },
      jam: d.sekarang,
      plafon: 80,
      status: d.status,
      anggaran: {
        maks: 24,
        sisa: () => 24,
        catatProbe: () => {
          throw new Error("disk penuh");
        },
      },
      probe: async () => void d.probe.n++,
      jumlahBerjalan: async () => 0,
      hentikanSemua: async () => ({ dihentikan: 0, gagal: 0 }),
    });
    await expect(g.gerbangMulai()).rejects.toThrow("disk penuh");
    expect(d.probe.n).toBe(0);
  });
});

describe("GerbangKuota: anggaran probe (24/hari, terpisah dari SESI_PER_HARI)", () => {
  it("24 probe jalan, ke-25 TIDAK jalan; bacaan menua → tak_terbaca sesudah 5 menit; sesi ditahan", async () => {
    const d = dunia({ probeMaks: 24 });
    d.tulis(10, 1000);
    let hasil: unknown;
    for (let i = 0; i < 24; i++) {
      d.maju(JEDA_PROBE_MIN_MS);
      d.probe.efek = () => void d.tulis(10, 1000); // tiap probe menghasilkan bacaan baru
      hasil = await d.g.gerbangMulai();
      expect(hasil, `probe ${i + 1}`).toEqual({ boleh: true });
    }
    expect(d.probe.n).toBe(24);
    expect(d.anggaran.sisa()).toBe(0);
    d.maju(JEDA_PROBE_MIN_MS);
    expect(await d.g.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_TAK_TERBACA" });
    expect(d.probe.n).toBe(24); // ke-25 tidak dijalankan
    expect(d.catatan).toContainEqual({ kejadian: "kuota_probe_ditolak", sebab: "anggaran_habis" });
    // Tanpa probe, bacaan menua melewati 5 menit → tak terbaca (fail-closed).
    d.maju(UMUR_MAKS_MS + 1);
    expect(d.g.ringkasan()).toMatchObject({
      terbaca: false,
      status: "tak_terbaca",
      probeSisaHariIni: 0,
    });
  });

  it("anggaran 0 → tak pernah probe", async () => {
    const d = dunia({ probeMaks: 0 });
    d.tulis(10, BASI_MS);
    expect(await d.g.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_TAK_TERBACA" });
    expect(d.probe.n).toBe(0);
  });

  it("probe hanya SATU pada satu waktu (panggilan serentak tak melipatgandakan probe)", async () => {
    const d = dunia();
    d.tulis(10, BASI_MS);
    let selesai: () => void = () => {};
    const tunggu = new Promise<void>((r) => (selesai = r));
    let jalan = 0;
    let puncak = 0;
    const g = new GerbangKuota({
      baca: () => {
        throw new GalatKuota("akses", "x");
      },
      jam: d.sekarang,
      plafon: 80,
      status: d.status,
      anggaran: d.anggaran,
      probe: async () => {
        jalan++;
        puncak = Math.max(puncak, jalan);
        await tunggu;
        jalan--;
      },
      jumlahBerjalan: async () => 0,
      hentikanSemua: async () => ({ dihentikan: 0, gagal: 0 }),
    });
    const a = g.gerbangMulai();
    const b = g.gerbangMulai();
    await new Promise((r) => setTimeout(r, 20));
    selesai();
    await Promise.all([a, b]);
    expect(puncak).toBe(1);
  });
});

describe("GerbangKuota: jeda ambang (AMBANG): sesi baru ditahan, tak ada probe sebelum resetsAt, lepas hanya sesudah reset", () => {
  it("utilisasi ≥ ambang efektif (60) → AMBANG ditahan; audit masuk_ambang; sesi berjalan TIDAK dihentikan", async () => {
    const d = dunia({ berjalan: 2 });
    d.tulis(65, 1000);
    expect(await d.g.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_AMBANG" });
    expect(d.g.ringkasan()).toMatchObject({
      status: "ambang",
      terbaca: true,
      ambang: 60,
      utilisasiPersen: 65,
    });
    expect(d.henti.n).toBe(0);
    expect(d.audit()[0]).toMatchObject({ kejadian: "masuk_ambang", utilisasi: 65, baru: 60 });
    expect(d.catatan).toContainEqual(expect.objectContaining({ kejadian: "kuota_masuk_ambang" }));
    // ambang tepat (60,0) juga menahan (≥), 59.9 tidak
    const e = dunia();
    e.tulis(59.9, 1000);
    expect(await e.g.gerbangMulai()).toEqual({ boleh: true });
    const f = dunia();
    f.tulis(60, 1000);
    expect(await f.g.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_AMBANG" });
  });

  it("tak ada probe sebelum resetsAt walau bacaan menua (> 5 menit); status tetap ambang, bukan tak_terbaca", async () => {
    const d = dunia();
    d.tulis(70, 1000);
    await d.g.gerbangMulai();
    for (let i = 0; i < 5; i++) {
      d.maju(30 * MENIT);
      expect(await d.g.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_AMBANG" });
    }
    expect(d.probe.n).toBe(0);
    expect(d.anggaran.sisa()).toBe(24);
    expect(d.g.ringkasan().status).toBe("ambang");
    expect(d.kejadian()).not.toContain("tak_terbaca_masuk");
  });

  it("sesudah resetsAt probe berjalan lagi; bacaan SESUDAH reset di bawah ambang melepas (audit keluar_ambang, sebab reset)", async () => {
    const d = dunia();
    d.tulis(70, 1000);
    await d.g.gerbangMulai();
    d.maju(RESET_S * 1000 - d.sekarang() + 5000); // 5 dtk sesudah resetsAt
    d.probe.efek = () => void d.tulis(3, 100, RESET_S + 7 * 86_400);
    expect(await d.g.gerbangMulai()).toEqual({ boleh: true });
    expect(d.probe.n).toBe(1);
    expect(d.audit().at(-1)).toMatchObject({
      kejadian: "keluar_ambang",
      sebab: "reset",
      utilisasi: 3,
    });
    expect(d.g.ringkasan().status).toBe("normal");
  });

  it("bacaan dengan `dibaca` SEBELUM resetsAt tak pernah melepas, walau jam sudah lewat reset dan nilainya rendah", async () => {
    const d = dunia();
    d.tulis(70, 1000);
    await d.g.gerbangMulai();
    // bacaan lebih baru tetapi masih sebelum reset: 10% (mustahil secara fisik; tetap tak boleh melepas)
    d.maju(MENIT);
    d.tulis(10, 100);
    await d.g.pantau();
    expect(d.g.ringkasan().status).toBe("ambang");
  });

  it("jam sudah reset+5 dtk tetapi bacaan rendah segar ber-`dibaca` reset−30 dtk → TETAP ambang (yang dihitung `dibaca`, bukan jam)", async () => {
    const d = dunia();
    d.tulis(70, 1000);
    await d.g.gerbangMulai();
    d.maju(RESET_S * 1000 + 5000 - d.sekarang());
    d.tulis(10, 35_000); // dibaca = reset − 30 dtk, umur 35 dtk (segar)
    await d.g.pantau(true);
    expect(d.g.ringkasan().status).toBe("ambang");
    expect(d.status.jedaAmbangKuota()).not.toBeNull();
    expect(d.kejadian()).not.toContain("keluar_ambang");
    // kontrol: bacaan ber-`dibaca` sesudah reset yang rendah melepas
    d.maju(10_000);
    d.tulis(10, 1000);
    await d.g.pantau(true);
    expect(d.kejadian()).toContain("keluar_ambang");
  });

  it("sesudah reset bacaan masih ≥ ambang → tetap ditahan dan resetsAt jendela baru dicatat (tak probe sampai jendela itu berakhir)", async () => {
    const d = dunia();
    d.tulis(70, 1000);
    await d.g.gerbangMulai();
    d.maju(RESET_S * 1000 - d.sekarang() + 5000);
    const reset2 = RESET_S + 7 * 86_400;
    d.probe.efek = () => void d.tulis(65, 100, reset2);
    expect(await d.g.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_AMBANG" });
    expect(d.probe.n).toBe(1);
    d.maju(3 * 86_400_000); // jauh sebelum reset2
    expect(await d.g.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_AMBANG" });
    expect(d.probe.n).toBe(1);
  });

  it("jeda ambang tak menyentuh jeda manual dan tak memakai jatah: hanya hasil gerbang (tak ada akses harian/jeda di API)", async () => {
    // GerbangKuota tak menerima KendaliJeda/PenghitungHarian sama sekali (batas desain): bukti tipe di OpsiGerbangKuota.
    const d = dunia();
    d.tulis(70, 1000);
    expect(Object.keys(await d.g.gerbangMulai()).sort()).toEqual(["boleh", "sebab"]);
  });
});

describe("GerbangKuota: plafon (≥ plafon → henti paksa semua sesi berjalan + audit)", () => {
  it("utilisasi ≥ plafon (80) dengan 3 sesi → hentikanSemua sekali, audit henti_plafon dengan jumlah; juga masuk AMBANG", async () => {
    const d = dunia({ berjalan: 3 });
    d.tulis(80, 1000);
    await d.g.pantau();
    expect(d.henti.n).toBe(1);
    expect(d.audit().find((a) => a.kejadian === "henti_plafon")).toMatchObject({
      jumlah: 3,
      utilisasi: 80,
      baru: 80,
    });
    expect(d.catatan).toContainEqual(
      expect.objectContaining({ kejadian: "kuota_henti_plafon", jumlah: 3 }),
    );
    expect(d.g.ringkasan().status).toBe("ambang");
    // siklus berikut: tak ada sesi lagi → tak diulang
    d.maju(UMUR_SEGAR_MS);
    d.tulis(81, 100);
    await d.g.pantau();
    expect(d.henti.n).toBe(1);
  });

  it("79.9% → tidak (hanya AMBANG); 0 sesi berjalan → tak ada henti paksa dan tak ada audit henti", async () => {
    const d = dunia({ berjalan: 2 });
    d.tulis(79.9, 1000);
    await d.g.pantau();
    expect(d.henti.n).toBe(0);
    const e = dunia({ berjalan: 0 });
    e.tulis(95, 1000);
    await e.g.pantau();
    expect(e.henti.n).toBe(0);
    expect(e.kejadian()).not.toContain("henti_plafon");
  });

  it("sesi baru lagi saat berjalan & di atas plafon: gagal-tertutup bila hentikanSemua melempar; dicoba lagi siklus berikut", async () => {
    const d = dunia({ berjalan: 1 });
    const g = new GerbangKuota({
      baca: () => ({ utilisasi: 0.9, resetsAt: RESET_S, status: null, dibaca: d.sekarang() }),
      jam: d.sekarang,
      plafon: 80,
      status: d.status,
      anggaran: d.anggaran,
      jumlahBerjalan: async () => 1,
      hentikanSemua: async () => {
        throw new Error("systemctl gagal");
      },
      catat: (k) => void d.catatan.push(k),
    });
    await g.pantau();
    expect(d.catatan).toContainEqual({ kejadian: "kuota_henti_plafon_gagal" });
    // hentikanSemua melempar: audit TETAP ditulis dengan kegagalan tercatat (N7)
    expect(d.status.daftarAuditKuota(10).find((a) => a.kejadian === "henti_plafon")).toMatchObject({
      sebab: "daftar_unit_gagal",
      gagal: 1,
    });
  });

  it("bacaan tak terbaca (basi) tak dipakai menghentikan sesi", async () => {
    const d = dunia({ berjalan: 2 });
    d.tulis(95, UMUR_MAKS_MS + 1000);
    await d.g.pantau();
    expect(d.henti.n).toBe(0);
  });
});

describe("GerbangKuota: ambang tersimpan, efektif, dan atur_ambang", () => {
  it("awal 60; atur 70 → tersimpan, audit ambang_diubah (lama, baru, uid peer); nilai sama tak diaudit", async () => {
    const d = dunia();
    d.tulis(10, 1000);
    expect(d.g.ringkasan()).toMatchObject({ ambang: 60, ambangTersimpan: 60, plafon: 80 });
    const r = await d.g.aturAmbang(70, 4242);
    expect(r).toMatchObject({ ambang: 70, ambangTersimpan: 70 });
    expect(d.audit()).toEqual([
      expect.objectContaining({ kejadian: "ambang_diubah", lama: 60, baru: 70, peerUid: 4242 }),
    ]);
    expect(d.catatan).toContainEqual({
      kejadian: "kuota_ambang_diubah",
      lama: 60,
      baru: 70,
      uid: 4242,
    });
    await d.g.aturAmbang(70, 4242);
    expect(d.audit()).toHaveLength(1);
  });

  it("ditolak: 0, negatif, > plafon, bukan bulat, NaN — ambang tak berubah dan tak ada audit", async () => {
    const d = dunia({ plafon: 80 });
    for (const x of [0, -5, 81, 100, 60.5, Number.NaN, Number.POSITIVE_INFINITY])
      await expect(d.g.aturAmbang(x, 1), String(x)).rejects.toMatchObject({
        kode: "STATUS_MASUKAN_TIDAK_VALID",
      });
    expect(d.status.ambangKuota()).toBe(60);
    expect(d.audit()).toEqual([]);
    // batas sah: 1 dan plafon
    await d.g.aturAmbang(80, 1);
    await d.g.aturAmbang(1, 1);
    expect(d.status.ambangKuota()).toBe(1);
  });

  it("root menurunkan plafon di bawah nilai tersimpan → efektif = min(tersimpan, plafon), status menampilkan keduanya", async () => {
    const d = dunia({ plafon: 80 });
    await d.g.aturAmbang(75, 1);
    // daemon restart dengan plafon 50 (DB sama)
    const g2 = new GerbangKuota({
      baca: () => ({ utilisasi: 0.1, resetsAt: RESET_S, status: null, dibaca: d.sekarang() }),
      jam: d.sekarang,
      plafon: 50,
      status: d.status,
      anggaran: d.anggaran,
      jumlahBerjalan: async () => 0,
      hentikanSemua: async () => ({ dihentikan: 0, gagal: 0 }),
    });
    expect(g2.ringkasan()).toMatchObject({ ambang: 50, ambangTersimpan: 75, plafon: 50 });
    await expect(g2.aturAmbang(60, 1)).rejects.toMatchObject({
      kode: "STATUS_MASUKAN_TIDAK_VALID",
    });
  });

  it("ambang DINAIKKAN di atas utilisasi segar → jeda ambang lepas seketika (audit sebab ambang_diubah) [tafsiran; satu fungsi]", async () => {
    const d = dunia({ lepas: true });
    d.tulis(65, 1000);
    await d.g.gerbangMulai();
    expect(d.g.ringkasan().status).toBe("ambang");
    const r = await d.g.aturAmbang(70, 1);
    expect(r.status).toBe("normal");
    expect(d.audit().map((a) => [a.kejadian, a.sebab])).toEqual([
      ["masuk_ambang", null],
      ["ambang_diubah", null],
      ["keluar_ambang", "ambang_diubah"],
    ]);
    expect(await d.g.gerbangMulai()).toEqual({ boleh: true });
  });

  it("dinaikkan tetapi bacaan tak segar → belum lepas (tak ada tebakan dari data basi); probe diizinkan memastikan, lalu lepas", async () => {
    const d = dunia({ lepas: true });
    d.tulis(65, 1000);
    await d.g.gerbangMulai();
    d.maju(10 * MENIT); // bacaan 10 menit (tak segar, > 5 menit)
    await d.g.aturAmbang(70, 1);
    expect(d.g.ringkasan().status).toBe("ambang"); // sebelum reset → tetap ambang
    d.probe.efek = () => void d.tulis(66, 500);
    expect(await d.g.gerbangMulai()).toEqual({ boleh: true });
    expect(d.probe.n).toBe(1);
    expect(d.audit().at(-1)).toMatchObject({ kejadian: "keluar_ambang", sebab: "ambang_diubah" });
  });

  it("dinaikkan tetapi masih di bawah utilisasi → tetap ditahan, tanpa probe sebelum reset", async () => {
    const d = dunia({ lepas: true });
    d.tulis(65, 1000);
    await d.g.gerbangMulai();
    await d.g.aturAmbang(64, 1);
    d.maju(10 * MENIT);
    expect(await d.g.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_AMBANG" });
    expect(d.probe.n).toBe(0);
  });

  it("ambang DITURUNKAN di bawah utilisasi → masuk jeda ambang segera (tanpa menunggu siklus)", async () => {
    const d = dunia();
    d.tulis(40, 1000);
    expect(await d.g.gerbangMulai()).toEqual({ boleh: true });
    const r = await d.g.aturAmbang(30, 1);
    expect(r.status).toBe("ambang");
    expect(await d.g.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_AMBANG" });
  });
});

describe("GerbangKuota.ringkasan: bentuk untuk PWA v4", () => {
  it("persen satu desimal, resetsAt ISO, umur bacaan, anggaran probe", async () => {
    const d = dunia({ probeMaks: 10 });
    d.tulis(71.34, 2500);
    await d.g.pantau();
    expect(d.g.ringkasan()).toEqual({
      terbaca: true,
      utilisasiPersen: 71.3,
      resetsAt: new Date(RESET_S * 1000).toISOString(),
      umurBacaanMs: 2500,
      ambang: 60,
      ambangTersimpan: 60,
      plafon: 80,
      status: "ambang",
      probeSisaHariIni: 10,
      probeMaksHarian: 10,
    });
  });
});

describe("GerbangKuota: jeda ambang BERTAHAN lintas restart (DB), dua nilai saklar ambang-dinaikkan", () => {
  it.each([false, true])(
    "restart saat jeda ambang (saklar=%s): tanpa probe sebelum resetsAt, sesi ditahan, tanpa audit masuk ganda",
    async (lepas) => {
      const d = dunia({ lepas });
      d.tulis(70, 1000);
      expect(await d.g.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_AMBANG" });
      expect(d.kejadian()).toEqual(["masuk_ambang"]);
      expect(d.status.jedaAmbangKuota()).toMatchObject({ resetsAtS: RESET_S, ambangMasuk: 60 });
      // restart: gerbang baru, bacaan sudah basi (> 5 menit) dan berkas tak berubah
      d.maju(30 * MENIT);
      const g2 = d.buat();
      expect(g2.ringkasan().status).toBe("ambang"); // dimuat dari DB, bukan "tak_terbaca"/"normal"
      expect(await g2.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_AMBANG" });
      expect(d.probe.n).toBe(0);
      expect(d.anggaran.sisa()).toBe(24);
      await g2.pantau();
      expect(d.kejadian()).toEqual(["masuk_ambang"]); // tak ada audit ganda
      // bacaan segar yang masih ≥ ambang sesudah restart: tetap ditahan, tetap satu audit masuk
      d.tulis(72, 100);
      expect(await g2.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_AMBANG" });
      expect(d.kejadian()).toEqual(["masuk_ambang"]);
    },
  );

  it("restart lalu reset: bacaan sesudah resetsAt < ambang melepas dan menghapus keadaan tersimpan (audit keluar_ambang sekali)", async () => {
    const d = dunia();
    d.tulis(70, 1000);
    await d.g.gerbangMulai();
    d.maju(RESET_S * 1000 - d.sekarang() + 5000);
    const g2 = d.buat();
    d.probe.efek = () => void d.tulis(3, 100, RESET_S + 7 * 86_400);
    expect(await g2.gerbangMulai()).toEqual({ boleh: true });
    expect(d.probe.n).toBe(1);
    expect(d.kejadian().filter((k) => k.endsWith("_ambang"))).toEqual([
      "masuk_ambang",
      "keluar_ambang",
    ]);
    expect(d.status.jedaAmbangKuota()).toBeNull();
    expect(d.buat().ringkasan().status).toBe("normal"); // restart berikut: tak lagi ditahan
  });

  it("saklar=0 (bawaan): ambang dinaikkan TIDAK melepas, juga sesudah restart, dan probe sebelum resetsAt tak pernah", async () => {
    const d = dunia({ lepas: false });
    d.tulis(65, 1000);
    await d.g.gerbangMulai();
    const g2 = d.buat({ lepasBilaAmbangDinaikkan: false });
    await g2.aturAmbang(80, 1);
    expect(g2.ringkasan().status).toBe("ambang");
    d.maju(10 * MENIT);
    expect(await g2.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_AMBANG" });
    expect(d.probe.n).toBe(0);
    expect(d.kejadian()).not.toContain("keluar_ambang");
  });

  it("saklar=1 tetapi ambang TAK dinaikkan: bacaan segar yang turun di bawah ambang sebelum resetsAt tak melepas jeda, tanpa probe", async () => {
    const d = dunia({ lepas: true });
    d.tulis(65, 1000);
    expect(await d.g.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_AMBANG" });
    d.maju(10 * MENIT);
    d.tulis(50, 500); // segar, di bawah ambang (60), tetapi ambang tak berubah dan belum resetsAt
    await d.g.pantau(true);
    expect(d.g.ringkasan().status).toBe("ambang");
    expect(await d.g.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_AMBANG" });
    expect(d.probe.n).toBe(0);
    expect(d.kejadian()).toEqual(["masuk_ambang"]);
    expect(d.status.jedaAmbangKuota()).not.toBeNull();
  });

  it("opsi lepasBilaAmbangDinaikkan DIHILANGKAN = mati (bawaan): ambang dinaikkan di atas utilisasi segar tak melepas", async () => {
    const d = dunia();
    d.tulis(65, 1000);
    await d.g.gerbangMulai();
    const g2 = d.buat({ lepasBilaAmbangDinaikkan: undefined });
    d.tulis(65, 500);
    const r = await g2.aturAmbang(70, 1);
    expect(r.status).toBe("ambang");
    d.maju(10 * MENIT);
    expect(await g2.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_AMBANG" });
    expect(d.probe.n).toBe(0);
    expect(d.kejadian()).not.toContain("keluar_ambang");
  });

  it("saklar=1: sesudah restart, ambang dinaikkan di atas utilisasi segar melepas (sebab ambang_diubah)", async () => {
    const d = dunia({ lepas: true });
    d.tulis(65, 1000);
    await d.g.gerbangMulai();
    const g2 = d.buat({ lepasBilaAmbangDinaikkan: true });
    d.tulis(65, 500);
    const r = await g2.aturAmbang(70, 1);
    expect(r.status).toBe("normal");
    expect(d.audit().at(-1)).toMatchObject({ kejadian: "keluar_ambang", sebab: "ambang_diubah" });
    expect(d.status.jedaAmbangKuota()).toBeNull();
  });

  it("jendela baru sesudah reset (masih ≥ ambang) tersimpan: restart berikut tak probe sampai reset2", async () => {
    const d = dunia();
    d.tulis(70, 1000);
    await d.g.gerbangMulai();
    d.maju(RESET_S * 1000 - d.sekarang() + 5000);
    const reset2 = RESET_S + 7 * 86_400;
    d.probe.efek = () => void d.tulis(65, 100, reset2);
    await d.g.gerbangMulai();
    expect(d.status.jedaAmbangKuota()).toMatchObject({ resetsAtS: reset2, ambangMasuk: 60 });
    const g2 = d.buat();
    d.maju(3 * 86_400_000);
    expect(await g2.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_AMBANG" });
    expect(d.probe.n).toBe(1);
  });
});

describe("GerbangKuota: backoff probe, slot plan dipakai perencana, plafon lebih dulu dari DB, hasil henti", () => {
  it("probe gagal → backoff 1, 2, 4, 8 menit (plafon 60); dalam backoff TANPA anggaran terpakai; probe berhasil mereset", async () => {
    const d = dunia({ probeMaks: 1000 });
    d.tulis(10, BASI_MS);
    const jeda: number[] = [];
    let n = 0;
    for (let i = 0; i < 9; i++) {
      d.tulis(10, BASI_MS); // bacaan basi-tapi-terbaca; probe tak menolong
      const sebelum = d.probe.n;
      // maju sampai tepat sebelum backoff/jarak minimum berakhir (yang terlama): tak ada probe
      if (i > 0) {
        d.maju(Math.max(jeda[i - 1] as number, JEDA_PROBE_MIN_MS / MENIT) * MENIT - 1000);
        d.tulis(10, BASI_MS);
        await d.g.gerbangMulai();
        expect(d.probe.n, `dalam backoff ${i}`).toBe(sebelum);
        d.maju(1000);
        d.tulis(10, BASI_MS);
      }
      await d.g.gerbangMulai();
      expect(d.probe.n).toBe(sebelum + 1);
      n++;
      jeda.push(Math.min(60, 2 ** (n - 1)));
    }
    expect(jeda).toEqual([1, 2, 4, 8, 16, 32, 60, 60, 60]);
    expect(d.anggaran.sisa()).toBe(1000 - 9);
    // probe berhasil → backoff direset
    d.maju(61 * MENIT);
    d.probe.efek = () => void d.tulis(10, 100);
    d.tulis(10, BASI_MS);
    await d.g.gerbangMulai();
    d.probe.efek = undefined;
    d.maju(JEDA_PROBE_MIN_MS);
    d.tulis(10, BASI_MS);
    const sebelum = d.probe.n;
    await d.g.gerbangMulai();
    expect(d.probe.n).toBe(sebelum + 1); // boleh lagi (bukan menunggu backoff lama)
  });

  it("jarak minimum antar probe: kegagalan start beruntun tak melebihi ceil(jendela/jarak) probe, anggaran tak terkuras", async () => {
    const d = dunia({ probeMaks: 24 });
    const jendelaMs = 6 * 60 * MENIT;
    const awal = d.sekarang();
    // Probe selalu gagal start (melempar) dan bacaan basi: gerbang dipukul tiap 30 dtk selama jendela.
    const g = d.buat({
      probe: async () => {
        d.probe.n++;
        throw new Error("start gagal");
      },
    });
    while (d.sekarang() - awal < jendelaMs) {
      d.tulis(10, BASI_MS);
      await g.gerbangMulai();
      d.maju(30_000);
    }
    expect(d.probe.n).toBeLessThanOrEqual(Math.ceil(jendelaMs / JEDA_PROBE_MIN_MS));
    expect(d.probe.n).toBeGreaterThan(1);
    expect(d.anggaran.sisa()).toBe(24 - d.probe.n);
    expect(d.catatan).toContainEqual({ kejadian: "kuota_probe_ditunda", sebab: "jeda_minimum" });
  });

  it("jarak minimum juga berlaku sesudah probe BERHASIL (bukan hanya sesudah gagal); tepat di batas boleh lagi", async () => {
    const d = dunia();
    d.probe.efek = () => void d.tulis(10, 100);
    d.tulis(10, BASI_MS);
    await d.g.gerbangMulai();
    expect(d.probe.n).toBe(1);
    // Bacaan menua lagi, tetapi belum 20 menit sejak probe: tak ada probe baru (tanpa anggaran).
    d.maju(JEDA_PROBE_MIN_MS - 1000);
    d.tulis(10, BASI_MS);
    await d.g.gerbangMulai();
    expect(d.probe.n).toBe(1);
    expect(d.anggaran.sisa()).toBe(23);
    d.maju(1000);
    d.tulis(10, BASI_MS);
    await d.g.gerbangMulai();
    expect(d.probe.n).toBe(2);
  });

  it("slot plan dipegang perencana: probe ditunda TANPA anggaran dan TANPA dihitung gagal (tak jadi tak_terbaca karenanya)", async () => {
    const d = dunia({ slotBebas: async () => false });
    d.tulis(10, BASI_MS);
    for (let i = 0; i < 5; i++) {
      d.maju(1000);
      d.tulis(10, BASI_MS);
      expect((await d.g.gerbangMulai()).boleh).toBe(false);
    }
    expect(d.probe.n).toBe(0);
    expect(d.anggaran.sisa()).toBe(24);
    expect(d.catatan).toContainEqual({ kejadian: "kuota_probe_ditunda", sebab: "slot_dipakai" });
    // Tak terbaca hanya karena bacaan basi (> 5 menit), bukan karena kegagalan probe/baca yang terhitung.
    expect(d.audit().find((a) => a.kejadian === "tak_terbaca_masuk")?.sebab).toBe("basi");
    // slot bebas lagi → probe jalan
    const g2 = d.buat({ slotProbeBebas: async () => true });
    d.probe.efek = () => void d.tulis(10, 100);
    d.tulis(10, BASI_MS);
    expect(await g2.gerbangMulai()).toEqual({ boleh: true });
    expect(d.probe.n).toBe(1);
  });

  it("plafon ditegakkan walau DB ambang melempar; henti_plafon melaporkan berhasil vs gagal", async () => {
    const d = dunia({ berjalan: 3 });
    const statusRusak = Object.create(d.status) as typeof d.status;
    statusRusak.ambangKuota = () => {
      throw new Error("db");
    };
    let diminta = 0;
    const g = d.buat({
      status: statusRusak,
      hentikanSemua: async () => {
        diminta++;
        return { dihentikan: 2, gagal: 1 };
      },
    });
    d.tulis(90, 1000);
    await expect(g.pantau()).rejects.toThrow("db"); // ambang gagal dibaca, tetapi plafon sudah ditegakkan
    expect(diminta).toBe(1);
    expect(d.audit().find((a) => a.kejadian === "henti_plafon")).toMatchObject({
      jumlah: 2,
      gagal: 1,
      utilisasi: 90,
    });
  });
});

describe("GerbangKuota: reboot saat jeda ambang (berkas bacaan hilang), galat DB, tak_terbaca persisten, pemantau paksa", () => {
  const sahKontrak = (g: GerbangKuota, jedaManual = false) =>
    jawabanSah("kuota", { ...g.ringkasan(), jedaManual }, 4);

  it("restart + 7d.json hilang saat jeda ambang: ringkasan tetap sah kontrak (bacaan dari jeda tersimpan, umur sebenarnya) untuk kuota dan atur_ambang", async () => {
    const d = dunia();
    d.tulis(70, 1000);
    await d.g.gerbangMulai();
    d.maju(2 * 3600_000);
    d.hilang(); // /run tmpfs: berkas lenyap
    const g2 = d.buat();
    const r = g2.ringkasan();
    expect(r).toMatchObject({
      terbaca: true,
      status: "ambang",
      utilisasiPersen: 70,
      resetsAt: new Date(RESET_S * 1000).toISOString(),
      umurBacaanMs: 2 * 3600_000 + 1000,
    });
    expect(sahKontrak(g2)).toBe(true);
    // atur_ambang (menulis DB) juga menjawab bentuk sah
    const k = await g2.aturAmbang(75, 1);
    expect(jawabanSah("atur_ambang", { ...k, jedaManual: true }, 4)).toBe(true);
    expect(k.ambangTersimpan).toBe(75);
    expect(await g2.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_AMBANG" });
    expect(d.probe.n).toBe(0);
  });

  it("restart + berkas hilang + SESUDAH reset (tanpa bacaan): tak_terbaca, tetap sah kontrak", async () => {
    const d = dunia();
    d.tulis(70, 1000);
    await d.g.gerbangMulai();
    d.maju(RESET_S * 1000 + 10_000 - d.sekarang());
    d.hilang();
    const g2 = d.buat();
    expect(g2.ringkasan().status).toBe("tak_terbaca");
    expect(sahKontrak(g2)).toBe(true);
  });

  it("N1: jeda tersimpan tak bisa dimuat → keadaan TAK DIKENAL menahan sesi baru tanpa probe; pulih saat DB kembali", async () => {
    const d = dunia();
    d.tulis(70, 1000);
    await d.g.gerbangMulai(); // jeda tersimpan
    let rusak = true;
    const statusRusak = Object.create(d.status) as typeof d.status;
    statusRusak.jedaAmbangKuota = () => {
      if (rusak) throw new Error("db");
      return d.status.jedaAmbangKuota();
    };
    d.maju(10 * MENIT);
    d.tulis(10, 1000); // bacaan segar rendah: tanpa jeda tersimpan akan lolos (fail-open) — harus ditahan
    const g2 = d.buat({ status: statusRusak });
    expect(await g2.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_TAK_TERBACA" });
    expect(g2.ringkasan().status).toBe("tak_terbaca");
    expect(sahKontrak(g2)).toBe(true);
    expect(d.probe.n).toBe(0);
    rusak = false;
    // DB pulih: jeda tersimpan dimuat; masih sebelum reset → ambang
    expect(await g2.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_AMBANG" });
  });

  it("N1: persist `masuk` gagal → dicoba ulang tiap terapkan sampai berhasil; audit masuk_ambang tepat satu", async () => {
    const d = dunia();
    let gagalLagi = 2;
    const statusRusak = Object.create(d.status) as typeof d.status;
    statusRusak.masukJedaAmbangKuota = (x) => {
      if (gagalLagi-- > 0) throw new Error("db");
      d.status.masukJedaAmbangKuota(x);
    };
    const g = d.buat({ status: statusRusak });
    d.tulis(70, 1000);
    await g.pantau(true);
    expect(d.status.jedaAmbangKuota()).toBeNull(); // belum tersimpan
    expect(await g.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_AMBANG" }); // tetap ditahan di memori
    await g.pantau(true); // percobaan ke-3 berhasil
    expect(d.status.jedaAmbangKuota()).toMatchObject({ resetsAtS: RESET_S, ambangMasuk: 60 });
    await g.pantau(true);
    await g.pantau(true);
    expect(d.kejadian().filter((k) => k === "masuk_ambang")).toHaveLength(1);
    // restart sesudahnya memuat keadaan itu
    expect(d.buat().ringkasan().status).toBe("ambang");
  });

  it("N8: tak_terbaca_masuk tidak diaudit ulang tiap restart; keluar tetap sekali", async () => {
    const d = dunia();
    d.hilang();
    await d.g.pantau(true);
    expect(d.kejadian()).toEqual(["tak_terbaca_masuk"]);
    expect(d.status.takTerbacaKuota()).toBe(true);
    for (let i = 0; i < 3; i++) {
      const g = d.buat();
      d.maju(UMUR_SEGAR_MS);
      await g.pantau(true);
    }
    expect(d.kejadian()).toEqual(["tak_terbaca_masuk"]); // tanpa duplikat
    const g = d.buat();
    d.maju(UMUR_SEGAR_MS);
    d.tulis(10, 100);
    await g.pantau(true);
    expect(d.kejadian()).toEqual(["tak_terbaca_masuk", "tak_terbaca_keluar"]);
    expect(d.status.takTerbacaKuota()).toBe(false);
    await d.buat().pantau(true);
    expect(d.kejadian()).toHaveLength(2);
  });

  it("N6: pantau(true) melewati cache 60 dtk (pemantau mandiri tak tertunda sampai ±120 dtk); pantau() biasa tidak", async () => {
    const d = dunia();
    d.tulis(10, 100);
    await d.g.pantau();
    expect(d.baca.n).toBe(1);
    d.maju(30_000);
    await d.g.pantau();
    expect(d.baca.n).toBe(1);
    await d.g.pantau(true);
    expect(d.baca.n).toBe(2);
  });

  it("N7: henti paksa gagal total (melempar) atau daftar unit gagal → audit henti_plafon TETAP ditulis dengan kegagalan", async () => {
    for (const [nama, hentikan] of [
      [
        "melempar",
        async () => {
          throw new Error("systemctl");
        },
      ],
      ["galatDaftar", async () => ({ dihentikan: 1, gagal: 0, galatDaftar: true })],
    ] as const) {
      const d = dunia({ berjalan: 2 });
      const g = d.buat({ hentikanSemua: hentikan });
      d.tulis(90, 1000);
      await g.pantau(true);
      const a = d.audit().find((x) => x.kejadian === "henti_plafon");
      expect(a, nama).toMatchObject({ sebab: "daftar_unit_gagal", utilisasi: 90 });
      expect(a?.gagal, nama).toBe(nama === "melempar" ? 2 : 0);
    }
  });
});

describe("GerbangKuota: audit henti_plafon per episode (anti-banjir), retry henti tetap tiap lintasan", () => {
  /** Satu lintasan pemantau pada bacaan segar `persen` (jam maju 60 dtk). */
  const lintasan = async (d: ReturnType<typeof dunia>, g: GerbangKuota, persen: number) => {
    d.maju(UMUR_SEGAR_MS);
    d.tulis(persen);
    await g.pantau(true);
  };
  const baris = (d: ReturnType<typeof dunia>) =>
    d.audit().filter((a) => a.kejadian === "henti_plafon");

  it("daftar unit gagal terus selama ≥ plafon: 10 lintasan → SATU baris, henti dicoba tiap lintasan", async () => {
    const d = dunia({ berjalan: 1 });
    let percobaan = 0;
    const g = d.buat({
      hentikanSemua: async () => {
        percobaan++;
        return { dihentikan: 0, gagal: 0, galatDaftar: true };
      },
    });
    for (let i = 0; i < 10; i++) await lintasan(d, g, 90);
    expect(percobaan).toBe(10);
    expect(baris(d)).toHaveLength(1);
    expect(baris(d)[0]).toMatchObject({ sebab: "daftar_unit_gagal", gagal: 0, utilisasi: 90 });
  });

  it("hasil berubah material → baris baru (gagal → semua berhenti; jumlah gagal berubah); hasil sama tak menambah", async () => {
    const d = dunia({ berjalan: 3 });
    const hasil = [
      { dihentikan: 1, gagal: 2 },
      { dihentikan: 1, gagal: 2 },
      { dihentikan: 2, gagal: 1 },
      { dihentikan: 3, gagal: 0 },
      { dihentikan: 3, gagal: 0 },
    ];
    let i = 0;
    const g = d.buat({ hentikanSemua: async () => hasil[i++] as (typeof hasil)[number] });
    for (let n = 0; n < hasil.length; n++) await lintasan(d, g, 90);
    expect(baris(d).map((a) => a.gagal)).toEqual([2, 1, 0]);
  });

  it("hasil dihentikan berubah (gagal sama) → baris baru: henti berhasil sebagian lalu berhasil lebih banyak tetap diaudit", async () => {
    const d = dunia({ berjalan: 2 });
    const hasil = [
      { dihentikan: 0, gagal: 1 },
      { dihentikan: 0, gagal: 1 },
      { dihentikan: 1, gagal: 1 },
    ];
    let i = 0;
    const g = d.buat({ hentikanSemua: async () => hasil[i++] as (typeof hasil)[number] });
    for (let n = 0; n < hasil.length; n++) await lintasan(d, g, 90);
    expect(baris(d).map((a) => [a.jumlah, a.gagal])).toEqual([
      [0, 1],
      [1, 1],
    ]);
  });

  it("tulis audit awal episode gagal → dicoba lagi lintasan berikut; sesudah berhasil tak ada baris ganda", async () => {
    const d = dunia({ berjalan: 1 });
    const g = d.buat({ hentikanSemua: async () => ({ dihentikan: 0, gagal: 1 }) });
    const tulis = vi.spyOn(d.status, "catatAuditKuota");
    tulis.mockImplementationOnce(() => {
      throw new Error("DB terkunci");
    });
    await lintasan(d, g, 90);
    expect(baris(d)).toHaveLength(0);
    expect(d.catatan).toContainEqual({ kejadian: "kuota_audit_gagal", audit: "henti_plafon" });
    await lintasan(d, g, 90); // dicoba ulang: berhasil
    expect(baris(d)).toHaveLength(1);
    await lintasan(d, g, 90);
    await lintasan(d, g, 90);
    expect(baris(d)).toHaveLength(1);
    expect(baris(d)[0]).toMatchObject({ gagal: 1, utilisasi: 90 });
  });

  it("audit awal gagal ditulis, henti berhasil, lintasan berikut n=0 → retry tetap jalan, akhirnya tepat SATU baris", async () => {
    const d = dunia({ berjalan: 2 });
    const g = d.buat();
    const tulis = vi.spyOn(d.status, "catatAuditKuota");
    tulis.mockImplementationOnce(() => {
      throw new Error("DB terkunci");
    });
    await lintasan(d, g, 90); // 2 sesi dihentikan, audit gagal
    expect(d.henti.n).toBe(1);
    expect(baris(d)).toHaveLength(0);
    await lintasan(d, g, 90); // n = 0 sekarang: retry audit tertunda berhasil
    expect(baris(d)).toHaveLength(1);
    await lintasan(d, g, 90);
    await lintasan(d, g, 90);
    expect(baris(d)).toHaveLength(1);
    expect(baris(d)[0]).toMatchObject({ jumlah: 2, gagal: 0 });
  });

  describe("audit tertunda (DB tulis gagal): tanpa banjir journal, dibuang saat episode berakhir, payload TERBARU", () => {
    const hitung = (d: ReturnType<typeof dunia>, k: string) =>
      d.catatan.filter((c) => c.kejadian === k).length;

    it("DB mati 5 lintasan: kuota_henti_plafon dan kuota_audit_gagal masing-masing SEKALI; DB pulih → 1 baris tanpa journal ganda", async () => {
      const d = dunia({ berjalan: 2 });
      const g = d.buat();
      const tulis = vi.spyOn(d.status, "catatAuditKuota");
      tulis.mockImplementation(() => {
        throw new Error("DB mati");
      });
      for (let i = 0; i < 5; i++) await lintasan(d, g, 90);
      expect(hitung(d, "kuota_henti_plafon")).toBe(1);
      expect(hitung(d, "kuota_audit_gagal")).toBe(1);
      tulis.mockRestore();
      await lintasan(d, g, 90);
      expect(baris(d)).toHaveLength(1);
      expect(hitung(d, "kuota_henti_plafon")).toBe(1);
    });

    it("lewat resetsAt (jendela baru) → payload tertunda dibuang, tak ditulis ke jendela baru", async () => {
      const d = dunia({ berjalan: 2 });
      const g = d.buat();
      vi.spyOn(d.status, "catatAuditKuota").mockImplementationOnce(() => {
        throw new Error("DB terkunci");
      });
      await lintasan(d, g, 90);
      d.maju(4 * 86_400_000);
      d.tulis(90, 0, d.sekarang() / 1000 + 86_400);
      await g.pantau(true);
      expect(baris(d)).toHaveLength(0);
    });

    it("bacaan < plafon membuang payload tertunda: kembali ≥ plafon (n=0) tak menulis baris lama", async () => {
      const d = dunia({ berjalan: 2 });
      const g = d.buat();
      vi.spyOn(d.status, "catatAuditKuota").mockImplementationOnce(() => {
        throw new Error("DB terkunci");
      });
      await lintasan(d, g, 90);
      await lintasan(d, g, 70);
      await lintasan(d, g, 90);
      expect(baris(d)).toHaveLength(0);
    });

    it("DB mati sepanjang episode, hasil 0/1 → 1/1: SETIAP hasil punya baris journal sendiri (+ galat), tanpa baris DB", async () => {
      const d = dunia({ berjalan: 1 });
      const hasil = [
        { dihentikan: 0, gagal: 1 },
        { dihentikan: 1, gagal: 1 },
      ];
      let i = 0;
      const g = d.buat({
        hentikanSemua: async () => hasil[Math.min(i++, hasil.length - 1)] as (typeof hasil)[number],
      });
      vi.spyOn(d.status, "catatAuditKuota").mockImplementation(() => {
        throw new Error("DB mati");
      });
      for (let n = 0; n < 6; n++) await lintasan(d, g, 90);
      const j = d.catatan.filter((c) => c.kejadian === "kuota_henti_plafon");
      expect(j.map((c) => [c.jumlah, c.gagal])).toEqual([
        [0, 1],
        [1, 1],
      ]);
      expect(hitung(d, "kuota_audit_gagal")).toBe(2);
      expect(baris(d)).toHaveLength(0);
    });

    /** Dunia dengan urutan hasil henti per lintasan + saklar DB; `hidup()` mengembalikan DB yang menulis sungguhan. */
    const skenario = (urutan: [number, number][]) => {
      const d = dunia({ berjalan: 1 });
      let i = 0;
      const g = d.buat({
        hentikanSemua: async () => {
          const [dihentikan, gagal] = urutan[Math.min(i++, urutan.length - 1)] as [number, number];
          return { dihentikan, gagal };
        },
      });
      const asli = d.status.catatAuditKuota.bind(d.status);
      let mati = false;
      vi.spyOn(d.status, "catatAuditKuota").mockImplementation((x) => {
        if (mati) throw new Error("DB mati");
        asli(x);
      });
      return {
        d,
        g,
        mati: (v: boolean) => {
          mati = v;
        },
      };
    };
    const jurnal = (d: ReturnType<typeof dunia>) =>
      d.catatan.filter((c) => c.kejadian === "kuota_henti_plafon").map((c) => [c.jumlah, c.gagal]);
    const barisDb = (d: ReturnType<typeof dunia>) => baris(d).map((a) => [a.jumlah, a.gagal]);

    it("A (tertulis) → B (DB mati) → A: journal [A,B,A]; kembali ke hasil tertulis → B dibuang, DB pulih tanpa baris tambahan", async () => {
      const { d, g, mati } = skenario([
        [0, 1],
        [1, 1],
        [0, 1],
      ]);
      await lintasan(d, g, 90); // A tertulis
      mati(true);
      await lintasan(d, g, 90); // B tertunda
      await lintasan(d, g, 90); // kembali ke A
      expect(jurnal(d)).toEqual([
        [0, 1],
        [1, 1],
        [0, 1],
      ]);
      mati(false);
      await lintasan(d, g, 90);
      await lintasan(d, g, 90);
      expect(barisDb(d)).toEqual([[0, 1]]);
    });

    it("A → B → A → B dengan DB mati: journal [A,B,A,B]; DB pulih → baris terakhir = hasil nyata terakhir (B), tak ada baris basi", async () => {
      const { d, g, mati } = skenario([
        [0, 1],
        [1, 1],
        [0, 1],
        [1, 1],
      ]);
      await lintasan(d, g, 90);
      mati(true);
      await lintasan(d, g, 90);
      await lintasan(d, g, 90);
      await lintasan(d, g, 90);
      expect(jurnal(d)).toEqual([
        [0, 1],
        [1, 1],
        [0, 1],
        [1, 1],
      ]);
      mati(false);
      await lintasan(d, g, 90);
      expect(barisDb(d)).toEqual([
        [0, 1],
        [1, 1],
      ]);
      expect(d.catatan).toContainEqual(expect.objectContaining({ kejadian: "kuota_audit_pulih" }));
    });

    it("A → B → A, A tak pernah tertulis (DB mati sejak awal): hasil terakhir A yang tertulis saat pulih; journal [A,B,A]", async () => {
      const { d, g, mati } = skenario([
        [0, 1],
        [1, 1],
        [0, 1],
      ]);
      mati(true);
      for (let n = 0; n < 3; n++) await lintasan(d, g, 90);
      expect(jurnal(d)).toEqual([
        [0, 1],
        [1, 1],
        [0, 1],
      ]);
      mati(false);
      await lintasan(d, g, 90);
      expect(barisDb(d)).toEqual([[0, 1]]);
    });

    it("DB gagal berselang-seling dengan hasil berubah tiap lintasan: per episode ≤ 2×MAKS kuota_henti_plafon dan ≤ MAKS kuota_audit_gagal", async () => {
      const d = dunia({ berjalan: 1 });
      let k = 0;
      const g = d.buat({ hentikanSemua: async () => ({ dihentikan: 0, gagal: ++k }) });
      const asli = d.status.catatAuditKuota.bind(d.status);
      let c = 0;
      vi.spyOn(d.status, "catatAuditKuota").mockImplementation((x) => {
        c++;
        if (c % 2 === 1) throw new Error("DB sela");
        asli(x);
      });
      for (let n = 0; n < 60; n++) await lintasan(d, g, 90);
      expect(hitung(d, "kuota_henti_plafon")).toBeLessThanOrEqual(2 * BARIS_HENTI_PLAFON_MAKS);
      expect(hitung(d, "kuota_audit_gagal")).toBeLessThanOrEqual(BARIS_HENTI_PLAFON_MAKS);
      expect(baris(d).length).toBeLessThanOrEqual(BARIS_HENTI_PLAFON_MAKS);
    });

    it("batas journal per episode saat DB mati: hasil terus berubah → maks BARIS_HENTI_PLAFON_MAKS baris kuota_henti_plafon", async () => {
      const d = dunia({ berjalan: 1 });
      let k = 0;
      const g = d.buat({ hentikanSemua: async () => ({ dihentikan: 0, gagal: ++k }) });
      vi.spyOn(d.status, "catatAuditKuota").mockImplementation(() => {
        throw new Error("DB mati");
      });
      for (let n = 0; n < BARIS_HENTI_PLAFON_MAKS + 8; n++) await lintasan(d, g, 90);
      expect(hitung(d, "kuota_henti_plafon")).toBe(BARIS_HENTI_PLAFON_MAKS);
    });

    it("pembuangan tepat di resetsAt: pada now == akhir episode payload tertunda dibuang; 1 dtk sebelumnya masih ditulis", async () => {
      const bawah = async (tambahMs: number) => {
        const d = dunia({ berjalan: 2 });
        const g = d.buat();
        vi.spyOn(d.status, "catatAuditKuota").mockImplementationOnce(() => {
          throw new Error("DB terkunci");
        });
        await lintasan(d, g, 90);
        // Bacaan dibuat sah (dibaca = sekarang) dengan resetsAt tetap; jam dimajukan ke batas.
        d.maju(RESET_S * 1000 - d.sekarang() + tambahMs);
        d.tulis(90, 0, RESET_S + 3 * 86_400);
        await g.pantau(true);
        return baris(d).length;
      };
      expect(await bawah(-1000)).toBe(1);
      expect(await bawah(0)).toBe(0);
    });

    it("retry gagal + hasil henti baru: TIDAK menulis di lintasan yang sama; sesudah pulih yang tertulis payload TERBARU", async () => {
      const d = dunia({ berjalan: 1 });
      const hasil = [
        { dihentikan: 0, gagal: 1 },
        { dihentikan: 1, gagal: 1 },
      ];
      let i = 0;
      const g = d.buat({
        hentikanSemua: async () => hasil[Math.min(i++, hasil.length - 1)] as (typeof hasil)[number],
      });
      const tulis = vi.spyOn(d.status, "catatAuditKuota");
      tulis.mockImplementationOnce(() => {
        throw new Error("1");
      });
      tulis.mockImplementationOnce(() => {
        throw new Error("2");
      });
      await lintasan(d, g, 90); // gagal tulis (payload 0/1 tertunda)
      await lintasan(d, g, 90); // retry gagal; hasil baru 1/1 menggantikan, tak ditulis di lintasan ini
      expect(baris(d)).toHaveLength(0);
      await lintasan(d, g, 90); // DB pulih: payload terbaru tertulis
      expect(baris(d)).toHaveLength(1);
      expect(baris(d)[0]).toMatchObject({ jumlah: 1, gagal: 1 });
    });
  });

  it("batas keras per episode: hasil terus berubah → maks BARIS_HENTI_PLAFON_MAKS baris, henti tetap dicoba", async () => {
    const d = dunia({ berjalan: 1 });
    let percobaan = 0;
    const g = d.buat({
      hentikanSemua: async () => ({ dihentikan: 0, gagal: ++percobaan }),
    });
    for (let n = 0; n < BARIS_HENTI_PLAFON_MAKS + 15; n++) await lintasan(d, g, 90);
    expect(percobaan).toBe(BARIS_HENTI_PLAFON_MAKS + 15);
    expect(baris(d)).toHaveLength(BARIS_HENTI_PLAFON_MAKS);
  });

  it("episode berakhir oleh bacaan < plafon atau lewat resetsAt → episode baru menulis baris lagi", async () => {
    const d = dunia({ berjalan: 1 });
    const g = d.buat({
      hentikanSemua: async () => ({ dihentikan: 0, gagal: 1 }),
    });
    await lintasan(d, g, 90);
    await lintasan(d, g, 90);
    expect(baris(d)).toHaveLength(1);
    await lintasan(d, g, 70); // di bawah plafon: episode selesai
    await lintasan(d, g, 90);
    expect(baris(d)).toHaveLength(2);
    // Lewat resetsAt (jendela baru): episode baru walau tak pernah turun di bawah plafon.
    d.maju(4 * 86_400_000);
    d.tulis(90, 0, d.sekarang() / 1000 + 86_400);
    await g.pantau(true);
    expect(baris(d)).toHaveLength(3);
  });
});

describe("GerbangKuota: saklar ambang-dinaikkan sesudah reboot (tanpa bacaan di memori), pelepasan wajib bacaan segar", () => {
  /** Masuk jeda ambang (bacaan 65%, ambang 60), lalu "reboot": berkas hilang, 10 menit, gerbang baru dari DB. */
  async function sesudahReboot(lepas: boolean) {
    const d = dunia({ lepas });
    d.tulis(65, 1000);
    expect(await d.g.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_AMBANG" });
    d.maju(10 * MENIT);
    d.hilang();
    return { d, g2: d.buat() };
  }

  it("saklar=1 + ambang dinaikkan di atas bacaan tersimpan → probe diizinkan; bacaan SEGAR dari probe < ambang melepas (ambang_diubah)", async () => {
    const { d, g2 } = await sesudahReboot(true);
    await g2.aturAmbang(70, 1);
    expect(g2.ringkasan().status).toBe("ambang"); // tanpa bacaan segar belum dilepas
    d.probe.efek = () => void d.tulis(66, 500);
    expect(await g2.gerbangMulai()).toEqual({ boleh: true });
    expect(d.probe.n).toBe(1);
    expect(d.audit().at(-1)).toMatchObject({ kejadian: "keluar_ambang", sebab: "ambang_diubah" });
  });

  it("probe memberi bacaan segar yang masih ≥ ambang baru → tetap ditahan (pelepasan butuh bacaan segar di bawah ambang)", async () => {
    const { d, g2 } = await sesudahReboot(true);
    await g2.aturAmbang(70, 1);
    d.probe.efek = () => void d.tulis(72, 500);
    expect(await g2.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_AMBANG" });
    expect(d.probe.n).toBe(1);
    expect(d.kejadian()).not.toContain("keluar_ambang");
  });

  it("saklar=0: perilaku tak berubah (tak ada probe, tak lepas)", async () => {
    const { d, g2 } = await sesudahReboot(false);
    await g2.aturAmbang(70, 1);
    expect(await g2.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_AMBANG" });
    expect(d.probe.n).toBe(0);
  });

  it("saklar=1 tetapi ambang tak dinaikkan, atau dinaikkan tak melewati utilisasi tersimpan → tanpa probe", async () => {
    const { d, g2 } = await sesudahReboot(true);
    expect(await g2.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_AMBANG" });
    await g2.aturAmbang(65, 1); // naik dari 60 tetapi utilisasi tersimpan 65 belum di bawahnya
    expect(await g2.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_AMBANG" });
    expect(d.probe.n).toBe(0);
  });

  it("G22: bacaan basi (> 5 menit) tak melepas walau ambang dinaikkan; bacaan 4 menit (≤ 5 menit) melepas", async () => {
    const basi = dunia({ lepas: true });
    basi.tulis(65, 1000);
    await basi.g.gerbangMulai();
    basi.maju(5 * MENIT + 1000); // bacaan 5 menit 2 dtk
    await basi.g.aturAmbang(70, 1);
    expect(basi.g.ringkasan().status).toBe("ambang");
    expect(basi.kejadian()).not.toContain("keluar_ambang");

    const segar = dunia({ lepas: true });
    segar.tulis(65, 1000);
    await segar.g.gerbangMulai();
    segar.maju(4 * MENIT); // di atas cache 60 dtk, di bawah 5 menit
    expect((await segar.g.aturAmbang(70, 1)).status).toBe("normal");
    expect(segar.audit().at(-1)).toMatchObject({
      kejadian: "keluar_ambang",
      sebab: "ambang_diubah",
    });
  });
});

describe("GerbangKuota: umur bacaan untuk MEMULAI sesi 5 menit; pemantau tetap membaca tiap ~60 dtk", () => {
  it("bacaan 4 menit cukup untuk memulai (tanpa probe); 5 menit + 1 dtk tak cukup", async () => {
    const d = dunia();
    d.tulis(20, 4 * MENIT);
    expect(await d.g.gerbangMulai()).toEqual({ boleh: true });
    expect(d.probe.n).toBe(0);
    const e = dunia();
    e.tulis(20, UMUR_MULAI_MS + 1000);
    e.probe.efek = undefined;
    expect(await e.g.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_TAK_TERBACA" });
    expect(e.probe.n).toBe(1);
  });

  it("pemantau plafon membaca ulang tiap 60 dtk dan bertindak pada bacaan sah yang berumur 4 menit", async () => {
    const d = dunia({ berjalan: 2 });
    d.tulis(50, 290_000);
    await d.g.pantau();
    d.maju(UMUR_SEGAR_MS);
    d.tulis(90, 230_000); // bacaan sah, tak lagi "baru" untuk memulai sesi baru, tetapi plafon tetap bertindak
    await d.g.pantau();
    expect(d.baca.n).toBe(2);
    expect(d.henti.n).toBe(1);
  });
});

describe("GerbangKuota: konstanta waktu dipaku (mutasi nilai harus tertangkap)", () => {
  it("M7: JEDA_PROBE_MIN_MS = 10 menit tepat; probe berikut tertunda pada 10 menit − 1 dtk dan jalan pada 10 menit", async () => {
    expect(JEDA_PROBE_MIN_MS).toBe(10 * MENIT);
    const d = dunia();
    d.probe.efek = () => void d.tulis(10, 100);
    d.tulis(10, BASI_MS);
    await d.g.gerbangMulai();
    expect(d.probe.n).toBe(1);
    d.maju(10 * MENIT - 1000);
    d.tulis(10, BASI_MS);
    await d.g.gerbangMulai();
    expect(d.probe.n).toBe(1);
    d.maju(1000);
    d.tulis(10, BASI_MS);
    await d.g.gerbangMulai();
    expect(d.probe.n).toBe(2);
  });

  it("M24: UMUR_MULAI_MS = 5 menit tepat; bacaan 5 menit persis masih cukup untuk memulai (tanpa probe), 5 menit + 1 ms tidak", async () => {
    expect(UMUR_MULAI_MS).toBe(5 * MENIT);
    const d = dunia();
    d.tulis(20, 5 * MENIT);
    expect(await d.g.gerbangMulai()).toEqual({ boleh: true });
    expect(d.probe.n).toBe(0);
    const e = dunia();
    e.tulis(20, 5 * MENIT + 1);
    expect(await e.g.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_TAK_TERBACA" });
    expect(e.probe.n).toBe(1);
  });
});

describe("GerbangKuota: persist pelepasan jeda gagal (G16)", () => {
  it("keluarJedaAmbangKuota melempar → jeda TETAP (tanpa lepas di memori, tanpa audit lepas); lepas saat DB pulih", async () => {
    const d = dunia();
    d.tulis(65, 1000);
    expect(await d.g.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_AMBANG" });
    let rusak = true;
    const statusRusak = Object.create(d.status) as typeof d.status;
    statusRusak.keluarJedaAmbangKuota = (a) => {
      if (rusak) throw new Error("db");
      return d.status.keluarJedaAmbangKuota(a);
    };
    const g = d.buat({ status: statusRusak });
    d.maju(4 * 86_400_000); // sesudah resetsAt
    d.tulis(10, 0, d.sekarang() / 1000 + 86_400);
    expect(await g.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_AMBANG" });
    expect(g.ringkasan().status).toBe("ambang");
    expect(d.status.jedaAmbangKuota()).not.toBeNull();
    expect(d.kejadian()).not.toContain("keluar_ambang");
    expect(d.catatan).toContainEqual({ kejadian: "kuota_jeda_gagal_disimpan", aksi: "keluar" });
    rusak = false;
    d.maju(UMUR_SEGAR_MS);
    d.tulis(10, 0, d.sekarang() / 1000 + 86_400);
    expect(await g.gerbangMulai()).toEqual({ boleh: true });
    expect(d.audit().at(-1)).toMatchObject({ kejadian: "keluar_ambang", sebab: "reset" });
  });
});

import { describe, expect, it } from "vitest";
import {
  type BacaanKuota,
  GalatKuota,
  GerbangKuota,
  PenghitungProbe,
  StatusDaemon,
  UMUR_MAKS_MS,
  UMUR_SEGAR_MS,
} from "../src/index.js";
import { dirSementara, pasangBersih } from "./penjadwal-bantu.js";

pasangBersih();

const T0 = Date.UTC(2026, 11, 12, 3, 0, 0);
const RESET_S = T0 / 1000 + 3 * 86_400;
const MENIT = 60_000;

/** Dunia tiruan: jam, berkas bacaan (nilai/galat), probe, sesi berjalan, audit DB sungguhan (SQLite memori). */
function dunia(o: { plafon?: number; probeMaks?: number; berjalan?: number } = {}) {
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
  const g = new GerbangKuota({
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
      return n;
    },
    catat: (k) => void catatan.push(k),
  });
  /** Bacaan egress pada waktu `t - umurMs`. */
  const tulis = (persen: number, umurMs = 0, resetsAt = RESET_S): BacaanKuota =>
    (bacaan = { utilisasi: persen / 100, resetsAt, status: "allowed", dibaca: t - umurMs });
  return {
    g,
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

describe("GerbangKuota.gerbangMulai: bacaan ≤ 60 dtk atau SATU probe; probe tanpa bacaan lebih baru = gagal", () => {
  it("bacaan segar di bawah ambang → boleh, tanpa probe", async () => {
    const d = dunia();
    d.tulis(20, 10_000);
    expect(await d.g.gerbangMulai()).toEqual({ boleh: true });
    expect(d.probe.n).toBe(0);
  });

  it("bacaan 90 dtk (tak segar) → baca ulang berkas dahulu; bila berkas sudah lebih baru tak ada probe", async () => {
    const d = dunia();
    d.tulis(20, 90_000);
    await d.g.pantau();
    d.tulis(21, 5_000); // egress menulis bacaan baru sejak cache
    expect(await d.g.gerbangMulai()).toEqual({ boleh: true });
    expect(d.probe.n).toBe(0);
  });

  it("bacaan 90 dtk dan berkas tak berubah → tepat SATU probe; probe memunculkan bacaan baru → boleh", async () => {
    const d = dunia();
    d.tulis(20, 90_000);
    d.probe.efek = () => void d.tulis(22, 1000);
    expect(await d.g.gerbangMulai()).toEqual({ boleh: true });
    expect(d.probe.n).toBe(1);
    expect(d.anggaran.sisa()).toBe(23);
  });

  it("probe tanpa bacaan lebih baru = percobaan gagal; 3 kali beruntun → tak_terbaca dan sesi ditahan", async () => {
    const d = dunia();
    d.tulis(20, 90_000);
    for (let i = 1; i <= 3; i++) {
      d.maju(1000);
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
    d.tulis(20, 90_000);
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
      hentikanSemua: async () => 0,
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
      d.maju(2 * UMUR_SEGAR_MS);
      d.probe.efek = () => void d.tulis(10, 1000); // tiap probe menghasilkan bacaan baru
      hasil = await d.g.gerbangMulai();
      expect(hasil, `probe ${i + 1}`).toEqual({ boleh: true });
    }
    expect(d.probe.n).toBe(24);
    expect(d.anggaran.sisa()).toBe(0);
    d.maju(2 * UMUR_SEGAR_MS);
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
    d.tulis(10, 120_000);
    expect(await d.g.gerbangMulai()).toEqual({ boleh: false, sebab: "KUOTA_TAK_TERBACA" });
    expect(d.probe.n).toBe(0);
  });

  it("probe hanya SATU pada satu waktu (panggilan serentak tak melipatgandakan probe)", async () => {
    const d = dunia();
    d.tulis(10, 120_000);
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
      hentikanSemua: async () => 0,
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
    expect(d.kejadian()).not.toContain("henti_plafon");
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
      hentikanSemua: async () => 0,
    });
    expect(g2.ringkasan()).toMatchObject({ ambang: 50, ambangTersimpan: 75, plafon: 50 });
    await expect(g2.aturAmbang(60, 1)).rejects.toMatchObject({
      kode: "STATUS_MASUKAN_TIDAK_VALID",
    });
  });

  it("ambang DINAIKKAN di atas utilisasi segar → jeda ambang lepas seketika (audit sebab ambang_diubah) [tafsiran; satu fungsi]", async () => {
    const d = dunia();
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
    const d = dunia();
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
    const d = dunia();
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

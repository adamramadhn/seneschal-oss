import {
  type BacaanKuota,
  GAGAL_BERUNTUN_MAKS,
  GalatKuota,
  persenKuota,
  UMUR_MAKS_MS,
  UMUR_MULAI_MS,
  UMUR_SEGAR_MS,
} from "../penjadwal/kuota.js";
import type { PenghitungProbe } from "../penjadwal/probe.js";
import type { KejadianAuditKuota, StatusDaemon } from "./status.js";

/**
 * Gerbang kuota mingguan runtime (ambang + plafon). Sumber data = bacaan header 7 hari yang ditulis proxy egress
 * (`penjadwal/kuota.ts`), tak pernah stdout sesi. Gagal-tertutup: tanpa bacaan segar tak ada sesi BARU, dan tak
 * ada kunci manual: `lanjut` pemilik hanya menghapus jeda manual (`penjadwal/jeda.ts`, yang TIDAK pernah
 * disentuh modul ini) dan tak melewati gerbang ini.
 *
 * - `normal`: bacaan terbaca dan utilisasi < ambang efektif.
 * - `ambang`: utilisasi ≥ ambang efektif (min(tersimpan, plafon)): sesi BARU ditahan, yang berjalan boleh selesai.
 *   Dilepas hanya oleh bacaan yang `dibaca`-nya SESUDAH `resetsAt` yang dicatat saat masuk dan menunjukkan
 *   utilisasi < ambang. Selama ditahan dan sebelum `resetsAt` TIDAK ada probe (hemat kuota).
 * - `tak_terbaca`: 3 percobaan beruntun gagal memperoleh bacaan segar, atau bacaan terakhir yang baik > 5 menit,
 *   atau isi berkas tak sah, atau belum pernah ada bacaan.
 * - Plafon: utilisasi ≥ plafon (root) → semua sesi berjalan dihentikan paksa + audit.
 */
export type StatusKuota = "normal" | "ambang" | "tak_terbaca";
export type SebabTahanKuota = "KUOTA_AMBANG" | "KUOTA_TAK_TERBACA";
export type HasilGerbangKuota = { boleh: true } | { boleh: false; sebab: SebabTahanKuota };

/** Backoff probe sesudah probe gagal: 1, 2, 4, 8 ... menit, plafon 60 menit; direset oleh probe yang berhasil. */
export const BACKOFF_PROBE_DASAR_MS = 60_000;
export const BACKOFF_PROBE_MAKS_MS = 60 * 60_000;
/**
 * Jarak minimum antar peluncuran probe (konstanta, bukan env): berlaku di atas backoff, juga sesudah probe yang
 * berhasil. Tanpa ini kegagalan start beruntun menghabiskan anggaran 24/hari dalam ~30 menit.
 */
export const JEDA_PROBE_MIN_MS = 10 * 60_000;
/** Maks baris audit `henti_plafon` per episode plafon (retry henti tetap tiap lintasan; hanya audit yang dibatasi). */
export const BARIS_HENTI_PLAFON_MAKS = 10;

export interface RingkasanKuota {
  terbaca: boolean;
  utilisasiPersen: number | null;
  resetsAt: string | null;
  umurBacaanMs: number | null;
  ambang: number;
  ambangTersimpan: number;
  plafon: number;
  status: StatusKuota;
  probeSisaHariIni: number;
  probeMaksHarian: number;
}

export interface OpsiGerbangKuota {
  /** Baca berkas bacaan (lempar `GalatKuota`); `sekarangMs` untuk batas masa depan. */
  baca: (sekarangMs: number) => BacaanKuota;
  jam: () => number;
  /** Plafon root (1..100). */
  plafon: number;
  status: Pick<
    StatusDaemon,
    | "ambangKuota"
    | "aturAmbangKuota"
    | "catatAuditKuota"
    | "jedaAmbangKuota"
    | "masukJedaAmbangKuota"
    | "perbaruiJedaAmbangKuota"
    | "keluarJedaAmbangKuota"
    | "takTerbacaKuota"
    | "aturTakTerbacaKuota"
  >;
  /**
   * TAFSIRAN (root `SENESCHAL_LEPAS_BILA_AMBANG_DINAIKKAN`, bawaan `false`): `true` = ambang DINAIKKAN di atas
   * utilisasi segar melepas jeda ambang (sebab `ambang_diubah`) dan mengizinkan probe sebelum `resetsAt`;
   * `false` = tak pernah (jeda hanya lepas oleh bacaan sesudah `resetsAt`).
   */
  lepasBilaAmbangDinaikkan?: boolean;
  /** Slot `plan` bebas (tak ada perencana berjalan/unit)? Tak bebas → probe ditunda tanpa anggaran/kegagalan. */
  slotProbeBebas?: () => Promise<boolean>;
  anggaran: Pick<PenghitungProbe, "catatProbe" | "sisa" | "maks">;
  /** Luncurkan SATU probe dan tunggu selesai (keluarannya tak dipakai). Tanpa = tak ada probe. */
  probe?: () => Promise<void>;
  /** Jumlah sesi yang sedang berjalan (proses ini + unit systemd). */
  jumlahBerjalan: () => Promise<number>;
  /** Henti paksa semua sesi (jalur `henti_paksa`: batalkan sesi proses ini + stop unit): berhasil vs gagal. */
  hentikanSemua: () => Promise<{ dihentikan: number; gagal: number; galatDaftar?: boolean }>;
  catat?: (k: Record<string, unknown>) => void;
}

interface JedaAmbang {
  resetsAtS: number;
  ambangMasuk: number;
  /** Bacaan saat masuk / jendela terakhir (persen, jam egress ms): tampilan sah walau berkas bacaan hilang. */
  utilisasi: number;
  dibacaMs: number;
}

export class GerbangKuota {
  private terbaik: BacaanKuota | null = null;
  private bacaTerakhirMs = Number.NEGATIVE_INFINITY;
  private gagal = 0;
  private bentukBuruk = false;
  private jedaAmbang: JedaAmbang | null = null;
  /** Jeda tersimpan tak bisa dimuat (galat DB): keadaan TAK DIKENAL = sesi baru ditahan (bukan dianggap tak ada). */
  private jedaTakDikenal = false;
  /** Persist jeda yang gagal: dicoba ulang tiap `terapkan` sampai berhasil. */
  private simpanTertunda: "masuk" | "perbarui" | null = null;
  private takTerbacaDicatat = false;
  private sedangProbe = false;
  private sedangHenti = false;
  /**
   * Episode plafon (memori; restart = satu baris tambahan itu wajar): audit `henti_plafon` ditulis saat episode mulai
   * dan hanya saat hasilnya berubah material (`jejak`: jumlah dihentikan + gagal + galat daftar), maks `BARIS_HENTI_PLAFON_MAKS`
   * baris DB. `jejak` = hasil baris TERAKHIR yang benar-benar tertulis; `jurnalGagal` = baris journal untuk hasil yang
   * gagal/belum tertulis (juga dibatasi `BARIS_HENTI_PLAFON_MAKS` per EPISODE, anti-banjir).
   * Berakhir oleh bacaan < plafon atau lewat `resetsAt` bacaan pembuka.
   */
  private episodePlafon: {
    akhirMs: number;
    baris: number;
    jejak: string | null;
    jurnalGagal: number;
  } | null = null;
  /**
   * Hasil henti plafon TERBARU yang belum tertulis ke DB (memori saja; hilang saat restart): dicoba lagi di awal tiap
   * lintasan plafon, juga bila sesi sudah habis. Pembanding dedup selama ada (bukan baris tertulis terakhir).
   */
  private auditTertunda: { payload: Parameters<GerbangKuota["audit"]>[1]; jejak: string } | null =
    null;

  /** Backoff probe: gagal beruntun dan waktu paling cepat probe berikutnya (memori; restart = mulai bersih). */
  private probeGagal = 0;
  private probeBolehMs = 0;
  /** Waktu peluncuran probe terakhir (memori; restart = mulai bersih). */
  private probeTerakhirMs = Number.NEGATIVE_INFINITY;

  constructor(private readonly o: OpsiGerbangKuota) {
    // Jeda ambang bertahan lintas restart (deploy/crash/OOM/reboot): dimuat dari DB, tanpa audit ganda.
    this.jedaTakDikenal = true;
    this.muatUlangJeda();
    try {
      this.takTerbacaDicatat = o.status.takTerbacaKuota();
    } catch {
      this.takTerbacaDicatat = false;
    }
  }

  /** Muat jeda tersimpan; gagal → tetap `jedaTakDikenal` (gagal-tertutup), dicoba lagi di panggilan berikut. */
  private muatUlangJeda(): void {
    if (!this.jedaTakDikenal) return;
    try {
      this.jedaAmbang = this.o.status.jedaAmbangKuota();
      this.jedaTakDikenal = false;
    } catch {
      this.catat({ kejadian: "kuota_jeda_tak_termuat" });
    }
  }

  private get lepasDinaikkan(): boolean {
    return this.o.lepasBilaAmbangDinaikkan === true;
  }

  /** Plafon root (1..100). */
  get plafon(): number {
    return this.o.plafon;
  }

  private catat(k: Record<string, unknown>): void {
    try {
      this.o.catat?.(k);
    } catch {}
  }

  /**
   * Audit DB + baris journal (`catat({kejadian})`); gagal tulis audit dicatat, tak mematikan gerbang.
   * Mengembalikan `true` hanya bila baris DB benar-benar tertulis (pemanggil yang perlu mencoba ulang memakainya).
   * `ulang` = percobaan tulis ulang payload tertunda (journal-nya sudah dicatat saat gagal; berhasil terlambat →
   * `kuota_audit_pulih`, gagal lagi → senyap); `jurnalGagal: false` = jatah journal gagal episode habis.
   */
  private audit(
    kejadian: KejadianAuditKuota,
    d: {
      lama?: number;
      baru?: number;
      utilisasi?: number;
      jumlah?: number;
      gagal?: number;
      sebab?: string;
    },
    opsi: { ulang?: boolean; jurnalGagal?: boolean } = {},
  ): boolean {
    try {
      this.o.status.catatAuditKuota({ kejadian, ...d });
    } catch {
      if (!opsi.ulang && opsi.jurnalGagal !== false) {
        this.catat({ kejadian: `kuota_${kejadian}`, ...d });
        this.catat({ kejadian: "kuota_audit_gagal", audit: kejadian });
      }
      return false;
    }
    this.catat({ kejadian: opsi.ulang ? "kuota_audit_pulih" : `kuota_${kejadian}`, ...d });
    return true;
  }

  ambangTersimpan(): number {
    return this.o.status.ambangKuota();
  }

  /** Ambang efektif = min(tersimpan, plafon): root menurunkan plafon di bawah nilai tersimpan → plafon berlaku. */
  ambangEfektif(): number {
    return Math.min(this.ambangTersimpan(), this.o.plafon);
  }

  /** `true` = galat baca (sudah dihitung gagal). Cache 60 dtk (`UMUR_SEGAR_MS`, selang baca ulang) kecuali `paksa`. */
  private baca(now: number, paksa = false): "dilewati" | "ok" | "galat" {
    if (!paksa && now - this.bacaTerakhirMs < UMUR_SEGAR_MS) return "dilewati";
    this.bacaTerakhirMs = now;
    try {
      const b = this.o.baca(now);
      this.bentukBuruk = false;
      // Hanya bacaan yang LEBIH BARU memulihkan hitungan gagal; yang sama/lebih lama tak mengubah bacaan terbaik.
      if (!this.terbaik || b.dibaca > this.terbaik.dibaca) {
        this.terbaik = b;
        this.gagal = 0;
      }
      return "ok";
    } catch (e) {
      this.gagal++;
      if (!(e instanceof GalatKuota) || e.jenis === "bentuk") this.bentukBuruk = true;
      return "galat";
    }
  }

  private takTerbacaMentah(now: number): boolean {
    return (
      this.bentukBuruk ||
      this.gagal >= GAGAL_BERUNTUN_MAKS ||
      this.terbaik === null ||
      now - this.terbaik.dibaca > UMUR_MAKS_MS
    );
  }

  private segar(now: number): boolean {
    return this.terbaik !== null && !this.bentukBuruk && now - this.terbaik.dibaca <= UMUR_MULAI_MS;
  }

  private sebelumReset(now: number): boolean {
    return this.jedaAmbang !== null && now < this.jedaAmbang.resetsAtS * 1000;
  }

  private statusDari(now: number): StatusKuota {
    if (this.jedaTakDikenal) return "tak_terbaca";
    if (this.sebelumReset(now)) return "ambang";
    if (this.takTerbacaMentah(now)) return "tak_terbaca";
    if (this.jedaAmbang) return "ambang";
    // Belum diterapkan siklus (bacaan baru tiba): tampilkan keadaan yang AKAN berlaku, bukan "normal" yang basi.
    const b = this.terbaik;
    return b && persenKuota(b.utilisasi) >= this.ambangEfektif() ? "ambang" : "normal";
  }

  /** Persist + audit dalam satu transaksi; gagal tulis → jeda TETAP (gagal-tertutup). */
  private lepasAmbang(sebab: string, persen: number, ambang: number): void {
    try {
      this.o.status.keluarJedaAmbangKuota({ utilisasi: persen, ambang, sebab });
    } catch {
      this.catat({ kejadian: "kuota_jeda_gagal_disimpan", aksi: "keluar" });
      return;
    }
    this.jedaAmbang = null;
    this.catat({ kejadian: "kuota_keluar_ambang", utilisasi: persen, baru: ambang, sebab });
  }

  private masukAmbang(b: BacaanKuota, persen: number, ambang: number): void {
    this.jedaAmbang = {
      resetsAtS: b.resetsAt,
      ambangMasuk: ambang,
      utilisasi: persen,
      dibacaMs: b.dibaca,
    };
    this.catat({ kejadian: "kuota_masuk_ambang", utilisasi: persen, baru: ambang });
    this.simpanTertunda = "masuk";
    this.cobaSimpanJeda();
  }

  private jendelaBaru(b: BacaanKuota, persen: number, ambang: number): void {
    this.jedaAmbang = {
      resetsAtS: b.resetsAt,
      ambangMasuk: ambang,
      utilisasi: persen,
      dibacaMs: b.dibaca,
    };
    if (this.simpanTertunda !== "masuk") this.simpanTertunda = "perbarui";
    this.cobaSimpanJeda();
  }

  /**
   * Persist jeda (masuk: baris + audit atomik; perbarui: baris saja). Gagal → tetap ditahan di memori dan DICOBA
   * ULANG tiap `terapkan` sampai berhasil (audit `masuk_ambang` baru tertulis saat persist berhasil: tanpa ganda).
   */
  private cobaSimpanJeda(): void {
    const j = this.jedaAmbang;
    if (!this.simpanTertunda || !j) {
      this.simpanTertunda = null;
      return;
    }
    try {
      if (this.simpanTertunda === "masuk") this.o.status.masukJedaAmbangKuota(j);
      else this.o.status.perbaruiJedaAmbangKuota(j);
      this.simpanTertunda = null;
    } catch {
      this.catat({ kejadian: "kuota_jeda_gagal_disimpan", aksi: this.simpanTertunda });
    }
  }

  /**
   * TAFSIRAN (opsi `lepasBilaAmbangDinaikkan`, root `SENESCHAL_LEPAS_BILA_AMBANG_DINAIKKAN`, bawaan mati): ambang dinaikkan di atas
   * utilisasi SEGAR → jeda ambang dilepas seketika (sebab `ambang_diubah`) tanpa menunggu `resetsAt`.
   */
  private lepasBilaAmbangDinaikkan(now: number): void {
    if (!this.lepasDinaikkan || !this.jedaAmbang || !this.terbaik) return;
    if (!this.segar(now) || this.takTerbacaMentah(now)) return;
    const persen = persenKuota(this.terbaik.utilisasi);
    const ambang = this.ambangEfektif();
    // Hanya bila ambang BENAR-BENAR dinaikkan sejak masuk (bacaan lebih rendah tanpa perubahan ambang bukan alasan).
    if (ambang > this.jedaAmbang.ambangMasuk && persen < ambang)
      this.lepasAmbang("ambang_diubah", persen, ambang);
  }

  /**
   * Bagian saklar yang sama: sebelum `resetsAt` utilisasi hanya naik, jadi tanpa perubahan ambang tak ada gunanya
   * probe. Bila bacaan terakhir sudah DI BAWAH ambang (efektif) sekarang, jeda mungkin basi → probe diizinkan.
   * Tanpa bacaan di memori (mis. `/run` kosong sesudah reboot) dipakai bacaan yang tersimpan bersama jeda; pelepasan
   * sendiri tetap menuntut bacaan SEGAR (`lepasBilaAmbangDinaikkan`).
   */
  private bolehProbeSebelumReset(): boolean {
    if (!this.lepasDinaikkan || !this.jedaAmbang) return false;
    const ambang = this.ambangEfektif();
    const persen = this.terbaik ? persenKuota(this.terbaik.utilisasi) : this.jedaAmbang.utilisasi;
    return ambang > this.jedaAmbang.ambangMasuk && persen < ambang;
  }

  /** Terapkan keadaan dari bacaan terbaik: audit tak-terbaca, plafon (henti paksa), masuk/keluar jeda ambang. */
  private async terapkan(now: number): Promise<void> {
    this.muatUlangJeda();
    if (this.simpanTertunda) this.cobaSimpanJeda();
    const takTerbaca = !this.sebelumReset(now) && this.takTerbacaMentah(now);
    if (takTerbaca !== this.takTerbacaDicatat) {
      const sebab = takTerbaca ? this.sebabTakTerbaca(now) : "pulih";
      try {
        // Penanda persisten + audit atomik: tak diaudit ulang tiap restart; gagal → dicoba lagi siklus berikut.
        this.o.status.aturTakTerbacaKuota({ nilai: takTerbaca, sebab });
        this.takTerbacaDicatat = takTerbaca;
        this.catat({
          kejadian: takTerbaca ? "kuota_tak_terbaca_masuk" : "kuota_tak_terbaca_keluar",
          sebab,
        });
      } catch {
        this.catat({ kejadian: "kuota_audit_gagal", audit: "tak_terbaca" });
      }
    }
    const b = this.terbaik;
    if (!b || this.takTerbacaMentah(now)) return;
    const persen = persenKuota(b.utilisasi);
    // Plafon DULU, sebelum membaca ambang dari DB: galat DB tak boleh melewatkan henti paksa.
    if (persen >= this.o.plafon) await this.hentiPlafon(persen, b.resetsAt * 1000, now);
    else {
      this.episodePlafon = null;
      this.auditTertunda = null; // episode berakhir (di bawah plafon): audit tertunda tak lagi relevan
    }
    const ambang = this.ambangEfektif();
    if (this.jedaAmbang === null) {
      if (persen >= ambang) this.masukAmbang(b, persen, ambang);
      return;
    }
    const resetMs = this.jedaAmbang.resetsAtS * 1000;
    if (b.dibaca > resetMs) {
      // Bacaan SESUDAH resetsAt yang dicatat saat masuk: satu-satunya jalan lepas (selain opsi ambang dinaikkan).
      if (persen < ambang) this.lepasAmbang("reset", persen, ambang);
      else if (b.resetsAt > this.jedaAmbang.resetsAtS) this.jendelaBaru(b, persen, ambang);
    } else {
      this.lepasBilaAmbangDinaikkan(now);
    }
  }

  private sebabTakTerbaca(now: number): string {
    if (this.bentukBuruk) return "bentuk";
    if (this.gagal >= GAGAL_BERUNTUN_MAKS) return "gagal_beruntun";
    if (this.terbaik === null) return "belum_ada";
    return now - this.terbaik.dibaca > UMUR_MAKS_MS ? "basi" : "tak_diketahui";
  }

  private async hentiPlafon(persen: number, resetsAtMs: number, now: number): Promise<void> {
    if (this.sedangHenti) return;
    this.sedangHenti = true;
    try {
      // Episode berakhir karena lewat `resetsAt` (jendela baru): hasil tertunda dibuang, episode baru dimulai.
      if (this.episodePlafon && now >= this.episodePlafon.akhirMs) {
        this.episodePlafon = null;
        this.auditTertunda = null;
      }
      // Retry audit yang gagal ditulis SEBELUM `n < 1`: sesi bisa sudah berhenti (henti berhasil) lintasan berikutnya.
      const t = this.auditTertunda;
      if (t && this.episodePlafon && this.audit("henti_plafon", t.payload, { ulang: true })) {
        this.episodePlafon.baris++;
        this.episodePlafon.jejak = t.jejak;
        this.auditTertunda = null;
      }
      const n = await this.o.jumlahBerjalan();
      if (n < 1) return;
      let h: { dihentikan: number; gagal: number; galatDaftar?: boolean };
      try {
        h = await this.o.hentikanSemua();
      } catch {
        // Henti paksa gagal total: audit TETAP ditulis, kegagalan tercatat (semua sesi dihitung gagal dihentikan).
        h = { dihentikan: 0, gagal: n, galatDaftar: true };
        this.catat({ kejadian: "kuota_henti_plafon_gagal" });
      }
      // Retry henti tiap lintasan, tetapi audit sekali per episode + saat hasil berubah material (anti-banjir).
      // Pembanding = hasil tertunda (bila ada) atau baris tertulis terakhir: tiap perubahan, juga kembali ke hasil
      // lama, punya baris journal sendiri seperti sebelum retry ada.
      const jejak = `${h.dihentikan}|${h.gagal}|${h.galatDaftar === true}`;
      this.episodePlafon ??= { akhirMs: resetsAtMs, baris: 0, jejak: null, jurnalGagal: 0 };
      const e = this.episodePlafon;
      const ref = this.auditTertunda?.jejak ?? e.jejak;
      if (ref === jejak || e.baris >= BARIS_HENTI_PLAFON_MAKS) return;
      const payload = {
        utilisasi: persen,
        baru: this.o.plafon,
        jumlah: h.dihentikan,
        gagal: h.gagal,
        ...(h.galatDaftar && { sebab: "daftar_unit_gagal" }),
      };
      const jatah = e.jurnalGagal < BARIS_HENTI_PLAFON_MAKS;
      if (this.auditTertunda) {
        // DB masih gagal (retry di atas gagal). Kembali ke hasil yang sudah tertulis: tak ada yang perlu ditulis,
        // pending dibuang; selain itu payload TERBARU menggantikan. Keduanya dijurnal (dalam jatah episode).
        const kembali = jejak === e.jejak;
        if (jatah) {
          e.jurnalGagal++;
          this.catat({ kejadian: "kuota_henti_plafon", ...payload });
          if (!kembali) this.catat({ kejadian: "kuota_audit_gagal", audit: "henti_plafon" });
        }
        this.auditTertunda = kembali ? null : { payload, jejak };
      } else if (this.audit("henti_plafon", payload, { jurnalGagal: jatah })) {
        e.baris++;
        e.jejak = jejak;
      } else {
        if (jatah) e.jurnalGagal++;
        this.auditTertunda = { payload, jejak };
      }
    } catch {
      this.catat({ kejadian: "kuota_henti_plafon_gagal" });
    } finally {
      this.sedangHenti = false;
    }
  }

  /**
   * Pantau berkala (tiap langkah siklus; cache 60 dtk, TANPA probe; `paksa` = lewati cache, dipakai pemantau mandiri): terapkan plafon pada sesi yang berjalan,
   * perbarui status, lepas jeda ambang bila syaratnya terpenuhi.
   */
  async pantau(paksa = false): Promise<void> {
    const now = this.o.jam();
    this.baca(now, paksa);
    await this.terapkan(now);
  }

  /**
   * Gerbang SEBELUM memulai sesi baru (pekerja/reviewer/perencana): wajib bacaan ≤ 5 menit (`UMUR_MULAI_MS`). Tak segar → baca ulang
   * berkas; masih tak segar → SATU probe (anggaran terpisah, bukan `SESI_PER_HARI`) lalu baca ulang. Probe tanpa
   * bacaan lebih baru = percobaan gagal. Sebelum `resetsAt` saat jeda ambang: tanpa probe.
   */
  async gerbangMulai(): Promise<HasilGerbangKuota> {
    let now = this.o.jam();
    // Jeda tersimpan tak bisa dimuat (galat DB): keadaan tak dikenal = tahan, tanpa probe (bisa sebelum reset).
    this.muatUlangJeda();
    if (this.jedaTakDikenal) return { boleh: false, sebab: "KUOTA_TAK_TERBACA" };
    this.baca(now);
    await this.terapkan(now);
    if (!this.segar(now)) {
      this.baca(now, true);
      await this.terapkan(now);
    }
    if (!this.segar(now) && !(this.sebelumReset(now) && !this.bolehProbeSebelumReset())) {
      await this.cobaProbe();
      now = this.o.jam();
      await this.terapkan(now);
    }
    if (this.jedaAmbang !== null) return { boleh: false, sebab: "KUOTA_AMBANG" };
    if (this.takTerbacaMentah(now) || !this.segar(now))
      return { boleh: false, sebab: "KUOTA_TAK_TERBACA" };
    return { boleh: true };
  }

  private async cobaProbe(): Promise<void> {
    const probe = this.o.probe;
    if (!probe || this.sedangProbe) return;
    const kini = this.o.jam();
    // Jarak minimum antar probe, tak peduli backoff/keberhasilan: tanpa anggaran, tanpa hitungan gagal baru.
    if (kini - this.probeTerakhirMs < JEDA_PROBE_MIN_MS) {
      this.catat({ kejadian: "kuota_probe_ditunda", sebab: "jeda_minimum" });
      return;
    }
    // Backoff sesudah probe gagal: tanpa anggaran, tanpa hitungan gagal baru.
    if (kini < this.probeBolehMs) {
      this.catat({ kejadian: "kuota_probe_ditunda", sebab: "backoff" });
      return;
    }
    // Slot `plan` dipegang perencana: probe TIDAK merebutnya; tanpa anggaran dan tanpa dihitung gagal.
    if (this.o.slotProbeBebas && !(await this.o.slotProbeBebas())) {
      this.catat({ kejadian: "kuota_probe_ditunda", sebab: "slot_dipakai" });
      return;
    }
    // Anggaran dicatat SEBELUM peluncuran; habis/rusak → tak ada probe (bacaan menua → tak terbaca).
    if (!this.o.anggaran.catatProbe()) {
      this.catat({ kejadian: "kuota_probe_ditolak", sebab: "anggaran_habis" });
      return;
    }
    this.probeTerakhirMs = kini;
    this.sedangProbe = true;
    const sebelum = this.terbaik?.dibaca ?? 0;
    let galat = false;
    try {
      await probe();
    } catch {
      galat = true;
      this.catat({ kejadian: "kuota_probe_galat" });
    } finally {
      this.sedangProbe = false;
    }
    const hasil = this.baca(this.o.jam(), true);
    const lebihBaru = this.terbaik !== null && this.terbaik.dibaca > sebelum;
    // Galat baca sudah dihitung `baca`; baca sah tetapi tak lebih baru = percobaan gagal tersendiri.
    if (hasil === "ok" && !lebihBaru) this.gagal++;
    if (lebihBaru && !galat) {
      this.probeGagal = 0;
      this.probeBolehMs = 0;
    } else {
      this.probeGagal++;
      this.probeBolehMs =
        this.o.jam() +
        Math.min(BACKOFF_PROBE_MAKS_MS, BACKOFF_PROBE_DASAR_MS * 2 ** (this.probeGagal - 1));
    }
    this.catat({ kejadian: "kuota_probe", lebihBaru });
  }

  /**
   * Atur ambang tersimpan (`atur_ambang` PWA v4): 1..plafon, audit di DB (lama, baru, uid peer) dalam satu
   * transaksi. Lalu evaluasi ulang segera: dinaikkan di atas utilisasi segar → lepas jeda ambang (saklar);
   * diturunkan di bawah utilisasi → masuk jeda ambang.
   */
  async aturAmbang(baru: number, peerUid: number | null): Promise<RingkasanKuota> {
    const r = this.o.status.aturAmbangKuota({ baru, plafon: this.o.plafon, peerUid });
    if (r.lama !== r.baru)
      this.catat({ kejadian: "kuota_ambang_diubah", lama: r.lama, baru: r.baru, uid: peerUid });
    const now = this.o.jam();
    this.baca(now);
    await this.terapkan(now);
    return this.ringkasan();
  }

  /** Ringkasan untuk PWA v4 `kuota` (membaca berkas paling sering sekali per 60 dtk; tanpa probe). */
  ringkasan(): RingkasanKuota {
    const now = this.o.jam();
    this.baca(now);
    const status = this.statusDari(now);
    // Bacaan untuk tampilan: berkas bila ada; bila tak ada/lebih lama dari bacaan saat jeda masuk (mis. `7d.json`
    // hilang sesudah reboot) → bacaan tersimpan di jeda, dengan UMUR SEBENARNYA. Tanpa ini balasan tak sah kontrak.
    const b = this.terbaik;
    const j = this.jedaAmbang;
    const dariJeda = j !== null && (b === null || j.dibacaMs > b.dibaca);
    const tampil = dariJeda
      ? { persen: j.utilisasi, resetsAtS: j.resetsAtS, dibaca: j.dibacaMs }
      : b
        ? { persen: persenKuota(b.utilisasi), resetsAtS: b.resetsAt, dibaca: b.dibaca }
        : null;
    return {
      terbaca: status !== "tak_terbaca",
      utilisasiPersen: tampil ? tampil.persen : null,
      resetsAt: tampil ? new Date(tampil.resetsAtS * 1000).toISOString() : null,
      umurBacaanMs: tampil ? Math.max(0, now - tampil.dibaca) : null,
      ambang: this.ambangEfektif(),
      ambangTersimpan: this.ambangTersimpan(),
      plafon: this.o.plafon,
      status,
      probeSisaHariIni: this.o.anggaran.sisa(),
      probeMaksHarian: this.o.anggaran.maks,
    };
  }
}

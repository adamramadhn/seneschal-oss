/** Alasan tunda tetap penjadwal. Hanya kode ini yang diteruskan ke log/PWA. */
export const ALASAN_TUNDA = [
  "DIJEDA",
  /** Kuota mingguan ≥ ambang efektif (sesi baru ditahan; yang berjalan boleh selesai). Bukan jeda manual. */
  "KUOTA_AMBANG",
  /** Bacaan kuota tak segar/tak terbaca (gagal-tertutup, tanpa kunci manual). Bukan jeda manual. */
  "KUOTA_TAK_TERBACA",
  "PSI_CPU_TINGGI",
  "PSI_MEM_TINGGI",
  "PSI_TAK_TERBACA",
  "DISK_PENUH",
  "DISK_TAK_TERBACA",
  "BATAS_HARIAN_HABIS",
  "BATAS_HARIAN_RUSAK",
  "SLOT_PENUH",
  "SLOT_ANOMALI",
  "TASK_GANDA",
  /** Task/permintaan yang sesinya sedang berjalan (U1): tak dimulai dua kali. */
  "SEDANG_BERJALAN",
  /** Batas `mulai` per siklus (U1): PSI belum mencerminkan sesi yang baru dimulai. */
  "BATAS_SIKLUS",
  /** Entri antrean tak sesuai tipe (jenis tak dikenal, prioritas/urutan bukan bilangan terhingga). */
  "MASUKAN_TIDAK_VALID",
  /** Keadaan masukan penjadwal tak sesuai tipe (jeda/gerbang/harian/slot rusak): fail-closed. */
  "STATUS_TIDAK_VALID",
] as const;
export type AlasanTunda = (typeof ALASAN_TUNDA)[number];

export type KodeGalatPenjadwal =
  | "KONFIG_TIDAK_VALID"
  | "DIR_STATUS_TIDAK_VALID"
  | "TULIS_STATUS_GAGAL"
  | "SLOT_TERISI"
  | "ID_GANDA"
  | "UNIT_TAK_TERBACA"
  /** Unit sesi masih ada / tak terurai sesudah henti paksa (adaptor PWA, review #83 W1). */
  | "SLOT_ANOMALI"
  | "SYSTEMCTL_GAGAL"
  /** `harian-maks.json` rusak saat CLI `reset-harian` (#91 S3): tak ada yang ditulis. */
  | "MAKS_HARIAN_RUSAK";

export class GalatPenjadwal extends Error {
  constructor(
    readonly kode: KodeGalatPenjadwal,
    pesan: string,
  ) {
    super(pesan);
    this.name = "GalatPenjadwal";
  }
}

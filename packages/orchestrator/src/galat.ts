/** Kode galat tetap runner. Hanya kode ini yang diteruskan ke pemanggil/log, bukan teks stream. */
export type KodeGalat =
  | "ARGUMEN_TIDAK_VALID"
  | "DIR_LOG_TIDAK_VALID"
  | "BERKAS_LOG_ADA"
  | "BERKAS_STREAM_TIDAK_VALID"
  | "SPAWN_GAGAL"
  /** Rate limit langganan (`rate_limit_event` ditolak): menunda kerja, bukan kegagalan task. */
  | "BATAS_LAJU"
  /** S4: penjadwal dijeda pemilik di antara penjadwalan dan spawn: giliran tak dimulai (bukan galat task). */
  | "DIJEDA"
  /** Catatan review #86: alasan peluncur ikut (mis. `SPAWN_GAGAL:SLOT_AKTIF`, `SPAWN_GAGAL:ENOENT`). */
  | `SPAWN_GAGAL:${string}`
  | "BATAS_WAKTU"
  | "KELUAR_NON_NOL"
  | "TANPA_HASIL"
  | "SESI_TIDAK_COCOK"
  | "BARIS_TERLALU_PANJANG"
  | "HASIL_GAGAL"
  | "HASIL_GANDA"
  /** Stream dibaca hanya sebagian (batas byte/baris): result sesudah titik potong tak terlihat. */
  | "STREAM_TERPOTONG"
  | "DIBATALKAN"
  | "PENULIS_TERSISA"
  | "BRIEF_TIDAK_ADA"
  | "BRIEF_SYMLINK"
  | "BRIEF_GITLINK"
  | "BRIEF_BUKAN_BLOB"
  | "BRIEF_TERLALU_BESAR"
  | "BRIEF_GIT_GAGAL"
  /** Kriteria penerimaan tak muat utuh di brief reviewer (tak pernah dipotong diam-diam, review #84 W1). */
  | "KRITERIA_TERPOTONG"
  | "GALAT_INTERNAL";

export class GalatRunner extends Error {
  constructor(
    readonly kode: KodeGalat,
    pesan: string,
  ) {
    super(pesan);
    this.name = "GalatRunner";
  }
}

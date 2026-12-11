/** Kode galat tetap jembatan. Hanya kode ini yang sampai ke sesi, tak pernah teks/stack Cairn. */
export type KodeJembatan =
  | "KAP_TIDAK_SAH"
  | "PEER_DITOLAK"
  | "TOOL_DITOLAK"
  | "CAKUPAN_DITOLAK"
  | "LAJU_TERLAMPAUI"
  | "INPUT_TIDAK_VALID"
  | "CAIRN_GAGAL"
  | "PESAN_TERLALU_BESAR"
  /** Sisi daemon saat menerbitkan kapabilitas (argumen/berkas), bukan untuk sesi. */
  | "KAP_TIDAK_VALID";

export class GalatJembatan extends Error {
  constructor(
    readonly kode: KodeJembatan,
    pesan: string = kode,
  ) {
    super(pesan);
    this.name = "GalatJembatan";
  }
}

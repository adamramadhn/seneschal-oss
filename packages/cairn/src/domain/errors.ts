export type KodeError =
  | "TIDAK_TEROTENTIKASI"
  | "TERLARANG"
  | "TIDAK_DITEMUKAN"
  | "VALIDASI"
  | "KONFLIK"
  | "GERBANG"
  | "TERLALU_BESAR";

export const HTTP_STATUS: Record<KodeError, number> = {
  TIDAK_TEROTENTIKASI: 401,
  TERLARANG: 403,
  TIDAK_DITEMUKAN: 404,
  VALIDASI: 422,
  KONFLIK: 409,
  GERBANG: 409,
  TERLALU_BESAR: 413,
};

/** Error domain Cairn. `detail` ikut dikirim ke klien (mis. daftar ID pending penahan). */
export class CairnError extends Error {
  constructor(
    public readonly kode: KodeError,
    message: string,
    public readonly detail?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "CairnError";
  }
}

export const tidakDitemukan = (jenis: string, id: string) =>
  new CairnError("TIDAK_DITEMUKAN", `${jenis} ${id} tidak ditemukan`);
export const validasi = (pesan: string, detail?: Record<string, unknown>) =>
  new CairnError("VALIDASI", pesan, detail);
export const konflik = (pesan: string, detail?: Record<string, unknown>) =>
  new CairnError("KONFLIK", pesan, detail);
export const gerbang = (pesan: string, detail?: Record<string, unknown>) =>
  new CairnError("GERBANG", pesan, detail);

/** Kode galat tetap sisi git daemon. Hanya `kode` yang boleh diteruskan ke pekerja (N2), bukan stderr git. */
export type KodeGalatGit =
  | "ARGUMEN_TIDAK_VALID"
  | "DIR_TIDAK_VALID"
  | "BUNDLE_BUKAN_BERKAS"
  | "BUNDLE_TERLALU_BESAR"
  | "BUNDLE_RUSAK"
  | "REF_SALAH"
  | "BASIS_BUKAN_LELUHUR"
  | "TANPA_COMMIT"
  | "COMMIT_TERLALU_BANYAK"
  | "OBJEK_TERLALU_BANYAK"
  | "OBJEK_TERLALU_BESAR"
  | "TOTAL_TERLALU_BESAR"
  | "WORKFLOW_DILARANG"
  | "BATAS_MEMORI_TIDAK_ADA"
  | "FSCK_GAGAL"
  | "GIT_BATAS_WAKTU"
  | "GIT_KELUARAN_TERLALU_BESAR"
  | "PUSH_DITOLAK"
  | "GH_GAGAL"
  | "MERGE_DITOLAK"
  | "GIT_GAGAL";

export class GalatGit extends Error {
  constructor(
    readonly kode: KodeGalatGit,
    /** Hanya untuk log daemon (mis. potongan stderr git); JANGAN diteruskan ke pekerja. */
    readonly detail = "",
  ) {
    super(kode);
    this.name = "GalatGit";
  }
}

/**
 * Batas publik: galat apa pun yang bukan `GalatGit` (mkdtemp/fstat/read, TypeError spawn yang pesannya
 * memuat argv, dst.) menjadi `GIT_GAGAL` tanpa pesan mentah; `detail` hanya `code`/`name`.
 */
export function keGalatGit(e: unknown): GalatGit {
  if (e instanceof GalatGit) return e;
  const x = e as { code?: unknown; name?: unknown } | null;
  return new GalatGit("GIT_GAGAL", String(x?.code ?? x?.name ?? "galat"));
}

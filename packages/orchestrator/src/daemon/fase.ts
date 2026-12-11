/**
 * Mesin status alur task (§3), MURNI: tak membaca jam/berkas/jaringan. Fase:
 * `pekerja` (butuh sesi pekerja putaran n) → `ci` (PR head X menunggu CI) → `review` (butuh sesi reviewer)
 * → `pemilik` (kartu sensitif menunggu approval) → `antre` (di antrean merge Cairn) → `selesai`.
 * `berhenti` = terminal, dilaporkan ke pemilik dengan kode tetap (tak pernah dilanjutkan otomatis).
 */
export const FASE_ALUR = [
  "pekerja",
  "ci",
  "review",
  "pemilik",
  "antre",
  "selesai",
  "berhenti",
] as const;
export type FaseAlur = (typeof FASE_ALUR)[number];

/**
 * §3: perlu perbaikan → kembali ke pekerja, maks 3 putaran PERBAIKAN: putaran 0 (pertama) + 1..3 = paling
 * banyak 4 sesi pekerja per task, lalu `PUTARAN_HABIS`. Satu sumber untuk CHECK tabel `alur` (review #89 C3).
 */
export const MAKS_PUTARAN_ALUR = 3;
/**
 * Kegagalan infrastruktur berturut-turut dalam satu fase (sesi gagal, bundle ditolak, galat gh) sebelum
 * berhenti: 3, selaras batas sesi gagal perencana (review #89 S4; 2 = hanya satu ulang).
 */
export const MAKS_COBA_ALUR = 3;
/** Kode status daemon (tabel alur/sesi/permintaan): SATU pola, huruf besar (review #89 S1). */
export const RE_KODE_STATUS = /^[A-Z0-9_:.-]{1,128}$/;
const kodeSah = (x: unknown): x is string => typeof x === "string" && RE_KODE_STATUS.test(x);
/** Kode berawalan, dipotong 128 (semua awalan, bukan hanya `HALTED:`). */
const berawalan = (awalan: string, kode: string) => `${awalan}:${kode}`.slice(0, 128);

export interface Alur {
  task: string;
  repo: string;
  fase: FaseAlur;
  /** 0 = putaran pertama; 1..3 = putaran perbaikan. */
  putaran: number;
  /** Head X PR terakhir dari pekerja (basis putaran perbaikan); `null` sebelum PR pertama. */
  head: string | null;
  pr: number | null;
  /** Kode terakhir (sebab putaran baru / berhenti), kode tetap tanpa teks bebas. */
  kode: string | null;
  /** Kegagalan berturut-turut di fase ini. */
  coba: number;
}

export type PeristiwaAlur =
  | { jenis: "pr"; pr: number; head: string }
  | { jenis: "pekerja_gagal"; kode: string }
  /**
   * `head` (review #89 S3): hasil CI/putusan untuk head yang dinilai; head ≠ `alur.head` (hasil basi untuk
   * head lama) → `null`, jadi CAS (fase, putaran, coba) tak bisa ABA lewat hasil lama.
   */
  | { jenis: "ci_hijau"; head: string }
  | { jenis: "ci_gagal"; head: string; kode: string }
  | { jenis: "putusan"; head: string; putusan: "aman" | "perlu_perbaikan" | "tolak" }
  | { jenis: "review_gagal"; kode: string }
  | { jenis: "antre" }
  | { jenis: "ditolak_pemilik" }
  | { jenis: "pasca_gagal"; kode: string }
  /** #81 W2/S1: galat infrastruktur (CI tak terbaca, pasca-review sementara): ulang terbatas di fase itu. */
  | { jenis: "galat_sementara"; kode: string }
  /** #81 W1: catatan AMAN basi (kriteria/templat berubah): review X diulang. */
  | { jenis: "review_ulang" }
  /** #81 S3: butir gerbang deterministik (cakupan/TODO/KP-i) gagal untuk X: putaran perbaikan pekerja. */
  | { jenis: "pasca_perbaikan"; kode: string }
  /**
   * Galat PERMANEN untuk head/fase ini (brief/argumen tak sah, keluaran agent tak sah, spec/kontrak ditolak):
   * berhenti + lapor pemilik, tak dilanjutkan otomatis. `pekerja_gagal`/`review_gagal`/`galat_sementara`
   * hanya untuk galat infrastruktur (ulang ≤ `MAKS_COBA_ALUR`).
   */
  | { jenis: "gagal_permanen"; kode: string }
  /**
   * #90 S2: baca CI berhasil lagi sesudah galat baca CI (`galat_sementara` `CI:…`): coba direset, agar galat
   * yang terpisah oleh pemulihan tak menumpuk sampai berhenti. Hanya bila kode terakhir `CI:…`.
   */
  | { jenis: "pulih" }
  | { jenis: "merged" }
  | { jenis: "halted"; kode: string }
  /**
   * Task berstatus akhir `dibatalkan` di Cairn (pemilik/system menutupnya): alur non-terminal mana pun
   * berhenti dengan `KODE_TASK_DIBATALKAN` dan tak pernah dilanjutkan (sesi yang masih berjalan dibatalkan
   * pemanggil; peristiwanya sesudah itu tak berlaku karena fase terminal).
   */
  | { jenis: "dibatalkan" };

/** Kode berhenti alur untuk task yang dibatalkan di Cairn (bukan insiden: tanpa alarm). */
export const KODE_TASK_DIBATALKAN = "TASK_DIBATALKAN";

const RE_SHA = /^[0-9a-f]{40}$/;
const RE_TASK = /^T-[1-9][0-9]{0,8}$/;
const RE_REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;
const bulat = (x: unknown, min = 0, maks = Number.MAX_SAFE_INTEGER): x is number =>
  Number.isSafeInteger(x) && (x as number) >= min && (x as number) <= maks;

/** Bentuk alur sah (review #89 C4): dipakai `transisiAlur` (masukan) dan `StatusDaemon` (keluaran). */
export function alurSah(a: unknown): a is Alur {
  if (typeof a !== "object" || a === null) return false;
  const x = a as Record<string, unknown>;
  return (
    typeof x.task === "string" &&
    RE_TASK.test(x.task) &&
    typeof x.repo === "string" &&
    RE_REPO.test(x.repo) &&
    (FASE_ALUR as readonly unknown[]).includes(x.fase) &&
    bulat(x.putaran, 0, MAKS_PUTARAN_ALUR) &&
    (x.head === null || (typeof x.head === "string" && RE_SHA.test(x.head))) &&
    (x.pr === null || bulat(x.pr, 1)) &&
    (x.kode === null || kodeSah(x.kode)) &&
    bulat(x.coba)
  );
}
/** Fase tempat peristiwa sah; peristiwa di fase lain = tak berlaku (bukan galat diam-diam). */
const SAH_DI: Readonly<Record<PeristiwaAlur["jenis"], readonly FaseAlur[]>> = {
  pr: ["pekerja"],
  pekerja_gagal: ["pekerja"],
  ci_hijau: ["ci"],
  ci_gagal: ["ci"],
  putusan: ["review"],
  review_gagal: ["review"],
  antre: ["pemilik"],
  ditolak_pemilik: ["pemilik"],
  pasca_gagal: ["pemilik"],
  galat_sementara: ["ci", "pemilik"],
  review_ulang: ["pemilik"],
  pasca_perbaikan: ["pemilik"],
  gagal_permanen: ["pekerja", "ci", "review", "pemilik"],
  pulih: ["ci", "pemilik"],
  merged: ["antre"],
  halted: ["antre"],
  dibatalkan: ["pekerja", "ci", "review", "pemilik", "antre"],
};

/** Kunci persis tiap jenis peristiwa (#89 N2): kunci kurang/lebih = bentuk salah → `null`. */
const KUNCI: Readonly<Record<PeristiwaAlur["jenis"], readonly string[]>> = {
  pr: ["head", "jenis", "pr"],
  pekerja_gagal: ["jenis", "kode"],
  ci_hijau: ["head", "jenis"],
  ci_gagal: ["head", "jenis", "kode"],
  putusan: ["head", "jenis", "putusan"],
  review_gagal: ["jenis", "kode"],
  antre: ["jenis"],
  ditolak_pemilik: ["jenis"],
  pasca_gagal: ["jenis", "kode"],
  galat_sementara: ["jenis", "kode"],
  review_ulang: ["jenis"],
  pasca_perbaikan: ["jenis", "kode"],
  gagal_permanen: ["jenis", "kode"],
  pulih: ["jenis"],
  merged: ["jenis"],
  halted: ["jenis", "kode"],
  dibatalkan: ["jenis"],
};
const shaSah = (x: unknown): x is string => typeof x === "string" && RE_SHA.test(x);

/** Bentuk peristiwa sah (#89 N2): objek polos, kunci persis jenisnya, tipe tiap nilai. */
function peristiwaSah(p: unknown): p is PeristiwaAlur {
  if (typeof p !== "object" || p === null || Array.isArray(p)) return false;
  const x = p as Record<string, unknown>;
  const jenis = x.jenis;
  if (typeof jenis !== "string" || !Object.hasOwn(KUNCI, jenis)) return false;
  const k = Object.keys(x).sort();
  const harap = KUNCI[jenis as PeristiwaAlur["jenis"]];
  if (k.length !== harap.length || k.some((n, i) => n !== harap[i])) return false;
  if ("kode" in x && !kodeSah(x.kode)) return false;
  if ("head" in x && !shaSah(x.head)) return false;
  if ("pr" in x && !bulat(x.pr, 1)) return false;
  return true;
}

const berhenti = (a: Alur, kode: string): Alur => ({ ...a, fase: "berhenti", kode, coba: 0 });

/** Putaran perbaikan berikutnya (basis = head X terakhir), atau berhenti bila putaran habis. */
const putaranBaru = (a: Alur, kode: string): Alur =>
  a.putaran + 1 > MAKS_PUTARAN_ALUR
    ? berhenti(a, "PUTARAN_HABIS")
    : { ...a, fase: "pekerja", putaran: a.putaran + 1, kode, coba: 0 };

const gagalLagi = (a: Alur, kode: string): Alur =>
  a.coba + 1 >= MAKS_COBA_ALUR ? berhenti(a, kode) : { ...a, coba: a.coba + 1, kode };

/**
 * Transisi satu peristiwa. Kembalian `null` = peristiwa tak berlaku di fase itu atau berbentuk salah
 * (pemanggil mencatat dan tak mengubah status): tak pernah menebak. Fase terminal tak pernah berubah.
 */
export function transisiAlur(a: Alur, p: PeristiwaAlur): Alur | null {
  // `Object.hasOwn` di `peristiwaSah`: `__proto__`/`constructor` bukan jenis peristiwa.
  if (!peristiwaSah(p) || !alurSah(a) || !SAH_DI[p.jenis].includes(a.fase)) return null;
  // #89 S3/N1: hasil CI/putusan WAJIB membawa head dari sumbernya, dan head itu = head alur (bukan basi).
  if (
    (p.jenis === "ci_hijau" || p.jenis === "ci_gagal" || p.jenis === "putusan") &&
    p.head !== a.head
  )
    return null;
  switch (p.jenis) {
    case "pr":
      // 1 task = 1 PR (§5.4): putaran perbaikan wajib PR yang sama.
      if (a.pr !== null && a.pr !== p.pr) return berhenti(a, "PR_BEDA");
      // #89 N3: putaran perbaikan tanpa commit baru (head sama dengan X sebelumnya) → berhenti.
      if (a.putaran >= 1 && p.head === a.head) return berhenti(a, "HEAD_SAMA");
      return { ...a, fase: "ci", pr: p.pr, head: p.head, kode: null, coba: 0 };
    case "pekerja_gagal":
    case "review_gagal":
      return gagalLagi(a, p.kode);
    case "ci_hijau":
      return { ...a, fase: "review", kode: null, coba: 0 };
    case "ci_gagal":
      return putaranBaru(a, berawalan("CI", p.kode));
    case "putusan":
      if (p.putusan === "aman") return { ...a, fase: "pemilik", kode: null, coba: 0 };
      if (p.putusan === "perlu_perbaikan") return putaranBaru(a, "REVIEW:PERLU_PERBAIKAN");
      // C2 (keputusan, §3): `tolak` = arah/pendekatan salah, bukan perbaikan kecil: putaran perbaikan dengan
      // spec yang sama tak akan menolong → berhenti dan dilaporkan ke pemilik (spec diubah / task dibatalkan).
      if (p.putusan === "tolak") return berhenti(a, "REVIEW:TOLAK");
      return null;
    case "antre":
      return { ...a, fase: "antre", kode: null, coba: 0 };
    case "ditolak_pemilik":
      return berhenti(a, "SENSITIF_DITOLAK");
    case "pasca_gagal":
    case "gagal_permanen":
      return berhenti(a, p.kode);
    case "galat_sementara":
      return gagalLagi(a, p.kode);
    case "review_ulang":
      return { ...a, fase: "review", kode: "REVIEW_BASI", coba: 0 };
    case "pasca_perbaikan":
      return putaranBaru(a, berawalan("GERBANG", p.kode));
    case "pulih":
      return a.coba > 0 && a.kode?.startsWith("CI:") ? { ...a, coba: 0, kode: null } : null;
    case "merged":
      return { ...a, fase: "selesai", kode: null, coba: 0 };
    case "halted":
      return berhenti(a, berawalan("HALTED", p.kode));
    case "dibatalkan":
      return berhenti(a, KODE_TASK_DIBATALKAN);
  }
}

/** Alur baru untuk task `build` yang ditemukan daemon. */
export const alurBaru = (task: string, repo: string): Alur => ({
  task,
  repo,
  fase: "pekerja",
  putaran: 0,
  head: null,
  pr: null,
  kode: null,
  coba: 0,
});

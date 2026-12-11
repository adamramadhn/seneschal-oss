import type { Pemeriksa } from "./gerbang.js";
import { parentSah } from "./merge.js";
import * as v from "./validasi.js";

/** Catatan yang ditulis daemon saat IA SENDIRI membuat update-merge M (`merge-tree` + `commit-tree`). */
export interface CatatanUpdateMerge {
  /** SHA M. */
  sha: string;
  /** Head yang di-merge dengan `main` (harus X yang di-review; rantai = head ini sendiri update-merge). */
  dariHead: string;
  /** Ujung `main` yang di-merge. */
  main: string;
  /** `merge-tree --write-tree` tanpa konflik. */
  bersih: boolean;
  /** Waktu M dibuat (ms); awal batas tunggu CI untuk M. */
  dibuatMs: number;
}

export interface FaktaUpdateMerge {
  /** Parent head menurut mirror, berurutan. */
  parentM: readonly string[];
  /** Ujung `main` terverifikasi saat ini. */
  ujungMain: string;
  /** Catatan daemon untuk head; `null` bila bukan buatan daemon (atau catatan hilang → fail-closed). */
  catatan: CatatanUpdateMerge | null;
}

export const KODE_PUTUSAN_BERLAKU = [
  "UPDATE_BUKAN_MERGE_COMMIT",
  "UPDATE_PARENT1_SALAH",
  "UPDATE_PARENT2_SALAH",
  "UPDATE_TIDAK_DICATAT",
  "UPDATE_TIDAK_BERSIH",
  "MASUKAN_TIDAK_VALID",
] as const;
export type KodePutusanBerlaku = (typeof KODE_PUTUSAN_BERLAKU)[number];

function nilaiBerlaku(
  x: string,
  m: string,
  fakta: FaktaUpdateMerge,
): v.Putusan<KodePutusanBerlaku> {
  const diReview = v.shaNilai(x);
  const head = v.shaNilai(m);
  // Fakta divalidasi LENGKAP walau head == X: masukan rusak tak pernah lolos.
  const f = v.objek(fakta);
  const main = v.sha(f, "ujungMain");
  const p = parentSah(v.baca(f, "parentM"), head);
  const c = v.baca(f, "catatan");
  const o = c === null ? null : v.objek(c);
  const catatan = o && {
    sha: v.sha(o, "sha"),
    dariHead: v.sha(o, "dariHead"),
    main: v.sha(o, "main"),
    bersih: v.bool(o, "bersih"),
  };
  const gagal = (kode: KodePutusanBerlaku) => ({ lolos: false, kode }) as const;
  if (head === diReview) return { lolos: true };
  if (p.length !== 2) return gagal("UPDATE_BUKAN_MERGE_COMMIT");
  // Rantai (M2^1 == M1, bukan X) jatuh di sini: hanya SHA yang di-review yang sah sebagai ^1 (R5).
  if (p[0] !== diReview) return gagal("UPDATE_PARENT1_SALAH");
  if (p[1] !== main) return gagal("UPDATE_PARENT2_SALAH");
  if (!catatan || catatan.sha !== head || catatan.dariHead !== diReview || catatan.main !== main)
    return gagal("UPDATE_TIDAK_DICATAT");
  if (catatan.bersih !== true) return gagal("UPDATE_TIDAK_BERSIH");
  return { lolos: true };
}

/**
 * Apakah putusan reviewer (atau approval sensitif) untuk SHA `x` berlaku pada head `m` (§5.3, murni).
 * Berlaku hanya bila `m == x`, atau `m` update-merge sah: tepat 2 parent, `m^1 == x`, `m^2 ==` ujung
 * `main` terverifikasi, dan `m` dibuat + dicatat daemon dari `x` dan ujung `main` itu dengan merge
 * bersih. Rantai update-merge tidak sah (review diulang, R5). Tak pernah melempar.
 */
export function putusanBerlaku(
  x: string,
  m: string,
  fakta: FaktaUpdateMerge,
): v.Putusan<KodePutusanBerlaku> {
  return v.amankan(() => nilaiBerlaku(x, m, fakta), v.TIDAK_VALID);
}

/** Himpunan string sama persis (tanpa normalisasi); masukan rusak/kosong-salah tipe → `false`. */
export function himpunanSama(a: unknown, b: unknown): boolean {
  return v.amankan(() => {
    const [x, y] = [a, b].map((d) => v.daftar(d, 0, 10_000));
    if (![...(x ?? []), ...(y ?? [])].every((s) => typeof s === "string")) return false;
    const [sx, sy] = [new Set(x), new Set(y)];
    return sx.size === sy.size && [...sx].every((s) => sy.has(s));
  }, false);
}

/** Putusan reviewer (M3b): `true` hanya bila ada putusan AMAN DIMERGE dari sesi bukan penulis untuk SHA persis. */
export interface SumberReviewer {
  aman(task: string, sha: string): Promise<boolean>;
}

/** Data approval sensitif (§5.4): berkas sensitif diff (M3a) dan kartu sah untuk SHA (M3c). */
export interface SumberSensitif {
  /** Berkas sensitif (K6 + N7) di diff basis...`sha`. */
  berkas(task: string, sha: string): Promise<readonly string[]>;
  /** Berkas di kartu approval sensitif yang sah (terakhir, `system`, disetujui) untuk SHA; `null` = tak ada. */
  kartu(task: string, sha: string): Promise<readonly string[] | null>;
}

/** Butir 3: putusan AMAN untuk X yang di-review, berlaku pada head (langsung atau update-merge sah). */
export function pemeriksaReviewer(s: SumberReviewer): Pemeriksa {
  return async (f) => {
    if ((await s.aman(f.task, f.direview)) !== true)
      return { lolos: false, kode: "REVIEWER_BELUM_AMAN" };
    return putusanBerlaku(f.direview, f.sha, f.updateMerge);
  };
}

/**
 * Butir 5: tanpa berkas sensitif di diff head → lolos. Ada → wajib kartu sah untuk X dan himpunan berkas
 * sensitif diff head SAMA dengan kartu X (§5.3), serta head = X atau update-merge sah dari X.
 */
export function pemeriksaSensitif(s: SumberSensitif): Pemeriksa {
  return async (f) => {
    const berkas = await s.berkas(f.task, f.sha);
    if (!Array.isArray(berkas)) return { lolos: false, kode: "SENSITIF_DATA_RUSAK" };
    if (berkas.length === 0) return { lolos: true };
    const kartu = await s.kartu(f.task, f.direview);
    if (kartu === null) return { lolos: false, kode: "SENSITIF_TANPA_APPROVAL" };
    if (!himpunanSama(berkas, kartu)) return { lolos: false, kode: "SENSITIF_BERKAS_BEDA" };
    return putusanBerlaku(f.direview, f.sha, f.updateMerge);
  };
}

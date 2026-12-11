import { entriSah, type FaktaDiff } from "./diff.js";
import {
  type Anggaran,
  AnggaranHabis,
  anggaranBaru,
  cocokSalahSatu,
  type Glob,
  kompilasiGlob,
} from "./glob.js";

/**
 * Cakupan dari kartu kontrak (`cakupan.berkas[]` glob, `cakupan.maks_baris`). Pemilihan cakupan yang
 * berlaku (kontrak task sendiri, atau entri anak di snapshot `approval.anak` induk, §5.5 butir 6) = M3c.
 */
export interface Cakupan {
  berkas: readonly string[];
  /** Bawaan 400 (§5.1 butir 4). */
  maks_baris?: number;
}

/** Lockfile: tak dihitung ke batas baris (selalu sensitif, jadi tetap dilihat pemilik). */
export const POLA_LOCKFILE: readonly string[] = Object.freeze([
  "**/pnpm-lock.yaml",
  "**/package-lock.json",
  "**/npm-shrinkwrap.json",
  "**/yarn.lock",
  "**/bun.lock",
  "**/bun.lockb",
]);
/** Tes: dihitung dengan bobot 1/`BOBOT_TES` ke batas YANG SAMA dengan kode (bukan anggaran terpisah). */
export const POLA_TES: readonly string[] = Object.freeze([
  "**/*.test.*",
  "**/*.spec.*",
  "**/__tests__/**",
  "test/**",
  "tests/**",
  "packages/*/test/**",
  "packages/*/tests/**",
]);
export const BOBOT_TES = 4;
/** Ukuran berkas = maks(baris, ⌈karakter/120⌉): satu baris raksasa tak bisa mengakali batas. */
export const KARAKTER_PER_BARIS = 120;

// Peka huruf (W4): `src/**` tidak meloloskan `SRC/x.ts`/`\u017Frc/x.ts`, `TEST/` bukan tes.
const peka = (p: string) => kompilasiGlob(p) as Glob;
const LOCKFILE = POLA_LOCKFILE.map(peka);
const TES = POLA_TES.map(peka);

export type HasilCakupan =
  | { lolos: true; baris: number; barisTes: number }
  | { lolos: false; kode: "CAKUPAN_KELUAR"; berkas: string[] }
  | {
      lolos: false;
      kode: "UKURAN_LEBIH";
      baris: number;
      barisTes: number;
      maks: number;
      /** Berkas yang ukurannya tak terhitung (biner/ber-NUL): selalu melebihi batas. */
      takTerhitung: string[];
    }
  | { lolos: false; kode: "CAKUPAN_TIDAK_VALID" | "FAKTA_TIDAK_VALID" | "ANGGARAN_HABIS" };

/**
 * §5.1 butir 4 (murni). SETIAP path diff (rename = dua path) wajib cocok PEKA HURUF dengan satu glob
 * `cakupan.berkas`, termasuk tes, lockfile, dan entri aneh; daftar keluar dilaporkan terurut. Ukuran
 * berkas = maks(baris tambah + hapus, ⌈karakter/120⌉). Di luar lockfile/tes: jumlah ≤ `maks_baris`
 * (bawaan 400), dengan baris tes berbobot 1/4: baris + ⌈baris tes/4⌉ ≤ maks. Entri aneh apa pun
 * (biner, ber-NUL, symlink, submodule, mode, path aneh) tak terhitung → `UKURAN_LEBIH`.
 * Cakupan kosong/rusak, glob tak valid, atau maks bukan bilangan bulat 1..100000 → `CAKUPAN_TIDAK_VALID`.
 * Total langkah pencocokan glob dibatasi `MAKS_LANGKAH_GLOB`; habis → `ANGGARAN_HABIS` (gagal-tertutup).
 */
export function evaluasiCakupan(f: FaktaDiff, c: Cakupan): HasilCakupan {
  try {
    return evaluasi(f, c, anggaranBaru());
  } catch (x) {
    if (x instanceof AnggaranHabis) return { lolos: false, kode: "ANGGARAN_HABIS" };
    throw x;
  }
}

function evaluasi(f: FaktaDiff, c: Cakupan, a: Anggaran): HasilCakupan {
  const berkas = c?.berkas;
  const maks = c?.maks_baris ?? 400;
  if (!Array.isArray(berkas) || berkas.length === 0 || berkas.length > 1000)
    return { lolos: false, kode: "CAKUPAN_TIDAK_VALID" };
  if (!Number.isSafeInteger(maks) || maks < 1 || maks > 100_000)
    return { lolos: false, kode: "CAKUPAN_TIDAK_VALID" };
  const pola = berkas.map((p) => kompilasiGlob(p));
  if (pola.some((p) => p === null)) return { lolos: false, kode: "CAKUPAN_TIDAK_VALID" };
  if (!Array.isArray(f?.entri)) return { lolos: false, kode: "FAKTA_TIDAK_VALID" };
  const keluar = new Set<string>();
  const takTerhitung = new Set<string>();
  let baris = 0;
  let barisTes = 0;
  for (const e of f.entri) {
    if (!entriSah(e)) return { lolos: false, kode: "FAKTA_TIDAK_VALID" };
    if (!cocokSalahSatu(e.path, pola as Glob[], a)) keluar.add(e.path);
    const ukuran = Math.max(e.tambah + e.hapus, Math.ceil(e.byteBerubah / KARAKTER_PER_BARIS));
    // Semua entri aneh (biner, ber-NUL, symlink, submodule, mode, path aneh) tak terhitung (§10.3 Y2).
    if (e.aneh.length > 0) takTerhitung.add(e.path);
    else if (cocokSalahSatu(e.path, LOCKFILE, a)) continue;
    else if (cocokSalahSatu(e.path, TES, a)) barisTes += ukuran;
    else baris += ukuran;
  }
  if (keluar.size > 0) return { lolos: false, kode: "CAKUPAN_KELUAR", berkas: [...keluar].sort() };
  if (takTerhitung.size > 0 || baris + Math.ceil(barisTes / BOBOT_TES) > maks)
    return {
      lolos: false,
      kode: "UKURAN_LEBIH",
      baris,
      barisTes,
      maks,
      takTerhitung: [...takTerhitung].sort(),
    };
  return { lolos: true, baris, barisTes };
}

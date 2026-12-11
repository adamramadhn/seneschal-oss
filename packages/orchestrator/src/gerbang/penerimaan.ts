import { POLA_TES } from "./cakupan.js";
import { entriSah, type FaktaDiff } from "./diff.js";
import {
  type Anggaran,
  AnggaranHabis,
  anggaranBaru,
  cocokSalahSatu,
  type Glob,
  kompilasiGlob,
} from "./glob.js";

/** Batas kriteria per task (sama dengan `kartuSpec`, 1..50). */
export const MAKS_KRITERIA = 50;
/** Penanda kriteria ke-i di tes: `KP-<i>` (ASCII persis, tanpa nol di depan). */
export const penandaKriteria = (i: number): string => `KP-${i}`;
// Batas kiri/kanan: bukan bagian dari token lain, termasuk huruf/angka Unicode (`XKP-1`, `éKP-1`, `KP-1x`,
// `KP-1-x`, `KP-1.5` tak dihitung; `KP-10` bukan `KP-1`). `KP-1:`, `KP-1 `, `"KP-1"`, `KP-1.` (akhir kalimat) dihitung.
// #84 C2: tanda kombinasi (\p{M}) dan karakter format/zero-width (\p{Cf}) di tepi juga memutus penanda.
const RE_PENANDA =
  /(?<![\p{L}\p{N}\p{M}\p{Cf}_-])KP-([1-9][0-9]?)(?![\p{L}\p{N}\p{M}\p{Cf}_-]|\.\p{N})/gu;

export type HasilPenerimaan =
  | { lolos: true }
  | { lolos: false; kode: "PENERIMAAN_KRITERIA_TIDAK_ADA" | "FAKTA_TIDAK_VALID" | "ANGGARAN_HABIS" }
  | { lolos: false; kode: "PENERIMAAN_TES_TIDAK_ADA" | "PENERIMAAN_TAK_DINAMAI"; hilang: number[] };

const TES = POLA_TES.map((p) => kompilasiGlob(p) as Glob);
/**
 * #77 S2: berkas yang BENAR-BENAR dijalankan CI repo itu (konfigurasi vitest repo). seneschal: tiap paket
 * `include: ["test/**\/*.test.ts"]` → `packages/*\/test/**\/*.test.ts`. Repo lain: bawaan vitest
 * (`*.test.*`/`*.spec.*` berekstensi kode); WAJIB diselaraskan dengan konfigurasi CI repo itu sebelum
 * repo diaktifkan di antrean (hermes-client: sebelum M7).
 */
const KODE = ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"];
const POLA_CI_BAWAAN = KODE.flatMap((x) => [`**/*.test.${x}`, `**/*.spec.${x}`]);
export const POLA_TES_CI: ReadonlyMap<string, readonly string[]> = new Map([
  ["adamramadhn/seneschal", Object.freeze(["packages/*/test/**/*.test.ts"])],
  // Nama baru sesudah repo dipindah (publik): sama persis. hermes-client(-oss) memakai bawaan.
  ["adamramadhn/seneschal-oss", Object.freeze(["packages/*/test/**/*.test.ts"])],
]);
const CI = new Map(
  [...POLA_TES_CI].map(([r, p]) => [r, p.map((x) => kompilasiGlob(x) as Glob)] as const),
);
const CI_BAWAAN = POLA_CI_BAWAAN.map((p) => kompilasiGlob(p) as Glob);
/**
 * #77 S2: berkas tes yang DIHITUNG butir 7 = `POLA_TES` DAN ekstensi kode yang dijalankan runner tes, di
 * luar data uji (fixture, snapshot, dokumen). `docs/x.test.md`, `test/fixtures/a.test.ts`,
 * `__snapshots__/x.test.ts.snap` tak menamai kriteria.
 */
export const RE_TES_PENERIMAAN = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const RE_DATA_UJI = /(?:^|\/)(?:fixtures?|__fixtures__|__snapshots__|__mocks__|docs)(?:\/|$)/;
/** Baris yang seluruhnya komentar: penanda di sini tak menamai tes (#77 S1). */
const RE_KOMENTAR = /^\s*(?:\/\/|\/\*|\*|#|<!--)/;
/** Tes yang dilewati/belum ada: `it.skip`, `test.todo`, `xit`, `describe.skipIf`, … (#77 S1). */
const RE_DILEWATI =
  /\b(?:x(?:it|test|describe)|(?:it|test|describe|suite|bench)(?:\s*\.\s*concurrent)?\s*\.\s*(?:skip|todo|skipIf|runIf|fails))\b|\{\s*skip\s*:\s*true\b/;

/**
 * §5.1 butir 7 (murni, deterministik): kartu spec efektif memuat kriteria penerimaan 1..N, dan diff
 * `basis...head` WAJIB menambahkan, di berkas tes (`POLA_TES`, peka huruf) yang bukan entri aneh, baris
 * yang menamai SETIAP kriteria dengan penanda `KP-<i>` (mis. `it("KP-2: body > 64 KiB → 413", …)`).
 * Kecocokan isi tes dengan kriteria dinilai reviewer (brief reviewer butir 5, gerbang butir 3); butir ini
 * hanya memastikan tes yang menamai tiap kriteria ADA di PR, jadi PR tanpa tes penerimaan tak pernah lolos.
 * Hanya berkas tes yang dijalankan CI repo (`POLA_TES_CI`; tanpa `repo` = pola bawaan vitest) dihitung.
 * Penanda di berkas bukan tes kode (`RE_TES_PENERIMAAN`; fixture/snapshot/docs tidak), di baris yang dihapus,
 * di baris komentar penuh, di tes yang dilewati (`skip`/`todo`/`xit`/…), atau di entri aneh tak dihitung.
 * Ini heuristik penyaring, BUKAN bukti tes berjalan: reviewer wajib menilai tes tiap `KP-i` benar-benar
 * dijalankan CI dan menguji kriterianya (brief reviewer v4 butir 6, gerbang butir 3).
 * Kriteria kosong/lebih dari 50/bukan teks → `PENERIMAAN_KRITERIA_TIDAK_ADA`. Tak pernah melempar.
 */
export function evaluasiPenerimaan(
  f: FaktaDiff,
  kriteria: unknown,
  repo?: string,
): HasilPenerimaan {
  try {
    return evaluasi(f, kriteria, anggaranBaru(), (repo && CI.get(repo)) || CI_BAWAAN);
  } catch (x) {
    if (x instanceof AnggaranHabis) return { lolos: false, kode: "ANGGARAN_HABIS" };
    return { lolos: false, kode: "FAKTA_TIDAK_VALID" };
  }
}

function evaluasi(
  f: FaktaDiff,
  kriteria: unknown,
  a: Anggaran,
  ci: readonly Glob[],
): HasilPenerimaan {
  if (
    !Array.isArray(kriteria) ||
    kriteria.length === 0 ||
    kriteria.length > MAKS_KRITERIA ||
    !kriteria.every((k) => typeof k === "string" && k.trim() !== "")
  )
    return { lolos: false, kode: "PENERIMAAN_KRITERIA_TIDAK_ADA" };
  if (!Array.isArray(f?.entri)) return { lolos: false, kode: "FAKTA_TIDAK_VALID" };
  const dinamai = new Set<number>();
  let adaTes = false;
  for (const e of f.entri) {
    if (!entriSah(e)) return { lolos: false, kode: "FAKTA_TIDAK_VALID" };
    if (e.aneh.length > 0 || e.status === "D") continue;
    if (!RE_TES_PENERIMAAN.test(e.path) || RE_DATA_UJI.test(e.path)) continue;
    if (!cocokSalahSatu(e.path, TES, a) || !cocokSalahSatu(e.path, ci, a)) continue;
    adaTes = true;
    for (const baris of e.barisTambah) {
      if (typeof baris !== "string") return { lolos: false, kode: "FAKTA_TIDAK_VALID" };
      if (RE_KOMENTAR.test(baris) || RE_DILEWATI.test(baris)) continue;
      for (const m of baris.matchAll(RE_PENANDA)) dinamai.add(Number(m[1]));
    }
  }
  const hilang = kriteria.map((_, i) => i + 1).filter((i) => !dinamai.has(i));
  if (hilang.length === 0) return { lolos: true };
  return {
    lolos: false,
    kode: adaTes ? "PENERIMAAN_TAK_DINAMAI" : "PENERIMAAN_TES_TIDAK_ADA",
    hilang,
  };
}

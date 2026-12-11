/**
 * Cabang base repo yang dikelola Seneschal: SATU sumber untuk mirror (`segarkanMirror`, `bundleBasis`,
 * `bundleKarantina`), klien PR (`bukaPR` base), antrean Cairn (`enqueue` base), metadata PR (gerbang butir 8,
 * `PR_BASE_SALAH`), CI (event push/PR terikat base), dan konfirmasi merge (susulan #96/#99). Base selain
 * `main` BELUM didukung: mengubah konstanta ini mengubah semua tempat sekaligus, tak ada konfigurasi per
 * repo (gerbang dan antrean menilai satu base yang sama).
 */
export const CABANG_BASE = "main";

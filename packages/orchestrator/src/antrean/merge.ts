import * as v from "./validasi.js";

type Putusan<K extends string> = v.Putusan<K>;

/** Parent commit dari mirror (`git rev-list --parents -n1`/`%P`), berurutan: indeks 0 = `^1`. */
export function parentSah(x: unknown, diri: string): string[] {
  const p = v.daftar(x, 0, 64).map((s) => {
    if (typeof s !== "string" || !v.RE_SHA_GERBANG.test(s) || s === diri) throw new v.TakValid();
    return s;
  });
  if (new Set(p).size !== p.length) throw new v.TakValid();
  return p;
}

export interface MasukanPascaMerge {
  /** SHA merge commit yang dibuat GitHub. */
  mergeSha: string;
  /** Parent `mergeSha` menurut mirror, berurutan. */
  parent: readonly string[];
  /** Ujung `main` yang diverifikasi daemon sebelum `gh pr merge`. */
  mainTerverifikasi: string;
  /** Head PR yang lolos gerbang (yang diberikan ke `--match-head-commit`). */
  headLolos: string;
}

export const KODE_PASCA_MERGE = [
  "MERGE_BUKAN_MERGE_COMMIT",
  "MERGE_PARENT_TERTUKAR",
  "MERGE_PARENT1_SALAH",
  "MERGE_PARENT2_SALAH",
  "MASUKAN_TIDAK_VALID",
] as const;
export type KodePascaMerge = (typeof KODE_PASCA_MERGE)[number];

function nilaiPascaMerge(m: MasukanPascaMerge): Putusan<KodePascaMerge> {
  const o = v.objek(m);
  const merge = v.sha(o, "mergeSha");
  const main = v.sha(o, "mainTerverifikasi");
  const head = v.sha(o, "headLolos");
  if (main === head || merge === main || merge === head) throw new v.TakValid();
  const p = parentSah(v.baca(o, "parent"), merge);
  if (p.length !== 2) return { lolos: false, kode: "MERGE_BUKAN_MERGE_COMMIT" };
  if (p[0] === head && p[1] === main) return { lolos: false, kode: "MERGE_PARENT_TERTUKAR" };
  if (p[0] !== main) return { lolos: false, kode: "MERGE_PARENT1_SALAH" };
  if (p[1] !== head) return { lolos: false, kode: "MERGE_PARENT2_SALAH" };
  return { lolos: true };
}

/**
 * Cek pasca-merge R4 (§5.3, fungsi murni). Lolos hanya bila `mergeSha` tepat 2 parent,
 * `^1 == mainTerverifikasi`, `^2 == headLolos`. Tidak lolos → pemanggil `halted` + alarm ke pemilik
 * (`main` sudah berubah; pemilik yang memutuskan revert, §6.2). Tak pernah melempar.
 */
export function cekPascaMerge(m: MasukanPascaMerge): Putusan<KodePascaMerge> {
  return v.amankan(() => nilaiPascaMerge(m), v.TIDAK_VALID);
}

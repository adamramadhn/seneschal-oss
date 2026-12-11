/**
 * Glob path untuk gerbang (§5.1 butir 4–5), sengaja kecil dan tanpa dependensi:
 * `**` = nol atau lebih segmen, `*` = nol atau lebih karakter dalam satu segmen, `?` = satu karakter
 * (bukan `/`). Pola selalu dicocokkan dengan path PENUH dari akar repo. Kurung siku/kurawal/backslash,
 * `.`/`..`, segmen kosong, `/` di awal/akhir, karakter kontrol/format → pola tidak valid (`null`).
 *
 * TANPA RegExp: pencocokan iteratif dengan satu titik mundur (per segmen untuk `**`, per karakter untuk
 * `*`), jadi waktunya polinomial (≤ panjang pola × panjang path), bukan eksponensial (ReDoS). Pola
 * datang dari kartu kontrak dan `sensitif_tambahan` reviewer, jadi dianggap tak tepercaya.
 *
 * `abaikanHuruf` (hanya untuk daftar SENSITIF): huruf dilipat lebar (`toUpperCase().toLowerCase()`,
 * mis. `\u017F` → `s`), jadi lebih banyak path tertangkap. Cakupan dan pembebasan ukuran memakai mode
 * bawaan yang PEKA huruf: `src/**` tidak meloloskan `SRC/x.ts` atau `\u017Frc/x.ts`.
 * Catatan: pelipatan bisa mengubah panjang (`\u00DF` → `ss`), jadi pada mode `abaikanHuruf` satu `?` di
 * pola bisa mencocokkan bagian dari hasil lipatan; ini hanya MEMPERLUAS daftar sensitif (gagal-tertutup).
 */
export interface Glob {
  segmen: readonly string[];
  abaikanHuruf: boolean;
}

const RE_POLA_SAH = /^[^\p{Cc}\p{Cf}[\]{}\\]+$/u;
const lipat = (s: string) => s.toUpperCase().toLowerCase();

export function polaSah(pola: unknown): pola is string {
  if (typeof pola !== "string" || pola.length === 0 || pola.length > 512) return false;
  if (!RE_POLA_SAH.test(pola)) return false;
  // `**` hanya sah sebagai segmen utuh (`***`, `a**b` → tidak valid).
  return pola
    .split("/")
    .every((s) => s !== "" && s !== "." && s !== ".." && (s === "**" || !s.includes("**")));
}

/** Pola → `Glob` (`null` bila tidak valid). */
export function kompilasiGlob(pola: unknown, o: { abaikanHuruf?: boolean } = {}): Glob | null {
  if (!polaSah(pola)) return null;
  const abaikanHuruf = o.abaikanHuruf === true;
  const segmen = pola.split("/").map((s) => (s === "**" || !abaikanHuruf ? s : lipat(s)));
  return { segmen, abaikanHuruf };
}

/**
 * Anggaran langkah pencocokan (DoS, review r6): matcher polinomial O(|pola| × |path|) per pasangan,
 * tetapi pola (kartu kontrak, `sensitif_tambahan`) dan path (diff agent) sama-sama tak tepercaya, jadi
 * total kerja satu evaluasi dibatasi. Habis → `AnggaranHabis` dilempar; pemanggil memetakan ke kode tetap
 * `ANGGARAN_HABIS` (gagal-tertutup). Satu langkah = satu iterasi loop karakter/segmen, ditambah panjang
 * string yang dilipat/dipecah per pasangan.
 */
export const MAKS_LANGKAH_GLOB = 200_000_000;
export interface Anggaran {
  sisa: number;
}
export class AnggaranHabis extends Error {}
export const anggaranBaru = (maks = MAKS_LANGKAH_GLOB): Anggaran => ({ sisa: maks });
const kurangi = (a: Anggaran | undefined, n = 1) => {
  if (!a) return;
  a.sisa -= n;
  if (a.sisa < 0) throw new AnggaranHabis();
};

/** `*`/`?` dalam satu segmen, per CODE POINT (`?` = satu karakter, bukan satu unit UTF-16). */
function cocokSegmen(pola: string, seg: string, a?: Anggaran): boolean {
  kurangi(a, pola.length + seg.length);
  const p = [...pola];
  const s = [...seg];
  let i = 0;
  let j = 0;
  let bintang = -1;
  let tandai = 0;
  while (j < s.length) {
    kurangi(a);
    if (i < p.length && (p[i] === "?" || (p[i] !== "*" && p[i] === s[j]))) {
      i++;
      j++;
    } else if (i < p.length && p[i] === "*") {
      bintang = i++;
      tandai = j;
    } else if (bintang >= 0) {
      i = bintang + 1;
      j = ++tandai;
    } else return false;
  }
  while (p[i] === "*") i++;
  return i === p.length;
}

/** Path penuh cocok dengan glob; `**` ditangani dengan skema mundur yang sama pada level segmen. */
export function cocokGlob(g: Glob, path: string, a?: Anggaran): boolean {
  kurangi(a, path.length);
  const s = (g.abaikanHuruf ? lipat(path) : path).split("/");
  const p = g.segmen;
  let i = 0;
  let j = 0;
  let bintang = -1;
  let tandai = 0;
  while (j < s.length) {
    kurangi(a);
    if (i < p.length && p[i] === "**") {
      bintang = i++;
      tandai = j;
    } else if (i < p.length && cocokSegmen(p[i] as string, s[j] as string, a)) {
      i++;
      j++;
    } else if (bintang >= 0) {
      i = bintang + 1;
      j = ++tandai;
    } else return false;
  }
  while (p[i] === "**") i++;
  return i === p.length;
}

export const cocokSalahSatu = (path: string, pola: readonly Glob[], a?: Anggaran): boolean =>
  pola.some((g) => cocokGlob(g, path, a));

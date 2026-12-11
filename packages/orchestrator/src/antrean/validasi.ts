/**
 * Pembaca masukan untuk fungsi gerbang antrean (M2a1). Semua fungsi di sini MELEMPAR `TakValid` bila
 * masukan tak sesuai; pemanggilnya (fungsi gerbang) menangkap lewat `amankan` dan mengubahnya menjadi
 * putusan `MASUKAN_TIDAK_VALID`. Tidak ada galat yang keluar ke pemanggil fungsi gerbang.
 *
 * Aturan baca (fail-closed):
 * - Objek harus objek polos: prototipe `Object.prototype` atau `null` (bukan array, kelas, `Date`, …).
 * - Field hanya dibaca dari properti MILIK SENDIRI berjenis data (bukan getter/setter), sekali saja, jadi
 *   prototipe tercemar (`__proto__`, `Object.prototype.x = …`) dan getter yang berubah-ubah tak berpengaruh.
 * - Array harus `Array.isArray`, panjang dibatasi, tiap indeks properti data milik sendiri (tanpa lubang).
 * - Proxy yang melempar dari trap mana pun → `TakValid` lewat `amankan`.
 */

export const RE_SHA_GERBANG = /^[0-9a-f]{40}$/;
/** Sama dengan pola branch yang di-push `KlienGh` (`seneschal/T-n`). */
export const RE_TASK_GERBANG = /^T-[1-9][0-9]{0,8}$/;

export type Putusan<K extends string> = { lolos: true } | { lolos: false; kode: K };

/** Sentinel internal; tak pernah diekspor lewat `index.ts`. */
export class TakValid extends Error {}

const tolak = (): never => {
  throw new TakValid();
};
/** `tolak` untuk modul lain (pembaca nilai bertipe). */
export const tolakNilai = tolak;

export function objek(x: unknown): object {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return tolak();
  const p = Object.getPrototypeOf(x);
  return p === Object.prototype || p === null ? x : tolak();
}

/** Nilai properti data milik sendiri; tak ada/aksesor → `TakValid`. */
export function baca(o: object, k: string): unknown {
  const d = Object.getOwnPropertyDescriptor(o, k);
  return d && "value" in d ? d.value : tolak();
}

export function str(o: object, k: string): string {
  const v = baca(o, k);
  return typeof v === "string" && v.length > 0 && v.length <= 1024 ? v : tolak();
}

export function shaNilai(v: unknown): string {
  return typeof v === "string" && RE_SHA_GERBANG.test(v) ? v : tolak();
}

export function sha(o: object, k: string): string {
  return shaNilai(baca(o, k));
}

export function bool(o: object, k: string): boolean {
  const v = baca(o, k);
  return typeof v === "boolean" ? v : tolak();
}

/** Bilangan bulat aman ≥ `min`. */
export function bulat(o: object, k: string, min: number): number {
  const v = baca(o, k);
  return Number.isSafeInteger(v) && (v as number) >= min ? (v as number) : tolak();
}

/** Salinan array (snapshot) dengan panjang `min..maks`. */
export function daftar(x: unknown, min: number, maks: number): unknown[] {
  if (!Array.isArray(x)) return tolak();
  const n = x.length;
  if (!Number.isSafeInteger(n) || n < min || n > maks) return tolak();
  const hasil: unknown[] = [];
  for (let i = 0; i < n; i++) hasil.push(baca(x, String(i)));
  return hasil;
}

export const TIDAK_VALID = Object.freeze({ lolos: false, kode: "MASUKAN_TIDAK_VALID" } as const);

/** Jalankan evaluasi; galat apa pun (termasuk dari Proxy) → `gagal` (bawaan `MASUKAN_TIDAK_VALID`). */
export function amankan<P>(fn: () => P, gagal: P): P {
  try {
    return fn();
  } catch {
    return gagal;
  }
}

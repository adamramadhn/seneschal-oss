import { KELAS_TERLARANG } from "./reviewer/skema.js";

/** Kode heksadesimal (min. 4 digit, huruf kecil) dari code point pertama `c`. */
export const hexKode = (c: string) => (c.codePointAt(0) ?? 0).toString(16).padStart(4, "0");

/** Karakter terlarang di kutipan (kecuali `\n`, `\t`) ditampilkan `\u{…}` (Trojan Source terlihat). */
const RE_KUTIP = new RegExp(`(?![${String.raw`\n\t`}])${KELAS_TERLARANG}`, "gu");

/**
 * Kutipan DATA berpagar untuk brief sesi (reviewer M3b, perencana M4; review #69 C5): dibatasi `maks`
 * unit (lebih → dipotong + penanda), karakter terlarang di-escape `\u{…}`, dan penanda `pagar` di dalam
 * isi dinetralkan, sehingga kutipan tak bisa "menutup" blok dan berlagak sebagai aturan daemon.
 */
export function kutipData(isi: string, maks: number, pagar: string): string {
  let t = isi.length > maks ? `${isi.slice(0, maks)}\n[dipotong daemon]` : isi;
  t = t.replace(RE_KUTIP, (c) => `\\u{${hexKode(c)}}`);
  t = t.split(pagar).join("«data-dinetralkan»");
  return `${pagar}\n${t}\n${pagar}`;
}

import { GalatGit, keGalatGit } from "../git/galat.js";
import { gitOk, jalankanGit, type KonfigGit } from "../git/jalankan.js";
import type { PemindaiTodo } from "../jembatan/resolve.js";
import { type AlasanAneh, entriSah, type FaktaDiff } from "./diff.js";

/** Huruf/angka NON-ASCII apa pun (heuristik homoglif gagal-tertutup, review r3 S1). */
const H = "(?![\\x00-\\x7F])[\\p{L}\\p{N}]";
/**
 * Token TODO: tepat 4 posisi T?O?D?O? (+ `s` opsional), tiap posisi huruf ASCII yang cocok (O juga `0`)
 * ATAU huruf/angka non-ASCII apa pun (Lisu, Cherokee, Koptik, Armenia, small caps, `Ŧ`, `Đ`, …); batas
 * = bukan huruf/angka (garis bawah = batas: `TODO_LATER` tertangkap). Akibatnya kata 4 huruf non-Latin
 * yang berdiri sendiri juga dihitung (positif palsu yang disengaja, §10.3 Y3).
 */
/** Simbol/tanda baca NON-ASCII (C1 r4, S1 r5: `⊤ODO`, `T○DO`, `T°DO`, `⊤0D0`, `┬○D○`, `†odo`). */
const S = "(?![\\x00-\\x7F])[\\p{S}\\p{P}]";
/**
 * `(?!S{4}(?!s))`: token yang KEEMPAT posisinya simbol/tanda baca (tanpa `s` penutup, yang berupa huruf)
 * bukan TODO (r5 S1): deret `────`, `★★★★`, emoji, `…“”«`. Ditolak di DALAM regex, jadi mesin hanya maju
 * satu code point (flag `u`) dan awal token berikutnya tak ikut termakan (`// ───⊤○D○`, r6 S-1).
 */
const RE_TODO = new RegExp(
  `(?<![\\p{L}\\p{N}])(?!(?:${S}){4}(?!s))(?:t|${H}|${S})(?:o|0|${H}|${S})(?:d|${H}|${S})(?:o|0|${H}|${S})s?(?![\\p{L}\\p{N}])`,
  "giu",
);
/** Satu-satunya bentuk sah di baris BARU: persis `TODO(PND-n)` atau `TODO(PND-a, PND-b)` (ASCII). */
const RE_KANONIK = /(?<![\p{L}\p{N}])TODO\((PND-[1-9][0-9]{0,8}(?:, PND-[1-9][0-9]{0,8})*)\)/gu;
const RE_PND = /^PND-[1-9][0-9]{0,8}$/;
/** Isi/path yang tak bisa dinilai TODO-nya (berkas bukan prosa/media) = pelanggaran. */
const TAK_TERBACA: readonly AlasanAneh[] = ["ISI_NUL", "ISI_BUKAN_UTF8", "PATH_BUKAN_UTF8"];
/** Batas jumlah PND rujukan per PR (C4 r4); lebih → `TODO_TIDAK_VALID`. */
export const MAKS_PND = 64;
/** Penanda komentar sebelum TODO di baris yang sama (`//`, `/*`, `#`, `--`, `<!--`), atau baris `*`. */
const PENANDA_KOMENTAR: readonly string[] = ["//", "/*", "#", "--", "<!--"];
const RE_BARIS_BINTANG = /^\s*\*/u;
/**
 * Batas kerja pemindaian (DoS, review r6 S-2 dan #50 S50-1; §10.3 Y8). Baris > `MAKS_PANJANG_BARIS`
 * karakter tak dipindai → `TODO_BARIS_TERLALU_PANJANG` (baris sepanjang itu juga melebihi batas ukuran
 * cakupan: ⌈1e5/120⌉ > 400). Total kerja satu PR = Σ (panjang asli + `KERJA_PER_BARIS` + 2 × panjang
 * pasca-NFKC + 2 × panjang kedua pandangan pasca-NFD) atas baris yang dipindai; melebihi
 * `MAKS_KERJA_TODO` → berhenti dengan satu pelanggaran `TODO_ANGGARAN_HABIS`. NFKC bisa mengembang 18×
 * (U+FDFA) dan NFD 4× (U+1F82), jadi setiap panjang dihitung SEBELUM langkah mahal berikutnya.
 */
export const MAKS_PANJANG_BARIS = 100_000;
export const MAKS_KERJA_TODO = 4_000_000;
export const KERJA_PER_BARIS = 40;
export type KodeBatasTodo = "TODO_BARIS_TERLALU_PANJANG" | "TODO_ANGGARAN_HABIS";
const KODE_BATAS: readonly unknown[] = ["TODO_BARIS_TERLALU_PANJANG", "TODO_ANGGARAN_HABIS"];
/**
 * DENYLIST (review r2): hanya prosa (README sah menyebut "TODO") dan media biner yang TIDAK dipindai;
 * semua berkas lain dipindai (`.rules` polkit, `.mdx`, tanpa ekstensi + shebang, JSON, SVG, …).
 */
const RE_PROSA =
  /(\.(md|markdown|txt|rst|adoc|asciidoc)|(^|\/)(LICEN[CS]E|COPYING|NOTICE)(\.(md|markdown|txt|rst|adoc))?)$/u;
const RE_MEDIA =
  /\.(png|jpe?g|gif|webp|avif|ico|bmp|tiff?|woff2?|ttf|otf|eot|pdf|zip|t?gz|bz2|xz|7z|mp3|mp4|m4a|wav|ogg|webm|mov)$/iu;
/** Homoglif huruf T/O/D (Kiril, Yunani, Latin lain) → ASCII; NFKC menangani lebar penuh/matematis. */
const HOMOGLIF: Readonly<Record<string, string>> = Object.freeze({
  "\u0422": "T",
  "\u0442": "t",
  "\u03A4": "T",
  "\u03C4": "t",
  "\u0162": "T",
  "\u01AC": "T",
  "\u041E": "O",
  "\u043E": "o",
  "\u039F": "O",
  "\u03BF": "o",
  "\u0D20": "o",
  "\u00D8": "O",
  "\u0500": "D",
  "\u0501": "d",
  "\u13A0": "D",
  "\u216E": "D",
  "\u217E": "d",
});
const RE_HOMOGLIF = new RegExp(`[${Object.keys(HOMOGLIF).join("")}]`, "gu");
const homoglif = (b: string) => b.replace(RE_HOMOGLIF, (c) => HOMOGLIF[c] as string);
/** Tanda kombinasi (setelah NFD) dan karakter tak terlihat (ZWSP, ZWJ, soft hyphen, WJ, VS, CGJ, tag). */
const RE_ABAI = /[\p{M}\p{Default_Ignorable_Code_Point}]/gu;
// NFD memisahkan huruf prakomposisi (`Ó` → `O` + mark). Kini setara dengan heuristik non-ASCII di
// `RE_TODO` (huruf prakomposisi juga dihitung), dipertahankan sebagai lapis cadangan.
/**
 * Pandangan (NFKC lalu NFD, atau asli lalu NFD) tanpa mark/tak terlihat, homoglif dilipat. Masukan =
 * hasil NFD yang SUDAH dihitung ke anggaran (NFD bisa mengembang sampai 4×, mis. U+1F82).
 */
const pandangan = (nfd: string) => homoglif(nfd.replace(RE_ABAI, ""));
const jumlahKanonik = (b: string) => [...b.matchAll(RE_KANONIK)].length;

export interface HasilTodo {
  /** Baris tambahan berisi TODO yang tidak semuanya berbentuk `TODO(PND-n)`. */
  pelanggaran: { path: string; baris: string }[];
  /** PND yang dirujuk `TODO(PND-n)` baru; pemanggil wajib memastikan ada dan open di Cairn. */
  pnd: string[];
  /** Batas kerja terlampaui (pemindaian tak lengkap): `putusanTodo` memakai kode ini, bukan `TODO_TANPA_PND`. */
  batas?: KodeBatasTodo;
}

/**
 * Indeks AKHIR penanda komentar yang paling awal berakhir (TODO di indeks ≥ nilai ini ada di konteks
 * komentar); `Infinity` bila tak ada. Linear: dihitung SEKALI per baris, bukan per token (r6 S-2).
 */
function akhirPenandaKomentar(b: string): number {
  const bintang = RE_BARIS_BINTANG.exec(b);
  let akhir = bintang ? bintang[0].length : Number.POSITIVE_INFINITY;
  for (let i = 0; i < b.length && i < akhir; i++)
    for (const p of PENANDA_KOMENTAR)
      if (i + p.length < akhir && b.startsWith(p, i)) akhir = i + p.length;
  return akhir;
}

/**
 * Jumlah TODO yang DIHITUNG di satu baris (sudah dilipat): huruf besar di mana saja, lainnya hanya di
 * komentar. Linear dalam panjang baris (r6 S-2): posisi komentar dihitung sekali, bukan per token.
 */
function hitungTodo(b: string): number {
  const km = akhirPenandaKomentar(b);
  let n = 0;
  for (const m of b.matchAll(RE_TODO)) if (m[0] === m[0].toUpperCase() || m.index >= km) n++;
  return n;
}

/**
 * Pemindai TODO §5.1 butir 6 (murni) atas baris TAMBAHAN diff (`--text`; berkas yang dipindah = berkas
 * baru, jadi TODO lamanya ikut dinilai). Keputusan (review r1):
 * - Semua berkas kecuali prosa (`RE_PROSA`) dan media biner (`RE_MEDIA`).
 * - Baris dilipat dulu (NFKC + `HOMOGLIF`), jadi TODO dengan huruf O Kiril/Yunani tetap TODO. Garis bawah = batas kata.
 * - `TODO` huruf besar dihitung di mana saja (komentar, string, `TODO_LATER`); huruf lain (`todo`,
 *   `Todo`) hanya bila di konteks komentar (penanda komentar sebelumnya di baris itu, atau baris `*`),
 *   agar variabel `todo` tak jadi positif palsu.
 * - Setiap TODO yang dihitung (pandangan NFKC dan pandangan asli) wajib berbentuk persis
 *   `TODO(PND-n)` di pandangan itu; untuk pandangan asli, di teks ASLI (ASCII).
 * - Berkas (bukan prosa/media) yang isinya/pathnya tak terbaca (`ISI_NUL` mis. UTF-16, `ISI_BUKAN_UTF8`,
 *   `PATH_BUKAN_UTF8`) = pelanggaran.
 * - Kerja dibatasi (`MAKS_PANJANG_BARIS`, `MAKS_KERJA_TODO`): melebihi → pelanggaran dengan `batas`.
 * `baris` = isi tak tepercaya (≤ 200 karakter): render sebagai teks. Fakta rusak → satu pelanggaran.
 */
export function pindaiTodo(f: FaktaDiff): HasilTodo {
  const pelanggaran: HasilTodo["pelanggaran"] = [];
  const pnd = new Set<string>();
  let batas: KodeBatasTodo | undefined;
  let kerja = 0;
  const rusak = { pelanggaran: [{ path: "", baris: "(fakta diff rusak)" }], pnd: [] };
  if (!Array.isArray(f?.entri)) return rusak;
  for (const e of f.entri) {
    if (!entriSah(e)) return rusak;
    if (RE_PROSA.test(e.path) || RE_MEDIA.test(e.path)) continue;
    if (e.aneh.some((a) => TAK_TERBACA.includes(a))) {
      pelanggaran.push({ path: e.path, baris: "(isi tak terbaca: TODO tak bisa dinilai)" });
      continue;
    }
    for (const b of e.barisTambah) {
      if (typeof b !== "string") return rusak;
      if (b.length > MAKS_PANJANG_BARIS) {
        pelanggaran.push({ path: e.path, baris: "(baris terlalu panjang untuk dipindai)" });
        batas ??= "TODO_BARIS_TERLALU_PANJANG";
        continue;
      }
      const habis = () => ({
        pelanggaran: [{ path: e.path, baris: "(anggaran pemindaian TODO habis)" }],
        pnd: [],
        batas: "TODO_ANGGARAN_HABIS" as const,
      });
      kerja += b.length + KERJA_PER_BARIS;
      if (kerja > MAKS_KERJA_TODO) return habis();
      if (b === "") continue;
      // Dua pandangan, keduanya tanpa mark/karakter tak terlihat (review r2–r3): NFKC + homoglif
      // (lebar penuh, \u2122TODO → TMTODO) dan asli + homoglif (\u2121TODO tetap TODO). Di tiap
      // pandangan setiap TODO yang dihitung wajib kanonik, dan kanonik itu wajib UTUH di teks asli
      // (T + U+0301 + ODO(PND-1), TO + U+200B + DO(PND-1), lebar penuh (PND-1): semuanya tak sah).
      // Panjang setiap normalisasi dihitung SEBELUM langkah berikutnya yang mahal (NFKC ≤ 18×, NFD ≤ 4×).
      const nfkc = b.normalize("NFKC");
      kerja += 2 * nfkc.length;
      if (kerja > MAKS_KERJA_TODO) return habis();
      const da = nfkc.normalize("NFD");
      kerja += 2 * da.length;
      if (kerja > MAKS_KERJA_TODO) return habis();
      const db = b.normalize("NFD");
      kerja += 2 * db.length;
      if (kerja > MAKS_KERJA_TODO) return habis();
      const va = pandangan(da);
      const vb = pandangan(db);
      const ha = hitungTodo(va);
      const hb = hitungTodo(vb);
      if (ha === 0 && hb === 0) continue;
      for (const m of b.matchAll(RE_KANONIK))
        for (const id of (m[1] as string).split(", ")) pnd.add(id);
      const kAsli = jumlahKanonik(b);
      const ka = jumlahKanonik(va);
      const kb = jumlahKanonik(vb);
      if (ha !== ka || hb !== kb || ka !== kAsli || kb !== kAsli)
        pelanggaran.push({ path: e.path, baris: b.slice(0, 200) });
    }
  }
  return { pelanggaran, pnd: [...pnd].sort(), ...(batas ? { batas } : {}) };
}

/**
 * Putusan butir 6: lolos hanya bila tak ada pelanggaran dan SETIAP PND rujukan ada di `pndTerbuka`
 * (pending yang ada dan open di Cairn, diambil pemanggil). Masukan rusak → `TODO_TIDAK_VALID`.
 */
export function putusanTodo(
  h: HasilTodo,
  pndTerbuka: ReadonlySet<string>,
):
  | { lolos: true }
  | {
      lolos: false;
      kode: "TODO_TANPA_PND" | "TODO_PND_TIDAK_OPEN" | "TODO_TIDAK_VALID" | KodeBatasTodo;
      rincian: string[];
    } {
  if (
    !Array.isArray(h?.pelanggaran) ||
    !Array.isArray(h.pnd) ||
    h.pnd.length > MAKS_PND ||
    !(pndTerbuka instanceof Set) ||
    !(h.batas === undefined || KODE_BATAS.includes(h.batas))
  )
    return { lolos: false, kode: "TODO_TIDAK_VALID", rincian: [] };
  const rincian = h.pelanggaran.map((p) => p.path);
  // Pemindaian tak lengkap (batas kerja) didahulukan: kode sendiri, bukan "TODO tanpa PND".
  if (h.batas !== undefined) return { lolos: false, kode: h.batas, rincian };
  if (h.pelanggaran.length > 0) return { lolos: false, kode: "TODO_TANPA_PND", rincian };
  const tertutup = h.pnd.filter((p) => !pndTerbuka.has(p));
  if (tertutup.length > 0) return { lolos: false, kode: "TODO_PND_TIDAK_OPEN", rincian: tertutup };
  return { lolos: true };
}

/**
 * `PemindaiTodo` (resolve pending, J6) atas tree `ref` di mirror: TOLERAN terhadap variasi penulisan
 * (`TODO( PND-1 )`, huruf kecil, spasi, komentar blok, daftar `TODO(PND-1, PND-2)`, multibaris),
 * karena salah menganggap TODO hilang = resolve terlalu dini. Konsekuensi (dicatat §10.3): sebutan
 * PND-n di awal baris (mis. fixture tes) juga menahan pending tetap open. `git grep --text -i -E` pada tree (bukan worktree); `)` sesudah nomor membuat
 * PND-1 tak cocok dengan PND-12. Galat git → melempar (pemanggil memperlakukannya sebagai "tak diketahui").
 */
export function pemindaiTodoMirror(
  k: KonfigGit,
  mirror: string,
  ref = "refs/heads/main",
): PemindaiTodo {
  return {
    async masihAda(pndId) {
      try {
        if (!RE_PND.test(pndId) || !/^refs\/heads\/[A-Za-z0-9._-]{1,100}$/.test(ref))
          throw new GalatGit("ARGUMEN_TIDAK_VALID");
        const g = { gitDir: mirror };
        const sha = (
          await gitOk(k, ["rev-parse", "--verify", `${ref}^{commit}`], "REF_SALAH", g)
        ).trim();
        const n = pndId.slice(4);
        // A: `TODO( … PND-n …)` sebaris, termasuk daftar `TODO(PND-1, PND-2)`. B: baris lanjutan
        // multibaris yang diawali PND-n (`TODO(\n  PND-1)`). Nomor diikuti bukan-angka: PND-1 ≠ PND-12.
        // Tanda hubung Unicode (U+2010–2015, U+2212) juga diterima sebagai `-`.
        const hubung = "(-|\u2010|\u2011|\u2012|\u2013|\u2014|\u2015|\u2212)";
        const nomor = `pnd[[:space:]]*${hubung}[[:space:]]*${n}([^0-9]|$)`;
        const a = `todo[[:space:]]*\\([^)]*${nomor}`;
        const b = `^[^[:alnum:]]*${nomor}`;
        const h = await jalankanGit(
          k,
          ["grep", "-q", "--text", "-i", "-E", "-e", a, "-e", b, sha, "--"],
          g,
        );
        if (h.kode === 0 || h.kode === 1) return h.kode === 0;
        throw new GalatGit("GIT_GAGAL", h.stderr);
      } catch (e) {
        throw keGalatGit(e);
      }
    },
  };
}

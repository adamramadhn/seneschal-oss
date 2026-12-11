import type { BuktiCI } from "../antrean/ci.js";
import { RE_SHA_GERBANG, RE_TASK_GERBANG } from "../antrean/validasi.js";
import type { Cakupan } from "../gerbang/cakupan.js";
import { type EntriDiff, entriSah, type FaktaDiff } from "../gerbang/diff.js";
import { kompilasiGlob } from "../gerbang/glob.js";
import type { BuktiReviewKartu } from "./approval.js";

/**
 * Pembangun kartu approval Seneschal (M3c, R3): ditulis KODE daemon dari fakta (mirror, catatan
 * reviewer, CI), dikirim ke Cairn dengan token `system`; bukan teks bebas LLM. Kunci umum
 * (`keputusan`, `konteks`, `opsi`, `dampak`) + kunci terstruktur `docs/kartu-approval.md`. Klien lama
 * mengabaikan objek bersarang, jadi ringkasannya juga ditulis sebagai teks di `konteks`.
 */
export type HasilKartu =
  | { ok: true; kartu: Record<string, unknown> }
  | { ok: false; kode: "KARTU_MASUKAN_TIDAK_VALID" | "KARTU_TERLALU_BESAR" };

const RE_REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;
/** Berkas sensitif per kartu: SEMUA ditampilkan di `konteks` (klien hanya merender teks); lebih → tolak. */
export const MAKS_BERKAS_KARTU = 300;
/** Batas JSON kartu (+ `anak`) agar badan `POST /ledger/approvals` < batas body Cairn 64 KiB. */
export const MAKS_KARTU_BYTE = 56 * 1024;
const MAKS_DIFFSTAT = 200;
/** Batas snapshot anak Cairn (`MAKS_ANAK`, `MAKS_CAKUPAN_BYTE` di skema Cairn): lebih → 400 di Cairn. */
const MAKS_ANAK = 100;
const MAKS_CAKUPAN_BYTE = 8192;

/**
 * Karakter yang bisa menipu pembaca kartu (review #59 W1): kontrol (termasuk newline/tab), format
 * (bidi `U+202E`, ZWSP, …), pemisah baris/paragraf `U+2028/2029`, default-ignorable, dan surrogate
 * tunggal. Di teks tampil diganti `\u{XXXX}` yang terlihat, jadi data tak tepercaya (path dari diff
 * agent, judul task dari token `agent`, glob) tak bisa memalsukan baris atau membalik teks.
 */
// M3c-4: juga tanda kombinasi `\p{M}` (zalgo: `a` + U+0336 U+0489 berulang menumpuk vertikal menutupi
// baris lain), private use `\p{Co}`, belum ditetapkan `\p{Cn}`, dan spasi non-ASCII `\p{Zs}` selain U+0020.
const RE_TAK_TAMPAK =
  /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\p{Cs}\p{M}\p{Co}\p{Cn}]|(?! )\p{Zs}/gu;
const keEscape = (c: string) =>
  `\\u{${(c.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, "0")}}`;
/** Teks tak tepercaya untuk satu baris tampilan: SEMUA karakter tak tampak (termasuk `\n`) di-escape. */
export const tampil = (s: string): string => s.replace(RE_TAK_TAMPAK, keEscape);
const kutipMentah = (s: string) => s.replace(/[\\"]/g, (c) => `\\${c}`);
/**
 * Blok bawaan kanan-ke-kiri (bidi R/AL/AN menurut baris `@missing` DerivedBidiClass UCD): huruf/angka di
 * sini membalik urutan tampil teks netral di sekitarnya, termasuk `\"`, jadi `א" ב` bisa tampil seperti
 * dua nilai berkutip (review #74 S2). Berbasis BLOK, bukan nama aksara (review #74 r1 W1): aksara RTL
 * baru yang dikenal runtime (mis. Sidetic, Unicode 17) dan angka Siyaq (`Script=Common`, bidi AL) ikut
 * tertangkap, jadi gagal-tertutup terhadap versi Unicode runtime. Diverifikasi terhadap UCD 17.0: semua
 * huruf/angka R/AL/AN ada di blok ini dan tak ada huruf/angka bidi L di dalamnya.
 */
const RE_BLOK_RTL = String.raw`[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]`;
/**
 * Teks tak tepercaya DIKUTIP ala JSON (`"…"`, `\"` dan `\\` di-escape) dengan DAFTAR IZIN (review #70
 * A1): hanya ASCII cetak dan huruf/angka (`\p{Lu}\p{Ll}\p{Lt}\p{Lo}\p{N}`) tampil apa adanya; SEMUA
 * lainnya `\u{XXXX}` (kutip tiruan apa pun: U+FF02, U+201C/D, U+301D–301F, U+2033, U+3003, U+05F4,
 * huruf pengubah `\p{Lm}` seperti U+02BA/U+02EE, simbol U+02DD/U+275D, tanda kombinasi, spasi
 * non-ASCII, kontrol/format). Dikecualikan dari izin walau huruf (review #74): default-ignorable
 * (`\p{Lo}` pengisi Hangul U+115F, U+1160, U+3164, U+FFA0 yang tampil kosong), huruf/angka aksara
 * blok kanan-ke-kiri (`RE_BLOK_RTL`), dan huruf klik U+01C0–U+01C3 yang mirip `|`/`!`. Karena `\` sendiri
 * di-escape, hasilnya reversibel dan tak ambigu: satu nilai tak bisa tampil seperti dua.
 */
const RE_BUKAN_IZIN_KUTIP = new RegExp(
  [
    String.raw`[^\x20-\x7E\p{Lu}\p{Ll}\p{Lt}\p{Lo}\p{N}]`,
    String.raw`\p{Default_Ignorable_Code_Point}`,
    String.raw`[\u01C0-\u01C3]`,
    RE_BLOK_RTL,
  ].join("|"),
  "gu",
);
export const kutip = (s: string): string =>
  `"${kutipMentah(s).replace(RE_BUKAN_IZIN_KUTIP, keEscape)}"`;
const RE_BUKAN_ASCII_CETAK = /[^\x20-\x7E]/gu;
/**
 * Path dari diff agent: hanya ASCII cetak yang tampil apa adanya, SEMUA lainnya `\u{XXXX}`, dikutip
 * ala JSON. Path `x.yml (100644 → 100644) - M docs/a.md` tampil sebagai SATU nilai berkutip.
 */
export const kutipPath = (p: string): string =>
  `"${kutipMentah(p).replace(RE_BUKAN_ASCII_CETAK, keEscape)}"`;
/** Teks paragraf (kunci umum dari pembuat kartu): `\n` dipertahankan, karakter tak tampak lain di-escape. */
const tampilParagraf = (s: string): string => s.split("\n").map(tampil).join("\n");
const ukuran = (x: unknown) => Buffer.byteLength(JSON.stringify(x));
const terlaluBesar: HasilKartu = { ok: false, kode: "KARTU_TERLALU_BESAR" };
const MAKS_TEKS = 4000;
const tidakValid: HasilKartu = { ok: false, kode: "KARTU_MASUKAN_TIDAK_VALID" };
/** Teks 1..maks CODE POINT (sejalan `maxLength` skema rencana, review #68 B4). */
const teks = (x: unknown, maks = MAKS_TEKS) =>
  typeof x === "string" &&
  x.trim().length > 0 &&
  x.length <= 2 * maks &&
  Array.from(x).length <= maks;
const bulat = (x: unknown, min = 1) => Number.isSafeInteger(x) && (x as number) >= min;

export interface FaktaKartuSensitif {
  repo: string;
  task: string;
  pr: number;
  /** SHA yang di-review dan disetujui (X). */
  sha: string;
  /** Fakta diff `main...sha` di mirror (`ambilFaktaDiff`); `mergeBase` = `basis_sha`. */
  fakta: FaktaDiff;
  /** Hasil `berkasSensitif` untuk fakta itu. */
  berkas: readonly string[];
  /** Bukti putusan AMAN reviewer untuk `sha` dan bukti CI hijau (`buktiCI`) untuk `sha`. */
  review: BuktiReviewKartu;
  ci: readonly BuktiCI[];
}

/** Satu baris tampilan per berkas sensitif; entri aneh ditandai dengan kodenya. */
const rincian = (e: EntriDiff) =>
  `- ${e.status} ${kutipPath(e.path)} (${e.modeLama} → ${e.modeBaru})` +
  (e.aneh.length > 0 ? ` ⚠ aneh: ${e.aneh.map((a) => tampil(String(a))).join(", ")}` : "");

/**
 * Kartu sensitif (§5.4): dibuat SESUDAH reviewer memutus AMAN dan CI hijau untuk `sha`, dan mengikat
 * bukti keduanya ("terakhir dari semua"). Rename tampil sebagai dua entri D/A dengan mode lama/baru
 * (`--no-renames`, §10.3 Y2). `berkas_sensitif` = path persis yang dibandingkan gerbang.
 */
export function kartuSensitif(f: FaktaKartuSensitif): HasilKartu {
  try {
    const { repo, task, pr, sha, fakta, review, ci } = f;
    const entri = fakta?.entri;
    if (!RE_REPO.test(repo) || !RE_TASK_GERBANG.test(task) || !bulat(pr)) return tidakValid;
    if (!RE_SHA_GERBANG.test(sha) || fakta.head !== sha || !RE_SHA_GERBANG.test(fakta.mergeBase))
      return tidakValid;
    if (!Array.isArray(entri) || !entri.every(entriSah) || entri.length === 0) return tidakValid;
    if (!teks(review?.sesi, 256) || !teks(review?.hash_brief, 256) || review.sha !== sha)
      return tidakValid;
    if (!Array.isArray(ci) || ci.length === 0) return tidakValid;
    const berkas = [...f.berkas];
    // Tolak, jangan potong: setiap berkas sensitif wajib terlihat pemilik (#59 W1).
    if (berkas.length > MAKS_BERKAS_KARTU || entri.length > 50_000) return terlaluBesar;
    const perPath = new Map(entri.map((e) => [e.path, e]));
    // Kartu tanpa berkas sensitif tak dibutuhkan; berkas yang tak ada di diff = fakta tertukar.
    if (berkas.length === 0 || !berkas.every((p) => perPath.has(p))) return tidakValid;
    const himpunan = new Set(berkas);
    if (himpunan.size !== berkas.length) return tidakValid;
    const sensitif = entri.filter((e) => himpunan.has(e.path));
    const tambah = entri.reduce((n, e) => n + e.tambah, 0);
    const hapus = entri.reduce((n, e) => n + e.hapus, 0);
    const stat = entri
      .slice(0, MAKS_DIFFSTAT)
      .map((e) => `${kutipPath(e.path)} | +${e.tambah} -${e.hapus}`);
    if (entri.length > MAKS_DIFFSTAT) stat.push(`… ${entri.length - MAKS_DIFFSTAT} berkas lagi`);
    stat.push(`${entri.length} berkas, +${tambah} -${hapus}`);
    const daftar = sensitif.map(rincian);
    const kartu = {
      keputusan: `Setujui perubahan sensitif PR #${pr} (${task}) pada ${sha.slice(0, 12)}?`,
      konteks: `${berkas.length} berkas sensitif tersentuh (semua ditampilkan; path dikutip, selain ASCII cetak ditulis \\u{…}):\n${daftar.join("\n")}`,
      opsi: ["Setuju: PR boleh di-merge bila gerbang lain lolos", "Tolak: task kembali ke pekerja"],
      dampak:
        "Approval hanya berlaku untuk SHA ini. Head berubah, review ulang, atau CI diulang → approval basi dan kartu baru dibuat.",
      pr,
      head_sha: sha,
      basis_sha: fakta.mergeBase,
      berkas_sensitif: berkas,
      rincian_sensitif: sensitif.map((e) => ({
        path: e.path,
        status: e.status,
        mode_lama: e.modeLama,
        mode_baru: e.modeBaru,
        tambah: e.tambah,
        hapus: e.hapus,
        aneh: [...e.aneh],
      })),
      diffstat: stat.join("\n"),
      tautan_diff: `https://github.com/${repo}/compare/${fakta.mergeBase}...${sha}`,
      review: { sesi: review.sesi, hash_brief: review.hash_brief, sha: review.sha },
      ci: ci.map((c) => ({ nama: c.nama, run: c.run, attempt: c.attempt, job: c.job })),
    };
    return ukuran(kartu) > MAKS_KARTU_BYTE ? terlaluBesar : { ok: true, kartu };
  } catch {
    return tidakValid;
  }
}

/** Cakupan kontrak sah: glob valid (peka huruf), 1..1000 pola, `maks_baris` bulat 1..100000. */
export function cakupanSah(c: unknown): c is Cakupan {
  const x = c as Cakupan | null;
  if (typeof x !== "object" || x === null || !Array.isArray(x.berkas)) return false;
  if (x.berkas.length === 0 || x.berkas.length > 1000) return false;
  if (!x.berkas.every((p) => kompilasiGlob(p) !== null)) return false;
  const m = x.maks_baris;
  return m === undefined || (bulat(m) && (m as number) <= 100_000);
}

const ringkasCakupan = (c: Cakupan) =>
  `${c.berkas.map(kutipPath).join(", ")} (maks ${c.maks_baris ?? 400} baris di luar lockfile/tes)`;

/**
 * Kunci umum kartu. KONTRAK (wajib dipatuhi M4/M5a2): `konteks` dan `dampak` mempertahankan `\n`
 * (`tampilParagraf`), jadi HANYA boleh berisi teks yang ditulis kode daemon, TIDAK PERNAH data agent
 * (rencana perencana, judul task, path, ringkasan LLM): data agent bisa memalsukan baris. Data agent
 * masuk kartu hanya lewat kunci terstruktur yang dirender dengan `tampil`/`kutip`/`kutipPath`
 * (kriteria, judul anak, cakupan). `keputusan` dan `opsi` satu baris (`tampil`).
 */
export interface MasukanKartuUmum {
  keputusan: string;
  konteks: string;
  opsi?: readonly string[];
  dampak?: string;
}

function umum(m: MasukanKartuUmum): Record<string, unknown> | null {
  if (!teks(m?.keputusan, 500) || !teks(m.konteks)) return null;
  if (m.dampak !== undefined && !teks(m.dampak)) return null;
  const opsi = m.opsi ?? [];
  if (!Array.isArray(opsi) || opsi.length > 10 || !opsi.every((o) => teks(o, 500))) return null;
  return {
    keputusan: tampil(m.keputusan),
    konteks: tampilParagraf(m.konteks),
    ...(opsi.length > 0 && { opsi: opsi.map(tampil) }),
    ...(m.dampak !== undefined && { dampak: tampilParagraf(m.dampak) }),
  };
}

/**
 * Rincian rencana perencana (M4) untuk kartu spec: SELURUHNYA data agent, ditampilkan per baris lewat
 * `tampil` (newline ikut di-escape), tak pernah lewat `konteks`/`dampak` mentah.
 */
export interface RincianRencanaKartu {
  judul: string;
  ringkasan: string;
  sensitif: boolean;
  anak: readonly { task: string; judul: string; kriteria: readonly string[]; sensitif: boolean }[];
  bukti: { hash_brief: string; hash_skema: string; basis: string; sesi: string };
}

const tandaSensitif = (s: boolean) => (s ? " ⚠ cakupan mungkin menyentuh area sensitif" : "");

function teksRencana(r: RincianRencanaKartu): string | null {
  const b = r?.bukti;
  if (!teks(r?.judul, 200) || !teks(r.ringkasan, 4000) || typeof r.sensitif !== "boolean")
    return null;
  if (!Array.isArray(r.anak) || r.anak.length > MAKS_ANAK) return null;
  if (![b?.hash_brief, b?.hash_skema, b?.sesi].every((x) => teks(x, 256))) return null;
  if (!RE_SHA_GERBANG.test(b.basis)) return null;
  const anakSah = r.anak.every(
    (a) =>
      RE_TASK_GERBANG.test(a?.task) &&
      teks(a.judul, 200) &&
      typeof a.sensitif === "boolean" &&
      Array.isArray(a.kriteria) &&
      a.kriteria.length >= 1 &&
      a.kriteria.length <= 50 &&
      a.kriteria.every((x: unknown) => teks(x, 1000)),
  );
  if (!anakSah) return null;
  const baris = [
    `Rencana perencana (DATA agent, di-escape; sesi ${tampil(b.sesi)}, basis ${b.basis.slice(0, 12)}):`,
    `Judul: ${kutip(r.judul)}${tandaSensitif(r.sensitif)}`,
    // #70 C4: ringkasan boleh multibaris (skema); tiap baris ditampilkan sendiri, ber-escape dan
    // berawalan tetap `  > `, jadi data agent tak bisa memulai baris yang meniru teks daemon.
    "Ringkasan:",
    ...r.ringkasan.split("\n").map((l) => `  > ${tampil(l)}`),
  ];
  for (const a of r.anak) {
    baris.push(`- ${a.task} ${kutip(a.judul)}${tandaSensitif(a.sensitif)}`);
    a.kriteria.forEach((x: string, i: number) => {
      baris.push(`  KP-${i + 1}: ${tampil(x)}`);
    });
  }
  return baris.join("\n");
}

/**
 * Kartu spec: kriteria penerimaan (§5.1 butir 7) wajib, 1..50 butir. `rencana` (M4, opsional): rincian
 * rencana perencana yang ditampilkan ber-escape + disimpan terstruktur (`rencana`, `bukti_rencana`).
 */
export function kartuSpec(
  m: MasukanKartuUmum & { kriteria: readonly string[]; rencana?: RincianRencanaKartu },
): HasilKartu {
  const u = umum(m);
  const k = m?.kriteria;
  if (!u || !Array.isArray(k) || k.length === 0 || k.length > 50 || !k.every((x) => teks(x, 1000)))
    return tidakValid;
  // #84 C1: nama penanda tes (`KP-<i>`, §5.1 butir 7) langsung terlihat pemilik di kartu.
  const daftar = k.map((x, i) => `KP-${i + 1}: ${tampil(x)}`).join("\n");
  const r = m.rencana;
  const teksR = r === undefined ? undefined : teksRencana(r);
  if (teksR === null) return tidakValid;
  const kartu = {
    ...u,
    konteks: `${u.konteks}\n\nKriteria penerimaan:\n${daftar}${teksR ? `\n\n${teksR}` : ""}`,
    kriteria: [...k],
    ...(r && {
      rencana: {
        judul: r.judul,
        ringkasan: r.ringkasan,
        sensitif: r.sensitif,
        anak: r.anak.map((a) => ({
          task: a.task,
          judul: a.judul,
          kriteria: [...a.kriteria],
          sensitif: a.sensitif,
        })),
      },
      bukti_rencana: { ...r.bukti },
    }),
  };
  return ukuran(kartu) > MAKS_KARTU_BYTE ? terlaluBesar : { ok: true, kartu };
}

export interface AnakKontrak {
  task: string;
  judul: string;
  cakupan: Cakupan;
}

/**
 * Kartu kontrak (§5.5): `cakupan` terstruktur + `anak[]` yang diharapkan (task induk), dengan cakupan
 * per anak. `anak` juga dikirim di badan permintaan agar Cairn mencocokkan dan menyimpan snapshot.
 */
export function kartuKontrak(
  m: MasukanKartuUmum & { cakupan: Cakupan; anak?: readonly AnakKontrak[] },
): HasilKartu {
  const u = umum(m);
  const anak = m?.anak ?? [];
  if (!u || !cakupanSah(m.cakupan) || !Array.isArray(anak) || anak.length > MAKS_ANAK)
    return tidakValid;
  const anakSah = anak.every(
    (a) =>
      RE_TASK_GERBANG.test(a?.task) &&
      teks(a.judul, 200) &&
      cakupanSah(a.cakupan) &&
      ukuran(a.cakupan) <= MAKS_CAKUPAN_BYTE,
  );
  if (!anakSah || new Set(anak.map((a) => a.task)).size !== anak.length) return tidakValid;
  const salin = (c: Cakupan): Cakupan => ({
    berkas: [...c.berkas],
    ...(c.maks_baris !== undefined && { maks_baris: c.maks_baris }),
  });
  // Judul anak bisa ditulis token `agent` (task Cairn): selalu di-escape.
  const teksAnak = anak.map((a) => `- ${a.task} ${kutip(a.judul)}: ${ringkasCakupan(a.cakupan)}`);
  const konteks = [u.konteks, `Cakupan: ${ringkasCakupan(m.cakupan)}`];
  if (anak.length > 0) konteks.push(`Anak yang mewarisi:\n${teksAnak.join("\n")}`);
  const kartu = {
    ...u,
    konteks: konteks.join("\n\n"),
    cakupan: salin(m.cakupan),
    ...(anak.length > 0 && {
      anak: anak.map((a) => ({ task: a.task, judul: a.judul, cakupan: salin(a.cakupan) })),
    }),
  };
  // `anak` ikut dikirim dua kali (kunci kartu + badan `anak`).
  return ukuran(kartu) + ukuran(kartu.anak ?? []) > MAKS_KARTU_BYTE
    ? terlaluBesar
    : { ok: true, kartu };
}

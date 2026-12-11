import { createHash } from "node:crypto";
import type { EntriDiff } from "../gerbang/diff.js";
import { kompilasiGlob } from "../gerbang/glob.js";
import { berkasSensitif } from "../gerbang/sensitif.js";
import { KELAS_TERLARANG } from "../reviewer/skema.js";
import { periksaKartuRencana } from "./kartu-rencana.js";

/**
 * Rencana perencana (M4, §3): keluaran `--json-schema` milik daemon. SELURUH isi = data agent (tak
 * tepercaya): daemon memvalidasinya di sini (gagal-tertutup) sebelum membuat task/kartu, dan
 * menampilkannya di kartu hanya lewat jalur escape (`tampil`/`kutip`/`kutipPath`), tak pernah di
 * `konteks`/`dampak` mentah (kontrak `MasukanKartuUmum`).
 */
export interface CakupanRencana {
  berkas: string[];
  maks_baris: number;
}
export interface TaskRencana {
  judul: string;
  kriteria: string[];
  cakupan: CakupanRencana;
  /** Penanda perencana: cakupan bisa menyentuh area sensitif (§5.1 butir 5). */
  sensitif: boolean;
}
export interface Rencana extends TaskRencana {
  /** Ringkasan rencana (multibaris), hanya ditampilkan ber-escape. */
  ringkasan: string;
  anak: TaskRencana[];
}

export const BATAS_RENCANA = {
  /**
   * Code point. Cairn membatasi judul task 300 unit UTF-16 (zod); karakter astral = 2 unit, jadi 150
   * code point selalu muat (review #68 B4).
   */
  judul: 150,
  ringkasan: 4000,
  kriteria: 50,
  kriteriaAnak: 20,
  teksKriteria: 500,
  glob: 200,
  /** Batas ukuran PR per task di rencana (§5.1 butir 4); lebih besar → kontrak baru oleh pemilik. */
  maksBaris: 400,
  /** = `MAKS_ANAK` Cairn (snapshot approval kontrak). */
  anak: 100,
  /** = `MAKS_CAKUPAN_BYTE` Cairn (cakupan per entri snapshot). */
  cakupanByte: 8192,
  /**
   * Saringan awal total JSON rencana (murah, sebelum validasi rinci). TIDAK menjamin kartu muat: batas
   * sebenarnya = kartu spec + kontrak yang dibangun dengan ID tiruan terpanjang (≤ 56 KiB) di
   * `validasiRencana` (`periksaKartuRencana`, review #68 B1).
   */
  totalByte: 48 * 1024,
} as const;

/**
 * Pola teks di skema (review #70 A2): tanpa spasi/newline di tepi, agar model tahu sebelum validator
 * daemon menolaknya. Satu baris: `.` tak cocok dengan pemisah baris; multibaris: `[\s\S]`.
 */
const POLA_SATU_BARIS = "^\\S(?:.*\\S)?$";
const POLA_MULTIBARIS = "^\\S(?:[\\s\\S]*\\S)?$";
const teksSkema = (maks: number, multibaris = false) => ({
  type: "string",
  minLength: 1,
  maxLength: maks,
  pattern: multibaris ? POLA_MULTIBARIS : POLA_SATU_BARIS,
});
const SKEMA_CAKUPAN = {
  type: "object",
  additionalProperties: false,
  required: ["berkas", "maks_baris"],
  properties: {
    berkas: {
      type: "array",
      minItems: 1,
      maxItems: BATAS_RENCANA.glob,
      items: teksSkema(512),
    },
    maks_baris: { type: "integer", minimum: 1, maximum: BATAS_RENCANA.maksBaris },
  },
};
const propertiTask = (maksKriteria: number) => ({
  judul: teksSkema(BATAS_RENCANA.judul),
  kriteria: {
    type: "array",
    minItems: 1,
    maxItems: maksKriteria,
    items: teksSkema(BATAS_RENCANA.teksKriteria),
  },
  cakupan: SKEMA_CAKUPAN,
  sensitif: { type: "boolean" },
});
const WAJIB_TASK = ["judul", "kriteria", "cakupan", "sensitif"];

/** Bekukan dalam (review #68 B2): objek bersama (`SKEMA_CAKUPAN`) dan semua tingkat ikut beku. */
function bekuDalam<T>(x: T): T {
  if (typeof x === "object" && x !== null && !Object.isFrozen(x)) {
    Object.freeze(x);
    for (const v of Object.values(x)) bekuDalam(v);
  }
  return x;
}

/**
 * Skema `--json-schema` milik daemon (bukan dari repo). Ketat: tanpa kunci tambahan. Dibekukan DALAM,
 * jadi `HASH_SKEMA_RENCANA` selalu sidik skema yang benar-benar dikirim.
 */
export const SKEMA_RENCANA: Readonly<Record<string, unknown>> = bekuDalam({
  type: "object",
  additionalProperties: false,
  required: [...WAJIB_TASK, "ringkasan", "anak"],
  properties: {
    ...propertiTask(BATAS_RENCANA.kriteria),
    ringkasan: teksSkema(BATAS_RENCANA.ringkasan, true),
    anak: {
      type: "array",
      maxItems: BATAS_RENCANA.anak,
      items: {
        type: "object",
        additionalProperties: false,
        required: WAJIB_TASK,
        properties: propertiTask(BATAS_RENCANA.kriteriaAnak),
      },
    },
  },
});

/** Sidik skema (bukti): skema yang dipakai bisa dibuktikan sama dengan milik daemon. */
export const HASH_SKEMA_RENCANA = createHash("sha256")
  .update(JSON.stringify(SKEMA_RENCANA))
  .digest("hex");

export const KODE_RENCANA = [
  "RENCANA_TIDAK_ADA",
  "RENCANA_BENTUK_SALAH",
  "RENCANA_GLOB_TIDAK_SAH",
  "RENCANA_TERLALU_BESAR",
  "RENCANA_SENSITIF_TIDAK_DITANDAI",
  "RENCANA_REPO_TIDAK_DIKENAL",
] as const;
export type KodeRencana = (typeof KODE_RENCANA)[number];
export type HasilRencana = { sah: true; rencana: Rencana } | { sah: false; kode: KodeRencana };

const RE_TERLARANG = new RegExp(KELAS_TERLARANG, "u");
class Tolak extends Error {
  constructor(readonly kode: KodeRencana) {
    super(kode);
  }
}
const bentuk = (): never => {
  throw new Tolak("RENCANA_BENTUK_SALAH");
};
const polos = (x: unknown): Record<string, unknown> =>
  typeof x === "object" &&
  x !== null &&
  !Array.isArray(x) &&
  Object.getPrototypeOf(x) === Object.prototype
    ? (x as Record<string, unknown>)
    : bentuk();
/** Kunci persis `kunci` (data milik sendiri, tanpa getter); kunci tambahan = bentuk salah. */
function baca(x: unknown, kunci: readonly string[]): Record<string, unknown> {
  const o = polos(x);
  const k = Object.keys(o);
  if (k.length !== kunci.length || !kunci.every((n) => k.includes(n))) bentuk();
  const salin: Record<string, unknown> = {};
  for (const n of kunci) {
    const d = Object.getOwnPropertyDescriptor(o, n);
    if (!d || !("value" in d)) bentuk();
    salin[n] = d?.value;
  }
  return salin;
}
/**
 * Teks: panjang 1..maks dalam CODE POINT (sama dengan `maxLength` JSON Schema, review #68 B4), tanpa
 * karakter terlarang; `\n` hanya bila multibaris.
 */
const teks = (x: unknown, maks: number, multibaris = false): string => {
  if (typeof x !== "string" || x.trim().length === 0 || x.length > 2 * maks) return bentuk();
  if (Array.from(x).length > maks) return bentuk();
  // Spasi di tepi ditolak (review #70 W1): Cairn men-trim judul task, jadi `"Fitur login "` membuat
  // jawaban `buatTask` tak cocok dengan permintaan (BENTUK_TIDAK_VALID permanen, task yatim).
  if (x !== x.trim()) return bentuk();
  // `\n`/`\r` = kontrol (`\p{Cc}`, terlarang) kecuali `\n` di teks multibaris.
  return RE_TERLARANG.test(multibaris ? x.replaceAll("\n", " ") : x) ? bentuk() : x;
};
const daftar = (x: unknown, min: number, maks: number): unknown[] =>
  Array.isArray(x) && x.length >= min && x.length <= maks && Object.keys(x).length === x.length
    ? [...x]
    : bentuk();

function bacaCakupan(x: unknown): CakupanRencana {
  const o = baca(x, ["berkas", "maks_baris"]);
  const berkas = daftar(o.berkas, 1, BATAS_RENCANA.glob).map((p) => teks(p, 512));
  if (new Set(berkas).size !== berkas.length) bentuk();
  // Glob lewat validator M3a (peka huruf, tanpa kelas/kurawal/backslash/segmen `.`/`..`).
  if (!berkas.every((p) => kompilasiGlob(p) !== null)) throw new Tolak("RENCANA_GLOB_TIDAK_SAH");
  const m = o.maks_baris;
  if (!Number.isSafeInteger(m) || (m as number) < 1 || (m as number) > BATAS_RENCANA.maksBaris)
    bentuk();
  const c = { berkas, maks_baris: m as number };
  if (Buffer.byteLength(JSON.stringify(c)) > BATAS_RENCANA.cakupanByte)
    throw new Tolak("RENCANA_TERLALU_BESAR");
  return c;
}

function bacaTask(x: unknown, maksKriteria: number, ekstra: readonly string[] = []) {
  const o = baca(x, [...WAJIB_TASK, ...ekstra]);
  const kriteria = daftar(o.kriteria, 1, maksKriteria).map((k) =>
    teks(k, BATAS_RENCANA.teksKriteria),
  );
  if (typeof o.sensitif !== "boolean") bentuk();
  const task: TaskRencana = {
    judul: teks(o.judul, BATAS_RENCANA.judul),
    kriteria,
    cakupan: bacaCakupan(o.cakupan),
    sensitif: o.sensitif as boolean,
  };
  return { task, o };
}

/** Entri diff sintetis untuk menilai sebuah path persis dengan daftar sensitif M3a. */
const entri = (path: string): EntriDiff => ({
  path,
  status: "M",
  modeLama: "100644",
  modeBaru: "100644",
  tambah: 0,
  hapus: 0,
  barisTambah: [],
  byteBerubah: 0,
  aneh: [],
});

/**
 * Apakah cakupan MUNGKIN menyentuh berkas sensitif (gagal-tertutup): glob berwildcard (`*`, `?`) selalu
 * dianggap mungkin; path persis dinilai `berkasSensitif` M3a (allowlist per repo, Y6). Repo tak dikenal
 * → `null`.
 */
export function cakupanMungkinSensitif(repo: string, berkas: readonly string[]): boolean | null {
  if (berkas.some((p) => /[*?]/.test(p))) {
    const r = berkasSensitif({ mergeBase: "", head: "", entri: [] }, { repo });
    return r.ok ? true : null;
  }
  const r = berkasSensitif({ mergeBase: "", head: "", entri: berkas.map(entri) }, { repo });
  return r.ok ? r.berkas.length > 0 : null;
}

function nilai(x: unknown, repo: string): Rencana {
  if (Buffer.byteLength(JSON.stringify(x) ?? "") > BATAS_RENCANA.totalByte)
    throw new Tolak("RENCANA_TERLALU_BESAR");
  const { task, o } = bacaTask(x, BATAS_RENCANA.kriteria, ["ringkasan", "anak"]);
  const anak = daftar(o.anak, 0, BATAS_RENCANA.anak).map(
    (a) => bacaTask(a, BATAS_RENCANA.kriteriaAnak).task,
  );
  // Judul unik: kartu kontrak menampilkan anak per judul; dua anak bernama sama membingungkan pemilik.
  // Unik sesudah NFC: `é` prakomposisi dan `e`+U+0301 tampil sama di kartu.
  const judul = [task.judul, ...anak.map((a) => a.judul)].map((j) => j.normalize("NFC"));
  if (new Set(judul).size !== judul.length) bentuk();
  for (const t of [task, ...anak]) {
    const mungkin = cakupanMungkinSensitif(repo, t.cakupan.berkas);
    if (mungkin === null) throw new Tolak("RENCANA_REPO_TIDAK_DIKENAL");
    // Perencana boleh menandai lebih (true walau aman), tak boleh kurang.
    if (mungkin && !t.sensitif) throw new Tolak("RENCANA_SENSITIF_TIDAK_DITANDAI");
  }
  const rencana = { ...task, ringkasan: teks(o.ringkasan, BATAS_RENCANA.ringkasan, true), anak };
  // Kartu spec + kontrak yang akan dibuat daemon wajib muat untuk ID/bukti apa pun (review #68 B1).
  const kartu = periksaKartuRencana(rencana);
  if (kartu === "KARTU_TERLALU_BESAR") throw new Tolak("RENCANA_TERLALU_BESAR");
  if (kartu !== null) bentuk();
  return rencana;
}

/**
 * Validasi rencana di sisi daemon, independen dari validasi CLI (gagal-tertutup): bentuk persis skema
 * (tanpa kunci tambahan, tanpa getter/prototipe asing), teks tanpa karakter terlarang, glob sah (M3a),
 * batas jumlah/ukuran sejalan Cairn, dan penanda `sensitif` tak boleh kurang dari penilaian daemon.
 * Mengembalikan salinan bersih. Tak pernah melempar.
 */
export function validasiRencana(x: unknown, repo: string): HasilRencana {
  if (x === undefined) return { sah: false, kode: "RENCANA_TIDAK_ADA" };
  try {
    return { sah: true, rencana: nilai(x, repo) };
  } catch (e) {
    return { sah: false, kode: e instanceof Tolak ? e.kode : "RENCANA_BENTUK_SALAH" };
  }
}

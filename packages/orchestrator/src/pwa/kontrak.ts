import { MAKS_PUTARAN_ALUR, RE_KODE_STATUS } from "../daemon/fase.js";
import { STATUS_PERMINTAAN, type StatusPermintaan } from "../daemon/status.js";
import type { HasilHarian } from "../penjadwal/harian.js";
import { BATAS_MAKS_HARIAN } from "../penjadwal/harian.js";
import type { StatusJeda } from "../penjadwal/jeda.js";
import { JENIS_SLOT, RE_ID_SESI, SLOT, type Slot } from "../penjadwal/slot.js";

/**
 * Kontrak API daemon ↔ PWA (MP, §6.3). JSON per baris di unix socket kedua. Hanya baca status dan kendali
 * yang ada di desain (§6.1: jeda, lanjut, henti paksa; U3: reset batas harian). TIDAK ada approval
 * (tetap di `/ledger` Cairn, K4) dan tidak ada chat perencana (M4/M6, versi kontrak berikutnya).
 *
 * Permintaan: `{"v":1|2|3|4,"id":"<1-64 [A-Za-z0-9_-]>","op":"<op>","arg":{...}?}`.
 * Jawaban:    `{"v":<v permintaan>,"id":<id atau null>,"ok":true,"hasil":{...}}` atau `{"v":…,"id":…,"ok":false,"galat":"KODE"}`.
 *
 * v2 (aktivitas): entri `tugas` menambah `repo`, `putaran`, `kode` (semuanya wajib, boleh `null`). Daemon
 * melayani v1 DAN v2 (v1 = bentuk lama persis, kunci v2 dibuang), jadi PWA lama tetap jalan; PWA baru
 * meminta v2 dan, bila daemon lama menjawab `VERSI_TIDAK_DIDUKUNG`, mengulang dengan v1.
 *
 * v3 (arahan baru) = v2 + op `arahan` (tulis: permintaan perencanaan pemilik → `P-n`, idempoten lewat `kunci`
 * buatan klien) dan `arahan_daftar` (baca: ≤ 50 permintaan terbaru, TANPA teks). Bentuk jawaban op v1/v2
 * sama persis di v3; op baru hanya dikenal pada `v: 3` (v1/v2 → `OP_TIDAK_DIKENAL`, perilaku lama).
 */
/**
 * v4 (kuota mingguan runtime) = v3 + op `kuota` (baca: ringkasan kuota/ambang/probe) dan `atur_ambang` (tulis:
 * `{ambang: 1..plafon}`, laju kendali, diaudit di daemon dengan uid peer). Bentuk jawaban op v1-v3 sama persis
 * di v4 (byte demi byte); op baru hanya dikenal pada `v: 4` (v1-v3 → `OP_TIDAK_DIKENAL`, perilaku lama).
 * Kontrak rinci + mirror untuk PWA: `docs/api-pwa.md`.
 */
/** Versi terbaru (yang dihasilkan penyedia daemon). */
export const VERSI_API_PWA = 4;
export const VERSI_DIDUKUNG = [1, 2, 3, 4] as const;
export type VersiPwa = (typeof VERSI_DIDUKUNG)[number];
export const OP_BACA = ["status", "tugas"] as const;
export const OP_KENDALI = ["jeda", "lanjut", "reset_harian", "henti_paksa"] as const;
/** Op v3. `arahan` = tulis (laju kendali, diaudit tanpa teks); `arahan_daftar` = baca. */
export const OP_ARAHAN = ["arahan", "arahan_daftar"] as const;
/** Op v4: `kuota` = baca; `atur_ambang` = tulis (laju + antrean kendali yang sama dengan op kendali). */
export const OP_KUOTA = ["kuota", "atur_ambang"] as const;
export type OpPwa =
  | (typeof OP_BACA)[number]
  | (typeof OP_KENDALI)[number]
  | (typeof OP_ARAHAN)[number]
  | (typeof OP_KUOTA)[number];

export type KodePwa =
  | "PEER_DITOLAK"
  | "PESAN_TERLALU_BESAR"
  | "PROTOKOL_TIDAK_VALID"
  /** `v` ada tetapi bukan versi yang didukung server ini. */
  | "VERSI_TIDAK_DIDUKUNG"
  | "OP_TIDAK_DIKENAL"
  | "ARG_TIDAK_VALID"
  | "LAJU_TERLAMPAUI"
  /** Penyedia melewati batas waktu: aksi kendali MUNGKIN masih berjalan atau sudah terjadi (baca `status`). */
  | "BATAS_WAKTU"
  /** Antrean kendali penuh (penyedia lambat/macet): op ini TIDAK dijalankan. */
  | "KENDALI_ANTRE_PENUH"
  /** Penyedia daemon melempar: tanpa teks/stack. */
  | "GAGAL_INTERNAL"
  /** Jawaban penyedia tak lolos validasi kontrak: tidak diteruskan ke PWA. */
  | "JAWABAN_TIDAK_VALID"
  /** v3 `arahan`: `kunci` sudah dipakai permintaan dengan teks lain; tak ada permintaan baru. */
  | "KUNCI_BENTROK"
  /** v3 `arahan`: sudah `MAKS_PERMINTAAN_BARU` arahan menunggu perencana; tak ada permintaan baru. */
  | "ANTREAN_ARAHAN_PENUH"
  /** v4 `atur_ambang`: bilangan bulat 1..100 tetapi di atas plafon root; ambang TIDAK diubah. */
  | "AMBANG_DI_ATAS_PLAFON";

export interface PermintaanPwa {
  /** Versi permintaan: jawaban memakai versi yang sama (amplop `v` dan bentuk `hasil`). */
  v: VersiPwa;
  id: string;
  op: OpPwa;
  /** Hanya `henti_paksa` (wajib): slot tertentu, atau `semua` = jeda dulu lalu henti semua sesi berjalan. */
  slot?: TargetHenti;
  /** Hanya `arahan` (wajib, v3): teks SUDAH dinormalisasi NFC dan divalidasi (`teksArahan`). */
  arahan?: ArgArahan;
  /** Hanya `atur_ambang` (wajib, v4): bilangan bulat 1..100 (batas plafon root dicek penyedia). */
  ambang?: number;
}

export interface ArgArahan {
  teks: string;
  kunci: string;
}

/**
 * Galat op yang BOLEH diteruskan ke PWA dengan kodenya sendiri (bukan `GAGAL_INTERNAL`). Hanya kode yang
 * didaftar di sini; penyedia melemparnya untuk hasil pasti (op tidak dijalankan).
 */
export class GalatOpPwa extends Error {
  constructor(readonly kode: "KUNCI_BENTROK" | "ANTREAN_ARAHAN_PENUH" | "AMBANG_DI_ATAS_PLAFON") {
    super(kode);
    this.name = "GalatOpPwa";
  }
}

export const TARGET_HENTI = [...SLOT, "semua"] as const;
export type TargetHenti = (typeof TARGET_HENTI)[number];

/** Selaras `StatusJeda`/`HasilHarian` (asersi tipe di tes kontrak). */
export const SEBAB_JEDA = ["BELUM_ADA", "TAK_TERBACA", "TAK_DIKENAL", "DIJEDA"] as const;
export const ALASAN_HARIAN = ["BATAS_HARIAN_HABIS", "BATAS_HARIAN_RUSAK"] as const;
export type SebabJeda = Extract<StatusJeda, { terjeda: true }>["sebab"];
export type AlasanHarian = Extract<HasilHarian, { boleh: false }>["alasan"];
export const STATUS_TUGAS = [
  "antre",
  "berjalan",
  "menunggu_ci",
  "menunggu_review",
  "menunggu_pemilik",
  "di_antrean_merge",
  "selesai",
  "berhenti",
] as const;

export interface StatusPwa {
  jeda: { terjeda: boolean; sebab: (typeof SEBAB_JEDA)[number] | null };
  /** `alasan` null ⇔ `sisa` ≥ 1 (selaras `PenghitungHarian.periksa`). */
  harian: { maks: number; sisa: number; alasan: (typeof ALASAN_HARIAN)[number] | null };
  /** Selalu empat entri, urut `SLOT`; satu sesi tak pernah di dua slot. */
  slot: { slot: Slot; jenis: (typeof JENIS_SLOT)[Slot]; sesi: string | null }[];
  anomaliSlot: boolean;
  /** Waktu daemon (ISO UTC, milidetik). */
  waktu: string;
}

/** Entri `tugas` v1 (bentuk lama persis). */
export interface TugasPwaV1 {
  task: string;
  status: (typeof STATUS_TUGAS)[number];
  slot: Slot | null;
  pr: number | null;
  head: string | null;
  diperbarui: string;
}

/**
 * Entri `tugas` v2 (yang dihasilkan penyedia): v1 + aktivitas. Semua kunci wajib; `null` = tak diketahui
 * (mis. item antrean Cairn tanpa alur daemon). Tetap tanpa teks bebas: `repo` = `pemilik/nama` GitHub,
 * `putaran` 0..`MAKS_PUTARAN_ALUR` (0 = pertama), `kode` = kode status tetap daemon (`RE_KODE_STATUS`:
 * huruf besar/angka/`_:.-`, mis. `KELUAR_NON_NOL`, `CI:GAGAL`, `REVIEW:PERLU_PERBAIKAN`): sebab putaran
 * ulang / berhenti / galat sementara terakhir. v2 juga mewajibkan `slot` ≠ null ⇔ `status` = `berjalan`.
 */
export interface TugasPwa extends TugasPwaV1 {
  repo: string | null;
  putaran: number | null;
  kode: string | null;
}

/** Jawaban `arahan` (v3): `status` = status permintaan SAAT INI (kunci sama → bisa sudah lanjut). */
export interface HasilArahanPwa {
  permintaan: string;
  status: StatusPermintaan;
}

/**
 * Entri `arahan_daftar` (v3). Tanpa teks: `kode` = kode status tetap akhir (`RE_KODE_STATUS`) atau `null`,
 * `task` = task induk Cairn (`T-n`) HANYA bila `status` = `diterapkan` (selain itu `null`).
 */
export interface ArahanPwa {
  id: string;
  status: StatusPermintaan;
  kode: string | null;
  dibuat: string;
  task: string | null;
}

export const STATUS_KUOTA = ["normal", "ambang", "tak_terbaca"] as const;
/** Batas atas anggaran probe harian (root `SENESCHAL_PROBE_PER_HARI`, 0..1000). */
export const BATAS_PROBE_PWA = 1000;

/**
 * Jawaban `kuota` dan `atur_ambang` (v4). Semua kunci wajib. `terbaca` ⇔ `status` ≠ `tak_terbaca`. Saat `terbaca`
 * true: `utilisasiPersen` (0..150, SATU desimal), `resetsAt` (ISO UTC, milidetik) dan `umurBacaanMs` non-null; saat
 * false boleh berisi bacaan terakhir yang basi atau `null`. `ambang` = ambang EFEKTIF = min(`ambangTersimpan`,
 * `plafon`); `status` `ambang` = sesi baru ditahan karena kuota (bukan jeda manual); `jedaManual` = jeda pemilik
 * (independen; `lanjut` hanya menghapus ini dan tak melewati gerbang kuota).
 */
export interface KuotaPwa {
  terbaca: boolean;
  utilisasiPersen: number | null;
  resetsAt: string | null;
  umurBacaanMs: number | null;
  ambang: number;
  ambangTersimpan: number;
  plafon: number;
  status: (typeof STATUS_KUOTA)[number];
  jedaManual: boolean;
  probeSisaHariIni: number;
  probeMaksHarian: number;
}

export const BATAS_KONTRAK = { tugas: 200, arahan: 50 } as const;
/**
 * Batas teks arahan: byte UTF-8 dari `JSON.stringify(teks)` TANPA dua tanda kutip (yaitu ukuran teks di baris
 * permintaan, termasuk escape `\n`, `\t`, `\"`, `\\`). 3000 + amplop (≤ ±200 byte dengan `id`/`kunci` 64)
 * muat dalam `maksPesanByte` 4096 DENGAN ANDAIAN klien mengirim UTF-8 mentah seperti `JSON.stringify` JS
 * (non-ASCII tak di-escape `\uXXXX`). Klien yang meng-escape non-ASCII bisa melewati 4096 untuk teks yang
 * sama: server memotong baris > 4096 lebih dulu (`PESAN_TERLALU_BESAR`, koneksi ditutup), jadi tak ada teks
 * terpotong yang diterima. Diukur SESUDAH normalisasi NFC.
 */
export const MAKS_BYTE_ARAHAN = 3000;
export const RE_KUNCI_ARAHAN = /^[A-Za-z0-9_-]{16,64}$/;
/** Karakter kontrol C0/C1 selain `\n` dan `\t`. */
const RE_KONTROL_ARAHAN = /[^\P{Cc}\n\t]/u;
/** Surrogate tunggal (tak bisa dikodekan UTF-8). */
const RE_SURROGATE = /\p{Cs}/u;

/** Ukuran teks arahan menurut `MAKS_BYTE_ARAHAN` (teks sudah NFC). */
export function ukuranArahan(teks: string): number {
  return Buffer.byteLength(JSON.stringify(teks), "utf8") - 2;
}

/**
 * Teks arahan yang sah, dinormalisasi NFC, atau `null`: string, tak kosong sesudah `trim`, tanpa karakter
 * kontrol selain `\n`/`\t`, tanpa surrogate tunggal, `ukuranArahan` ≤ `MAKS_BYTE_ARAHAN`. Emoji, huruf
 * multibyte, dan tanda arah (bidi) diterima: teks hanya dipakai sebagai DATA berpagar di brief perencana
 * (karakter format/bidi dinetralkan `kutipData`) dan tak pernah dikirim balik ke PWA. Tak pernah melempar.
 */
export function teksArahan(x: unknown): string | null {
  if (typeof x !== "string") return null;
  const n = x.normalize("NFC");
  if (n.trim() === "" || RE_KONTROL_ARAHAN.test(n) || RE_SURROGATE.test(n)) return null;
  return ukuranArahan(n) <= MAKS_BYTE_ARAHAN ? n : null;
}
const RE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const RE_TASK = /^T-[1-9][0-9]{0,8}$/;
const RE_P = /^P-[1-9][0-9]{0,8}$/;
const RE_SHA = /^[0-9a-f]{40}$/;
const RE_WAKTU = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/;
/** `pemilik/nama` GitHub (pola `RE_REPO` daemon) tanpa nama `.`/`..` (review #127; salinan di hermes-client sama). */
export const RE_REPO_PWA = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.\.?$)[A-Za-z0-9._-]{1,100}$/;

const polos = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" &&
  x !== null &&
  !Array.isArray(x) &&
  Object.getPrototypeOf(x) === Object.prototype;
const kunciPas = (o: Record<string, unknown>, wajib: string[], opsional: string[] = []) =>
  wajib.every((k) => Object.hasOwn(o, k)) &&
  Object.keys(o).every((k) => wajib.includes(k) || opsional.includes(k));
const salahSatu = <T extends string>(daftar: readonly T[], v: unknown): v is T =>
  typeof v === "string" && (daftar as readonly string[]).includes(v);
const bulat = (v: unknown, maks: number): v is number =>
  Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= maks;

export type HasilUrai =
  | { ok: true; minta: PermintaanPwa }
  /** `v` hanya bila versi permintaan sudah terbaca dan didukung (amplop galat memakainya; selain itu 1). */
  | { ok: false; id: string | null; kode: KodePwa; v?: VersiPwa };

/** Urai satu baris permintaan (tak tepercaya). Tak pernah melempar. */
export function uraiPermintaan(baris: string): HasilUrai {
  let m: unknown;
  try {
    m = JSON.parse(baris);
  } catch {
    return { ok: false, id: null, kode: "PROTOKOL_TIDAK_VALID" };
  }
  if (!polos(m)) return { ok: false, id: null, kode: "PROTOKOL_TIDAK_VALID" };
  const id = typeof m.id === "string" && RE_ID.test(m.id) ? m.id : null;
  if (id === null || !Object.hasOwn(m, "v")) return { ok: false, id, kode: "PROTOKOL_TIDAK_VALID" };
  // `includes` tanpa koersi: "1", 1.0 dari JSON = 1 (number), 1.5/null/"2" ditolak.
  if (!(VERSI_DIDUKUNG as readonly unknown[]).includes(m.v))
    return { ok: false, id, kode: "VERSI_TIDAK_DIDUKUNG" };
  const v = m.v as VersiPwa;
  if (!kunciPas(m, ["v", "id", "op"], ["arg"]))
    return { ok: false, id, v, kode: "PROTOKOL_TIDAK_VALID" };
  // Op v3 hanya dikenal pada v3+ dan op v4 hanya pada v4: versi lebih lama tetap `OP_TIDAK_DIKENAL`.
  if (
    !salahSatu(OP_BACA, m.op) &&
    !salahSatu(OP_KENDALI, m.op) &&
    !(v >= 3 && salahSatu(OP_ARAHAN, m.op)) &&
    !(v >= 4 && salahSatu(OP_KUOTA, m.op))
  )
    return { ok: false, id, v, kode: "OP_TIDAK_DIKENAL" };
  const op = m.op as OpPwa;
  const punyaArg = Object.hasOwn(m, "arg");
  if (op === "atur_ambang") {
    const a = m.arg;
    // Bilangan bulat JSON 1..100 (bukan "60", 60.5, true, null, 1e2 ditulis sebagai bukan bulat); plafon root
    // (≤ 100) dicek penyedia → `AMBANG_DI_ATAS_PLAFON`.
    if (!polos(a) || !kunciPas(a, ["ambang"]) || !Number.isSafeInteger(a.ambang))
      return { ok: false, id, v, kode: "ARG_TIDAK_VALID" };
    const ambang = a.ambang as number;
    if (ambang < 1 || ambang > 100) return { ok: false, id, v, kode: "ARG_TIDAK_VALID" };
    return { ok: true, minta: { v, id, op, ambang } };
  }
  if (op === "arahan") {
    const a = m.arg;
    if (!polos(a) || !kunciPas(a, ["teks", "kunci"]))
      return { ok: false, id, v, kode: "ARG_TIDAK_VALID" };
    const teks = teksArahan(a.teks);
    if (teks === null || typeof a.kunci !== "string" || !RE_KUNCI_ARAHAN.test(a.kunci))
      return { ok: false, id, v, kode: "ARG_TIDAK_VALID" };
    return { ok: true, minta: { v, id, op, arahan: { teks, kunci: a.kunci } } };
  }
  if (op !== "henti_paksa")
    return punyaArg
      ? { ok: false, id, v, kode: "ARG_TIDAK_VALID" }
      : { ok: true, minta: { v, id, op } };
  // henti_paksa: `arg.slot` wajib dan eksplisit; `{}` tidak pernah berarti "semua".
  const a = m.arg;
  if (!polos(a) || !kunciPas(a, ["slot"]) || !salahSatu(TARGET_HENTI, a.slot))
    return { ok: false, id, v, kode: "ARG_TIDAK_VALID" };
  return { ok: true, minta: { v, id, op, slot: a.slot } };
}

function statusSah(x: unknown): x is StatusPwa {
  if (!polos(x) || !kunciPas(x, ["jeda", "harian", "slot", "anomaliSlot", "waktu"])) return false;
  const { jeda: j, harian: h, slot: s } = x;
  if (!polos(j) || !kunciPas(j, ["terjeda", "sebab"]) || typeof j.terjeda !== "boolean")
    return false;
  if (j.terjeda ? !salahSatu(SEBAB_JEDA, j.sebab) : j.sebab !== null) return false;
  if (!polos(h) || !kunciPas(h, ["maks", "sisa", "alasan"])) return false;
  if (!bulat(h.maks, BATAS_MAKS_HARIAN) || !bulat(h.sisa, h.maks)) return false;
  if (h.alasan === null ? h.sisa < 1 : !salahSatu(ALASAN_HARIAN, h.alasan) || h.sisa !== 0)
    return false;
  if (!Array.isArray(s) || s.length !== SLOT.length) return false;
  const slotSah = s.every(
    (e, i) =>
      polos(e) &&
      kunciPas(e, ["slot", "jenis", "sesi"]) &&
      e.slot === SLOT[i] &&
      e.jenis === JENIS_SLOT[SLOT[i] as Slot] &&
      (e.sesi === null || (typeof e.sesi === "string" && RE_ID_SESI.test(e.sesi))),
  );
  const sesi = slotSah ? s.map((e) => e.sesi).filter((v) => v !== null) : [];
  return (
    slotSah &&
    new Set(sesi).size === sesi.length &&
    typeof x.anomaliSlot === "boolean" &&
    typeof x.waktu === "string" &&
    RE_WAKTU.test(x.waktu)
  );
}

const KUNCI_KUOTA = [
  "terbaca",
  "utilisasiPersen",
  "resetsAt",
  "umurBacaanMs",
  "ambang",
  "ambangTersimpan",
  "plafon",
  "status",
  "jedaManual",
  "probeSisaHariIni",
  "probeMaksHarian",
];
const persen1 = (x: unknown): x is number =>
  typeof x === "number" &&
  Number.isFinite(x) &&
  x >= 0 &&
  x <= 150 &&
  Math.abs(x * 10 - Math.round(x * 10)) < 1e-9;
const persenBulat = (x: unknown): x is number =>
  Number.isSafeInteger(x) && (x as number) >= 1 && (x as number) <= 100;

function kuotaSah(x: unknown): x is KuotaPwa {
  if (!polos(x) || !kunciPas(x, KUNCI_KUOTA)) return false;
  if (
    typeof x.terbaca !== "boolean" ||
    typeof x.jedaManual !== "boolean" ||
    !salahSatu(STATUS_KUOTA, x.status) ||
    x.terbaca !== (x.status !== "tak_terbaca") ||
    !persenBulat(x.ambang) ||
    !persenBulat(x.ambangTersimpan) ||
    !persenBulat(x.plafon) ||
    x.ambang !== Math.min(x.ambangTersimpan, x.plafon) ||
    !bulat(x.probeMaksHarian, BATAS_PROBE_PWA) ||
    !bulat(x.probeSisaHariIni, x.probeMaksHarian)
  )
    return false;
  if (x.utilisasiPersen !== null && !persen1(x.utilisasiPersen)) return false;
  if (x.resetsAt !== null && !(typeof x.resetsAt === "string" && RE_WAKTU.test(x.resetsAt)))
    return false;
  if (x.umurBacaanMs !== null && !bulat(x.umurBacaanMs, Number.MAX_SAFE_INTEGER)) return false;
  // Bacaan tak boleh setengah: ketiganya ada atau ketiganya null; terbaca ⇒ ada.
  const ada = [x.utilisasiPersen, x.resetsAt, x.umurBacaanMs].map((v) => v !== null);
  if (!ada.every((v) => v === ada[0])) return false;
  return !x.terbaca || ada[0] === true;
}

const KUNCI_TUGAS_V1 = ["task", "status", "slot", "pr", "head", "diperbarui"];
const KUNCI_TUGAS_V2 = [...KUNCI_TUGAS_V1, "repo", "putaran", "kode"];

function tugasSah(x: unknown, v: VersiPwa): x is TugasPwa {
  if (!polos(x)) return false;
  if (v === 1) return kunciPas(x, KUNCI_TUGAS_V1) && tugasDasarSah(x);
  return (
    kunciPas(x, KUNCI_TUGAS_V2) &&
    tugasDasarSah(x) &&
    (x.repo === null || (typeof x.repo === "string" && RE_REPO_PWA.test(x.repo))) &&
    (x.putaran === null || bulat(x.putaran, MAKS_PUTARAN_ALUR)) &&
    (x.kode === null || (typeof x.kode === "string" && RE_KODE_STATUS.test(x.kode))) &&
    (x.status === "berjalan") === (x.slot !== null)
  );
}

function tugasDasarSah(x: Record<string, unknown>): boolean {
  return (
    typeof x.task === "string" &&
    RE_TASK.test(x.task) &&
    salahSatu(STATUS_TUGAS, x.status) &&
    (x.slot === null || salahSatu(SLOT, x.slot)) &&
    (x.pr === null || (bulat(x.pr, Number.MAX_SAFE_INTEGER) && (x.pr as number) > 0)) &&
    (x.head === null || (typeof x.head === "string" && RE_SHA.test(x.head))) &&
    typeof x.diperbarui === "string" &&
    RE_WAKTU.test(x.diperbarui)
  );
}

const statusPermintaan = (x: unknown) => salahSatu(STATUS_PERMINTAAN, x);

function arahanSah(x: unknown): x is HasilArahanPwa {
  return (
    polos(x) &&
    kunciPas(x, ["permintaan", "status"]) &&
    typeof x.permintaan === "string" &&
    RE_P.test(x.permintaan) &&
    statusPermintaan(x.status)
  );
}

function daftarArahanSah(x: unknown): boolean {
  if (!polos(x) || !kunciPas(x, ["arahan"]) || !Array.isArray(x.arahan)) return false;
  if (x.arahan.length > BATAS_KONTRAK.arahan) return false;
  const id = new Set<unknown>();
  return x.arahan.every((e: unknown) => {
    if (!polos(e) || !kunciPas(e, ["id", "status", "kode", "dibuat", "task"])) return false;
    if (id.has(e.id)) return false;
    id.add(e.id);
    return (
      typeof e.id === "string" &&
      RE_P.test(e.id) &&
      statusPermintaan(e.status) &&
      (e.kode === null || (typeof e.kode === "string" && RE_KODE_STATUS.test(e.kode))) &&
      typeof e.dibuat === "string" &&
      RE_WAKTU.test(e.dibuat) &&
      (e.task === null
        ? true
        : typeof e.task === "string" && RE_TASK.test(e.task) && e.status === "diterapkan")
    );
  });
}

/**
 * Validasi jawaban penyedia daemon sebelum dikirim ke PWA (gagal-tertutup: bentuk persis, tanpa kunci
 * tambahan, hanya id/enum/angka/waktu, tanpa teks bebas). `status` dan semua op kendali → `StatusPwa`
 * (sama di semua versi); `tugas` → `{tugas: TugasPwa[]}` (≤ 200) dengan bentuk entri versi `v` (v2 = v3);
 * v3: `arahan` → `HasilArahanPwa`, `arahan_daftar` → `{arahan: ArahanPwa[]}` (≤ 50, id unik). Tak pernah melempar.
 */
export function jawabanSah(op: OpPwa, x: unknown, v: VersiPwa = VERSI_API_PWA): boolean {
  try {
    switch (op) {
      case "status":
      case "jeda":
      case "lanjut":
      case "reset_harian":
      case "henti_paksa":
        return statusSah(x);
      case "tugas":
        if (!polos(x) || !kunciPas(x, ["tugas"]) || !Array.isArray(x.tugas)) return false;
        return x.tugas.length <= BATAS_KONTRAK.tugas && x.tugas.every((t) => tugasSah(t, v));
      case "arahan":
        return v >= 3 && arahanSah(x);
      case "arahan_daftar":
        return v >= 3 && daftarArahanSah(x);
      case "kuota":
      case "atur_ambang":
        return v >= 4 && kuotaSah(x);
      default:
        return false;
    }
  } catch {
    return false;
  }
}

/**
 * Serialisasi jawaban yang TERVALIDASI: `JSON.stringify` → `JSON.parse` → `jawabanSah` (bentuk terbaru,
 * keluaran penyedia) atas salinan hasil parse, lalu kembalikan string itu sendiri. Yang dikirim ke PWA =
 * persis teks yang divalidasi, jadi `toJSON` milik objek, getter, atau prototipe tidak bisa menyelundupkan
 * teks bebas. Bentuk v2 = v3 untuk semua op v2. Untuk permintaan v1, `tugas` yang sudah sah v3 diproyeksikan ke kunci v1 dari salinan parse
 * (bukan objek penyedia), di-stringify, dan divalidasi lagi dengan aturan v1. `null` = tak sah. Tak pernah melempar.
 */
export function serialisasiJawaban(
  op: OpPwa,
  x: unknown,
  v: VersiPwa = VERSI_API_PWA,
): string | null {
  try {
    const teks = JSON.stringify(x);
    if (typeof teks !== "string") return null;
    const salinan: unknown = JSON.parse(teks);
    if (!jawabanSah(op, salinan, VERSI_API_PWA)) return null;
    if (v !== 1 || op !== "tugas") return teks;
    const v1 = JSON.stringify({
      tugas: (salinan as { tugas: TugasPwa[] }).tugas.map(
        ({ task, status, slot, pr, head, diperbarui }): TugasPwaV1 => ({
          task,
          status,
          slot,
          pr,
          head,
          diperbarui,
        }),
      ),
    });
    return jawabanSah(op, JSON.parse(v1), 1) ? v1 : null;
  } catch {
    return null;
  }
}

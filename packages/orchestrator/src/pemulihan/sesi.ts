import { RE_UUID } from "../argumen.js";
import { GalatRunner, type KodeGalat } from "../galat.js";
import { type HasilGiliran, kodeDariStream } from "../runner.js";
import { type RingkasanStream, ringkasanAsli } from "../stream.js";
import { type BuktiUnitBerhenti, buktiSah } from "./unit.js";

export type { BuktiUnitBerhenti } from "./unit.js";

/**
 * Keputusan giliran berikut untuk satu sesi Claude Code sesudah crash/restart daemon (M5a3, §6.2,
 * §10.3 P3/P4). Murni: masukan = jejak giliran yang dicatat daemon (urut waktu, penyimpanan = StatusDaemon
 * M5a2) + bukti bahwa unit sesi itu sudah berhenti.
 *
 * Aturan gagal-tertutup:
 * - `--session-id <id>` (sesi BARU) hanya bila belum pernah ada giliran yang DIMULAI untuk id itu. Id yang
 *   pernah dipakai tak pernah dikirim ulang sebagai sesi baru (P4: Claude Code bisa sudah membuat sesinya).
 * - `--resume <id>` hanya bila riwayat utuh (mulai/selesai bergantian, semua giliran sebelumnya bersih) dan
 *   giliran terakhir SELESAI dengan: `kode` runner `null`, tepat satu result `success` tanpa `is_error`,
 *   stream tak terpotong, tanpa `session_id` asing, dan `session_id` stream = id yang diminta.
 *   (`error_max_turns` TIDAK dilanjutkan: daemon tak memakai `--max-turns`, review #85 C4.)
 * - Selain itu `ulang`: daemon membuat sesi BARU dengan id baru (brief lengkap); sesi lama ditinggalkan.
 *
 * `ulang` beruntun untuk task yang sama WAJIB dibatasi pemanggil (daemon: hitung per task, lalu tahan/alarm),
 * agar stream yang selalu tercemar tak membuat loop sesi baru tanpa akhir (review #85 C5).
 */
export type JejakGiliran = JejakMulai | JejakSelesai;

/** Dicatat SEBELUM unit giliran dimulai. */
export interface JejakMulai {
  tahap: "mulai";
}

/** Dicatat sesudah hasil giliran dibaca utuh (`jejakDariHasil` / `jejakDariStream`). */
export interface JejakSelesai {
  tahap: "selesai";
  /** Kode galat runner; `null` = giliran sukses. Wajib ada (tak ada ≠ sukses, review #85 S-1). */
  kode: KodeGalat | null;
  /** `session_id` yang dibuktikan stream (`RingkasanStream.sessionId`). */
  sesiStream?: string;
  /** Result pertama stream (`subtype`, `is_error`). */
  subtype?: string;
  isError?: boolean;
  /** Dari ringkasan stream: diperiksa ulang di sini, tak hanya lewat `kode`. */
  jumlahHasil: number;
  terpotong: boolean;
  sesiTidakCocok: boolean;
}

export type AlasanUlang =
  | "GILIRAN_TERPUTUS"
  | "SESI_TAK_TERBUKTI"
  | "STREAM_TERCEMAR"
  | "HASIL_TIDAK_BERSIH"
  /** Urutan mulai/selesai rusak, atau giliran sebelumnya tidak bersih (review #85 C2). */
  | "RIWAYAT_TERCEMAR";

export type KeputusanSesi =
  | { jenis: "baru"; sesiId: string }
  | { jenis: "lanjut"; sesiId: string }
  | { jenis: "ulang"; alasan: AlasanUlang };

/** Kode yang berarti stream/sesi tak bisa dipercaya untuk dilanjutkan. */
const TERCEMAR: ReadonlySet<KodeGalat> = new Set([
  "HASIL_GANDA",
  "SESI_TIDAK_COCOK",
  "PENULIS_TERSISA",
  "STREAM_TERPOTONG",
  "BERKAS_STREAM_TIDAK_VALID",
  "BARIS_TERLALU_PANJANG",
]);

const tidakValid = (pesan: string) => new GalatRunner("ARGUMEN_TIDAK_VALID", pesan);

function bagianStream(s: RingkasanStream | undefined) {
  return {
    ...(s?.sessionId !== undefined && { sesiStream: s.sessionId }),
    ...(s?.hasil && { subtype: s.hasil.subtype, isError: s.hasil.isError }),
    jumlahHasil: s?.jumlahHasil ?? 0,
    terpotong: s?.terpotong ?? false,
    sesiTidakCocok: s?.sesiTidakCocok ?? false,
  };
}

/** Jejak giliran SELESAI dari hasil runner (giliran yang ditunggu daemon sampai selesai). */
export function jejakDariHasil(h: HasilGiliran): JejakSelesai {
  if ((h.status === "selesai") !== (h.kode === undefined))
    throw tidakValid("hasil giliran tak konsisten (status/kode)");
  return { tahap: "selesai", kode: h.kode ?? null, ...bagianStream(h.stream) };
}

/**
 * Jejak giliran SELESAI dari stream yang dibaca ulang sesudah daemon restart (unit sudah berhenti; hasil
 * runner tak ada). `kode` memakai ulang aturan runner (`kodeDariStream`), jadi `--resume` tak pernah lebih
 * longgar dari giliran yang ditunggu langsung. `ringkasan` wajib FINAL (`bacaStream` dengan `selesai: true`
 * sampai akhir berkas, tanpa `sampaiOffset` yang memotong) dan dibaca dengan `sesiDiminta` = `sesiId` di
 * semua tail (review #95 W1); selain itu `ARGUMEN_TIDAK_VALID`. `bukti` wajib dari `periksaUnitBerhenti`
 * untuk `sesiId` ini. `keluarNol` = unit melaporkan proses
 * `claude` keluar 0; selain itu `KELUAR_NON_NOL` (atau `BATAS_LAJU` bila stream memuat limit ditolak, sama
 * dengan runner; review #108 S3).
 *
 * Urutan wajib pemanggil (review #95 S3): periksa unit DULU (inactive/failed, cgroup kosong → `bukti`),
 * BARU `bacaStream(..., { selesai: true, sesiDiminta })`. `final` hanya berlaku saat dibaca; berkas yang
 * tumbuh sesudahnya berarti masih ada penulis. Galat (`ARGUMEN_TIDAK_VALID`, mis. stream masih tumbuh
 * sehingga tak final) wajib diperlakukan pemanggil sebagai `ulang` + alarm, BUKAN diulang terus/crash
 * (review #95 C2). Ringkasan wajib objek dari `bacaStream`, bukan rakitan/cast (review #95 C1, §10.3 P3).
 */
export function jejakDariStream(
  ringkasan: RingkasanStream,
  o: { sesiId: string; keluarNol: boolean },
  bukti: BuktiUnitBerhenti,
): JejakSelesai {
  // Bukti WAJIB dari `periksaUnitBerhenti` untuk sesi ini (ber-merek, bukan literal; M5a3-4). Tanpa itu
  // `ulang` sesudah `GILIRAN_TERPUTUS` bisa berjalan bersamaan dengan giliran lama (review #85 S-3).
  if (!buktiSah(bukti, o?.sesiId)) throw tidakValid("tanpa bukti unit sesi sudah berhenti");
  if (typeof o?.sesiId !== "string" || !RE_UUID.test(o.sesiId))
    throw tidakValid("id sesi bukan UUID huruf kecil");
  if (typeof o.keluarNol !== "boolean") throw tidakValid("keluarNol bukan boolean");
  // Hanya objek hasil `bacaStream` (beku, terdaftar) — rakitan/cast ditolak (review #95 C1, M5a3-4).
  if (!ringkasanAsli(ringkasan)) throw tidakValid("ringkasan stream bukan hasil bacaStream");
  if (
    typeof ringkasan !== "object" ||
    ringkasan === null ||
    ringkasan.final !== true ||
    ringkasan.buangBerlanjut !== false
  )
    throw tidakValid(
      "ringkasan stream belum final (baca dengan selesai: true sampai akhir berkas)",
    );
  if (ringkasan.sesiDiminta !== o.sesiId)
    throw tidakValid("ringkasan stream tidak dibaca dengan sesiDiminta = id sesi");
  // Review #108 S3: aturan BATAS_LAJU sama dengan runner (keluar non-nol + limit ditolak = BATAS_LAJU;
  // keluar 0 → `kodeDariStream`). Jejak resume hanya untuk pekerja (tanpa skema: `perluTerstruktur` false).
  const kode = o.keluarNol
    ? (kodeDariStream(ringkasan, o.sesiId) ?? null)
    : ringkasan.batasLaju?.ditolak
      ? "BATAS_LAJU"
      : "KELUAR_NON_NOL";
  return { tahap: "selesai", kode, ...bagianStream(ringkasan) };
}

const opsional = (v: unknown, tipe: "string" | "boolean") => v === undefined || typeof v === tipe;

function jejakSah(j: unknown): j is JejakGiliran {
  if (typeof j !== "object" || j === null) return false;
  const x = j as Record<string, unknown>;
  if (x.tahap === "mulai") return true;
  return (
    x.tahap === "selesai" &&
    (x.kode === null || typeof x.kode === "string") &&
    opsional(x.sesiStream, "string") &&
    opsional(x.subtype, "string") &&
    opsional(x.isError, "boolean") &&
    Number.isSafeInteger(x.jumlahHasil) &&
    (x.jumlahHasil as number) >= 0 &&
    typeof x.terpotong === "boolean" &&
    typeof x.sesiTidakCocok === "boolean"
  );
}

/** `null` = giliran selesai ini aman dilanjutkan dengan `--resume`; selain itu alasan `ulang`. */
function nilai(j: JejakSelesai, sesiId: string): AlasanUlang | null {
  if (
    (j.kode !== null && TERCEMAR.has(j.kode)) ||
    j.jumlahHasil > 1 ||
    j.terpotong ||
    j.sesiTidakCocok
  )
    return "STREAM_TERCEMAR";
  if (j.sesiStream !== sesiId) return "SESI_TAK_TERBUKTI";
  const bersih =
    j.kode === null && j.jumlahHasil === 1 && j.subtype === "success" && j.isError === false;
  return bersih ? null : "HASIL_TIDAK_BERSIH";
}

/**
 * Putuskan giliran berikut untuk `sesiId` dari SELURUH jejak giliran sesi itu (urut waktu). Melempar
 * `GalatRunner(ARGUMEN_TIDAK_VALID)` bila `sesiId` bukan UUID huruf kecil, bukti unit berhenti tak ada,
 * atau ada entri jejak rusak (termasuk array bolong, review #85 C3).
 */
export function putuskanGiliranBerikut(
  sesiId: string,
  jejak: readonly JejakGiliran[],
  bukti: BuktiUnitBerhenti,
): KeputusanSesi {
  if (typeof sesiId !== "string" || !RE_UUID.test(sesiId))
    throw tidakValid("id sesi bukan UUID huruf kecil");
  // Bukti WAJIB dari `periksaUnitBerhenti` untuk sesi ini (ber-merek, bukan literal; M5a3-4). Tanpa itu
  // `ulang` sesudah `GILIRAN_TERPUTUS` bisa berjalan bersamaan dengan giliran lama (review #85 S-3).
  if (!buktiSah(bukti, sesiId)) throw tidakValid("tanpa bukti unit sesi sudah berhenti");
  if (!Array.isArray(jejak)) throw tidakValid("jejak giliran rusak");
  // Indeks eksplisit (bukan `every`): slot bolong dilewati `every` tetapi di sini = entri rusak.
  for (let i = 0; i < jejak.length; i++)
    if (!jejakSah(jejak[i])) throw tidakValid("jejak giliran rusak");
  if (jejak.length === 0) return { jenis: "baru", sesiId };
  // Riwayat sah = mulai, selesai, mulai, selesai, … dan setiap giliran selesai SEBELUM yang terakhir bersih
  // (giliran tak bersih seharusnya sudah berujung `ulang` dengan id baru, bukan giliran lain di id ini).
  for (let i = 0; i < jejak.length; i++) {
    const j = jejak[i] as JejakGiliran;
    if (j.tahap !== (i % 2 === 0 ? "mulai" : "selesai"))
      return { jenis: "ulang", alasan: "RIWAYAT_TERCEMAR" };
    if (j.tahap === "selesai" && i < jejak.length - 1 && nilai(j, sesiId) !== null)
      return { jenis: "ulang", alasan: "RIWAYAT_TERCEMAR" };
  }
  const akhir = jejak[jejak.length - 1] as JejakGiliran;
  // Giliran dimulai tetapi hasilnya tak pernah dibaca utuh (daemon crash di tengah): status sesi tak
  // diketahui (bisa sudah setengah jalan) → jangan lanjutkan, jangan pakai ulang id.
  if (akhir.tahap === "mulai") return { jenis: "ulang", alasan: "GILIRAN_TERPUTUS" };
  const alasan = nilai(akhir, sesiId);
  return alasan === null ? { jenis: "lanjut", sesiId } : { jenis: "ulang", alasan };
}

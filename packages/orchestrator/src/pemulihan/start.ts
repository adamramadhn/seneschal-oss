import { closeSync, constants, lstatSync, openSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as tidurAsli } from "node:timers/promises";
import type { Alarm } from "../antrean/proses.js";
import {
  type HasilRekonsiliasi,
  type KonfigRekonsiliasi,
  rekonsiliasiAntrean,
} from "../antrean/rekonsiliasi.js";
import { GalatStatus, NAMA_DB_STATUS, StatusDaemon } from "../daemon/status.js";
import { GalatRunner } from "../galat.js";
import { periksaDirStatus } from "../penjadwal/statusatomik.js";

/**
 * Pemulihan saat daemon start (M5a3, §6.2). Urutan WAJIB pemanggilan oleh daemon (review #98 S2; untuk
 * penyambungan di siklus M5a2 #90):
 * 1. `kunciInstansDaemon(dir)` (`instans.ts`) — kunci satu-instans seumur proses; `DAEMON_SUDAH_BERJALAN`
 *    → keluar. Diambil SEBELUM status dibuka.
 * 2. `bukaStatusDaemon` — `StatusDaemon.buka` sinkron dan bisa memblokir event loop ±5 dtk (teoretis ≤ 15)
 *    saat SQLite BUSY (review #80), jadi dipanggil sebelum ada yang perlu dilayani; `sibuk` diulang dengan
 *    backoff (jeda async di antara percobaan).
 * 3. `alarmStatusBaru` — basis data status baru dibuat (instalasi pertama ATAU status hilang/terhapus).
 * 4. SATU putaran `rekonsiliasiAntrean` per repo (di-await; tanpa ulang).
 * 5. Server PWA/jembatan + timer siklus dinyalakan (jeda/henti pemilik tersedia).
 * 6. `rekonsiliasiStart` di LATAR (tidak di-await sebelum langkah 5): bisa berputar ≤ `ttlKunciDetik + 60`
 *    dtk menunggu lease lama; `tuntas: false` → journal/alarm.
 */

const tidurBawaan = (ms: number) => tidurAsli(ms, undefined, { ref: false });
const bulat = (n: unknown, min: number, maks = Number.MAX_SAFE_INTEGER) =>
  Number.isSafeInteger(n) && (n as number) >= min && (n as number) <= maks;

export interface OpsiBukaStatus {
  /** Direktori status (absolut, kanonik, 0700, milik daemon). */
  dir: string;
  /** Percobaan total (bawaan 6). */
  maksCoba?: number;
  /** Jeda sesudah percobaan pertama yang `sibuk` (bawaan 1 dtk), lalu ×2 sampai `jedaMaksMs` (30 dtk). */
  jedaAwalMs?: number;
  jedaMaksMs?: number;
  tidur?: (ms: number) => Promise<void>;
  /** Hanya tes: pengganti `StatusDaemon.buka`. */
  buka?: (dir: string) => StatusDaemon;
}

/**
 * Buka `StatusDaemon`; `GalatStatus` dengan `sibuk` (proses lain memegang kunci SQLite) diulang dengan
 * backoff eksponensial. Galat lain (versi tak dikenal, berkas longgar, …) dan `sibuk` yang tak kunjung
 * lepas dilempar apa adanya: daemon TIDAK berjalan tanpa status (gagal-tertutup).
 *
 * Review #98 r2: penanda alarm status baru dibuat SEBELUM skema dibuat bila `daemon.sqlite` belum ada (dan
 * lagi sesudah pembukaan bila `dibuatBaru`), jadi crash di antara pembuatan skema dan `alarmStatusBaru`
 * tak menghilangkan alarm (pembukaan berikutnya `dibuatBaru` false, tetapi penanda tetap ada).
 */
export async function bukaStatusDaemon(o: OpsiBukaStatus): Promise<StatusDaemon> {
  const maksCoba = o.maksCoba ?? 6;
  const jedaMaks = o.jedaMaksMs ?? 30_000;
  let jeda = o.jedaAwalMs ?? 1000;
  if (!bulat(maksCoba, 1, 100) || !bulat(jeda, 1) || !bulat(jedaMaks, jeda))
    throw new GalatStatus("STATUS_MASUKAN_TIDAK_VALID", "opsi ulang buka status tidak valid");
  const buka = o.buka ?? ((d: string) => StatusDaemon.buka(d));
  const tidur = o.tidur ?? tidurBawaan;
  if (dirSah(o.dir)) {
    try {
      lstatSync(join(o.dir, NAMA_DB_STATUS));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") tandaiStatusBaru(o.dir);
    }
  }
  for (let coba = 1; ; coba++) {
    try {
      const s = buka(o.dir);
      if (s.dibuatBaru === true) tandaiStatusBaru(o.dir);
      return s;
    } catch (e) {
      if (!(e instanceof GalatStatus && e.sibuk) || coba >= maksCoba) throw e;
    }
    await tidur(jeda);
    jeda = Math.min(jeda * 2, jedaMaks);
  }
}

/**
 * Kode alarm status baru. `task` = penanda tetap `-` (bukan task: alarm tingkat daemon per repo);
 * `alarmJournal` mencatatnya sebagai `?` (RE_TASK), maknanya dibawa `kode` (review #98 C2; field alarm
 * tingkat daemon = kontrak alarm berikutnya, A6/M6).
 */
export const KODE_STATUS_BARU = "STATUS_DIBUAT_BARU";
/** Penanda "alarm status baru belum terkirim" di direktori status (review #98 S3). */
export const NAMA_PENANDA_ALARM_STATUS = "status-baru.belum-dialarm";

const dirSah = (dir: string) => {
  try {
    periksaDirStatus(dir);
    return true;
  } catch {
    return false;
  }
};

/** Buat penanda 0600 (`O_NOFOLLOW`); `true` bila sesudahnya penanda berupa berkas biasa. */
function tandaiStatusBaru(dir: string): boolean {
  const penanda = join(dir, NAMA_PENANDA_ALARM_STATUS);
  try {
    const flag = constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW;
    closeSync(openSync(penanda, flag, 0o600));
  } catch {}
  try {
    return lstatSync(penanda).isFile();
  } catch {
    return false;
  }
}

/**
 * §6.2 / M5a2-7: skema status dibuat di pembukaan ini → satu alarm per repo yang dikelola (instalasi
 * pertama: pemilik mengonfirmasi; selain itu status HILANG: item `ci` akan halted pasca-merge, putusan
 * reviewer dianggap tak ada, sesi diulang). `pascaMerge: true` karena status merge tak lagi diketahui.
 *
 * Review #98 S3: `dibuatBaru` hanya `true` di pembukaan pertama, jadi penanda 0600 dibuat di `dir` SEBELUM
 * alarm dan dihapus hanya bila SEMUA alarm terkirim; start berikutnya mengirim ulang selama penanda ada.
 * Galat alarm tak melempar: `gagal` = jumlah alarm gagal; `penandaGagal` = status baru tetapi penanda tak
 * bisa dibuat (alarm yang gagal tak akan diulang) — pemanggil mencatat keduanya ke journal.
 */
export async function alarmStatusBaru(
  status: Pick<StatusDaemon, "dibuatBaru">,
  dir: string,
  repo: readonly string[],
  alarm: Alarm,
): Promise<{ perlu: boolean; gagal: number; penandaGagal: boolean }> {
  const penanda = join(dir, NAMA_PENANDA_ALARM_STATUS);
  const baru = status.dibuatBaru === true;
  if (baru) tandaiStatusBaru(dir);
  let tertunda = false;
  try {
    tertunda = lstatSync(penanda).isFile();
  } catch {}
  if (!baru && !tertunda) return { perlu: false, gagal: 0, penandaGagal: false };
  let gagal = 0;
  for (const r of repo) {
    try {
      await alarm.kirim({ repo: r, task: "-", kode: KODE_STATUS_BARU, pascaMerge: true });
    } catch {
      gagal++;
    }
  }
  if (gagal === 0 && tertunda) {
    try {
      unlinkSync(penanda);
    } catch {}
  }
  return { perlu: true, gagal, penandaGagal: baru && !tertunda };
}

export interface KonfigRekonsiliasiStart extends KonfigRekonsiliasi {
  /** Jeda antar putaran untuk item yang belum tuntas (bawaan 30 dtk). */
  jedaUlangMs?: number;
  tidur?: (ms: number) => Promise<void>;
  jam?: () => number;
}

export interface HasilRekonsiliasiStart {
  /** Hasil TERAKHIR per task (urut kemunculan pertama). */
  hasil: HasilRekonsiliasi[];
  /** `false` = masih ada item `kunci_sibuk`/`galat` (atau daftar antrean gagal) saat batas habis. */
  tuntas: boolean;
}

const belumTuntas = (h: HasilRekonsiliasi) => h.aksi === "kunci_sibuk" || h.aksi === "galat";

/**
 * §6.2 "token kunci repo hilang → tunggu lease habis (≤ 900 dtk), lalu acquire ulang": token kunci yang
 * dipegang daemon sebelum crash hilang bersama prosesnya, jadi `rekonsiliasiAntrean` bisa kalah oleh lease
 * lamanya sendiri (`kunci_sibuk`) atau gagal sementara (`galat`: fakta GitHub/mirror, `KUNCI_HILANG`).
 * Diulang tiap `jedaUlangMs` sampai semua tuntas atau batas `ttlKunciDetik + 60` dtk sejak mulai (lease lama
 * pasti sudah habis). Tak pernah merge. Berjalan bersamaan dengan siklus (langkah 6 di atas): kunci repo
 * Cairn menserialkan keduanya, `rekonsiliasiAntrean` membaca ulang item DI BAWAH kunci (review #98 W1),
 * dan cabang S2 `langkahAntrean` memakai pemeriksaan W1 yang sama. Tidak tuntas → pemanggil
 * mencatat/alarm; item tetap ditangani S2 pada langkah antrean berikutnya.
 */
export async function rekonsiliasiStart(
  k: KonfigRekonsiliasiStart,
): Promise<HasilRekonsiliasiStart> {
  const jam = k.jam ?? Date.now;
  const tidur = k.tidur ?? tidurBawaan;
  const jeda = k.jedaUlangMs ?? 30_000;
  const ttl = k.ttlKunciDetik ?? 900;
  // Batas waktu tak sah (NaN, ≤ 0) bisa membuat ulang tanpa akhir: tolak.
  if (!bulat(ttl, 1, 900) || !bulat(jeda, 1))
    throw new GalatRunner("ARGUMEN_TIDAK_VALID", "ttl kunci / jeda ulang tidak valid");
  const batas = jam() + (ttl + 60) * 1000;
  const terakhir = new Map<string, HasilRekonsiliasi>();
  for (;;) {
    let daftarGagal = false;
    try {
      const putaran = await rekonsiliasiAntrean(k);
      const ada = new Set(putaran.map((h) => h.task));
      // Item yang belum tuntas lalu hilang dari daftar (sudah merged/halted lewat siklus) bukan sisa.
      for (const [t, h] of terakhir) if (!ada.has(t) && belumTuntas(h)) terakhir.delete(t);
      for (const h of putaran) terakhir.set(h.task, h);
    } catch {
      daftarGagal = true;
    }
    const hasil = [...terakhir.values()];
    const tuntas = !daftarGagal && !hasil.some(belumTuntas);
    if (tuntas || jam() + jeda > batas) return { hasil, tuntas };
    await tidur(jeda);
  }
}

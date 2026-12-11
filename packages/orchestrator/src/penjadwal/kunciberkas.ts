import { closeSync, constants, lstatSync, openSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { periksaDirStatus } from "./statusatomik.js";

/**
 * Kunci eksklusif antar-proses pada berkas kosong di direktori status (Node tak punya `flock`): kunci
 * EKSKLUSIF SQLite (`BEGIN EXCLUSIVE`, kunci rekaman `fcntl` yang dilepas kernel saat proses mati, juga
 * eksklusif antar-koneksi di proses yang sama), jurnal di memori. Berkas dibuat `O_CREAT|O_EXCL|O_NOFOLLOW`
 * 0600; yang sudah ada wajib berkas biasa milik uid proses, `nlink 1`, tanpa izin grup/lain. Dipakai kunci
 * satu-instans daemon (`kunciInstansDaemon`) dan penulis tunggal `jeda.json`/`harian.json` (§10.3 U2).
 */
export type KodeGalatKunciBerkas = "KUNCI_SIBUK" | "KUNCI_TIDAK_VALID";

export class GalatKunciBerkas extends Error {
  constructor(
    readonly kode: KodeGalatKunciBerkas,
    pesan: string,
  ) {
    super(pesan);
    this.name = "GalatKunciBerkas";
  }
}

export interface KunciBerkas {
  lepas(): void;
}

const RE_NAMA_KUNCI = /^\.?[a-z0-9][a-z0-9.-]{0,60}\.lock$/;

/**
 * Referensi KUAT tingkat modul ke koneksi pemegang kunci (review #98 S1 r2): bila hanya closure objek balikan
 * yang merujuknya, objek yang tak disimpan pemanggil di-GC → koneksi ditutup finalizer → kunci lepas diam-diam.
 */
const dipegang = new Set<DatabaseSync>();

/**
 * Ambil kunci `nama` di `dir`. `tungguMs` 0 = tak menunggu (dipegang → `KUNCI_SIBUK` seketika); > 0 =
 * `busy_timeout` SQLite (menunggu SINKRON, memblokir event loop ≤ `tungguMs`).
 */
export function ambilKunciBerkas(
  dir: string,
  nama: string,
  o: { tungguMs?: number; uidProses?: number } = {},
): KunciBerkas {
  const tolak = (pesan: string) => new GalatKunciBerkas("KUNCI_TIDAK_VALID", pesan);
  const tunggu = o.tungguMs ?? 0;
  const uid = "uidProses" in o ? o.uidProses : process.getuid?.();
  if (!RE_NAMA_KUNCI.test(nama) || !Number.isSafeInteger(tunggu) || tunggu < 0 || tunggu > 60_000)
    throw tolak("nama kunci / tungguMs tidak valid");
  try {
    periksaDirStatus(dir);
  } catch {
    throw tolak("direktori status tidak valid");
  }
  const path = join(dir, nama);
  try {
    const flag = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;
    closeSync(openSync(path, flag, 0o600));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw tolak("berkas kunci tak bisa dibuat");
  }
  let st: ReturnType<typeof lstatSync>;
  try {
    st = lstatSync(path);
  } catch {
    throw tolak("berkas kunci tak terbaca");
  }
  if (!st.isFile() || st.nlink !== 1 || (st.mode & 0o077) !== 0 || st.uid !== uid)
    throw tolak("berkas kunci bukan berkas biasa milik daemon / longgar");
  const m = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite") | undefined;
  if (!m) throw tolak("node:sqlite tidak tersedia");
  let db: DatabaseSync;
  try {
    db = new m.DatabaseSync(path);
  } catch {
    throw tolak("berkas kunci tak terbuka");
  }
  try {
    db.exec(`PRAGMA busy_timeout = ${tunggu}; PRAGMA journal_mode = MEMORY; BEGIN EXCLUSIVE;`);
  } catch (e) {
    db.close();
    const kode = (e as { errcode?: number }).errcode;
    // SQLITE_BUSY (5) / SQLITE_LOCKED (6), termasuk kode diperluas.
    if (kode !== undefined && ((kode & 0xff) === 5 || (kode & 0xff) === 6))
      throw new GalatKunciBerkas("KUNCI_SIBUK", "kunci dipegang proses lain");
    throw tolak("kunci gagal diambil");
  }
  dipegang.add(db);
  let dilepas = false;
  return {
    lepas() {
      if (dilepas) return;
      dilepas = true;
      try {
        db.exec("ROLLBACK");
      } catch {}
      db.close();
      dipegang.delete(db);
    },
  };
}

/** Jalankan `fn` (sinkron) di bawah kunci `nama`; kunci selalu dilepas. */
export function denganKunciBerkas<T>(dir: string, nama: string, fn: () => T, tungguMs = 2000): T {
  const k = ambilKunciBerkas(dir, nama, { tungguMs });
  try {
    return fn();
  } finally {
    k.lepas();
  }
}

import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { GalatPenjadwal } from "./galat.js";

const RE_NAMA = /^[a-z0-9][a-z0-9-]{0,40}\.json$/;
const MAKS_BYTE = 4096;
const tolakDir = () => new GalatPenjadwal("DIR_STATUS_TIDAK_VALID", "direktori status tidak valid");

/** Direktori status: absolut, kanonik (tanpa symlink), milik uid proses, tanpa akses grup/lain (0700). */
export function periksaDirStatus(dir: string): void {
  try {
    const st = lstatSync(dir);
    const ok =
      isAbsolute(dir) &&
      realpathSync(dir) === resolve(dir) &&
      st.isDirectory() &&
      (st.mode & 0o077) === 0 &&
      // Cek uid tak diuji otomatis: butuh root (chown) untuk membuat direktori milik uid lain.
      st.uid === process.getuid?.();
    if (ok) return;
  } catch {}
  throw tolakDir();
}

/** Buat direktori status (0700) bila belum ada, lalu periksa. Tak pernah mengubah mode yang sudah ada. */
export function siapkanDirStatus(dir: string): void {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch {
    throw tolakDir();
  }
  periksaDirStatus(dir);
}

function fsyncDir(dir: string): void {
  const fd = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * Tulis atomik: berkas sementara di direktori yang sama (`O_EXCL|O_NOFOLLOW`, 0600) → fsync berkas →
 * rename → fsync direktori. Crash di tengah meninggalkan berkas `.tmp` yang tak pernah dibaca sebagai status.
 */
export function tulisAtomik(dir: string, nama: string, isi: string): void {
  if (!RE_NAMA.test(nama))
    throw new GalatPenjadwal("KONFIG_TIDAK_VALID", "nama berkas status salah");
  periksaDirStatus(dir);
  const tmp = join(dir, `.${nama}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  let fd = -1;
  try {
    fd = openSync(
      tmp,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    const b = Buffer.from(isi);
    for (let n = 0; n < b.length; ) n += writeSync(fd, b, n);
    fsyncSync(fd);
    closeSync(fd);
    fd = -1;
    renameSync(tmp, join(dir, nama));
    fsyncDir(dir);
  } catch {
    if (fd >= 0) closeSync(fd);
    try {
      unlinkSync(tmp);
    } catch {}
    throw new GalatPenjadwal("TULIS_STATUS_GAGAL", `gagal menulis ${nama}`);
  }
}

export type Bacaan =
  | { jenis: "ada"; isi: string }
  | { jenis: "tidak_ada" }
  | { jenis: "tak_terbaca" };

/** Baca berkas status (`O_NOFOLLOW`, berkas biasa milik uid proses, ≤ 4 KiB). Galat apa pun → `tak_terbaca`. */
export function bacaAman(dir: string, nama: string): Bacaan {
  let fd = -1;
  try {
    periksaDirStatus(dir);
    fd = openSync(
      join(dir, nama),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > MAKS_BYTE || st.uid !== process.getuid?.()) {
      return { jenis: "tak_terbaca" };
    }
    const b = Buffer.alloc(st.size);
    for (let n = 0; n < b.length; ) {
      const r = readSync(fd, b, n, b.length - n, n);
      if (r === 0) return { jenis: "tak_terbaca" };
      n += r;
    }
    return { jenis: "ada", isi: b.toString("utf8") };
  } catch (e) {
    const tidakAda = (e as NodeJS.ErrnoException).code === "ENOENT" && fd < 0;
    return { jenis: tidakAda ? "tidak_ada" : "tak_terbaca" };
  } finally {
    if (fd >= 0) closeSync(fd);
  }
}

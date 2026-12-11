import { closeSync, constants, fstatSync, openSync } from "node:fs";
import { GalatGit } from "./galat.js";

const RE_NAMA = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/;

/**
 * Buka direktori sebagai fd: `O_DIRECTORY|O_NOFOLLOW` (komponen terakhir symlink ditolak; awalan jalur
 * harus dipercaya, mis. milik root). `milikDaemon`: pemilik = euid dan tanpa izin tulis g/o (untuk
 * direktori log/karantina; spool keluar milik sesi, jadi dibuka tanpa opsi ini).
 */
export function bukaDir(path: string, o: { milikDaemon?: boolean } = {}): number {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  } catch {
    throw new GalatGit("DIR_TIDAK_VALID");
  }
  const st = fstatSync(fd);
  if (o.milikDaemon && (st.uid !== process.geteuid?.() || (st.mode & 0o022) !== 0)) {
    closeSync(fd);
    throw new GalatGit("DIR_TIDAK_VALID", "bukan milik daemon atau dapat ditulis g/o");
  }
  return fd;
}

/**
 * `openat(dirfd, nama, O_NOFOLLOW|O_NONBLOCK)`: Node tak punya openat, jadi lewat `/proc/self/fd/<dirfd>`.
 * Symlink → ELOOP; FIFO tidak memblok (O_NONBLOCK). Pemanggil wajib `fstat` hasilnya. Melempar errno mentah.
 */
export function bukaBerkasDi(dirfd: number, nama: string): number {
  if (!RE_NAMA.test(nama)) throw new GalatGit("ARGUMEN_TIDAK_VALID");
  return openSync(
    `/proc/self/fd/${dirfd}/${nama}`,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
}

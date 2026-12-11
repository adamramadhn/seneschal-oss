import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { bukaBerkasDi, bukaDir } from "./dirfd.js";
import { GalatGit, keGalatGit } from "./galat.js";

/** Salin `src` → `dst` maksimal `batasByte`; berkas yang tumbuh selama disalin → BUNDLE_TERLALU_BESAR. */
export function salinBatas(src: number, dst: number, batasByte: number): void {
  const buf = Buffer.allocUnsafe(64 * 1024);
  let total = 0;
  for (
    let n = readSync(src, buf, 0, buf.length, null);
    n > 0;
    n = readSync(src, buf, 0, buf.length, null)
  ) {
    total += n;
    if (total > batasByte) throw new GalatGit("BUNDLE_TERLALU_BESAR");
    for (let o = 0; o < n; ) o += writeSync(dst, buf, o, n - o);
  }
}

/**
 * Ambil bundle keluaran sesi sebagai DATA (N2): berkas dibuka relatif fd direktori keluar, harus berkas
 * biasa (bukan hardlink ke berkas lain: `nlink == 1`) dan ≤ batas, lalu DISALIN ke `tujuan` (direktori
 * karantina milik daemon, `O_EXCL`, 0600). Hanya kode galat tetap yang keluar.
 */
export function ambilBundle(
  dirKeluar: string,
  nama: string,
  tujuan: string,
  batasByte: number,
): void {
  let dfd: number | undefined;
  let src: number | undefined;
  let dst: number | undefined;
  try {
    dfd = bukaDir(dirKeluar);
    try {
      src = bukaBerkasDi(dfd, nama);
    } catch (e) {
      if (e instanceof GalatGit) throw e;
      throw new GalatGit("BUNDLE_BUKAN_BERKAS", (e as NodeJS.ErrnoException).code);
    }
    const st = fstatSync(src);
    if (!st.isFile() || st.nlink !== 1) throw new GalatGit("BUNDLE_BUKAN_BERKAS");
    if (st.size > batasByte) throw new GalatGit("BUNDLE_TERLALU_BESAR");
    try {
      dst = openSync(
        tujuan,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      );
    } catch (e) {
      throw new GalatGit("GIT_GAGAL", `tujuan salinan: ${(e as NodeJS.ErrnoException).code}`);
    }
    salinBatas(src, dst, batasByte);
  } catch (e) {
    if (dst !== undefined) {
      try {
        unlinkSync(tujuan);
      } catch {}
    }
    throw keGalatGit(e);
  } finally {
    for (const fd of [src, dst, dfd]) if (fd !== undefined) closeSync(fd);
  }
}

import { closeSync, constants, lstatSync, openSync } from "node:fs";
import { join } from "node:path";
import { GalatRunner } from "./galat.js";

export interface BerkasKeluaran {
  fd: number;
  path: string;
}

const RE_NAMA = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/;
const FLAG =
  constants.O_WRONLY |
  constants.O_CREAT |
  constants.O_EXCL |
  constants.O_APPEND |
  constants.O_NOFOLLOW;

/**
 * Berkas keluaran baru milik daemon (N2): direktori log harus direktori sungguhan (bukan symlink);
 * berkas dibuat `O_EXCL|O_NOFOLLOW` mode 0600, jadi berkas/symlink yang sudah ada ditolak.
 */
export function bukaBerkasBaru(dirLog: string, nama: string): BerkasKeluaran {
  if (!RE_NAMA.test(nama)) throw new GalatRunner("ARGUMEN_TIDAK_VALID", "nama berkas tidak valid");
  let st: ReturnType<typeof lstatSync>;
  try {
    st = lstatSync(dirLog);
  } catch {
    throw new GalatRunner("DIR_LOG_TIDAK_VALID", "direktori log tidak ada");
  }
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new GalatRunner("DIR_LOG_TIDAK_VALID", "direktori log bukan direktori biasa");
  }
  const path = join(dirLog, nama);
  try {
    return { fd: openSync(path, FLAG, 0o600), path };
  } catch (e) {
    const kode = (e as NodeJS.ErrnoException).code;
    if (kode === "EEXIST" || kode === "ELOOP") {
      throw new GalatRunner("BERKAS_LOG_ADA", "berkas log sudah ada");
    }
    throw new GalatRunner("DIR_LOG_TIDAK_VALID", `gagal membuat berkas log (${kode})`);
  }
}

export function tutupBerkas(...b: BerkasKeluaran[]): void {
  for (const x of b) {
    try {
      closeSync(x.fd);
    } catch {}
  }
}

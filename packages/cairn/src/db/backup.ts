import { existsSync } from "node:fs";
import Database from "better-sqlite3";
import { versiSkema } from "./migrate.js";

export interface HasilBackup {
  sumber: string;
  tujuan: string;
  versiSkema: number;
  halaman: number;
}

/**
 * Backup online SQLite (aman saat server berjalan), lalu integrity_check pada SALINAN.
 * Menolak menimpa file yang sudah ada. Salinan yang gagal diperiksa tidak dihapus agar bisa
 * diselidiki, tetapi fungsi ini melempar galat.
 */
export async function backupLedger(sumber: string, tujuan: string): Promise<HasilBackup> {
  if (!existsSync(sumber)) throw new Error(`file ledger tidak ditemukan: ${sumber}`);
  if (existsSync(tujuan)) throw new Error(`tujuan sudah ada, tidak ditimpa: ${tujuan}`);
  const src = new Database(sumber, { readonly: true, fileMustExist: true });
  let halaman: number;
  try {
    const p = await src.backup(tujuan);
    halaman = p.totalPages;
  } finally {
    src.close();
  }
  const salinan = new Database(tujuan, { readonly: true, fileMustExist: true });
  try {
    const hasil = salinan.pragma("integrity_check") as { integrity_check: string }[];
    if (hasil.length !== 1 || hasil[0]?.integrity_check !== "ok") {
      throw new Error(
        `integrity_check salinan gagal: ${hasil.map((h) => h.integrity_check).join("; ")} (${tujuan})`,
      );
    }
    const fk = salinan.pragma("foreign_key_check") as unknown[];
    if (fk.length > 0)
      throw new Error(`foreign_key_check salinan gagal: ${fk.length} pelanggaran (${tujuan})`);
    return { sumber, tujuan, versiSkema: versiSkema(salinan), halaman };
  } finally {
    salinan.close();
  }
}

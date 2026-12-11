import type Database from "better-sqlite3";
import { type Migration, migrations as semua } from "./migrations.js";

export function versiSkema(db: Database.Database): number {
  return db.pragma("user_version", { simple: true }) as number;
}

/**
 * Menjalankan migrasi yang belum diterapkan, masing-masing dalam satu transaksi. Idempoten.
 *
 * Migrasi `bangunUlang` (membangun ulang tabel yang dirujuk FK): `PRAGMA foreign_keys` hanya bisa
 * diubah di luar transaksi, jadi dimatikan sebelum transaksi dan dikembalikan ke nilai semula
 * sesudahnya (juga bila gagal). Di dalam transaksi `foreign_key_check` wajib kosong; ada pelanggaran →
 * rollback, skema dan data tetap versi lama.
 */
export function migrate(db: Database.Database, migrations: Migration[] = semua): number[] {
  const diterapkan: number[] = [];
  const urut = [...migrations].sort((a, b) => a.version - b.version);
  for (const m of urut) {
    if (m.version <= versiSkema(db)) continue;
    const fkSemula = db.pragma("foreign_keys", { simple: true }) === 1;
    if (m.bangunUlang) {
      if (db.inTransaction) {
        throw new Error(
          `migrasi ${m.version} membangun ulang tabel; tidak boleh di dalam transaksi`,
        );
      }
      db.pragma("foreign_keys = OFF");
    }
    try {
      db.transaction(() => {
        db.exec(m.sql);
        if (m.bangunUlang) {
          const salah = db.pragma("foreign_key_check") as unknown[];
          if (salah.length > 0) {
            throw new Error(
              `migrasi ${m.version}: foreign_key_check menemukan ${salah.length} pelanggaran`,
            );
          }
        }
        db.pragma(`user_version = ${m.version}`);
      }).immediate();
    } finally {
      if (m.bangunUlang && fkSemula) db.pragma("foreign_keys = ON");
    }
    diterapkan.push(m.version);
  }
  return diterapkan;
}

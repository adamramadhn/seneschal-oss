import { ambilKunciBerkas, GalatKunciBerkas } from "../penjadwal/kunciberkas.js";

export const NAMA_KUNCI_INSTANS = "daemon.lock";

export type KodeGalatInstans = "DAEMON_SUDAH_BERJALAN" | "KUNCI_INSTANS_TIDAK_VALID";

export class GalatInstans extends Error {
  constructor(
    readonly kode: KodeGalatInstans,
    pesan: string,
  ) {
    super(pesan);
    this.name = "GalatInstans";
  }
}

export interface KunciInstans {
  /** Lepas kunci (tes / berhenti rapi). Proses yang mati melepasnya otomatis (kunci fcntl kernel). */
  lepas(): void;
}

/**
 * Kunci satu-instans daemon (review #98 S1), diambil PERTAMA saat start, SEBELUM `bukaStatusDaemon`, dan
 * dipegang seumur proses: kunci repo Cairn hanya menserialkan antrean, dan `bukaStatusDaemon` mengulang
 * saat SQLite sibuk, jadi tanpa ini daemon kedua menunggu lalu ikut berjalan (dua siklus, dua peluncur).
 *
 * Primitif = `ambilKunciBerkas` (`penjadwal/kunciberkas.ts`: kunci eksklusif SQLite/`fcntl`, berkas 0600 milik
 * daemon, referensi kuat tingkat modul) pada `daemon.lock` di direktori status, tanpa menunggu. Dipegang →
 * `DAEMON_SUDAH_BERJALAN` (daemon keluar); selain itu `KUNCI_INSTANS_TIDAK_VALID`.
 */
export function kunciInstansDaemon(
  dir: string,
  /** Hanya tes: uid pembanding pemilik berkas (bawaan uid proses). */
  uidProses: number | undefined = process.getuid?.(),
): KunciInstans {
  try {
    return ambilKunciBerkas(dir, NAMA_KUNCI_INSTANS, { tungguMs: 0, uidProses });
  } catch (e) {
    if (e instanceof GalatKunciBerkas && e.kode === "KUNCI_SIBUK")
      throw new GalatInstans("DAEMON_SUDAH_BERJALAN", "daemon lain memegang kunci instans");
    throw new GalatInstans(
      "KUNCI_INSTANS_TIDAK_VALID",
      "kunci instans tidak valid / gagal diambil",
    );
  }
}

import { GalatPenjadwal } from "./galat.js";
import { denganKunciBerkas } from "./kunciberkas.js";
import { bacaAman, tulisAtomik } from "./statusatomik.js";

const NAMA = "jeda.json";
/** Kunci penulis tunggal `jeda.json` (U2). */
export const KUNCI_TULIS_JEDA = ".jeda.lock";
const KUNCI_TULIS = KUNCI_TULIS_JEDA;
const KUNCI = new Set(["versi", "terjeda", "diubah"]);

export type StatusJeda =
  | { terjeda: false }
  | { terjeda: true; sebab: "BELUM_ADA" | "TAK_TERBACA" | "TAK_DIKENAL" | "DIJEDA" };

/** Hanya `versi:1` + `terjeda` boolean + kunci dikenal yang dipercaya; selain itu → terjeda (fail-closed, §6.2). */
export function bacaJeda(dir: string): StatusJeda {
  const b = bacaAman(dir, NAMA);
  if (b.jenis === "tidak_ada") return { terjeda: true, sebab: "BELUM_ADA" };
  if (b.jenis === "tak_terbaca") return { terjeda: true, sebab: "TAK_TERBACA" };
  try {
    const o: unknown = JSON.parse(b.isi);
    if (typeof o !== "object" || o === null || Array.isArray(o)) throw 0;
    const r = o as Record<string, unknown>;
    const dikenal =
      Object.keys(r).every((k) => KUNCI.has(k)) &&
      r.versi === 1 &&
      typeof r.terjeda === "boolean" &&
      (r.diubah === undefined || typeof r.diubah === "string");
    if (!dikenal) throw 0;
    return r.terjeda ? { terjeda: true, sebab: "DIJEDA" } : { terjeda: false };
  } catch {
    return { terjeda: true, sebab: "TAK_DIKENAL" };
  }
}

/** Kendali jeda pemilik. Jeda menghentikan sesi baru dan merge; henti paksa sesi berjalan = antarmuka henti sesi (M5a2/M5a3). */
export class KendaliJeda {
  constructor(
    readonly dir: string,
    private readonly jam: () => Date = () => new Date(),
  ) {}

  baca(): StatusJeda {
    return bacaJeda(this.dir);
  }
  jeda(): void {
    this.tulis(true);
  }
  /** Lanjut hanya lewat tulis atomik eksplisit; instalasi baru (tanpa berkas) tetap terjeda sampai ini dipanggil. */
  lanjut(): void {
    this.tulis(false);
  }
  bolehMulaiSesi(): boolean {
    return !this.baca().terjeda;
  }
  bolehMerge(): boolean {
    return !this.baca().terjeda;
  }

  /** U2 (M5a3-4): penulis tunggal antar-proses (daemon/CLI) lewat `.jeda.lock`; kunci gagal → galat tulis. */
  private tulis(terjeda: boolean): void {
    const diubah = this.jam().toISOString();
    const isi = `${JSON.stringify({ versi: 1, terjeda, diubah })}\n`;
    try {
      denganKunciBerkas(this.dir, KUNCI_TULIS, () => tulisAtomik(this.dir, NAMA, isi));
    } catch (e) {
      if (e instanceof GalatPenjadwal) throw e;
      throw new GalatPenjadwal("TULIS_STATUS_GAGAL", "kunci jeda.json gagal diambil");
    }
  }
}

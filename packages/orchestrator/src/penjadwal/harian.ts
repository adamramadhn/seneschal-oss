import { GalatPenjadwal } from "./galat.js";
import { denganKunciBerkas, GalatKunciBerkas } from "./kunciberkas.js";
import { bacaAman, tulisAtomik } from "./statusatomik.js";

const NAMA = "harian.json";
/** Kunci penulis tunggal `harian.json` (U2): baca-ubah-tulis daemon vs `reset` CLI tak saling menimpa. */
export const KUNCI_TULIS_HARIAN = ".harian.lock";
const KUNCI = new Set(["versi", "hari", "sesi", "disegel"]);
const WIB_MS = 7 * 3600 * 1000;

export const SESI_PER_HARI_BAWAAN = 20;
/** Batas atas `maks` (juga batas kontrak PWA `harian.maks`, `docs/api-pwa.md`). */
export const BATAS_MAKS_HARIAN = 10_000;
/** Batas atas `maks` dan `sesi` berkas harian = {@link BATAS_MAKS_HARIAN} (satu sumber; selaras kontrak PWA). */
export const MAKS_SESI_HARIAN = BATAS_MAKS_HARIAN;
/** Selaras `RuntimeMaxSec` unit sesi dan `batasWaktuDetik` runner M1a (§6.1). */
export const DURASI_SESI_BAWAAN_DETIK = 3600;

/** Hari penghitung = tanggal WIB (UTC+7 tetap, tanpa DST): pemilik di Indonesia, reset tengah malam WIB. */
export const hariWib = (d: Date): string =>
  new Date(d.getTime() + WIB_MS).toISOString().slice(0, 10);

/** Batas durasi sesi: bilangan bulat dalam [1, maks]; permintaan tak valid ditolak, bukan dilonggarkan. */
export function batasWaktuSesi(diminta?: number, maks = DURASI_SESI_BAWAAN_DETIK): number {
  const d = diminta ?? maks;
  if (!Number.isInteger(d) || d < 1 || !Number.isInteger(maks) || maks < 1) {
    throw new GalatPenjadwal("KONFIG_TIDAK_VALID", "durasi sesi tidak valid");
  }
  return Math.min(d, maks);
}

export type HasilHarian =
  | { boleh: true; sisa: number }
  | { boleh: false; alasan: "BATAS_HARIAN_HABIS" | "BATAS_HARIAN_RUSAK" };

interface Isi {
  hari: string;
  sesi: number;
  disegel: boolean;
}

function urai(teks: string): Isi | undefined {
  try {
    const r = JSON.parse(teks) as Record<string, unknown>;
    if (typeof r !== "object" || r === null || !Object.keys(r).every((k) => KUNCI.has(k))) return;
    const { versi, hari, sesi, disegel } = r;
    const ok =
      versi === 1 &&
      typeof hari === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(hari) &&
      Number.isInteger(sesi) &&
      (sesi as number) >= 0 &&
      (sesi as number) <= MAKS_SESI_HARIAN &&
      typeof disegel === "boolean";
    return ok ? { hari, sesi: sesi as number, disegel } : undefined;
  } catch {}
}

/**
 * Maks harian yang dipakai daemon, dicatat di direktori status (`harian-maks.json`, tulis atomik) agar CLI
 * kendali dan adaptor PWA memakai angka yang SAMA (review #73 C4). Daemon menulisnya saat start
 * (`simpanMaksHarian`); tak ada → bawaan; rusak/di luar batas → `KONFIG_TIDAK_VALID` (tak ditebak).
 */
export const NAMA_MAKS_HARIAN = "harian-maks.json";
export function simpanMaksHarian(dir: string, maks: number): void {
  if (!Number.isInteger(maks) || maks < 0 || maks > BATAS_MAKS_HARIAN)
    throw new GalatPenjadwal("KONFIG_TIDAK_VALID", "maks harian");
  tulisAtomik(dir, NAMA_MAKS_HARIAN, `${JSON.stringify({ versi: 1, maks })}\n`);
}
export function bacaMaksHarian(dir: string): number {
  const b = bacaAman(dir, NAMA_MAKS_HARIAN);
  if (b.jenis === "tidak_ada") return SESI_PER_HARI_BAWAAN;
  try {
    if (b.jenis !== "ada") throw 0;
    const o = JSON.parse(b.isi) as Record<string, unknown>;
    const kunci = typeof o === "object" && o !== null ? Object.keys(o).sort().join(",") : "";
    if (kunci !== "maks,versi" || o.versi !== 1) throw 0;
    const maks = o.maks;
    if (!Number.isInteger(maks) || (maks as number) < 0 || (maks as number) > BATAS_MAKS_HARIAN)
      throw 0;
    return maks as number;
  } catch {
    throw new GalatPenjadwal("KONFIG_TIDAK_VALID", "harian-maks.json tidak valid");
  }
}

/**
 * Penghitung sesi per hari, tahan crash (tulis atomik). Hilang/rusak/tak dikenal → hari ini dianggap
 * **habis**: berkas disegel untuk hari itu (best effort) dan baru pulih di hari berikutnya atau lewat `reset()`.
 * Penulis antar-proses (daemon `catatMulai`, CLI `reset`) diserialkan kunci `.harian.lock` (U2, M5a3-4):
 * setiap baca-ubah-tulis (`periksa` yang menyegel, `catatMulai`, `reset`) di bawah kunci. `intip` tanpa kunci
 * (tak menulis).
 */
export class PenghitungHarian {
  constructor(
    readonly dir: string,
    readonly maks = SESI_PER_HARI_BAWAAN,
    private readonly jam: () => Date = () => new Date(),
  ) {
    if (!Number.isInteger(maks) || maks < 0 || maks > BATAS_MAKS_HARIAN)
      throw new GalatPenjadwal("KONFIG_TIDAK_VALID", "maks harian");
  }

  /** Kunci tak bisa diambil → `BATAS_HARIAN_RUSAK` (gagal-tertutup, tanpa menulis). */
  periksa(): HasilHarian {
    try {
      return denganKunciBerkas(this.dir, KUNCI_TULIS_HARIAN, () => this.muat().hasil);
    } catch (e) {
      if (e instanceof GalatKunciBerkas) return { boleh: false, alasan: "BATAS_HARIAN_RUSAK" };
      throw e;
    }
  }

  /** Seperti `periksa()` tetapi tanpa menyegel berkas rusak (untuk tampilan status; tetap fail-closed). */
  intip(): HasilHarian {
    return this.muat(false).hasil;
  }

  /** Catat satu sesi dimulai. Galat tulis/kunci → lempar: sesi TIDAK boleh dimulai. */
  catatMulai(): HasilHarian {
    return this.terkunci(() => {
      const { hasil, isi, hari } = this.muat();
      if (!hasil.boleh) return hasil;
      // Wajib sisa > 0 sebelum menulis: tak pernah mencatat sesi di atas batas (mis. maks = 0).
      if (!isi || hasil.sisa < 1) return { boleh: false, alasan: "BATAS_HARIAN_HABIS" };
      this.simpan(hari, isi.hari === hari ? isi.sesi + 1 : 1, false);
      return { boleh: true, sisa: hasil.sisa - 1 };
    });
  }

  /** Reset pemilik: hari ini mulai dari nol dan tak disegel. */
  reset(): void {
    this.terkunci(() => this.simpan(hariWib(this.jam()), 0, false));
  }

  private terkunci<T>(fn: () => T): T {
    try {
      return denganKunciBerkas(this.dir, KUNCI_TULIS_HARIAN, fn);
    } catch (e) {
      if (e instanceof GalatKunciBerkas)
        throw new GalatPenjadwal("TULIS_STATUS_GAGAL", "kunci harian.json gagal diambil");
      throw e;
    }
  }

  private simpan(hari: string, sesi: number, disegel: boolean): void {
    tulisAtomik(this.dir, NAMA, `${JSON.stringify({ versi: 1, hari, sesi, disegel })}\n`);
  }

  private muat(bolehSegel = true): { hasil: HasilHarian; isi?: Isi; hari: string } {
    const hari = hariWib(this.jam());
    const rusak = (segel: boolean): { hasil: HasilHarian; hari: string } => {
      if (segel && bolehSegel) {
        try {
          this.simpan(hari, 0, true);
        } catch {}
      }
      return { hasil: { boleh: false, alasan: "BATAS_HARIAN_RUSAK" }, hari };
    };
    const b = bacaAman(this.dir, NAMA);
    const isi = b.jenis === "ada" ? urai(b.isi) : undefined;
    if (!isi) return rusak(true);
    if (isi.hari > hari) return rusak(false); // jam mundur: jangan percaya
    if (isi.hari < hari) {
      const baru: HasilHarian =
        this.maks > 0
          ? { boleh: true, sisa: this.maks }
          : { boleh: false, alasan: "BATAS_HARIAN_HABIS" };
      return { hasil: baru, isi, hari };
    }
    if (isi.disegel) return rusak(false);
    const sisa = this.maks - isi.sesi;
    const hasil: HasilHarian =
      sisa > 0 ? { boleh: true, sisa } : { boleh: false, alasan: "BATAS_HARIAN_HABIS" };
    return { hasil, isi, hari };
  }
}

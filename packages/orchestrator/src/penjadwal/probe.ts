import { GalatPenjadwal } from "./galat.js";
import { hariWib } from "./harian.js";
import { denganKunciBerkas, GalatKunciBerkas } from "./kunciberkas.js";
import { bacaAman, tulisAtomik } from "./statusatomik.js";

const NAMA = "probe-harian.json";
/** Kunci penulis tunggal `probe-harian.json` (pola `harian.json`, §10.3 U2). */
export const KUNCI_TULIS_PROBE = ".probe-harian.lock";
const KUNCI = new Set(["versi", "hari", "jumlah", "disegel"]);

/** Anggaran probe per hari (root `SENESCHAL_PROBE_PER_HARI`): TERPISAH dari `SESI_PER_HARI`. */
export const PROBE_PER_HARI_BAWAAN = 24;
export const BATAS_MAKS_PROBE = 1000;

interface Isi {
  hari: string;
  jumlah: number;
  disegel: boolean;
}

function urai(teks: string): Isi | undefined {
  try {
    const r = JSON.parse(teks) as Record<string, unknown>;
    if (typeof r !== "object" || r === null || !Object.keys(r).every((k) => KUNCI.has(k))) return;
    const { versi, hari, jumlah, disegel } = r;
    const ok =
      versi === 1 &&
      typeof hari === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(hari) &&
      Number.isInteger(jumlah) &&
      (jumlah as number) >= 0 &&
      (jumlah as number) <= BATAS_MAKS_PROBE &&
      typeof disegel === "boolean";
    return ok ? { hari, jumlah: jumlah as number, disegel } : undefined;
  } catch {}
}

/**
 * Penghitung probe per hari (batas hari = tanggal WIB, sama dengan `PenghitungHarian`), tahan crash (tulis
 * atomik + kunci antar-proses). Hilang di hari baru = anggaran penuh; rusak/di masa depan = HABIS untuk hari ini
 * (gagal-tertutup; dengan `intip` tanpa menulis, dengan `catatProbe` disegel sampai hari berikutnya).
 * Anggaran habis ⇒ tak ada probe ⇒ bacaan menua ⇒ tak terbaca ⇒ sesi baru ditahan.
 */
export class PenghitungProbe {
  constructor(
    readonly dir: string,
    readonly maks: number = PROBE_PER_HARI_BAWAAN,
    private readonly jam: () => Date = () => new Date(),
  ) {
    if (!Number.isInteger(maks) || maks < 0 || maks > BATAS_MAKS_PROBE)
      throw new GalatPenjadwal("KONFIG_TIDAK_VALID", "maks probe harian");
  }

  /** Sisa probe hari ini (tanpa menulis); rusak → 0. */
  sisa(): number {
    return this.muat(false).sisa;
  }

  /**
   * Catat SATU probe SEBELUM diluncurkan. `true` = boleh (sudah tercatat); `false` = habis/rusak/kunci gagal.
   * Galat tulis → melempar: probe TIDAK boleh diluncurkan.
   */
  catatProbe(): boolean {
    try {
      return denganKunciBerkas(this.dir, KUNCI_TULIS_PROBE, () => {
        const m = this.muat(true);
        if (m.sisa < 1) return false;
        this.simpan(m.hari, m.jumlah + 1, false);
        return true;
      });
    } catch (e) {
      if (e instanceof GalatKunciBerkas) return false;
      throw e;
    }
  }

  private simpan(hari: string, jumlah: number, disegel: boolean): void {
    tulisAtomik(this.dir, NAMA, `${JSON.stringify({ versi: 1, hari, jumlah, disegel })}\n`);
  }

  private muat(bolehSegel: boolean): { sisa: number; jumlah: number; hari: string } {
    const hari = hariWib(this.jam());
    const rusak = () => {
      if (bolehSegel) {
        try {
          this.simpan(hari, 0, true);
        } catch {}
      }
      return { sisa: 0, jumlah: 0, hari };
    };
    const b = bacaAman(this.dir, NAMA);
    if (b.jenis === "tidak_ada") return { sisa: this.maks, jumlah: 0, hari };
    const isi = b.jenis === "ada" ? urai(b.isi) : undefined;
    if (!isi) return rusak();
    if (isi.hari > hari) return { sisa: 0, jumlah: 0, hari }; // jam mundur: jangan percaya
    if (isi.hari < hari) return { sisa: this.maks, jumlah: 0, hari };
    if (isi.disegel) return { sisa: 0, jumlah: 0, hari };
    return { sisa: Math.max(0, this.maks - isi.jumlah), jumlah: isi.jumlah, hari };
  }
}

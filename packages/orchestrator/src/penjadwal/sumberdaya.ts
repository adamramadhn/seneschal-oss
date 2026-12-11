import { readFile, statfs } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { type AlasanTunda, GalatPenjadwal } from "./galat.js";

export const DIR_STATUS_BAWAAN = "/var/lib/seneschal";
export const DIR_SPOOL_BAWAAN = "/var/spool/seneschal";

/** Persen waktu `some` (PSI) dan ruang kosong minimum; di atas/bawahnya → tunda. */
export interface AmbangSumberDaya {
  cpuAvg10Maks: number;
  cpuAvg60Maks: number;
  memAvg10Maks: number;
  memAvg60Maks: number;
  ruangMinByte: number;
  ruangMinPersen: number;
}
export const AMBANG_BAWAAN: Readonly<AmbangSumberDaya> = {
  cpuAvg10Maks: 70,
  cpuAvg60Maks: 50,
  memAvg10Maks: 15,
  memAvg60Maks: 8,
  ruangMinByte: 2 * 1024 ** 3,
  ruangMinPersen: 10,
};

export interface SumberSumberDaya {
  /** Isi mentah `/proc/pressure/<jenis>`. */
  bacaPsi(jenis: "cpu" | "memory"): Promise<string>;
  ruangKosong(path: string): Promise<{ bebasByte: number; totalByte: number }>;
}

export const sumberSumberDayaLokal: SumberSumberDaya = {
  bacaPsi: (jenis) => readFile(`/proc/pressure/${jenis}`, "utf8"),
  async ruangKosong(path) {
    const s = await statfs(path);
    return { bebasByte: s.bavail * s.bsize, totalByte: s.blocks * s.bsize };
  },
};

/** Ambil `avg10`/`avg60` baris `some`; field tak dikenal diabaikan. Tak lengkap/di luar 0–100 → `undefined`. */
export function parsePsi(teks: string): { avg10: number; avg60: number } | undefined {
  const baris = teks.split("\n").find((l) => l.startsWith("some "));
  if (!baris) return undefined;
  const f = new Map(
    baris
      .split(/\s+/)
      .slice(1)
      .map((x) => x.split("=") as [string, string | undefined]),
  );
  const [avg10, avg60] = [f.get("avg10"), f.get("avg60")].map((v) =>
    v !== undefined && /^\d+(\.\d+)?$/.test(v) ? Number(v) : Number.NaN,
  ) as [number, number];
  return avg10 <= 100 && avg60 <= 100 ? { avg10, avg60 } : undefined; // NaN → false
}

export interface KonfigGerbang {
  dirSpool?: string;
  dirStatus?: string;
  ambang?: Partial<AmbangSumberDaya>;
}
export type HasilGerbang = { boleh: true } | { boleh: false; alasan: readonly AlasanTunda[] };

/**
 * Gerbang sebelum memulai sesi dan sebelum menerima bundle (§4.5). Sumber tak terbaca/ngawur → tunda
 * (fail-closed). Konfigurasi salah → `GalatPenjadwal(KONFIG_TIDAK_VALID)`: anggap tunda.
 */
export async function gerbangSumberDaya(
  sumber: SumberSumberDaya,
  k: KonfigGerbang = {},
): Promise<HasilGerbang> {
  const a = { ...AMBANG_BAWAAN, ...k.ambang };
  const dir = [k.dirSpool ?? DIR_SPOOL_BAWAAN, k.dirStatus ?? DIR_STATUS_BAWAAN];
  // Persen dalam [0,100]; byte terhingga ≥ 0. Salah → galat: pemanggil (M5a2) memperlakukannya sebagai tunda.
  const sah = ([k, v]: [string, number]) =>
    Number.isFinite(v) && v >= 0 && (k === "ruangMinByte" || v <= 100);
  if (!Object.entries(a).every(sah) || !dir.every(isAbsolute)) {
    throw new GalatPenjadwal("KONFIG_TIDAK_VALID", "ambang atau path gerbang tidak valid");
  }
  const alasan = new Set<AlasanTunda>();
  const psi = async (j: "cpu" | "memory") => {
    try {
      return parsePsi(await sumber.bacaPsi(j));
    } catch {}
  };
  const [cpu, mem] = [await psi("cpu"), await psi("memory")];
  if (!cpu || !mem) alasan.add("PSI_TAK_TERBACA");
  if (cpu && (cpu.avg10 > a.cpuAvg10Maks || cpu.avg60 > a.cpuAvg60Maks))
    alasan.add("PSI_CPU_TINGGI");
  if (mem && (mem.avg10 > a.memAvg10Maks || mem.avg60 > a.memAvg60Maks))
    alasan.add("PSI_MEM_TINGGI");
  for (const d of dir) {
    try {
      const { bebasByte: b, totalByte: t } = await sumber.ruangKosong(d);
      if (!Number.isFinite(b) || !Number.isFinite(t) || b < 0 || t <= 0 || b > t) throw 0;
      if (b < a.ruangMinByte || (b / t) * 100 < a.ruangMinPersen) alasan.add("DISK_PENUH");
    } catch {
      alasan.add("DISK_TAK_TERBACA");
    }
  }
  return alasan.size === 0 ? { boleh: true } : { boleh: false, alasan: [...alasan] };
}

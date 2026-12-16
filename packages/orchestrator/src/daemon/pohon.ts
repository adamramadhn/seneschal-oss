import { existsSync, lstatSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { NAMA_BUNDLE_KELUAR } from "../alur/pekerja.js";
import { RE_UUID } from "../argumen.js";
import type { HasilAkhiriPohon } from "../penjadwal/peluncur-systemd.js";
import { SLOT, type Slot } from "../penjadwal/slot.js";
import type { SesiTercatat } from "./status.js";

/**
 * Siklus hidup pohon sesi (`<spool>/sesi/<id>`, README "Daemon mengakhiri sesi ..."): sesi pekerja/reviewer/
 * perencana tak pernah diakhiri sesudah selesai, sehingga pohon (+ cache deps ±200 MiB pekerja) menumpuk
 * sampai kuota XFS slot penuh (ENOSPC). Dua jalur, keduanya best effort dan tak pernah melempar:
 * 1. `akhiriPohonSetelahSesi`: tepat sesudah SELURUH alur sesi selesai (bundle/stream/status sudah diambil),
 *    dipanggil `SiklusDaemon` selagi sesi masih terdaftar berjalan (slot tak dipakai ulang di tengah akhir).
 * 2. `sapuPohonSesi`: sapuan saat daemon start dan berkala, untuk sisa jalur 1 (daemon crash, akhir gagal).
 * Daemon hanya memakai satu giliran per sesi (`lanjut: false`, sesi baru per putaran), jadi sesi yang sudah
 * selesai tak pernah di-`--resume`; sesi yang belum ditandai selesai di status TIDAK pernah disentuh.
 */

/** Pohon sesi selesai baru disapu sesudah selang ini: alur lain mungkin masih membaca keluarannya. */
export const UMUR_SELESAI_MIN_MS = 10 * 60_000;
/** Selang untuk pohon yang bundle keluarannya masih ada (belum diambil) atau sesi tak dikenal status. */
export const UMUR_TAK_PASTI_MS = 24 * 3_600_000;
/** Maksimum pohon yang diakhiri per sapuan (tiap akhir = satu `start` unit yang menunggu pasca). */
export const MAKS_AKHIR_PER_SAPUAN = 4;
/** Interval sapuan berkala. */
export const INTERVAL_SAPU_POHON_MS = 10 * 60_000;
/** Backoff sesudah gagal: dasar × 2^(n-1), plafon 6 jam. */
export const BACKOFF_POHON_MS = 10 * 60_000;
const PLAFON_BACKOFF_POHON_MS = 6 * 3_600_000;

type Catat = (k: Record<string, unknown>) => void;

export interface KonfigPohon {
  spool: string;
  status: { sesiDenganId(sesi: string): SesiTercatat | null };
  /** `akhiriPohonSesi` (peluncur systemd) atau penggantinya (tes). */
  akhiri: (slot: Slot, sesi: string) => Promise<HasilAkhiriPohon>;
  catat?: Catat;
  jam?: () => number;
}

/** Bundle keluaran pekerja masih ada (atau tak terbaca = anggap ada): belum diambil, jangan dihapus dini. */
function keluarBelumDiambil(spool: string, slot: Slot, sesi: string): boolean {
  try {
    lstatSync(join(spool, "akar", slot, sesi, "keluar", NAMA_BUNDLE_KELUAR));
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

function catatAman(catat: Catat | undefined, k: Record<string, unknown>) {
  try {
    catat?.(k);
  } catch {}
}

/**
 * Jalur 1: akhiri pohon sesi `sesi` di `slot` sesudah alurnya selesai. Hanya bila status mencatat sesi itu
 * selesai (di slot yang sama); selain itu dibiarkan untuk sapuan.
 */
export async function akhiriPohonSetelahSesi(
  k: KonfigPohon,
  slot: Slot,
  sesi: string,
): Promise<void> {
  try {
    if (!RE_UUID.test(sesi) || !(SLOT as readonly unknown[]).includes(slot)) return;
    const r = k.status.sesiDenganId(sesi);
    if (!r || r.selesaiMs === null || r.slot !== slot) return;
    // Alur sudah selesai: keluaran sudah diambil. Bundle di `keluar/` TIDAK jadi syarat di sini (di produksi
    // `keluar/` milik slot dan tak bisa dihapus daemon, jadi `hasil.bundle` selalu tertinggal); syarat bundle
    // hanya berlaku di sapuan (crash di antara `selesaiSesi` dan `terimaBundle`).
    const hasil = await k.akhiri(slot, sesi);
    if (hasil !== "tidak_ada")
      catatAman(k.catat, {
        kejadian: "pohon_sesi_diakhiri",
        sumber: "setelah_sesi",
        slot,
        sesi,
        hasil,
      });
  } catch {
    catatAman(k.catat, {
      kejadian: "pohon_sesi_diakhiri",
      sumber: "setelah_sesi",
      slot,
      sesi,
      hasil: "gagal",
    });
  }
}

export interface KonfigSapuPohon extends KonfigPohon {
  /** Sesi yang sedang berjalan di proses ini (`SiklusDaemon.berjalan()`). */
  hidup: () => ReadonlySet<string>;
  /**
   * Slot yang dipegang sesi berjalan proses ini (`SiklusDaemon.berjalan()`), termasuk yang masih bersiap
   * (bundle/clone, belum ada unit, mutex slot belum terpasang): pohon di slot itu dilewati (tak dihitung batas).
   */
  slotHidup?: () => ReadonlySet<string>;
  /** Backoff per sesi sesudah gagal (memori; dibagi antar sapuan agar pohon macet tak diulang tiap sapuan). */
  gagalSampai?: Map<string, { n: number; sampaiMs: number }>;
  /** Unit sesi yang termuat/aktif menurut systemd (`SumberUnitSystemd.daftarUnitAktif`); gagal = sapuan dilewati. */
  unitAktif: () => Promise<readonly string[]>;
  maks?: number;
}

export interface HasilSapuPohon {
  diperiksa: number;
  diakhiri: number;
  ditunda: number;
  gagal: number;
}

/**
 * Jalur 2: sapuan pohon `sesi/<uuid>` (hanya direktori asli; symlink/berkas diabaikan). Pohon DIAKHIRI hanya
 * bila: tak ada di sesi berjalan proses ini dan slotnya tak dipegang sesi berjalan (yang masih bersiap, belum
 * punya unit/mutex); tak ada unit sesi aktif/activating/deactivating untuknya; dan salah satu dari
 * (a) status mencatat sesi selesai (hasil apa pun) cukup lama (`UMUR_SELESAI_MIN_MS`, atau `UMUR_TAK_PASTI_MS`
 * bila bundle keluaran masih ada); (b) sesi tak dikenal status dan pohonnya lebih tua dari `UMUR_TAK_PASTI_MS`
 * (sisa crash/probe); (c) sesi tercatat BELUM selesai tetapi dimulai lebih dari `UMUR_TAK_PASTI_MS` lalu
 * (sisa crash daemon; tanpa unit, bukan sesi berjalan, dan daemon tak pernah `--resume` id itu). Pohon tanpa
 * `akar/<slot>/<id>` (pra belum pernah mengunci, milik daemon) dihapus langsung; selainnya lewat
 * `masuk/akhir` + start (`k.akhiri`). Dibatasi `maks` akhir per sapuan (terlama dulu); `slot_sibuk` tak
 * dihitung batas dan tak dicatat per pohon; gagal → backoff per sesi (`gagalSampai`).
 */
export async function sapuPohonSesi(k: KonfigSapuPohon): Promise<HasilSapuPohon> {
  const hasil: HasilSapuPohon = { diperiksa: 0, diakhiri: 0, ditunda: 0, gagal: 0 };
  const jam = k.jam ?? Date.now;
  const maks = k.maks ?? MAKS_AKHIR_PER_SAPUAN;
  const gagalSampai = k.gagalSampai ?? new Map<string, { n: number; sampaiMs: number }>();
  const dirSesi = join(k.spool, "sesi");
  let nama: { id: string; mtimeMs: number }[];
  let unit: readonly string[];
  try {
    nama = readdirSync(dirSesi)
      .filter((n) => RE_UUID.test(n))
      .flatMap((id) => {
        try {
          const st = lstatSync(join(dirSesi, id));
          return st.isDirectory() ? [{ id, mtimeMs: st.mtimeMs }] : [];
        } catch {
          return [];
        }
      })
      .sort((a, b) => a.mtimeMs - b.mtimeMs);
    if (nama.length === 0) return hasil;
    unit = await k.unitAktif();
  } catch {
    catatAman(k.catat, { kejadian: "pohon_sesi_sapuan_galat", sebab: "daftar_gagal" });
    return hasil;
  }
  const hidup = () => k.hidup();
  const slotHidup = () => k.slotHidup?.() ?? new Set<string>();
  const sekarang = jam();
  // Entri backoff untuk pohon yang sudah hilang dibuang (peta tak tumbuh tanpa batas).
  const masihAda = new Set(nama.map(({ id }) => id));
  for (const id of gagalSampai.keys()) if (!masihAda.has(id)) gagalSampai.delete(id);
  let percobaan = 0;
  for (const { id, mtimeMs } of nama) {
    if (percobaan >= maks) {
      hasil.ditunda++;
      continue;
    }
    hasil.diperiksa++;
    try {
      if (hidup().has(id) || unit.some((u) => u.endsWith(`@${id}.service`))) continue;
      if ((gagalSampai.get(id)?.sampaiMs ?? 0) > sekarang) continue;
      const r = k.status.sesiDenganId(id);
      let slot: Slot | undefined;
      let sebab: "selesai" | "yatim" | "terputus";
      if (r) {
        slot = (SLOT as readonly string[]).includes(r.slot) ? (r.slot as Slot) : undefined;
        if (!slot) continue;
        if (r.selesaiMs === null) {
          sebab = "terputus";
          if (sekarang - r.mulaiMs < UMUR_TAK_PASTI_MS) continue;
        } else {
          sebab = "selesai";
          const umurMin = keluarBelumDiambil(k.spool, slot, id)
            ? UMUR_TAK_PASTI_MS
            : UMUR_SELESAI_MIN_MS;
          if (sekarang - r.selesaiMs < umurMin) continue;
        }
      } else {
        sebab = "yatim";
        if (sekarang - mtimeMs < UMUR_TAK_PASTI_MS) continue;
        slot = SLOT.find((s) => existsSync(join(k.spool, "akar", s, id)));
      }
      // Penjaga dibaca ULANG tepat sebelum bertindak: akhir sebelumnya bisa memakan menit, sementara itu
      // sesi baru bisa mulai/bersiap atau unit muncul.
      if (hidup().has(id)) continue;
      if (slot !== undefined && slotHidup().has(slot)) continue; // slot dipegang sesi yang masih bersiap
      try {
        if ((await k.unitAktif()).some((u) => u.endsWith(`@${id}.service`))) continue;
      } catch {
        continue;
      }
      let h: HasilAkhiriPohon;
      try {
        if (slot === undefined) {
          // Slot tak diketahui dan tak ada akar: pohon harus milik daemon sendiri; hapus langsung.
          percobaan++;
          const uid = process.getuid?.();
          const st = lstatSync(join(dirSesi, id));
          if (uid === undefined || st.uid !== uid) h = "gagal";
          else {
            rmSync(join(dirSesi, id), { recursive: true, force: true });
            h = existsSync(join(dirSesi, id)) ? "gagal" : "diakhiri";
          }
        } else {
          h = await k.akhiri(slot, id);
          if (h !== "slot_sibuk") percobaan++;
        }
      } catch {
        percobaan++;
        h = "gagal";
      }
      if (h === "diakhiri") {
        hasil.diakhiri++;
        gagalSampai.delete(id);
      } else if (h === "gagal") {
        hasil.gagal++;
        const n = (gagalSampai.get(id)?.n ?? 0) + 1;
        gagalSampai.set(id, {
          n,
          sampaiMs: sekarang + Math.min(BACKOFF_POHON_MS * 2 ** (n - 1), PLAFON_BACKOFF_POHON_MS),
        });
      } else if (h === "slot_sibuk") hasil.ditunda++;
      if (h === "diakhiri" || h === "gagal")
        catatAman(k.catat, {
          kejadian: "pohon_sesi_diakhiri",
          sumber: "sapuan",
          sebab,
          ...(slot && { slot }),
          sesi: id,
          hasil: h,
        });
    } catch {
      hasil.gagal++;
    }
  }
  if (percobaan > 0) catatAman(k.catat, { kejadian: "pohon_sesi_sapuan", ...hasil });
  return hasil;
}

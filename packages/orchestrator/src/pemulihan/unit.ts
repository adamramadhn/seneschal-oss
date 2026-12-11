import { lstat, readFile } from "node:fs/promises";
import { RE_UUID } from "../argumen.js";
import { GalatRunner } from "../galat.js";
import { SLOT, type Slot } from "../penjadwal/slot.js";
import { type PelaksanaSystemctl, pelaksanaSystemctl } from "../penjadwal/systemd.js";

declare const merekBukti: unique symbol;

/**
 * Bukti bahwa SEMUA unit sesi `sesiId` di `slot` sudah berhenti (M5a3-4, catatan review #95/#85 S-3):
 * unit luar `seneschal-sesi-<slot>@<id>` dan kotak `seneschal-kotak-<slot>@<id>` sama-sama `inactive`/`failed`
 * DAN cgroup-nya tak berpenghuni (identifikasi lewat cgroup, bukan pid mentah: P5). Ber-merek dan terdaftar di
 * `WeakSet` privat modul: hanya fungsi pemeriksa modul ini yang bisa membuatnya (literal/cast ditolak
 * `buktiSah`). API publik (`index.ts`) hanya `periksaUnitBerhenti` dengan systemd/cgroup asli; varian berpelaksana
 * pengganti (`periksaUnitBerhentiDengan`) hanya untuk tes dan tak diekspor index (review #105 S1). Terikat ke
 * `sesiId`; bukti berlaku SAAT diperiksa — pemanggil membaca stream sesudahnya.
 */
export interface BuktiUnitBerhenti {
  readonly unitBerhenti: true;
  readonly slot: Slot;
  readonly sesiId: string;
  readonly [merekBukti]: true;
}

const terdaftar = new WeakSet<object>();

/** `true` hanya untuk objek yang dibuat `periksaUnitBerhenti` (opsional: untuk `sesiId` itu). */
export function buktiSah(b: unknown, sesiId?: string): b is BuktiUnitBerhenti {
  return (
    typeof b === "object" &&
    b !== null &&
    terdaftar.has(b) &&
    (sesiId === undefined || (b as BuktiUnitBerhenti).sesiId === sesiId)
  );
}

export type HasilPeriksaUnit =
  | { berhenti: true; bukti: BuktiUnitBerhenti }
  | {
      berhenti: false;
      /** `UNIT_HIDUP`: state lain; `CGROUP_TERISI`: masih ada proses; `UNIT_TAK_TERBACA`: systemctl/cgroup gagal. */
      alasan: "UNIT_HIDUP" | "CGROUP_TERISI" | "UNIT_TAK_TERBACA";
      unit: string;
    };

/** @internal Hanya tes. */
export interface OpsiPeriksaUnit {
  /** Bawaan `pelaksanaSystemctl()` (kueri `show`, tanpa polkit). */
  jalankan?: PelaksanaSystemctl;
  /** Bawaan: baca `/sys/fs/cgroup<cg>/cgroup.events`; `null` = cgroup tak ada (ENOENT). */
  bacaEventsCgroup?: (cg: string) => Promise<string | null>;
  /** Bawaan: `/sys/fs/cgroup<jalur>` ada sebagai direktori. */
  adaCgroup?: (jalur: string) => Promise<boolean>;
}

const STATE_BERHENTI = new Set(["inactive", "failed"]);
/** Jalur cgroup systemd (nama unit ter-escape memuat `\x2d`); tanpa `..`, tanpa spasi/kontrol. */
const RE_CGROUP = /^\/[A-Za-z0-9@._:\\/-]{1,512}$/;

async function bacaEventsBawaan(cg: string): Promise<string | null> {
  try {
    return await readFile(`/sys/fs/cgroup${cg}/cgroup.events`, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

async function adaCgroupBawaan(jalur: string): Promise<boolean> {
  try {
    return (await lstat(`/sys/fs/cgroup${jalur}`)).isDirectory();
  } catch {
    return false;
  }
}

/** `populated 0|1` dari `cgroup.events` (seluruh subpohon, bukan hanya `cgroup.procs` langsung). */
function populated(events: string): boolean | undefined {
  const b = events.split("\n").find((x) => x.startsWith("populated "));
  return b === "populated 0" ? false : b === "populated 1" ? true : undefined;
}

function urai(stdout: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const baris of stdout.split("\n")) {
    const i = baris.indexOf("=");
    if (i > 0) m.set(baris.slice(0, i), baris.slice(i + 1));
  }
  return m;
}

/**
 * Periksa unit luar + kotak sesi lewat `systemctl show -p ActiveState -p ControlGroup`. Berhenti hanya bila
 * kedua unit `inactive`/`failed` dan cgroup-nya tak berpenghuni: `cgroup.events` `populated 0` (seluruh
 * subpohon), atau cgroup sudah dihapus (ENOENT) SEMENTARA cgroup induk teratasnya (mis. `/seneschal.slice`)
 * masih ada — jadi `/sys/fs/cgroup` yang tak ter-mount/tak terbaca tak pernah terbaca sebagai "dihapus"
 * (review #105 S2). Apa pun yang tak terbaca/tak dikenal → `berhenti: false` (gagal-tertutup; pemanggil
 * menunggu/`stop` dulu, bukan memulai giliran).
 */
export async function periksaUnitBerhenti(slot: Slot, sesiId: string): Promise<HasilPeriksaUnit> {
  return periksaUnitBerhentiDengan(slot, sesiId);
}

/** @internal Hanya tes: pelaksana systemctl/pembaca cgroup pengganti. Tidak diekspor `index.ts`. */
export async function periksaUnitBerhentiDengan(
  slot: Slot,
  sesiId: string,
  o: OpsiPeriksaUnit = {},
): Promise<HasilPeriksaUnit> {
  if (
    !(SLOT as readonly unknown[]).includes(slot) ||
    typeof sesiId !== "string" ||
    !RE_UUID.test(sesiId)
  )
    throw new GalatRunner("ARGUMEN_TIDAK_VALID", "slot atau id sesi tidak valid");
  const jalankan = o.jalankan ?? pelaksanaSystemctl();
  const bacaEvents = o.bacaEventsCgroup ?? bacaEventsBawaan;
  const adaCgroup = o.adaCgroup ?? adaCgroupBawaan;
  for (const jenis of ["sesi", "kotak"] as const) {
    const unit = `seneschal-${jenis}-${slot}@${sesiId}.service`;
    const takTerbaca = { berhenti: false, alasan: "UNIT_TAK_TERBACA", unit } as const;
    let r: Awaited<ReturnType<PelaksanaSystemctl>>;
    try {
      r = await jalankan(["show", "-p", "ActiveState", "-p", "ControlGroup", "--", unit]);
    } catch {
      return takTerbaca;
    }
    if (r.kode !== 0) return takTerbaca;
    const p = urai(r.stdout);
    const state = p.get("ActiveState");
    const cg = p.get("ControlGroup");
    if (state === undefined || cg === undefined) return takTerbaca;
    if (!STATE_BERHENTI.has(state)) return { berhenti: false, alasan: "UNIT_HIDUP", unit };
    if (cg === "") continue;
    if (!RE_CGROUP.test(cg) || cg.split("/").includes("..")) return takTerbaca;
    let events: string | null;
    try {
      events = await bacaEvents(cg);
    } catch {
      return takTerbaca;
    }
    if (events === null) {
      // Dihapus hanya bisa dipercaya bila induk teratasnya ada (cgroup2 ter-mount dan terbaca).
      const induk = `/${cg.split("/")[1]}`;
      let ada = false;
      try {
        ada = await adaCgroup(induk);
      } catch {}
      if (!ada) return takTerbaca;
      continue;
    }
    const isi = populated(events);
    if (isi === undefined) return takTerbaca;
    if (isi) return { berhenti: false, alasan: "CGROUP_TERISI", unit };
  }
  const bukti = Object.freeze({ unitBerhenti: true, slot, sesiId }) as BuktiUnitBerhenti;
  terdaftar.add(bukti);
  return { berhenti: true, bukti };
}

import { GalatPenjadwal } from "./galat.js";

export const SLOT = ["p1", "p2", "rev", "plan"] as const;
export type Slot = (typeof SLOT)[number];
export type JenisSlot = "pekerja" | "reviewer" | "perencana";

export const JENIS_SLOT: Readonly<Record<Slot, JenisSlot>> = {
  p1: "pekerja",
  p2: "pekerja",
  rev: "reviewer",
  plan: "perencana",
};
/**
 * K1: maks 2 pekerja + 1 reviewer. Perencana dihitung **terpisah**, maks 1 (sesi pendek, interaktif dengan
 * pemilik): tidak bersaing dengan pekerja/reviewer untuk slot, tetapi tetap lewat gerbang sumber daya
 * dan menghabiskan batas harian. Puncak: 4 sesi.
 */
export const KAPASITAS: Readonly<Record<JenisSlot, number>> = {
  pekerja: 2,
  reviewer: 1,
  perencana: 1,
};

export const RE_ID_SESI = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const RE_UNIT = /^seneschal-sesi-(p1|p2|rev|plan)@(.+)\.service$/;
const AWALAN_UNIT = "seneschal-sesi-";

/** Daftar unit `seneschal-sesi-<slot>@<id>.service` yang aktif. Implementasi systemd = M5a3/M5b. */
export interface SumberUnit {
  daftarUnitAktif(): Promise<readonly string[]>;
}

/** Henti sesi (P5: cgroup/pidfd, bukan `kill(-pid)`). Eksekusi = M5a2/M5a3; dipakai tombol jeda/henti paksa. */
export interface PenghentiSesi {
  hentikan(slot: Slot, id: string, paksa: boolean): Promise<void>;
}

export function parseNamaUnit(nama: string): { slot: Slot; id: string } | undefined {
  const m = RE_UNIT.exec(nama);
  return m && RE_ID_SESI.test(m[2] as string)
    ? { slot: m[1] as Slot, id: m[2] as string }
    : undefined;
}

/** Peta slot → id sesi. Alokasi/lepas idempoten; satu sesi per slot. */
export class TabelSlot {
  private readonly peta = new Map<Slot, string>();

  /** Slot tempat `id` berada (satu sesi hanya boleh di satu slot). */
  private slotDari(id: string): Slot | undefined {
    return SLOT.find((s) => this.peta.get(s) === id);
  }

  /**
   * `true` = baru dialokasikan, `false` = slot sudah dipegang id yang sama. Slot tak dikenal/id tak valid →
   * `KONFIG_TIDAK_VALID`; slot dipegang id lain → `SLOT_TERISI`; id sudah memegang slot lain → `ID_GANDA`.
   */
  alokasi(slot: Slot, id: string): boolean {
    if (
      !(SLOT as readonly unknown[]).includes(slot) ||
      typeof id !== "string" ||
      !RE_ID_SESI.test(id)
    ) {
      throw new GalatPenjadwal("KONFIG_TIDAK_VALID", "slot atau id sesi tidak valid");
    }
    const kini = this.peta.get(slot);
    if (kini === id) return false;
    if (kini !== undefined) throw new GalatPenjadwal("SLOT_TERISI", `slot ${slot} terisi`);
    if (this.slotDari(id)) throw new GalatPenjadwal("ID_GANDA", "id sesi sudah memegang slot lain");
    this.peta.set(slot, id);
    return true;
  }

  /** Alokasi ke slot kosong pertama (urutan tetap `p1` sebelum `p2`) untuk jenisnya; `undefined` bila penuh. */
  alokasiJenis(jenis: JenisSlot, id: string): Slot | undefined {
    if (!Object.hasOwn(KAPASITAS, jenis))
      throw new GalatPenjadwal("KONFIG_TIDAK_VALID", "jenis slot tidak valid");
    const milik = typeof id === "string" ? this.slotDari(id) : undefined;
    if (milik) {
      if (JENIS_SLOT[milik] !== jenis)
        throw new GalatPenjadwal("ID_GANDA", "id sesi sudah memegang slot lain");
      return milik;
    }
    const slot = SLOT.find((s) => JENIS_SLOT[s] === jenis && !this.peta.has(s));
    if (slot) this.alokasi(slot, id);
    return slot;
  }

  /** Lepas idempoten; hanya id pemegang yang bisa melepas. */
  lepas(slot: Slot, id: string): boolean {
    return this.peta.get(slot) === id && this.peta.delete(slot);
  }

  pemegang(slot: Slot): string | undefined {
    return this.peta.get(slot);
  }

  pemegangId(id: string): boolean {
    return this.slotDari(id) !== undefined;
  }

  kosong(): Record<JenisSlot, number> {
    const k = { ...KAPASITAS };
    for (const s of this.peta.keys()) k[JENIS_SLOT[s]]--;
    return k;
  }
}

export interface RekonstruksiSlot {
  tabel: TabelSlot;
  /** Unit berawalan `seneschal-sesi-` yang tak terurai atau dua unit di satu slot: penjadwal fail-closed. */
  anomali: boolean;
}

/** Bangun ulang status slot dari daftar unit aktif (§6.2: sumber kebenaran = unit, bukan memori daemon). */
export async function rekonstruksiSlot(sumber: SumberUnit): Promise<RekonstruksiSlot> {
  let unit: unknown;
  try {
    unit = await sumber.daftarUnitAktif();
  } catch {
    throw new GalatPenjadwal("UNIT_TAK_TERBACA", "daftar unit tidak terbaca");
  }
  // String tunggal (akan terpecah per huruf) atau bukan larik = sumber rusak: fail-closed.
  if (!Array.isArray(unit)) throw new GalatPenjadwal("UNIT_TAK_TERBACA", "daftar unit bukan larik");
  const tabel = new TabelSlot();
  let anomali: boolean;
  let nama: string[];
  try {
    // Salin sekali: getter/Proxy yang melempar saat dibaca = sumber rusak (bukan galat tak tertangkap).
    const salinan: unknown[] = Array.from(unit);
    anomali = salinan.some((n) => typeof n !== "string");
    nama = [...new Set(salinan.filter((n): n is string => typeof n === "string"))].sort();
  } catch {
    throw new GalatPenjadwal("UNIT_TAK_TERBACA", "daftar unit tidak terbaca");
  }
  for (const n of nama) {
    if (!n.startsWith(AWALAN_UNIT)) continue;
    const u = parseNamaUnit(n);
    // Tak terurai, dua unit di satu slot, atau satu id di dua slot → anomali (slot pertama tetap terisi).
    if (!u || tabel.pemegang(u.slot) !== undefined || tabel.pemegangId(u.id)) anomali = true;
    else tabel.alokasi(u.slot, u.id);
  }
  return { tabel, anomali };
}

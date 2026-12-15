import { ALASAN_TUNDA, type AlasanTunda } from "./galat.js";
import type { HasilHarian } from "./harian.js";
import type { StatusJeda } from "./jeda.js";
import { type JenisSlot, KAPASITAS } from "./slot.js";
import type { HasilGerbang } from "./sumberdaya.js";

export interface TaskSiap {
  /** `T-n` untuk pekerja/reviewer (task Cairn), `P-n` untuk perencana (permintaan pemilik). */
  id: string;
  jenis: JenisSlot;
  /** Lebih kecil = lebih dulu. Wajib bilangan bulat dalam [0, `MAKS_PRIORITAS`]. */
  prioritas: number;
  /** Urutan masuk antrean (FIFO di dalam prioritas yang sama). Wajib bilangan bulat aman ≥ 0. */
  urutan: number;
  /** Waktu masuk antrean (ms epoch) untuk aging (U1). Daemon WAJIB selalu mengisinya (#73 C2); tanpa = tanpa aging. */
  masukMs?: number;
}

export type HasilKuota =
  | { boleh: true }
  | { boleh: false; alasan: "KUOTA_AMBANG" | "KUOTA_TAK_TERBACA" };

export interface MasukanPenjadwal {
  jeda: StatusJeda;
  /** Slot kosong per jenis (`TabelSlot.kosong()`), tiap nilai dalam [0, `KAPASITAS`]; `anomali` dari `rekonstruksiSlot`. */
  slotKosong: Readonly<Record<JenisSlot, number>>;
  anomaliSlot: boolean;
  sumberDaya: HasilGerbang;
  harian: HasilHarian;
  /**
   * Gerbang kuota mingguan (`GerbangKuota.gerbangMulai`). Tak ada = tak ada gerbang (hanya jalur tanpa perakitan
   * produksi); `boleh:false` menunda SEMUA sesi baru dengan `alasan`, TANPA menyentuh batas harian.
   */
  kuota?: HasilKuota;
  antrean: readonly TaskSiap[];
  /** Task/permintaan yang sesinya sedang berjalan (U1): tak pernah dimulai lagi (`SEDANG_BERJALAN`). */
  berjalan?: readonly string[];
  /** Maks `mulai` per siklus (U1, bawaan `MULAI_PER_SIKLUS`): PSI belum mencerminkan sesi yang baru dimulai. */
  maksMulai?: number;
  /** Jam pemanggil (ms epoch) untuk aging; tanpa = tanpa aging. */
  sekarangMs?: number;
}

export type Keputusan =
  | { aksi: "mulai"; task: string; jenis: JenisSlot }
  /**
   * `jenis` tak ada bila entri antrean tak valid (`MASUKAN_TIDAK_VALID`); `task` entri dengan id tak sah
   * = penanda `#<indeks masukan>` (bukan `"undefined"`/teks id mentah).
   */
  | { aksi: "tunda"; task: string; jenis?: JenisSlot; alasan: AlasanTunda };

/**
 * Jatah batas harian dibagi menurut urutan ini, supaya pekerja yang banyak tidak menghabiskan jatah
 * reviewer (kelaparan): menyelesaikan pekerjaan berjalan (review) lebih dulu, lalu perencana, lalu pekerja baru.
 */
const URUTAN_JENIS: readonly JenisSlot[] = ["reviewer", "perencana", "pekerja"];
/** Id sah per jenis: task Cairn untuk pekerja/reviewer, permintaan pemilik untuk perencana. */
const RE_ID: Readonly<Record<JenisSlot, RegExp>> = {
  pekerja: /^T-[1-9][0-9]{0,8}$/,
  reviewer: /^T-[1-9][0-9]{0,8}$/,
  perencana: /^P-[1-9][0-9]{0,8}$/,
};
const RE_ID_APA_PUN = /^[TP]-[1-9][0-9]{0,8}$/;
export const MULAI_PER_SIKLUS = 1;
/**
 * Batas panjang antrean dan `berjalan` (review #73 C1, #91 S1/S2): hanya `MAKS_ANTREAN` entri pertama yang
 * disalin dan dinilai; sisanya tak dibaca/disalin dan diwakili SATU keputusan `LABEL_ANTREAN_LEBIH`.
 */
export const MAKS_ANTREAN = 10_000;
/** Label keputusan tunggal untuk semua entri antrean sesudah `MAKS_ANTREAN` (#91 S2). */
export const LABEL_ANTREAN_LEBIH = `#${MAKS_ANTREAN}+`;
/** Prioritas = bilangan bulat dalam [0, MAKS_PRIORITAS]; urutan = bilangan bulat aman ≥ 0 (#73 C2). */
export const MAKS_PRIORITAS = 1_000_000;
/** Aging (U1): tiap `AGING_MS` menunggu menurunkan prioritas efektif 1, sampai `AGING_MAKS`. */
export const AGING_MS = 30 * 60 * 1000;
export const AGING_MAKS = 1000;
/** Kode yang boleh datang dari gerbang sumber daya / batas harian; kode lain = status rusak. */
const ALASAN_GERBANG: readonly AlasanTunda[] = [
  "PSI_CPU_TINGGI",
  "PSI_MEM_TINGGI",
  "PSI_TAK_TERBACA",
  "DISK_PENUH",
  "DISK_TAK_TERBACA",
];
const ALASAN_HARIAN: readonly AlasanTunda[] = ["BATAS_HARIAN_HABIS", "BATAS_HARIAN_RUSAK"];
const bulat = (x: unknown, maks: number): x is number =>
  Number.isInteger(x) && (x as number) >= 0 && (x as number) <= maks;
const dari = (daftar: readonly AlasanTunda[], x: unknown): x is AlasanTunda =>
  (daftar as readonly unknown[]).includes(x) && (ALASAN_TUNDA as readonly unknown[]).includes(x);
const cmp = (a: string | number, b: string | number) => (a < b ? -1 : a > b ? 1 : 0);

/** Salinan masukan global yang dibaca SEKALI (getter/Proxy tak bisa memberi nilai berbeda per baca). */
interface Global {
  alasan?: AlasanTunda;
  kosong: Record<JenisSlot, number>;
  sisa: number;
  maksMulai: number;
  sekarangMs?: number;
  berjalan: Set<string>;
}

const tunda = (alasan: AlasanTunda): Global => ({
  alasan,
  kosong: { pekerja: 0, reviewer: 0, perencana: 0 },
  sisa: 0,
  maksMulai: 0,
  berjalan: new Set(),
});

/** `alasan` = satu alasan yang menunda semuanya; tak ada bila masukan global sah dan lolos. Apa pun yang tak sesuai tipe = tunda. */
function bacaGlobal(m: MasukanPenjadwal): Global {
  const kosong = { pekerja: 0, reviewer: 0, perencana: 0 };
  const jeda = m.jeda;
  if (jeda?.terjeda !== false) return tunda("DIJEDA");
  // Kuota mingguan sesudah jeda manual (independen) dan sebelum batas harian: tak pernah memakai jatah harian.
  const kq = m.kuota;
  if (kq !== undefined && kq?.boleh !== true) {
    const a = kq?.boleh === false ? (kq as { alasan?: unknown }).alasan : undefined;
    return tunda(a === "KUOTA_AMBANG" || a === "KUOTA_TAK_TERBACA" ? a : "STATUS_TIDAK_VALID");
  }
  const g = m.sumberDaya;
  const boleh = g?.boleh;
  if (boleh !== true) {
    const daftar = boleh === false ? (g as { alasan?: unknown }).alasan : undefined;
    const a = Array.isArray(daftar) ? daftar[0] : undefined;
    return tunda(dari(ALASAN_GERBANG, a) ? a : "STATUS_TIDAK_VALID");
  }
  const anomali = m.anomaliSlot;
  if (anomali !== false) return tunda(anomali === true ? "SLOT_ANOMALI" : "STATUS_TIDAK_VALID");
  const h = m.harian;
  const hBoleh = h?.boleh;
  if (hBoleh === false) {
    const a = (h as { alasan?: unknown }).alasan;
    return tunda(dari(ALASAN_HARIAN, a) ? a : "STATUS_TIDAK_VALID");
  }
  const sisa = hBoleh === true ? (h as { sisa?: unknown }).sisa : undefined;
  const sk = m.slotKosong as Record<string, unknown> | undefined;
  for (const j of Object.keys(KAPASITAS) as JenisSlot[]) {
    const n = sk?.[j];
    // Batas atas KAPASITAS: nilai lebih besar = status rusak, bukan slot ekstra.
    if (!bulat(n, KAPASITAS[j])) return tunda("STATUS_TIDAK_VALID");
    kosong[j] = n;
  }
  // Review #73 S1/S2: setiap field dibaca SEKALI; `berjalan` disalin sekali (iterator) lalu salinan itu
  // yang divalidasi DAN dipakai (Proxy tak bisa memberi isi berbeda untuk validasi dan pemakaian).
  // #91 S1: salinan berhenti di MAKS_ANTREAN + 1 (larik berlubang 2^32 tak disalin utuh → tak OOM).
  const mm = m.maksMulai;
  const maksMulai = mm === undefined ? MULAI_PER_SIKLUS : mm;
  const sekarangMs = m.sekarangMs;
  const bj = m.berjalan;
  if (bj !== undefined && !Array.isArray(bj)) return tunda("STATUS_TIDAK_VALID");
  const berjalan: unknown[] = [];
  if (bj !== undefined)
    for (const b of bj as unknown[]) {
      if (berjalan.length >= MAKS_ANTREAN) return tunda("STATUS_TIDAK_VALID");
      berjalan.push(b);
    }
  if (
    !bulat(sisa, Number.MAX_SAFE_INTEGER) ||
    !bulat(maksMulai, 64) ||
    (sekarangMs !== undefined && !Number.isSafeInteger(sekarangMs)) ||
    // Larik berlubang → `undefined` di salinan → bukan string → rusak.
    !berjalan.every((b) => typeof b === "string")
  )
    return tunda("STATUS_TIDAK_VALID");
  return { kosong, sisa, maksMulai, sekarangMs, berjalan: new Set(berjalan as string[]) };
}

interface Entri {
  /** Id sah (`T-n`/`P-n`) atau penanda `#<indeks>`. */
  label: string;
  sah: boolean;
  jenis: JenisSlot;
  prioritas: number;
  urutan: number;
}

/** Salin field entri sekali (U1/#19): getter melempar atau bentuk aneh → entri tak sah, bukan galat. */
function bacaEntri(t: unknown, i: number, sekarangMs: number | undefined): Entri {
  const tak = (label: string): Entri => ({
    label,
    sah: false,
    jenis: "pekerja",
    prioritas: 0,
    urutan: 0,
  });
  // #73 C1: null/lubang/primitif ditolak tanpa membaca field (tanpa throw/catch per entri).
  if (typeof t !== "object" || t === null) return tak(`#${i}`);
  let id: unknown;
  try {
    const o = t as Record<string, unknown>;
    id = o.id;
    const label = typeof id === "string" && RE_ID_APA_PUN.test(id) ? id : `#${i}`;
    const { jenis, prioritas, urutan, masukMs } = o;
    const sah =
      typeof jenis === "string" &&
      Object.hasOwn(KAPASITAS, jenis) &&
      typeof id === "string" &&
      RE_ID[jenis as JenisSlot].test(id) &&
      bulat(prioritas, MAKS_PRIORITAS) &&
      bulat(urutan, Number.MAX_SAFE_INTEGER) &&
      (masukMs === undefined || Number.isSafeInteger(masukMs));
    if (!sah) return tak(label);
    let p = prioritas as number;
    if (sekarangMs !== undefined && masukMs !== undefined) {
      const umur = Math.max(0, sekarangMs - (masukMs as number));
      p -= Math.min(AGING_MAKS, Math.floor(umur / AGING_MS));
    }
    return {
      label,
      sah,
      jenis: jenis as JenisSlot,
      prioritas: p,
      urutan: urutan as number,
    };
  } catch {
    return tak(typeof id === "string" && RE_ID_APA_PUN.test(id) ? id : `#${i}`);
  }
}

/**
 * Salin antrean sekali lewat iterator, paling banyak `MAKS_ANTREAN` entri (#91 S2: biaya O(MAKS_ANTREAN),
 * bukan O(panjang larik)); `lebih` = ada entri sesudahnya. Iterator yang melempar → antrean kosong.
 */
function bacaAntrean(m: MasukanPenjadwal): { entri: unknown[]; lebih: boolean } {
  const entri: unknown[] = [];
  try {
    const a = m.antrean;
    if (!Array.isArray(a)) return { entri, lebih: false };
    for (const t of a as unknown[]) {
      if (entri.length >= MAKS_ANTREAN) return { entri, lebih: true };
      entri.push(t);
    }
    return { entri, lebih: false };
  } catch {
    return { entri: [], lebih: false };
  }
}

/**
 * Fungsi murni: tak membaca jam/berkas/proses (jam = `sekarangMs` dari pemanggil). Keluaran deterministik,
 * tidak bergantung urutan masukan untuk entri sah: menurut `URUTAN_JENIS`, lalu (prioritas efektif sesudah
 * aging, urutan, id); entri tak sah (jenis bukan milik `KAPASITAS`, id bukan `T-n`/`P-n` sesuai jenis,
 * prioritas/urutan bukan bilangan bulat dalam rentangnya, bukan objek, getter melempar) di belakang, menurut
 * label, dengan `MASUKAN_TIDAK_VALID`. Setiap entri di antara `MAKS_ANTREAN` pertama mendapat tepat satu
 * keputusan; entri sesudahnya tak dibaca dan diwakili SATU keputusan terakhir `LABEL_ANTREAN_LEBIH`
 * (`MASUKAN_TIDAK_VALID`), jadi "tak bergantung urutan" hanya berlaku untuk antrean ≤ `MAKS_ANTREAN`.
 * Biaya O(`MAKS_ANTREAN` log `MAKS_ANTREAN`) berapa pun panjang lariknya. Id ganda: kemunculan pertama dinilai,
 * sisanya `TASK_GANDA`; id yang sedang berjalan → `SEDANG_BERJALAN`. Syarat global (jeda → gerbang → slot
 * anomali → harian → bentuk masukan) menunda semuanya dengan satu alasan; selebihnya slot kosong per jenis,
 * sisa harian, dan `maksMulai` per siklus membatasi `mulai`. Tak pernah melempar: masukan yang melempar saat
 * dibaca = tunda (`STATUS_TIDAK_VALID`).
 */
export function putuskan(m: MasukanPenjadwal): Keputusan[] {
  let g: Global;
  try {
    g = bacaGlobal(m);
  } catch {
    g = tunda("STATUS_TIDAK_VALID");
  }
  const antrean = bacaAntrean(m);
  const entri = antrean.entri.map((t, i) => bacaEntri(t, i, g.sekarangMs));
  entri.sort(
    (a, b) =>
      cmp(+!a.sah, +!b.sah) ||
      (a.sah && b.sah
        ? cmp(URUTAN_JENIS.indexOf(a.jenis), URUTAN_JENIS.indexOf(b.jenis)) ||
          cmp(a.prioritas, b.prioritas) ||
          cmp(a.urutan, b.urutan)
        : 0) ||
      cmp(a.label, b.label),
  );
  const { kosong } = g;
  let { sisa, maksMulai } = g;
  const terlihat = new Set<string>();
  const hasil = entri.map((e): Keputusan => {
    const task = e.label;
    if (!e.sah) return { aksi: "tunda", task, alasan: "MASUKAN_TIDAK_VALID" };
    const jenis = e.jenis;
    const tunda = (alasan: AlasanTunda): Keputusan => ({ aksi: "tunda", task, jenis, alasan });
    if (terlihat.has(task)) return tunda("TASK_GANDA");
    terlihat.add(task);
    if (g.alasan) return tunda(g.alasan);
    if (g.berjalan.has(task)) return tunda("SEDANG_BERJALAN");
    if (kosong[jenis] <= 0) return tunda("SLOT_PENUH");
    if (sisa <= 0) return tunda("BATAS_HARIAN_HABIS");
    if (maksMulai <= 0) return tunda("BATAS_SIKLUS");
    kosong[jenis]--;
    sisa--;
    maksMulai--;
    return { aksi: "mulai", task, jenis };
  });
  if (antrean.lebih)
    hasil.push({ aksi: "tunda", task: LABEL_ANTREAN_LEBIH, alasan: "MASUKAN_TIDAK_VALID" });
  return hasil;
}

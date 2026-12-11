/**
 * Resolve pending oleh DAEMON (§4.4). Sesi tak punya jalur ke sini: tool jembatan tak memuat
 * resolve, dan modul ini tak diimpor `tool.ts`/`server.ts`.
 */

/** Subset `Pending` Cairn yang dibutuhkan keputusan. */
export interface PendingUntukResolve {
  id: string;
  status: "open" | "resolved";
}

/** Fakta yang diverifikasi daemon; `null` = tak diketahui (gagal ambil) → tak pernah resolve. */
export interface FaktaMain {
  prMerged: boolean | null;
  /** Masih ada `TODO(PND-n)` di `main` mirror. */
  todoTersisa: boolean | null;
}

/**
 * Pemindai TODO di `main` mirror; implementasi sebenarnya M3a. Pemindai sungguhan HARUS toleran
 * varian penulisan (`TODO( PND-1 )`, huruf kecil, spasi, komentar blok): salah menganggap TODO
 * sudah hilang berarti resolve terlalu dini. `PemindaiTodoPalsu` hanya mencocokkan bentuk baku.
 */
export interface PemindaiTodo {
  /** Apakah `TODO(<pndId>)` masih ada di `main` mirror. */
  masihAda(pndId: string): Promise<boolean>;
}

const RE_PND = /^PND-[1-9][0-9]*$/;

/** Cocok persis `TODO(PND-n)`: kurung penutup membuat PND-1 tak cocok dengan PND-12. */
export const adaTodoDiTeks = (teks: string, pndId: string): boolean =>
  RE_PND.test(pndId) && teks.includes(`TODO(${pndId})`);

/** Resolve hanya bila pending masih open, PR merged, DAN TODO sudah hilang; fail-closed. */
export function perluResolve(p: PendingUntukResolve, f: FaktaMain): boolean {
  // `?.`: masukan rusak (null/undefined) tak boleh melempar; hasilnya tetap "jangan resolve".
  return (
    p?.status === "open" &&
    typeof p.id === "string" &&
    RE_PND.test(p.id) &&
    f?.prMerged === true &&
    f?.todoTersisa === false
  );
}

/** Kumpulkan fakta; galat pemindai/PR → `null` (tak diketahui), bukan "tak ada TODO". */
export async function kumpulkanFakta(
  p: PendingUntukResolve,
  prMerged: boolean | null,
  pemindai: PemindaiTodo,
): Promise<FaktaMain> {
  let todoTersisa: boolean | null = null;
  try {
    const r = await pemindai.masihAda(p.id);
    todoTersisa = typeof r === "boolean" ? r : null;
  } catch {}
  return { prMerged, todoTersisa };
}

/** Pemindai palsu untuk tes: isi `main` mirror sebagai peta berkas → teks. */
export class PemindaiTodoPalsu implements PemindaiTodo {
  constructor(
    readonly berkas: Record<string, string> = {},
    private readonly gagal = false,
  ) {}
  async masihAda(pndId: string): Promise<boolean> {
    if (this.gagal) throw new Error("pemindai gagal");
    return Object.values(this.berkas).some((t) => adaTodoDiTeks(t, pndId));
  }
}

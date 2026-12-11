import { CairnError } from "./errors.js";

export const PERAN = ["owner", "system", "agent", "readonly"] as const;
export type Peran = (typeof PERAN)[number];

/** Identitas pemanggil. `peran` diambil dari token; `pelaku` hanya informasi untuk event. */
export interface Konteks {
  peran: Peran;
  pelaku: string;
}

/**
 * Matriks izin. Otorisasi selalu berdasarkan peran (dari token), tidak pernah dari pelaku.
 * - owner : memutuskan approval (termasuk waiver), requeue, membatalkan task.
 * - system: transisi antrean ci/merged/halted, kunci repo, task ke merged, membatalkan task.
 * - agent : sisanya. Owner dan system juga boleh melakukan aksi agent.
 * - readonly: hanya baca (GET). Token opsional (CAIRN_TOKEN_READONLY) untuk dasbor/pemantau.
 */
export const IZIN = {
  baca: ["owner", "system", "agent", "readonly"],
  tulis: ["owner", "system", "agent"],
  putuskanApproval: ["owner"],
  requeue: ["owner"],
  antreanSistem: ["system"],
  kunciRepo: ["system"],
  taskKeMerged: ["system"],
  /**
   * Status akhir `dibatalkan`: keputusan produk (task tak akan dikerjakan), jadi bukan hak agent.
   * Owner lewat PWA; system untuk orkestrator (mis. membersihkan duplikat hasil perencana).
   */
  batalkanTask: ["owner", "system"],
} as const satisfies Record<string, readonly Peran[]>;

export type Izin = keyof typeof IZIN;

export function wajibIzin(ctx: Konteks, izin: Izin): void {
  if (!(IZIN[izin] as readonly Peran[]).includes(ctx.peran)) {
    throw new CairnError(
      "TERLARANG",
      `peran ${ctx.peran} tidak boleh melakukan aksi ini (${izin})`,
      {
        izin,
        peran: ctx.peran,
      },
    );
  }
}

import type { StatusQueue } from "../domain/types.js";
import type { Graf } from "./graf.js";

export interface ItemAntrean {
  task: string;
  status: StatusQueue;
  halted_by: string | null;
  urutan: number;
}

export interface PerubahanAntrean {
  task: string;
  dari: StatusQueue;
  ke: StatusQueue;
  halted_by: string | null;
}

/** Semua leluhur (transitif) sebuah task di graf dependensi. */
function leluhur(graf: Graf, task: string): Set<string> {
  const hasil = new Set<string>();
  const tumpuk = [...(graf.get(task) ?? [])];
  while (tumpuk.length > 0) {
    const n = tumpuk.pop() as string;
    if (hasil.has(n)) continue;
    hasil.add(n);
    tumpuk.push(...(graf.get(n) ?? []));
  }
  return hasil;
}

/**
 * Menghitung ulang status antrean (aturan 4.4) sampai stabil:
 * - Item yang punya leluhur halted ikut halted (halted_by = akar penyebab).
 * - Item halted karena penularan kembali waiting bila tak ada lagi leluhur halted.
 * - Item waiting menjadi ready bila semua depends_on langsungnya sudah merged.
 * Item ci, merged, dan halted akar tidak diubah di sini.
 */
export function hitungUlangAntrean(
  items: readonly ItemAntrean[],
  graf: Graf,
  taskMerged: (task: string) => boolean,
): PerubahanAntrean[] {
  const kini = new Map(items.map((i) => [i.task, { ...i }]));
  const awal = new Map(items.map((i) => [i.task, { status: i.status, halted_by: i.halted_by }]));
  let berubah = true;
  while (berubah) {
    berubah = false;
    for (const item of [...kini.values()].sort((a, b) => a.urutan - b.urutan)) {
      const bisaDiubah =
        item.status === "waiting" ||
        item.status === "ready" ||
        (item.status === "halted" && item.halted_by !== null);
      if (!bisaDiubah) continue;
      const akar = [...leluhur(graf, item.task)]
        .map((t) => kini.get(t))
        .filter((i) => i?.status === "halted")
        .map((i) => (i?.halted_by ?? i?.task) as string)
        .sort((a, b) => (kini.get(a)?.urutan ?? 0) - (kini.get(b)?.urutan ?? 0))[0];
      let status: StatusQueue;
      let haltedBy: string | null = null;
      if (akar) {
        status = "halted";
        haltedBy = akar;
      } else {
        const depsMerged = (graf.get(item.task) ?? []).every(taskMerged);
        status = depsMerged ? "ready" : "waiting";
      }
      if (status !== item.status || haltedBy !== item.halted_by) {
        item.status = status;
        item.halted_by = haltedBy;
        berubah = true;
      }
    }
  }
  const hasil: PerubahanAntrean[] = [];
  for (const [task, i] of kini) {
    const a = awal.get(task);
    if (a && (a.status !== i.status || a.halted_by !== i.halted_by)) {
      hasil.push({ task, dari: a.status, ke: i.status, halted_by: i.halted_by });
    }
  }
  return hasil;
}

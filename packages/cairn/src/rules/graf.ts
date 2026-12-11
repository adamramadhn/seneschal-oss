/** Graf dependensi: kunci = node, nilai = node yang ia butuhkan (depends_on). */
export type Graf = Map<string, readonly string[]>;

/** Apakah `dari` (transitif) bergantung pada `ke`? */
export function bergantungPada(graf: Graf, dari: string, ke: string): boolean {
  const lihat = new Set<string>();
  const tumpuk = [dari];
  while (tumpuk.length > 0) {
    const n = tumpuk.pop() as string;
    if (n === ke) return true;
    if (lihat.has(n)) continue;
    lihat.add(n);
    for (const d of graf.get(n) ?? []) tumpuk.push(d);
  }
  return false;
}

/** Menambah sisi task -> deps akan membuat siklus? Kembalikan dep penyebab, atau null. */
export function cariSiklus(graf: Graf, task: string, deps: readonly string[]): string | null {
  for (const d of deps) {
    if (d === task || bergantungPada(graf, d, task)) return d;
  }
  return null;
}

/**
 * Urutan topologis stabil (Kahn). Hanya node di `nodes` yang diurutkan; sisi ke node di luar
 * himpunan diabaikan. Seri diputus memakai `kunciUrut` (mis. urutan enqueue).
 */
export function urutTopologis(
  nodes: readonly string[],
  graf: Graf,
  kunciUrut: (n: string) => number,
): string[] {
  const himpunan = new Set(nodes);
  const masuk = new Map<string, number>();
  const turunan = new Map<string, string[]>();
  for (const n of nodes) {
    masuk.set(n, 0);
    turunan.set(n, []);
  }
  for (const n of nodes) {
    for (const d of graf.get(n) ?? []) {
      if (!himpunan.has(d)) continue;
      masuk.set(n, (masuk.get(n) ?? 0) + 1);
      turunan.get(d)?.push(n);
    }
  }
  const siap = nodes.filter((n) => masuk.get(n) === 0);
  const hasil: string[] = [];
  while (siap.length > 0) {
    siap.sort((a, b) => kunciUrut(a) - kunciUrut(b));
    const n = siap.shift() as string;
    hasil.push(n);
    for (const t of turunan.get(n) ?? []) {
      const sisa = (masuk.get(t) ?? 0) - 1;
      masuk.set(t, sisa);
      if (sisa === 0) siap.push(t);
    }
  }
  if (hasil.length !== nodes.length) throw new Error("graf dependensi memiliki siklus");
  return hasil;
}

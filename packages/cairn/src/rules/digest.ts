export const BATAS_KATA = 200;
const BATAS_KATA_CATATAN = 12;

export interface KeputusanRingkas {
  id: string;
  jenis: string;
  task: string | null;
  keputusan: string;
  catatan: string | null;
}

export interface BahanDigest {
  tujuan: string;
  /** Jumlah task per status, mis. { spec: 1, build: 2 }. */
  task: Record<string, number>;
  /** Jumlah item antrean per status. */
  antrean: Record<string, number>;
  /** Keputusan approval terbaru dulu; hanya lima pertama yang dipakai. */
  keputusan: readonly KeputusanRingkas[];
  pendingTerbuka: number;
  approvalMenunggu: number;
}

const URUT_TASK = [
  "spec",
  "desain",
  "kontrak",
  "build",
  "review",
  "blocked",
  "merged",
  "dibatalkan",
];
const URUT_ANTREAN = ["waiting", "ready", "ci", "halted", "merged"];

export const hitungKata = (s: string): number => s.split(/\s+/).filter(Boolean).length;

function potong(s: string, maks: number): string {
  const kata = s.split(/\s+/).filter(Boolean);
  if (kata.length <= maks) return kata.join(" ");
  return `${kata.slice(0, Math.max(0, maks - 1)).join(" ")} …`.trim();
}

function rincian(jumlah: Record<string, number>, urut: readonly string[]): string {
  return urut
    .filter((s) => (jumlah[s] ?? 0) > 0)
    .map((s) => `${jumlah[s]} ${s}`)
    .join(", ");
}

/**
 * Digest proyek deterministik (aturan 4.5), maksimal 200 kata:
 * tujuan, kondisi sekarang, lima keputusan terakhir, jumlah pending terbuka dan approval menunggu.
 * Bila melebihi batas, tujuan yang dipotong lebih dulu.
 */
export function susunDigest(b: BahanDigest): string {
  const totalTask = Object.values(b.task).reduce((a, n) => a + n, 0);
  const kondisiTask =
    totalTask === 0 ? "belum ada task" : `${totalTask} task (${rincian(b.task, URUT_TASK)})`;
  const antrean = rincian(b.antrean, URUT_ANTREAN);
  const kondisi = `Kondisi: ${kondisiTask}; antrean: ${antrean || "kosong"}.`;
  const lima = b.keputusan.slice(0, 5).map((k) => {
    const subjek = k.task ? `${k.jenis} ${k.task}` : k.jenis;
    const catatan = k.catatan ? ` (${potong(k.catatan, BATAS_KATA_CATATAN)})` : "";
    return `${k.id} ${subjek} ${k.keputusan}${catatan}`;
  });
  const keputusan = `Keputusan terakhir: ${lima.length ? lima.join("; ") : "belum ada"}.`;
  const pending = `Pending terbuka: ${b.pendingTerbuka}. Approval menunggu: ${b.approvalMenunggu}.`;

  const sisa = BATAS_KATA - hitungKata(kondisi) - hitungKata(keputusan) - hitungKata(pending) - 1;
  const tujuan = `Tujuan: ${potong(b.tujuan, Math.max(1, sisa))}`;
  const hasil = [tujuan, kondisi, keputusan, pending].join("\n");
  return hitungKata(hasil) <= BATAS_KATA ? hasil : potong(hasil, BATAS_KATA);
}

/**
 * Alur status task. `blocked` bukan bagian alur: ia diturunkan dari penyebab blok. `dibatalkan` juga
 * di luar alur: status akhir (seperti `merged`) untuk task yang tidak akan dikerjakan (duplikat,
 * terbengkalai), hanya lewat `POST /ledger/tasks/:id/cancel` dengan alasan wajib.
 */
export const ALUR = ["spec", "desain", "kontrak", "build", "review", "merged"] as const;
export type StatusAlur = (typeof ALUR)[number];
export type StatusTask = StatusAlur | "blocked" | "dibatalkan";
export type StatusAktif = Exclude<StatusAlur, "merged">;

export const JENIS_APPROVAL = ["spec", "kontrak", "sensitif", "tunda"] as const;
export type JenisApproval = (typeof JENIS_APPROVAL)[number];
export type StatusApproval = "waiting" | "decided" | "dibatalkan";
export type Keputusan = "setuju" | "tolak";
export type Gerbang = "task" | "rilis";

export type StatusPending = "open" | "resolved";
export type StatusQueue = "waiting" | "ready" | "ci" | "merged" | "halted";

export interface Project {
  id: string;
  nama: string;
  tujuan: string;
  repo: string | null;
  digest: string;
  digest_diperbarui: string | null;
  dibuat: string;
}

export interface Task {
  id: string;
  project: string;
  judul: string;
  repo: string;
  status: StatusTask;
  resume_status: StatusAktif | null;
  alasan_blocked: string[];
  depends_on: string[];
  /** Task induk (§5.5 aturan 1): diisi saat create, immutable, satu tingkat. */
  induk: string | null;
  /** Warisan approval induk dicabut permanen karena task mundur (§5.5 aturan 5). */
  warisan_dicabut: boolean;
  /** Alasan pembatalan; terisi ⇔ status `dibatalkan` (migrasi 4). */
  alasan_dibatalkan: string | null;
  dibuat: string;
  diperbarui: string;
}

/** Entri snapshot anak pada approval kontrak induk (§5.5 aturan 2 dan 6). */
export interface AnakSnapshot {
  task: string;
  judul: string;
  cakupan: Record<string, unknown>;
}

export interface Pending {
  id: string;
  project: string;
  task_asal: string;
  judul: string;
  alasan: string;
  blocking_for: string;
  status: StatusPending;
  resolved_oleh: string | null;
  waivers: Gerbang[];
  dibuat: string;
  resolved_pada: string | null;
}

export interface Approval {
  id: string;
  project: string;
  task: string | null;
  jenis: JenisApproval;
  kartu: unknown;
  status: StatusApproval;
  keputusan: Keputusan | null;
  catatan: string | null;
  pending: string | null;
  gerbang: Gerbang | null;
  dibuat: string;
  diputuskan: string | null;
  diputuskan_oleh: string | null;
  /**
   * Peran token pembuat approval (MC2, R3), immutable. Null pada approval sebelum migrasi 3
   * ("tak diketahui"). Tidak masuk sidik `versi`.
   */
  dibuat_peran: "owner" | "system" | "agent" | null;
  /**
   * Snapshot anak (hanya approval kontrak yang dibuat sesudah MC1; selain itu null). Diisi Cairn
   * dalam transaksi pembuatan approval; keanggotaan di sini = pewarisan (§5.5 aturan 3).
   */
  anak: AnakSnapshot[] | null;
  /** Approval lebih baru (non-batal) yang menggantikan approval ini untuk task/jenis yang sama. */
  digantikan_oleh: string | null;
  /** Sidik state approval; berubah setiap kali status, keputusan, atau penggantinya berubah. */
  versi: string;
}

export interface QueueItem {
  task: string;
  project: string;
  repo: string;
  branch: string;
  base: string;
  status: StatusQueue;
  halted_by: string | null;
  alasan: string | null;
  depends_on: string[];
  urutan: number;
  /** Nomor PR (MC2, R5). Null pada item lama atau bila belum dikirim. Immutable setelah terisi. */
  pr: number | null;
  /** Head SHA PR yang diantrekan; berganti lewat transisi antrean (bukan enqueue ulang). */
  head_sha: string | null;
  /** SHA merge commit; hanya diisi peran system saat transisi ke merged. */
  merge_sha: string | null;
  dibuat: string;
  diperbarui: string;
}

export interface EventLedger {
  id: number;
  waktu: string;
  pelaku: string;
  peran: string;
  aksi: string;
  rujukan: string;
  data: unknown;
}

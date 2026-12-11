import type { StatusAlur } from "../domain/types.js";
import type { ApprovalRingkas } from "./blok.js";

/** Jenis approval yang bisa diwarisi anak dari induk (K2, §5.5). */
export const JENIS_WARIS = ["spec", "kontrak"] as const;

export interface FaktaWarisan {
  induk: string;
  /**
   * Anak ada di snapshot `anak` approval kontrak induk yang terakhir (non-batal, menurut nomor
   * `APR-n`) dan warisannya belum dicabut. Keanggotaan, bukan waktu (§5.5 aturan 3 dan 4).
   */
  anggota: boolean;
  /** Approval spec dan kontrak milik induk (semua status). */
  approvalInduk: readonly ApprovalRingkas[];
}

const hidup = (a: ApprovalRingkas, jenis: string) => a.jenis === jenis && a.status !== "dibatalkan";

/**
 * Approval efektif sebuah task: approval sendiri, ditambah approval induk untuk jenis spec/kontrak
 * bila task anggota snapshot dan TIDAK punya approval sendiri (non-batal) untuk jenis itu (aturan
 * 7). Approval warisan ditandai `warisan` agar alasan blok menyebut asalnya. Tanpa induk → apa adanya.
 */
export function approvalEfektif(
  sendiri: readonly ApprovalRingkas[],
  w: FaktaWarisan | null,
): ApprovalRingkas[] {
  const hasil = [...sendiri];
  if (!w?.anggota) return hasil;
  for (const j of JENIS_WARIS) {
    if (sendiri.some((a) => hidup(a, j))) continue;
    for (const a of w.approvalInduk) if (a.jenis === j) hasil.push({ ...a, warisan: w.induk });
  }
  return hasil;
}

/**
 * Rekonsiliasi menurun (aturan 8): anak yang sudah di build/review tetapi tidak lagi punya approval
 * spec/kontrak efektif (warisan hilang karena snapshot baru, induk mundur, atau warisan dicabut)
 * menjadi blocked. Approval efektif yang waiting/ditolak sudah ditangani `penyebabBlok`. Task tanpa
 * induk tidak terpengaruh.
 */
export function kurangEfektif(
  efektif: StatusAlur,
  approvals: readonly ApprovalRingkas[],
  w: FaktaWarisan | null,
): string[] {
  if (!w || (efektif !== "build" && efektif !== "review")) return [];
  return JENIS_WARIS.filter((j) => !approvals.some((a) => hidup(a, j))).map(
    (j) => `tidak ada approval ${j} efektif (warisan ${w.induk} tidak berlaku)`,
  );
}

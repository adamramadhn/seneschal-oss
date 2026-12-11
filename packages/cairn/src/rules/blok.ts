import type { JenisApproval, Keputusan, StatusAlur, StatusApproval } from "../domain/types.js";

export interface ApprovalRingkas {
  id: string;
  jenis: JenisApproval;
  status: StatusApproval;
  keputusan: Keputusan | null;
  pending: string | null;
  /** Untuk approval tunda: apakah pending rujukannya masih open. */
  pendingOpen?: boolean;
  /** Untuk approval yang diwarisi: ID task induk pemiliknya (§5.5). */
  warisan?: string;
}

const label = (a: ApprovalRingkas) => (a.warisan ? `${a.jenis}, warisan ${a.warisan}` : a.jenis);

const nomor = (id: string) => Number(id.split("-").at(-1));

/**
 * Penyebab blok sebuah task (bagian 13.1): tanpa keputusan berarti tidak ada persetujuan.
 * - spec/kontrak/sensitif: approval terakhir (non-batal) per jenis yang waiting atau ditolak.
 * - tunda (gerbang task): per pending, approval terakhir yang waiting, atau ditolak selama
 *   pending-nya masih open.
 * - review: pending open yang menahan task ini tanpa waiver.
 */
export function penyebabBlok(
  efektif: StatusAlur,
  approvals: readonly ApprovalRingkas[],
  pendingPenahan: readonly string[],
): string[] {
  const terakhir = new Map<string, ApprovalRingkas>();
  for (const a of [...approvals].sort((x, y) => nomor(x.id) - nomor(y.id))) {
    if (a.status === "dibatalkan") continue;
    terakhir.set(a.jenis === "tunda" ? `tunda:${a.pending}` : a.jenis, a);
  }
  const hasil: string[] = [];
  for (const a of [...terakhir.values()].sort((x, y) => nomor(x.id) - nomor(y.id))) {
    if (a.status === "waiting") hasil.push(`${a.id} (${label(a)}) menunggu keputusan`);
    else if (a.keputusan === "tolak" && (a.jenis !== "tunda" || a.pendingOpen)) {
      hasil.push(`${a.id} (${label(a)}) ditolak`);
    }
  }
  if (efektif === "review") {
    for (const p of pendingPenahan) hasil.push(`${p} menahan review`);
  }
  return hasil;
}

/** Apakah approval terakhir (non-batal) jenis ini sudah disetujui? */
export function disetujui(approvals: readonly ApprovalRingkas[], jenis: JenisApproval): boolean {
  const kandidat = approvals
    .filter((a) => a.jenis === jenis && a.status !== "dibatalkan")
    .sort((x, y) => nomor(x.id) - nomor(y.id));
  const a = kandidat.at(-1);
  return a?.status === "decided" && a.keputusan === "setuju";
}

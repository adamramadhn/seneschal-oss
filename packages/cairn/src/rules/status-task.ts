import { gerbang, konflik, validasi } from "../domain/errors.js";
import { ALUR, type JenisApproval, type StatusAlur, type StatusTask } from "../domain/types.js";

export const indeks = (s: StatusAlur): number => ALUR.indexOf(s);

export type ArahTransisi = "maju" | "mundur" | "tetap";

/** Status akhir: task tidak bisa bertransisi, dibatalkan, atau menerima approval/dependen baru. */
export const STATUS_AKHIR = ["merged", "dibatalkan"] as const satisfies readonly StatusTask[];
export const statusAkhir = (s: StatusTask): boolean =>
  (STATUS_AKHIR as readonly StatusTask[]).includes(s);

/** Galat 409 untuk aksi pada task yang sudah dibatalkan (`detail.aturan` dibaca daemon). */
export const galatTaskDibatalkan = (id: string, aksi: string) =>
  konflik(`task ${id} sudah dibatalkan (status akhir); ${aksi}`, {
    aturan: "task_dibatalkan",
    task: id,
  });

/**
 * Pemeriksaan pembatalan (murni). `merged` tidak bisa dibatalkan. Anak atau dependen yang masih aktif
 * (bukan merged/dibatalkan) menolak pembatalan: mereka harus dibatalkan lebih dulu (eksplisit, tanpa
 * kaskade diam-diam), karena dependen tak akan pernah bisa ready tanpa task ini.
 */
export function cekBatal(
  id: string,
  status: StatusTask,
  anakAktif: readonly string[],
  dependenAktif: readonly string[],
): void {
  if (status === "merged") {
    throw konflik(`task ${id} sudah merged; merged tidak bisa dibatalkan`, {
      aturan: "sudah_merged",
    });
  }
  if (anakAktif.length > 0) {
    throw konflik(`task ${id} masih punya anak aktif (${anakAktif.join(", ")}); batalkan dulu`, {
      aturan: "anak_aktif",
      anak: [...anakAktif],
    });
  }
  if (dependenAktif.length > 0) {
    throw konflik(
      `task ${id} masih menjadi dependensi task aktif (${dependenAktif.join(", ")}); batalkan dulu`,
      { aturan: "dependen_aktif", dependen: [...dependenAktif] },
    );
  }
}

/**
 * Aturan transisi murni.
 * - `merged` dan `dibatalkan` adalah status akhir.
 * - `dibatalkan` tidak dituju lewat transisi, melainkan lewat cancel (alasan wajib).
 * - `blocked` tidak bisa dituju manual; ia diturunkan dari penyebab blok.
 * - Maju hanya satu langkah dan tidak boleh saat blocked.
 * - Mundur boleh ke status mana pun sebelumnya (juga saat blocked).
 */
export function arahTransisi(
  status: StatusTask,
  efektif: StatusAlur,
  target: StatusTask,
  alasanBlok: readonly string[],
): ArahTransisi {
  if (status === "merged") throw konflik("task sudah merged; merged adalah status akhir");
  if (status === "dibatalkan") {
    throw konflik("task sudah dibatalkan; dibatalkan adalah status akhir", {
      aturan: "task_dibatalkan",
    });
  }
  if (target === "dibatalkan") {
    throw validasi(
      "status dibatalkan tidak dituju lewat transisi; pakai POST /ledger/tasks/:id/cancel dengan alasan",
    );
  }
  if (target === "blocked") {
    throw validasi(
      "status blocked tidak bisa dituju manual; ia ditentukan oleh approval dan pending",
    );
  }
  const dari = indeks(efektif);
  const ke = indeks(target);
  if (ke === dari) return "tetap";
  if (ke < dari) return "mundur";
  if (status === "blocked") {
    throw gerbang("task sedang blocked", { alasan_blocked: [...alasanBlok] });
  }
  if (ke !== dari + 1) {
    throw validasi(`transisi ${efektif} -> ${target} melompati tahap; maju hanya satu langkah`);
  }
  return "maju";
}

/**
 * Approval yang dibatalkan saat task mundur ke `target`: approval yang menjadi syarat tahap
 * sesudah `target`. Mundur ke spec membatalkan spec dan kontrak; mundur ke desain atau kontrak
 * membatalkan kontrak.
 */
export function approvalBatalSaatMundur(target: StatusAlur): JenisApproval[] {
  const hasil: JenisApproval[] = [];
  if (indeks(target) <= indeks("spec")) hasil.push("spec");
  if (indeks(target) <= indeks("kontrak")) hasil.push("kontrak");
  return hasil;
}

export interface FaktaGerbang {
  /** Approval terakhir (non-batal) per jenis yang berstatus decided + setuju. */
  setuju: Partial<Record<JenisApproval, boolean>>;
  /** Pending open yang menahan gerbang review task ini (tanpa waiver). */
  pendingPenahan: readonly string[];
}

/** Gerbang saat memasuki status target (aturan 4.1 dan 4.3). */
export function cekGerbangMasuk(target: StatusAlur, f: FaktaGerbang): void {
  if (target === "build") {
    const kurang = (["spec", "kontrak"] as const).filter((j) => !f.setuju[j]);
    if (kurang.length > 0) {
      throw gerbang(
        `task tidak boleh masuk build tanpa approval ${kurang.join(" dan ")} yang disetujui`,
        {
          approval_kurang: kurang,
        },
      );
    }
  }
  if (target === "review" && f.pendingPenahan.length > 0) {
    throw gerbang(`task ditahan pending ${f.pendingPenahan.join(", ")}`, {
      pending: [...f.pendingPenahan],
    });
  }
}

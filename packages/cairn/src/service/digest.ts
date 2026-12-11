import type { Konteks } from "../domain/peran.js";
import { type KeputusanRingkas, susunDigest } from "../rules/digest.js";
import type { Ledger } from "./ledger.js";

export interface DigestProject {
  project: string;
  nama: string;
  /** Dihitung saat dibaca: selalu terkini. */
  digest: string;
  dihitung: string;
  /** Snapshot historis yang disimpan saat merge terakhir (null bila belum pernah merge). */
  snapshot: string | null;
  snapshot_diperbarui: string | null;
}

/**
 * Digest proyek (aturan 4.5, diubah di bagian keputusan pemilik): dihitung saat dibaca, tanpa LLM,
 * sehingga pending, approval menunggu, dan status antrean selalu terkini. Kolom `project.digest`
 * hanya snapshot historis yang ditulis saat merge.
 */
export class Digest {
  constructor(private readonly l: Ledger) {}

  susun(project: string): string {
    const p = this.l.projects.get(project);
    const db = this.l.core.db;
    const hitung = (sql: string) =>
      Object.fromEntries(
        (db.prepare(sql).all(project) as { status: string; n: number }[]).map((r) => [
          r.status,
          r.n,
        ]),
      );
    const jumlah = (sql: string) => (db.prepare(sql).get(project) as { n: number }).n;
    const keputusan = db
      .prepare(
        `SELECT id, jenis, task, keputusan, catatan FROM approval
         WHERE project = ? AND keputusan IS NOT NULL
         ORDER BY diputuskan DESC, CAST(substr(id, 5) AS INTEGER) DESC LIMIT 5`,
      )
      .all(project) as KeputusanRingkas[];
    return susunDigest({
      tujuan: p.tujuan,
      task: hitung("SELECT status, COUNT(*) AS n FROM task WHERE project = ? GROUP BY status"),
      antrean: hitung("SELECT status, COUNT(*) AS n FROM queue WHERE project = ? GROUP BY status"),
      keputusan,
      pendingTerbuka: jumlah(
        "SELECT COUNT(*) AS n FROM pending WHERE project = ? AND status = 'open'",
      ),
      approvalMenunggu: jumlah(
        "SELECT COUNT(*) AS n FROM approval WHERE project = ? AND status = 'waiting'",
      ),
    });
  }

  /** Menyimpan snapshot historis (dipanggil saat merge). */
  simpanSnapshot(ctx: Konteks, project: string, sebab: string): string {
    const digest = this.susun(project);
    this.l.core.db
      .prepare("UPDATE project SET digest = ?, digest_diperbarui = ? WHERE id = ?")
      .run(digest, this.l.core.waktu(), project);
    this.l.core.event(ctx, "project.digest_snapshot", project, { sebab });
    return digest;
  }

  get(project: string): DigestProject {
    const p = this.l.projects.get(project);
    return {
      project: p.id,
      nama: p.nama,
      digest: this.susun(project),
      dihitung: this.l.core.waktu(),
      snapshot: p.digest || null,
      snapshot_diperbarui: p.digest_diperbarui,
    };
  }
}

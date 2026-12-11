import { konflik, validasi } from "../domain/errors.js";
import { type Konteks, wajibIzin } from "../domain/peran.js";
import { parse, skemaPendingBaru, skemaResolvePending } from "../domain/skema.js";
import type { Gerbang, Pending, StatusPending } from "../domain/types.js";
import { galatTaskDibatalkan } from "../rules/status-task.js";
import type { Ledger } from "./ledger.js";

export interface PendingRow {
  id: string;
  project: string;
  task_asal: string;
  judul: string;
  alasan: string;
  blocking_for: string;
  status: StatusPending;
  resolved_oleh: string | null;
  dibuat: string;
  resolved_pada: string | null;
}

export interface GerbangRilis {
  project: string;
  lolos: boolean;
  penahan: { id: string; judul: string; blocking_for: string }[];
}

const targetTask = (blockingFor: string): string | null =>
  blockingFor.startsWith("task:") ? blockingFor.slice("task:".length) : null;

/**
 * Pending (aturan 4.2 dan 4.3): menunda sesuatu wajib membuat record ber-ID dulu.
 * - blocking_for task:X menahan X masuk review (atau menurunkannya ke blocked bila sudah review).
 * - blocking_for rilis atau task:X menahan gerbang rilis, kecuali di-waive untuk rilis.
 * - Waiver hanya lewat approval tunda yang disetujui owner; pending tetap open.
 */
export class PendingSvc {
  constructor(private readonly l: Ledger) {}

  create(ctx: Konteks, input: unknown): Pending {
    wajibIzin(ctx, "tulis");
    const v = parse(skemaPendingBaru, input);
    return this.l.core.tx(() => {
      this.l.projects.get(v.project);
      const asal = this.l.tasks.row(v.task_asal);
      if (asal.project !== v.project)
        throw validasi(`task_asal ${asal.id} bukan milik ${v.project}`);
      if (asal.status === "dibatalkan")
        throw galatTaskDibatalkan(asal.id, "tidak bisa mencatat pending");
      const target = targetTask(v.blocking_for);
      if (target) {
        const t = this.l.tasks.row(target);
        if (t.project !== v.project) throw validasi(`task ${target} bukan milik ${v.project}`);
        if (t.status === "merged") throw konflik(`task ${target} sudah merged; tidak bisa ditahan`);
        if (t.status === "dibatalkan") throw galatTaskDibatalkan(target, "tidak bisa ditahan");
      }
      const id = this.l.core.nextId("PND");
      this.l.core.db
        .prepare(
          `INSERT INTO pending (id, project, task_asal, judul, alasan, blocking_for, status, dibuat)
           VALUES (?, ?, ?, ?, ?, ?, 'open', ?)`,
        )
        .run(id, v.project, v.task_asal, v.judul, v.alasan, v.blocking_for, this.l.core.waktu());
      this.l.core.event(ctx, "pending.dibuat", id, {
        project: v.project,
        task_asal: v.task_asal,
        blocking_for: v.blocking_for,
      });
      if (target) this.l.tasks.rekonsiliasi(ctx, target);
      return this.get(id);
    });
  }

  /** Menyelesaikan pending dengan rujukan PR. Idempoten untuk PR yang sama. */
  resolve(ctx: Konteks, id: string, input: unknown): Pending {
    wajibIzin(ctx, "tulis");
    const { pr } = parse(skemaResolvePending, input);
    return this.l.core.tx(() => {
      const p = this.row(id);
      if (p.status === "resolved") {
        if (p.resolved_oleh === pr) return this.get(id);
        throw konflik(`pending ${id} sudah resolved oleh ${p.resolved_oleh}`);
      }
      this.l.core.db
        .prepare(
          "UPDATE pending SET status = 'resolved', resolved_oleh = ?, resolved_pada = ? WHERE id = ?",
        )
        .run(pr, this.l.core.waktu(), id);
      this.l.core.event(ctx, "pending.resolved", id, { pr });
      // Approval waiver yang masih menunggu untuk pending ini tidak lagi relevan.
      const menunggu = this.l.core.db
        .prepare("SELECT id FROM approval WHERE pending = ? AND status = 'waiting'")
        .all(id) as { id: string }[];
      for (const a of menunggu) {
        this.l.core.db.prepare("UPDATE approval SET status = 'dibatalkan' WHERE id = ?").run(a.id);
        this.l.core.event(ctx, "approval.dibatalkan", a.id, { sebab: `pending ${id} resolved` });
      }
      const target = targetTask(p.blocking_for);
      if (target) this.l.tasks.rekonsiliasi(ctx, target);
      return this.get(id);
    });
  }

  /** Dipanggil saat owner menyetujui approval tunda. Internal. */
  catatWaiver(ctx: Konteks, pending: string, gerbang: Gerbang, approval: string): void {
    const p = this.row(pending);
    this.l.core.db
      .prepare("INSERT INTO pending_waiver (pending, gerbang, approval, waktu) VALUES (?, ?, ?, ?)")
      .run(pending, gerbang, approval, this.l.core.waktu());
    this.l.core.event(ctx, "pending.waiver", pending, { gerbang, approval });
    const target = targetTask(p.blocking_for);
    if (gerbang === "task" && target) this.l.tasks.rekonsiliasi(ctx, target);
  }

  row(id: string): PendingRow {
    const r = this.l.core.db.prepare("SELECT * FROM pending WHERE id = ?").get(id) as
      | PendingRow
      | undefined;
    return this.l.core.wajibAda(r, "pending", id);
  }

  get(id: string): Pending {
    const r = this.row(id);
    return { ...r, waivers: this.waivers(id) };
  }

  list(filter: { project?: string; status?: StatusPending } = {}): Pending[] {
    const syarat: string[] = [];
    const arg: string[] = [];
    if (filter.project) {
      syarat.push("project = ?");
      arg.push(filter.project);
    }
    if (filter.status) {
      syarat.push("status = ?");
      arg.push(filter.status);
    }
    const where = syarat.length ? `WHERE ${syarat.join(" AND ")}` : "";
    const rows = this.l.core.db
      .prepare(`SELECT * FROM pending ${where} ORDER BY rowid`)
      .all(...arg) as PendingRow[];
    return rows.map((r) => ({ ...r, waivers: this.waivers(r.id) }));
  }

  waivers(id: string): Gerbang[] {
    return (
      this.l.core.db
        .prepare("SELECT gerbang FROM pending_waiver WHERE pending = ? ORDER BY gerbang")
        .all(id) as { gerbang: Gerbang }[]
    ).map((r) => r.gerbang);
  }

  /**
   * Gerbang rilis gagal selama ada pending open yang menahan (rilis atau task:*) tanpa waiver rilis.
   * Pending `task:X` dengan X dibatalkan tidak menahan: X tak akan pernah dirilis.
   */
  gerbangRilis(project: string): GerbangRilis {
    this.l.projects.get(project);
    const penahan = this.l.core.db
      .prepare(
        `SELECT p.id, p.judul, p.blocking_for FROM pending p
         WHERE p.project = ? AND p.status = 'open' AND p.blocking_for <> 'none'
           AND NOT EXISTS (SELECT 1 FROM pending_waiver w WHERE w.pending = p.id AND w.gerbang = 'rilis')
           AND NOT EXISTS (SELECT 1 FROM task t
                           WHERE p.blocking_for = 'task:' || t.id AND t.status = 'dibatalkan')
         ORDER BY p.rowid`,
      )
      .all(project) as GerbangRilis["penahan"];
    return { project, lolos: penahan.length === 0, penahan };
  }
}

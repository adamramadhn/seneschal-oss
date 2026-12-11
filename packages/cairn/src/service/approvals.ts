import { createHash } from "node:crypto";
import { konflik, validasi } from "../domain/errors.js";
import { type Konteks, wajibIzin } from "../domain/peran.js";
import { MAKS_MASALAH, parse, skemaApprovalBaru, skemaKeputusan } from "../domain/skema.js";
import type { AnakSnapshot, Approval, StatusApproval } from "../domain/types.js";
import { galatTaskDibatalkan } from "../rules/status-task.js";
import type { Ledger } from "./ledger.js";

type ApprovalRow = Omit<Approval, "kartu" | "versi" | "anak"> & {
  kartu: string;
  anak: string | null;
};
type BarisMentah = Omit<ApprovalRow, "digantikan_oleh"> & { nomor_: number };

/** Nomor urut dari ID `APR-n` (sama dengan urutan yang dipakai aturan blok). */
const NOMOR = (kolom: string) => `CAST(substr(${kolom}, 5) AS INTEGER)`;

/**
 * Kunci penggantian (keputusan-desain 11): task + jenis; untuk tunda: pending + gerbang. Hanya
 * approval terakhir (non-batal) per kunci yang berlaku, jadi memutuskan approval yang sudah
 * digantikan tidak berpengaruh dan ditolak. Jenis lain tidak pernah menjadi pengganti.
 */
const KUNCI_SQL = `jenis,
  CASE WHEN jenis = 'tunda' THEN pending END,
  CASE WHEN jenis = 'tunda' THEN gerbang END,
  CASE WHEN jenis <> 'tunda' THEN task END`;
const kunci = (a: {
  jenis: string;
  task: string | null;
  pending: string | null;
  gerbang: string | null;
}) =>
  JSON.stringify(
    a.jenis === "tunda" ? [a.jenis, a.pending, a.gerbang, null] : [a.jenis, null, null, a.task],
  );

const SELECT_APPROVAL = `SELECT a.*, ${NOMOR("a.id")} AS nomor_ FROM approval a`;

/**
 * Approval non-batal bernomor tertinggi per kunci (satu pindaian, O(N)). `id` adalah kolom bebas
 * pada agregat MAX(): SQLite mengambilnya dari baris yang memberi nilai maksimum.
 */
const SELECT_TERAKHIR_PER_KUNCI = `
  SELECT jenis, task, pending, gerbang, id, MAX(${NOMOR("id")}) AS nomor
  FROM approval WHERE status <> 'dibatalkan'
  GROUP BY ${KUNCI_SQL}`;

/** Sama seperti di atas untuk satu kunci (dipakai `row`, memakai indeks approval_task). */
const SELECT_TERAKHIR_TUNDA = `
  SELECT id, ${NOMOR("id")} AS nomor FROM approval
  WHERE status <> 'dibatalkan' AND jenis = 'tunda' AND pending = ? AND gerbang = ?
  ORDER BY nomor DESC LIMIT 1`;
const SELECT_TERAKHIR_TASK = `
  SELECT id, ${NOMOR("id")} AS nomor FROM approval
  WHERE status <> 'dibatalkan' AND jenis = ? AND task = ?
  ORDER BY nomor DESC LIMIT 1`;

/**
 * `digantikan_oleh` = approval non-batal terbaru (nomor tertinggi) dengan kunci sama yang lebih
 * baru daripada `a`. Karena yang dicari adalah yang terbaru, cukup bandingkan dengan approval
 * terakhir per kunci: bila nomornya lebih besar, itulah penggantinya; bila tidak, tidak ada.
 */
function denganPengganti(
  r: BarisMentah,
  terakhir: { id: string; nomor: number } | undefined,
): ApprovalRow {
  const { nomor_, ...baris } = r;
  return { ...baris, digantikan_oleh: terakhir && terakhir.nomor > nomor_ ? terakhir.id : null };
}

/** Keputusan yang wajib disertai catatan: semua Tolak, dan Setuju pada waiver (tunda). */
export function catatanWajib(jenis: string, keputusan: string): boolean {
  return keputusan === "tolak" || jenis === "tunda";
}

/**
 * Approval hidup di ledger (bagian 13.1): tidak pernah kedaluwarsa. Selama belum diputuskan,
 * task-nya blocked. Hanya owner yang boleh memutuskan.
 */
export class Approvals {
  constructor(private readonly l: Ledger) {}

  create(ctx: Konteks, input: unknown): Approval {
    wajibIzin(ctx, "tulis");
    const v = parse(skemaApprovalBaru, input);
    return this.l.core.tx(() => {
      let task: string | null = null;
      let project: string;
      if (v.jenis === "tunda") {
        const p = this.l.pending.row(v.pending_id as string);
        if (p.status !== "open")
          throw konflik(`pending ${p.id} sudah resolved; tidak perlu waiver`);
        if (p.blocking_for === "none")
          throw validasi(`pending ${p.id} tidak menahan gerbang apa pun`);
        if (v.gerbang === "task") {
          if (!p.blocking_for.startsWith("task:")) {
            throw validasi(
              `pending ${p.id} tidak menahan gerbang task (blocking_for: ${p.blocking_for})`,
            );
          }
          task = p.blocking_for.slice("task:".length);
        }
        if (v.task && v.task !== task) throw validasi("task tidak cocok dengan target pending");
        if (this.l.pending.waivers(p.id).includes(v.gerbang as "task" | "rilis")) {
          throw konflik(`pending ${p.id} sudah di-waive untuk gerbang ${v.gerbang}`);
        }
        project = p.project;
      } else {
        task = v.task as string;
        project = this.l.tasks.row(task).project;
      }
      if (v.project && v.project !== project) {
        throw validasi(`project ${v.project} tidak cocok dengan project ${project}`);
      }
      if (task && this.l.tasks.row(task).status === "merged") {
        throw konflik(`task ${task} sudah merged`);
      }
      if (task && this.l.tasks.row(task).status === "dibatalkan") {
        throw galatTaskDibatalkan(task, "tidak bisa menerima approval");
      }
      const anak = v.jenis === "kontrak" ? this.snapshotAnak(task as string, v.anak ?? []) : null;
      const id = this.l.core.nextId("APR");
      this.l.core.db
        .prepare(
          `INSERT INTO approval (id, project, task, jenis, kartu, status, pending, gerbang, dibuat, anak, dibuat_peran)
           VALUES (?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          project,
          task,
          v.jenis,
          JSON.stringify(v.kartu),
          v.pending_id ?? null,
          v.gerbang ?? null,
          this.l.core.waktu(),
          anak === null ? null : JSON.stringify(anak),
          // Peran dari token (bukan pelaku), untuk gerbang R3 di daemon (M3c).
          ctx.peran,
        );
      this.l.core.event(ctx, "approval.dibuat", id, {
        project,
        task,
        jenis: v.jenis,
        pending: v.pending_id ?? null,
        gerbang: v.gerbang ?? null,
        ...(anak ? { anak: anak.map((a) => a.task) } : {}),
      });
      // Rekonsiliasi menurun: snapshot baru bisa mencabut warisan anak yang tak lagi tercantum.
      if (task) this.l.tasks.rekonsiliasi(ctx, task);
      return this.get(id);
    });
  }

  /**
   * Snapshot anak untuk approval kontrak (§5.5 aturan 2), dibaca di transaksi pembuatan approval:
   * semua task ber-`induk` = task ini, dengan `judul` dari DB dan `cakupan` dari pembuat. Himpunan
   * task yang diharapkan pembuat harus sama persis dengan isi DB; beda → 409 `anak_beda` dan tidak
   * ada yang ditulis (daemon membangun ulang kartu).
   */
  private snapshotAnak(
    task: string,
    diharapkan: { task: string; cakupan: Record<string, unknown> }[],
  ): AnakSnapshot[] {
    const db = this.l.tasks.anak(task);
    const dikirim = new Map(diharapkan.map((a) => [a.task, a.cakupan]));
    const diDb = new Set(db.map((a) => a.id));
    const hilang = db.filter((a) => !dikirim.has(a.id)).map((a) => a.id);
    const lebih = [...dikirim.keys()].filter((t) => !diDb.has(t));
    if (hilang.length > 0 || lebih.length > 0) {
      throw konflik(`anak[] tidak sama dengan anak task ${task} di ledger; bangun ulang kartu`, {
        aturan: "anak_beda",
        task,
        anak_ledger: db.slice(0, MAKS_MASALAH).map((a) => a.id),
        anak_ledger_total: db.length,
        tidak_dikirim: hilang.slice(0, MAKS_MASALAH),
        bukan_anak: lebih.slice(0, MAKS_MASALAH),
      });
    }
    return db.map((a) => ({ task: a.id, judul: a.judul, cakupan: dikirim.get(a.id) ?? {} }));
  }

  /**
   * Owner memutuskan approval. Ditolak (409 KONFLIK) bila `versi` yang dikirim tidak sama dengan
   * versi sekarang, bila approval tidak lagi `waiting`, atau bila sudah digantikan approval lebih
   * baru. Catatan wajib untuk Tolak dan untuk Setuju pada waiver (422 VALIDASI).
   */
  decide(ctx: Konteks, id: string, input: unknown): Approval {
    wajibIzin(ctx, "putuskanApproval");
    const v = parse(skemaKeputusan, input);
    const catatan = v.catatan ? v.catatan : null;
    if (v.versi === undefined && this.l.core.wajibVersiKeputusan) {
      throw validasi("versi wajib dikirim saat memutuskan approval (ambil dari field versi)", {
        aturan: "versi_wajib",
      });
    }
    return this.l.core.tx(() => {
      const a = this.row(id);
      const sekarang = versiApproval(a);
      const keadaan = {
        status: a.status,
        keputusan: a.keputusan,
        diputuskan_oleh: a.diputuskan_oleh,
        digantikan_oleh: a.digantikan_oleh,
        versi: sekarang,
      };
      if (v.versi !== undefined && v.versi !== sekarang) {
        throw konflik(`approval ${id} sudah berubah sejak dilihat; muat ulang sebelum memutuskan`, {
          aturan: "versi_basi",
          versi_dikirim: v.versi,
          ...keadaan,
        });
      }
      if (a.status !== "waiting")
        throw konflik(`approval ${id} berstatus ${a.status}, bukan waiting`, {
          aturan: "bukan_waiting",
          ...keadaan,
        });
      if (a.digantikan_oleh) {
        throw konflik(
          `approval ${id} sudah digantikan ${a.digantikan_oleh}; putuskan approval terbaru`,
          { aturan: "digantikan", ...keadaan },
        );
      }
      if (catatanWajib(a.jenis, v.keputusan) && !catatan) {
        throw validasi(
          v.keputusan === "tolak"
            ? "catatan wajib untuk Tolak"
            : "catatan wajib untuk Setuju pada waiver (tunda)",
          { aturan: "catatan_wajib", jenis: a.jenis, keputusan: v.keputusan },
        );
      }
      this.l.core.db
        .prepare(
          `UPDATE approval SET status = 'decided', keputusan = ?, catatan = ?, diputuskan = ?, diputuskan_oleh = ?
           WHERE id = ? AND status = 'waiting'`,
        )
        .run(v.keputusan, catatan, this.l.core.waktu(), ctx.pelaku, id);
      this.l.core.event(ctx, "approval.diputuskan", id, {
        keputusan: v.keputusan,
        catatan,
        task: a.task,
        jenis: a.jenis,
      });
      if (a.jenis === "tunda" && v.keputusan === "setuju") {
        this.l.pending.catatWaiver(ctx, a.pending as string, a.gerbang as "task" | "rilis", id);
      }
      if (a.task) this.l.tasks.rekonsiliasi(ctx, a.task);
      return this.get(id);
    });
  }

  row(id: string): ApprovalRow {
    const db = this.l.core.db;
    const r = this.l.core.wajibAda(
      db.prepare(`${SELECT_APPROVAL} WHERE a.id = ?`).get(id) as BarisMentah | undefined,
      "approval",
      id,
    );
    const terakhir = (
      r.jenis === "tunda"
        ? db.prepare(SELECT_TERAKHIR_TUNDA).get(r.pending, r.gerbang)
        : db.prepare(SELECT_TERAKHIR_TASK).get(r.jenis, r.task)
    ) as { id: string; nomor: number } | undefined;
    return denganPengganti(r, terakhir);
  }

  get(id: string): Approval {
    return keApproval(this.row(id));
  }

  list(filter: { status?: StatusApproval; project?: string } = {}): Approval[] {
    const syarat: string[] = [];
    const arg: string[] = [];
    if (filter.status) {
      syarat.push("a.status = ?");
      arg.push(filter.status);
    }
    if (filter.project) {
      syarat.push("a.project = ?");
      arg.push(filter.project);
    }
    const where = syarat.length ? `WHERE ${syarat.join(" AND ")}` : "";
    const db = this.l.core.db;
    return db.transaction(() => {
      const rows = db
        .prepare(`${SELECT_APPROVAL} ${where} ORDER BY a.rowid`)
        .all(...arg) as BarisMentah[];
      const terakhir = new Map<string, { id: string; nomor: number }>();
      for (const t of db.prepare(SELECT_TERAKHIR_PER_KUNCI).all() as (BarisMentah & {
        nomor: number;
      })[]) {
        terakhir.set(kunci(t), { id: t.id, nomor: t.nomor });
      }
      return rows.map((r) => keApproval(denganPengganti(r, terakhir.get(kunci(r)))));
    })();
  }
}

/**
 * Sidik state approval yang bisa berubah (kartu tidak bisa diubah setelah dibuat). Klien yang
 * mengirim balik `versi` saat memutuskan dijamin memutuskan approval dalam keadaan yang ia lihat.
 */
export function versiApproval(r: ApprovalRow): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        r.id,
        r.status,
        r.keputusan,
        r.catatan,
        r.diputuskan,
        r.diputuskan_oleh,
        r.digantikan_oleh,
      ]),
    )
    .digest("hex")
    .slice(0, 16);
}

function keApproval(r: ApprovalRow): Approval {
  return {
    ...r,
    kartu: JSON.parse(r.kartu),
    anak: r.anak === null ? null : (JSON.parse(r.anak) as AnakSnapshot[]),
    versi: versiApproval(r),
  };
}
